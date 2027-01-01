
import React, { forwardRef, useEffect, useRef, useState } from "react";
import { FileText, Upload, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { getApiBearerToken } from "../auth";
import { Button } from "./Button";

export type UploadedFile = {
  key: string;
  url: string;
  name: string;
  contentType: string;
  byteSize: number;
};

export interface FileUploadProps {
  onUploaded: (files: UploadedFile[]) => void;
  accept?: string;
  multiple?: boolean;
  camera?: boolean;
  maxBytes?: number;
  endpoint?: string;
  label?: string;
  disabled?: boolean;
  className?: string;
}

type Item = {
  id: string;
  name: string;
  byteSize: number;
  contentType: string;
  preview?: string;
  progress: number;
  state: "uploading" | "done" | "error";
  error?: string;
  file?: UploadedFile;
  xhr?: XMLHttpRequest;
};

const DEFAULT_MAX = 25 * 1024 * 1024;

let rows = 0;
const rowId = () => `file-${++rows}`;

const BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function fileType(name: string, type: string): string {
  return (type || BY_EXTENSION[name.split(".").pop()?.toLowerCase() ?? ""] || "").toLowerCase();
}

export function matchesAccept(name: string, type: string, accept?: string): boolean {
  if (!accept?.trim()) return true;
  const lowerName = name.toLowerCase();
  const lowerType = type.toLowerCase();
  return accept
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean)
    .some((a) =>
      a.startsWith(".")
        ? lowerName.endsWith(a)
        : a.endsWith("/*")
          ? lowerType.startsWith(a.slice(0, -1))
          : lowerType === a,
    );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export const FileUpload = forwardRef<HTMLDivElement, FileUploadProps>(
  (
    {
      onUploaded,
      accept,
      multiple = false,
      camera = false,
      maxBytes = DEFAULT_MAX,
      endpoint = "/app-api/files",
      label,
      disabled = false,
      className,
    },
    ref,
  ) => {
    const [items, setItems] = useState<Item[]>([]);
    const [dragging, setDragging] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const [touch, setTouch] = useState(false);
    useEffect(() => setTouch(typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches), []);
    const itemsRef = useRef(items);
    itemsRef.current = items;
    const reported = useRef<string>("[]");
    const onUploadedRef = useRef(onUploaded);
    onUploadedRef.current = onUploaded;

    useEffect(() => {
      const files = items.filter((i) => i.file).map((i) => i.file!);
      const signature = JSON.stringify(files.map((f) => f.key));
      if (signature === reported.current) return;
      reported.current = signature;
      onUploadedRef.current(files);
    }, [items]);

    useEffect(
      () => () => {
        for (const i of itemsRef.current) {
          if (i.preview?.startsWith("blob:")) URL.revokeObjectURL(i.preview);
          if (i.state === "uploading") i.xhr?.abort();
        }
      },
      [],
    );

    const patch = (id: string, change: Partial<Item>) =>
      setItems((all) => all.map((i) => (i.id === id ? { ...i, ...change } : i)));

    const refusal = (name: string, type: string, size: number): string | undefined => {
      if (!type || !matchesAccept(name, type, accept)) return "This kind of file isn't accepted here";
      if (size > maxBytes) return `Too large: the limit is ${formatBytes(maxBytes)}`;
      return undefined;
    };

    const add = (fresh: Item[]) =>
      setItems((all) => {
        const kept = multiple ? all : [];
        if (!multiple) for (const i of all) dispose(i);
        return [...kept, ...(multiple ? fresh : fresh.slice(0, 1))];
      });

    const uploadBrowserFile = (file: File) => {
      const id = rowId();
      const contentType = fileType(file.name, file.type);
      const refused = refusal(file.name, contentType, file.size);
      const preview = !refused && contentType.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      const item: Item = { id, name: file.name, byteSize: file.size, contentType, preview, progress: 0, state: refused ? "error" : "uploading", error: refused };
      if (refused) return item;

      const xhr = new XMLHttpRequest();
      item.xhr = xhr;
      xhr.open("POST", endpoint);
      xhr.setRequestHeader("Content-Type", contentType);
      xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) patch(id, { progress: Math.min(99, Math.round((e.loaded / e.total) * 100)) });
      };
      xhr.onload = () => {
        let body: Partial<UploadedFile> & { error?: string } = {};
        try {
          body = JSON.parse(xhr.responseText || "{}");
        } catch {}
        if (xhr.status >= 200 && xhr.status < 300 && body.key) {
          patch(id, {
            progress: 100,
            state: "done",
            xhr: undefined,
            file: {
              key: body.key,
              url: body.url ?? `${endpoint}/${body.key}`,
              name: body.name ?? file.name,
              contentType: body.contentType ?? contentType,
              byteSize: body.byteSize ?? file.size,
            },
          });
        } else {
          patch(id, { state: "error", xhr: undefined, error: body.error ?? `Upload failed (${xhr.status})` });
        }
      };
      xhr.onerror = () => patch(id, { state: "error", xhr: undefined, error: "Upload failed: check your connection" });
      void getApiBearerToken().then((token) => {
        if (!token) {
          patch(id, { state: "error", xhr: undefined, error: "Sign in required. Please sign in again and retry this upload." });
          return;
        }
        xhr.withCredentials = true;
        xhr.setRequestHeader("Authorization", "Bearer " + token);
        xhr.send(file);
      }).catch(() => patch(id, { state: "error", xhr: undefined, error: "Sign in required. Please sign in again and retry this upload." }));
      return item;
    };

    const pickFiles = (list: FileList | File[] | null) => {
      if (!list || disabled) return;
      const files = Array.from(list);
      if (!files.length) return;
      add((multiple ? files : files.slice(0, 1)).map(uploadBrowserFile));
    };

    function dispose(item: Item) {
      if (item.state === "uploading") item.xhr?.abort();
      if (item.preview?.startsWith("blob:")) URL.revokeObjectURL(item.preview);
    }

    const remove = (id: string) =>
      !disabled &&
      setItems((all) => {
        const gone = all.find((i) => i.id === id);
        if (gone) dispose(gone);
        return all.filter((i) => i.id !== id);
      });

    const choose = () => fileInput.current?.click();
    const showZone = multiple || items.length === 0;

    return (
      <div ref={ref} data-slot="file-upload" className={cn("space-y-2", className)}>
        {showZone && (
          <div
            data-slot="file-upload-zone"
            data-dragging={dragging || undefined}
            onDragOver={(e) => {
              if (disabled) return;
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickFiles(e.dataTransfer?.files ?? null);
            }}
            className={cn(
              "relative flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border-strong bg-inset px-4 py-6 text-center transition-colors",
              "hover:border-accent-edge data-[dragging]:border-accent-edge data-[dragging]:bg-accent-soft",
              disabled && "pointer-events-none opacity-50",
            )}
          >
            <button
              type="button"
              data-slot="file-upload-choose"
              disabled={disabled}
              onClick={choose}
              className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50"
            >
              <span className="sr-only">{multiple ? "Choose files" : "Choose file"}</span>
            </button>
            <Upload aria-hidden="true" className="pointer-events-none size-5 text-secondary" />
            <p aria-hidden="true" className="pointer-events-none text-sm text-secondary">
              {label ?? (touch ? (multiple ? "Tap to choose files" : "Tap to choose a file") : multiple ? "Drop files here, or click to choose" : "Drop a file here, or click to choose")}
            </p>
            <input
              ref={fileInput}
              type="file"
              hidden
              accept={accept}
              multiple={multiple}
              capture={camera ? "environment" : undefined}
              data-slot="file-upload-input"
              onChange={(e) => {
                pickFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
        )}
        {items.length > 0 && (
          <ul className="space-y-2" data-slot="file-upload-list">
            {items.map((i) => (
              <li
                key={i.id}
                data-slot="file-upload-item"
                data-state={i.state}
                className="flex items-center gap-3 rounded-md border border-border bg-raised p-2"
              >
                <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-inset">
                  {i.preview ? (
                    <img src={i.preview} alt="" className="size-full object-cover" />
                  ) : (
                    <FileText aria-hidden="true" className="size-5 text-secondary" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-primary">{i.name}</p>
                  {i.state === "error" ? (
                    <p role="alert" className="text-xs text-error-ink">{i.error}</p>
                  ) : i.state === "uploading" ? (
                    <div
                      role="progressbar"
                      aria-label={`Uploading ${i.name}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={i.progress}
                      className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-inset"
                    >
                      <div className="h-full bg-accent transition-[width]" style={{ width: `${i.progress}%` }} />
                    </div>
                  ) : (
                    <p className="text-xs text-secondary">{formatBytes(i.byteSize)}</p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${i.name}`}
                  disabled={disabled}
                  onClick={() => remove(i.id)}
                  className="size-8 text-secondary"
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  },
);
FileUpload.displayName = "FileUpload";
