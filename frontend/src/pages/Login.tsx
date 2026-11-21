import { useState, useSyncExternalStore } from "react";

// Render the form once — only in the layout that matches the viewport (avoids duplicate ids / testids / autofill targets)
const DESKTOP_MQ = "(min-width: 1024px)";
const subscribeMq = (cb: () => void) => {
  const mq = window.matchMedia(DESKTOP_MQ);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
const getMq = () => window.matchMedia(DESKTOP_MQ).matches;
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Eye, EyeOff, Lock, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiPost } from "@/lib/api";
import { beginSession } from "@/lib/session";
import { errorMessage } from "@/lib/fields";
import { ForgotPasswordDialog } from "@/components/PasswordOtp";
import type { User } from "@/lib/types";

export default function Login() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [forgotOpen, setForgotOpen] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [forgotHint, setForgotHint] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("reason") === "idle" ? "You were signed out after 15 minutes of no activity. Please sign in again." : null,
  );
  const isDesktop = useSyncExternalStore(subscribeMq, getMq);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const login = useMutation({
    mutationFn: (creds: { username: string; password: string }) => apiPost<User>("/auth/login", creds),
    onSuccess: (user) => {
      beginSession();
      qc.setQueryData(["me"], user);
      navigate("/", { replace: true });
    },
    onError: (err) => setError(errorMessage(err, "Unable to sign in")),
  });

  const cardBody = (
      <div className="animate-rise">
        <div data-testid="login-accent-line" className="mb-6 flex h-[5px] w-[7.2rem] overflow-hidden rounded-full">
          <span className="w-1/2 bg-[#1A6EF0]" />
          <span className="w-1/2 bg-[#22C27A]" />
        </div>
        <h1 data-testid="login-heading" className="font-heading text-[2.4rem] font-extrabold leading-tight tracking-tight text-[#0A1A3D]">Welcome Back</h1>
        <p data-testid="login-subheading" className="mt-1 text-xl text-slate-500">Sign in to continue</p>
        <form
          className="mt-8 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            // Chrome on iOS / Android autofills without firing onChange → read what is actually in the inputs
            const fd = new FormData(e.currentTarget);
            const creds = { username: String(fd.get("username") ?? username).trim(), password: String(fd.get("password") ?? password) };
            if (!creds.username || !creds.password) return setError("Enter your username and password");
            setUsername(creds.username);
            setPassword(creds.password);
            login.mutate(creds);
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="username" className="text-base font-semibold text-[#0A1A3D]">Username</Label>
            <div className="relative">
              <UserIcon className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-slate-600" />
              <Input
                id="username"
                name="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                data-testid="login-username-input"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter your username"
                className="h-12 rounded-lg !border-[#D5DCE6] bg-white pl-12 text-base md:text-base shadow-none focus-visible:!border-[#1A6EF0] text-slate-900 placeholder:text-slate-400"
                required
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password" className="text-base font-semibold text-[#0A1A3D]">Password</Label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-slate-600" />
              <Input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                data-testid="login-password-input"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="h-12 rounded-lg !border-[#D5DCE6] bg-white pl-12 text-base md:text-base shadow-none focus-visible:!border-[#1A6EF0] pr-10 text-slate-900 placeholder:text-slate-400"
                required
              />
              <button
                type="button"
                data-testid="login-password-toggle"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((s) => !s)}
                className="absolute right-3 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-slate-400 transition-colors duration-150 hover:text-slate-700"
              >
                {showPassword ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="login-forgot-password-link"
                onClick={() => { setForgotHint(false); setForgotOpen(true); }}
                className="mt-1 text-sm font-medium text-[#1A6EF0] underline underline-offset-2 transition-colors duration-150 hover:text-blue-800"
              >
                Forgot password?
              </button>
            </div>
            {forgotHint && (
              <p data-testid="login-forgot-password-hint" className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                Please contact your administrator to reset your password.
              </p>
            )}
          </div>
          {error && (
            <p data-testid="login-error" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <Button
            type="submit"
            className="h-12 w-full rounded-lg bg-[#0B63F6] text-base font-semibold text-white transition-colors duration-150 hover:bg-[#0952CC]"
            disabled={login.isPending}
            data-testid="login-submit-button"
          >
            {login.isPending ? "Signing in…" : "Sign in"} <ArrowRight className="size-5" />
          </Button>
        </form>
        <ForgotPasswordDialog open={forgotOpen} onOpenChange={setForgotOpen} initialUser={username} />
      </div>
  );

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#EAF3FD] text-slate-900">
      {/* Desktop: the design artwork scaled like background-size: cover, with the real card laid exactly over the artwork's card */}
      {isDesktop ? (
      <div
        data-testid="login-hero"
        className="absolute left-1/2 top-1/2 aspect-[1635/962] w-[max(100vw,calc(100vh*1635/962))] -translate-x-1/2 -translate-y-1/2"
      >
        <img src="/login-design.jpg" alt="Srishvision Management Services — insurance for cars, motorcycles, trucks and homes" className="absolute inset-0 h-full w-full select-none" draggable={false} />
        <div data-testid="login-logo" className="absolute left-[4.9%] top-[8.1%] h-[12.5%] w-[32.4%]" aria-label="Srishvision Management Services" />
        <div className="absolute left-[57.98%] top-[15.38%] flex h-[69.13%] w-[37.86%] flex-col justify-center rounded-[1.6vw] bg-white px-[4.3%] shadow-[0_24px_60px_-28px_rgba(15,42,85,0.35)]">
          {cardBody}
        </div>
      </div>
      ) : (
      /* Mobile / tablet */
      <div className="relative flex min-h-screen flex-col items-center justify-center bg-gradient-to-br from-[#EAF3FD] via-white to-[#E6F7EE] px-5 py-10">
        <img src="/srishvision-logo.png" alt="Srishvision Management Services" data-testid="login-logo-mobile" className="mb-8 w-64" />
        <div className="w-full max-w-sm rounded-2xl bg-white p-7 shadow-[0_20px_60px_-20px_rgba(15,42,85,0.25)]">
          {cardBody}
        </div>
      </div>
      )}
    </div>
  );

}
