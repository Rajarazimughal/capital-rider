import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Mail, Phone, ShieldCheck } from "lucide-react";
import { Card } from "../components/Card";

 type LoginMethod = "email" | "phone";

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedReturn = searchParams.get("returnTo") || "/";
  const returnTo = requestedReturn.startsWith("/") && !requestedReturn.startsWith("//") ? requestedReturn : "/";
  const [method, setMethod] = useState<LoginMethod>("email");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const identifier = method === "email" ? email.trim().toLowerCase() : phone.trim();

  async function requestCode() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const endpoint = method === "email"
        ? "/app-api/auth/request-otp"
        : "/app-api/auth/request-phone-otp";
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(method === "email" ? { email: identifier } : { phone: identifier }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        setError(data.error || data.message || (method === "phone"
          ? "SMS service is not connected yet. No text message was sent."
          : "Could not send the verification code."));
        return;
      }
      setCodeSent(true);
      setMessage(method === "email"
        ? "A six-digit verification code has been sent to your email. Check your inbox and spam folder."
        : "A six-digit verification code has been sent by SMS.");
    } catch {
      setError("Could not connect to Capital Rider. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const endpoint = method === "email"
        ? "/app-api/auth/verify-otp"
        : "/app-api/auth/verify-phone-otp";
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(method === "email"
          ? { email: identifier, code: code.trim() }
          : { phone: identifier, code: code.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.user) {
        setError(data.error || "The code could not be verified. Request a new code and try again.");
        return;
      }
      navigate(returnTo, { replace: true });
    } catch {
      setError("Could not connect to Capital Rider. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function changeMethod(next: LoginMethod) {
    setMethod(next);
    setCodeSent(false);
    setCode("");
    setMessage("");
    setError("");
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md items-center justify-center px-4 py-8">
      <div className="w-full space-y-5">
        <button type="button" onClick={() => navigate(-1)} className="inline-flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-secondary hover:bg-inset">
          <ArrowLeft className="size-4" /> Back
        </button>
        <div className="text-center">
          <div className="mx-auto mb-3 flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <ShieldCheck className="size-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">Welcome to Capital Rider</h1>
          <p className="mt-2 text-sm text-secondary">Sign in securely with your email or Pakistani mobile number.</p>
        </div>

        <Card className="space-y-5 p-5">
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-inset p-1">
            <button type="button" onClick={() => changeMethod("email")} aria-pressed={method === "email"} className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${method === "email" ? "bg-background shadow-sm" : "text-secondary"}`}>
              <Mail className="size-4" /> Email
            </button>
            <button type="button" onClick={() => changeMethod("phone")} aria-pressed={method === "phone"} className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${method === "phone" ? "bg-background shadow-sm" : "text-secondary"}`}>
              <Phone className="size-4" /> Mobile
            </button>
          </div>

          <form className="space-y-4" onSubmit={verifyCode}>
            {method === "email" ? (
              <div className="space-y-1.5">
                <label htmlFor="login-email" className="text-sm font-medium">Email address</label>
                <input id="login-email" type="email" autoComplete="email" required maxLength={254} disabled={codeSent || busy} value={email} onChange={event => setEmail(event.target.value)} placeholder="name@example.com" className="w-full rounded-lg border border-border bg-background px-3 py-3 outline-none focus:border-primary" />
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="login-phone" className="text-sm font-medium">Pakistani mobile number</label>
                <input id="login-phone" type="tel" inputMode="tel" autoComplete="tel" required disabled={codeSent || busy} value={phone} onChange={event => setPhone(event.target.value)} placeholder="03XXXXXXXXX" className="w-full rounded-lg border border-border bg-background px-3 py-3 outline-none focus:border-primary" />
                <p className="text-xs text-secondary">Enter your number in 03XXXXXXXXX or +923XXXXXXXXX format.</p>
              </div>
            )}

            {codeSent && (
              <div className="space-y-1.5">
                <label htmlFor="login-code" className="text-sm font-medium">Six-digit verification code</label>
                <input id="login-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" className="w-full rounded-lg border border-border bg-background px-3 py-3 text-center text-xl tracking-[0.35em] outline-none focus:border-primary" />
              </div>
            )}

            {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p>}
            {message && <p role="status" className="rounded-lg border border-border bg-inset px-3 py-2.5 text-sm">{message}</p>}

            {!codeSent ? (
              <button type="button" onClick={() => void requestCode()} disabled={busy || !identifier} className="w-full rounded-lg bg-btn px-4 py-3 font-semibold text-btn-fg disabled:cursor-not-allowed disabled:opacity-50">
                {busy ? "Please wait…" : "Send verification code"}
              </button>
            ) : (
              <div className="space-y-2">
                <button type="submit" disabled={busy || code.length !== 6} className="w-full rounded-lg bg-btn px-4 py-3 font-semibold text-btn-fg disabled:cursor-not-allowed disabled:opacity-50">
                  {busy ? "Verifying…" : "Verify and sign in"}
                </button>
                <button type="button" disabled={busy} onClick={() => { setCodeSent(false); setCode(""); setMessage(""); setError(""); }} className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-medium disabled:opacity-50">Change {method === "email" ? "email" : "mobile number"}</button>
              </div>
            )}
          </form>
          <p className="text-center text-xs text-secondary">Your verification code expires after 10 minutes. Never share it with anyone.</p>
        </Card>
      </div>
    </main>
  );
}
