import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Eye, EyeOff, Lock, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiPost } from "@/lib/api";
import { beginSession } from "@/lib/session";
import { errorMessage } from "@/lib/fields";
import type { User } from "@/lib/types";

/** Srishvision blue-green "S" mark. */
function SrishvisionLogo({ dark = false, testId }: { dark?: boolean; testId: string }) {
  const gid = useId(); // unique gradient id — the hidden desktop copy would otherwise own the shared id
  return (
    <div data-testid={testId} className="flex items-center gap-2.5">
      <svg viewBox="0 0 40 40" className="size-10 drop-shadow-sm" aria-hidden>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#2563EB" />
            <stop offset="100%" stopColor="#10B981" />
          </linearGradient>
        </defs>
        <rect width="40" height="40" rx="10" fill={`url(#${gid})`} />
        <path
          d="M27 13.5c-1.6-1.6-4-2.5-6.8-2.5-4 0-6.7 2-6.7 5 0 3.2 2.8 4.2 6.4 5 3.2.7 4.6 1.3 4.6 2.8 0 1.6-1.7 2.6-4.3 2.6-2.6 0-4.8-1-6.4-2.7"
          fill="none"
          stroke="#fff"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
      </svg>
      <div className="leading-tight">
        <div className={`font-heading text-base font-bold tracking-tight ${dark ? "text-slate-900" : "text-[#0B2A55]"}`}>Srishvision</div>
        <div className="text-[11px] font-medium uppercase tracking-[0.14em] text-slate-500">Management Services</div>
      </div>
    </div>
  );
}

export default function Login() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [forgotHint, setForgotHint] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("reason") === "idle" ? "You were signed out after 15 minutes of no activity. Please sign in again." : null,
  );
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

  return (
    <div className="grid min-h-screen bg-white text-slate-900 lg:grid-cols-[1.15fr_1fr]">
      <section data-testid="login-hero" className="relative hidden overflow-hidden bg-[#DCEBFA] lg:block">
        <img
          src="/login-scene.jpg"
          alt="Insurance cover for cars, motorcycles, trucks and buildings"
          className="absolute inset-0 h-full w-full object-cover object-bottom"
        />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-white/70 to-transparent" />
        <div className="relative p-10">
          <SrishvisionLogo testId="login-logo" />
        </div>
      </section>

      <section className="relative flex items-center justify-center bg-gradient-to-br from-slate-50 to-white px-6 py-12">
        <div className="w-full max-w-sm animate-rise rounded-2xl border border-slate-200 bg-white p-8 shadow-[0_20px_60px_-20px_rgba(15,42,85,0.25)]">
          <div className="mb-8 lg:hidden">
            <SrishvisionLogo dark testId="login-logo-mobile" />
          </div>
          <div data-testid="login-accent-line" className="mb-5 h-1 w-14 rounded-full bg-gradient-to-r from-blue-600 to-emerald-500" />
          <h1 data-testid="login-heading" className="font-heading text-2xl font-bold tracking-tight text-slate-900">Welcome Back</h1>
          <p data-testid="login-subheading" className="mt-1 text-sm text-slate-500">Sign in to continue</p>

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
              <Label htmlFor="username" className="text-slate-700">Username</Label>
              <div className="relative">
                <UserIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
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
                  className="h-11 border-slate-300 bg-white pl-10 text-slate-900 placeholder:text-slate-400"
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password" className="text-slate-700">Password</Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  data-testid="login-password-input"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="h-11 border-slate-300 bg-white pl-10 pr-10 text-slate-900 placeholder:text-slate-400"
                  required
                />
                <button
                  type="button"
                  data-testid="login-password-toggle"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((s) => !s)}
                  className="absolute right-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-slate-400 transition-colors duration-150 hover:text-slate-700"
                >
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  data-testid="login-forgot-password-link"
                  onClick={() => setForgotHint(true)}
                  className="text-xs font-medium text-blue-600 transition-colors duration-150 hover:text-blue-800 hover:underline"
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
              className="h-11 w-full bg-blue-600 text-white transition-colors duration-150 hover:bg-blue-700"
              disabled={login.isPending}
              data-testid="login-submit-button"
            >
              {login.isPending ? "Signing in…" : "Sign in"} <ArrowRight className="size-4" />
            </Button>
          </form>
        </div>
      </section>
    </div>
  );
}
