
export type HapticKind =
  | "light"
  | "medium"
  | "heavy"
  | "selection"
  | "success"
  | "warning"
  | "error";

const VIBRATE: Record<HapticKind, number | number[]> = {
  light: 10,
  selection: 8,
  medium: 20,
  heavy: 35,
  success: [12, 50, 20],
  warning: [20, 60, 20],
  error: [24, 60, 24, 60, 24],
};

const MIN_GAP_MS = 50;
let lastAt = -Infinity;

const IOS_TICKS: Record<HapticKind, number> = {
  light: 1,
  selection: 1,
  medium: 1,
  heavy: 1,
  success: 2,
  warning: 2,
  error: 3,
};
const IOS_TICK_GAP_MS = 120;

let iosSwitch: HTMLLabelElement | null = null;

function iosTick(): void {
  if (!iosSwitch || !iosSwitch.isConnected) {
    const label = document.createElement("label");
    label.setAttribute("aria-hidden", "true");
    label.style.display = "none";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("switch", "");
    box.tabIndex = -1;
    label.append(box);
    document.body.append(label);
    iosSwitch = label;
  }
  iosSwitch.click();
}

function isIosWebKit(): boolean {
  const touch = typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0;
  return touch && typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("-webkit-touch-callout", "none");
}

function iosTicks(kind: HapticKind): void {
  const n = IOS_TICKS[kind];
  iosTick();
  for (let i = 1; i < n; i++) setTimeout(() => { try { iosTick(); } catch {} }, i * IOS_TICK_GAP_MS);
}

export function haptic(kind: HapticKind = "light"): void {
  try {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (document.visibilityState === "hidden") return;

    const now = Date.now();
    if (now - lastAt < MIN_GAP_MS) return;

    const canVibrate = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
    if (!canVibrate && !isIosWebKit()) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    lastAt = now;
    if (canVibrate) navigator.vibrate(VIBRATE[kind]);
    else iosTicks(kind);
  } catch {
    // never let a tap feel break the tap
  }
}
