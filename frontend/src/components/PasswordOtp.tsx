import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiPost, apiPut } from "@/lib/api";
import { errorMessage } from "@/lib/fields";
import type { ForgotIn, ForgotOut, MobileIn, MobileOtpOut, ResetIn, User } from "@/lib/types";

/** Login page: forgot password → SMS OTP to the mobile on the account → new password. No mobile → ask Admin (Admin resets without OTP). */
export function ForgotPasswordDialog({ open, onOpenChange, initialUser }: { open: boolean; onOpenChange: (o: boolean) => void; initialUser: string }) {
  const [username, setUsername] = useState(initialUser);
  const [sent, setSent] = useState<ForgotOut | null>(null);
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const send = useMutation({ mutationFn: (b: ForgotIn) => apiPost<ForgotOut>("/auth/forgot/send", b), onSuccess: (r) => { setErr(""); setSent(r); }, onError: (e) => setErr(errorMessage(e)) });
  const reset = useMutation({
    mutationFn: (b: ResetIn) => apiPost<{ message: string }>("/auth/forgot/reset", b),
    onSuccess: (r) => { toast.success(r.message); onOpenChange(false); setSent(null); setCode(""); setPw(""); setErr(""); },
    onError: (e) => setErr(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="forgot-dialog">
        <DialogHeader>
          <DialogTitle>Forgot password</DialogTitle>
          <DialogDescription>An OTP is sent by SMS to the mobile number on your account. No mobile number? Ask Admin to reset your password.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><Label htmlFor="fp-user">Username</Label><Input id="fp-user" data-testid="forgot-username" value={username} disabled={!!sent?.sent} onChange={(e) => setUsername(e.target.value)} /></div>
          {err && <p className="text-sm text-red-600" data-testid="forgot-error">{err}</p>}
          {sent && !sent.sent && <p className="text-sm text-amber-700" data-testid="forgot-message">{sent.message}</p>}
          {sent?.sent && <>
            <p className="text-sm text-green-700" data-testid="forgot-sent">{sent.message}</p>
            <div className="space-y-1"><Label htmlFor="fp-code">OTP</Label><Input id="fp-code" data-testid="forgot-code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor="fp-pw">New password (8+ characters, letters and numbers)</Label><Input id="fp-pw" type="password" data-testid="forgot-new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          </>}
        </div>
        <DialogFooter>
          {!sent?.sent ? <Button data-testid="forgot-send" disabled={username.trim().length < 2 || send.isPending} onClick={() => send.mutate({ username: username.trim() })}>{send.isPending ? "Sending…" : "Send OTP"}</Button>
            : <Button data-testid="forgot-reset" disabled={code.length < 4 || pw.length < 8 || reset.isPending} onClick={() => reset.mutate({ username: username.trim(), code, new_password: pw })}>{reset.isPending ? "Saving…" : "Change password"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Signed-in users without a mobile number must add one (used for the forgot-password OTP). */
export function MobileRequiredDialog({ me }: { me: User }) {
  const qc = useQueryClient();
  const [m, setM] = useState("");
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState<MobileOtpOut | null>(null);  // OTP sent to the new number (proves the user holds it)
  const save = useMutation({
    mutationFn: (b: MobileIn) => apiPut<User>("/auth/me/mobile", b),
    onSuccess: (u) => { qc.setQueryData(["me"], u); qc.invalidateQueries({ queryKey: ["me"] }); toast.success("Mobile number saved"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const send = useMutation({
    mutationFn: (b: MobileIn) => apiPost<MobileOtpOut>("/auth/me/mobile/send-otp", b),
    onSuccess: (r) => { if (r.otp_required) { setOtp(r); toast.success(r.message); } else save.mutate({ mobile: m }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={!me.mobile && !me.must_change_password}>
      <DialogContent className="sm:max-w-sm" showCloseButton={false} data-testid="mobile-required-dialog">
        <DialogHeader>
          <DialogTitle>Add your mobile number</DialogTitle>
          <DialogDescription>Your account has no mobile number. It is needed to reset your password by OTP.</DialogDescription>
        </DialogHeader>
        <Input data-testid="mobile-required-input" inputMode="tel" placeholder="10-digit mobile" value={m} disabled={!!otp} onChange={(e) => setM(e.target.value)} />
        {otp && <>
          <p className="text-sm text-green-700" data-testid="mobile-otp-sent">{otp.message}</p>
          <Input data-testid="mobile-required-code" inputMode="numeric" placeholder="Enter OTP" value={code} onChange={(e) => setCode(e.target.value)} />
          <button type="button" className="text-left text-xs text-[#1D4ED8] underline" data-testid="mobile-change-number" onClick={() => { setOtp(null); setCode(""); }}>Change number</button>
        </>}
        <DialogFooter>{otp
          ? <Button data-testid="mobile-required-verify" disabled={code.trim().length < 4 || save.isPending} onClick={() => save.mutate({ mobile: m, code: code.trim() })}>{save.isPending ? "Verifying…" : "Verify & save"}</Button>
          : <Button data-testid="mobile-required-save" disabled={m.replace(/\D/g, "").length < 10 || send.isPending || save.isPending} onClick={() => send.mutate({ mobile: m })}>{send.isPending ? "Sending OTP…" : "Continue"}</Button>}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
