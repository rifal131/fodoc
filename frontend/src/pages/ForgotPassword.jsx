import { isAndroid } from "@/mobile/platform";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import api, { formatApiError } from "@/lib/api";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, Eye, EyeOff, KeyRound, Loader2, Lock, Mail } from "lucide-react";
import { StackedCard } from "@/components/StackedCard";

// Lupa Kata Sandi: 1) minta kode 6 digit ke email, 2) masukkan kode + kata sandi baru.
export default function ForgotPassword() {
  const nav = useNavigate();
  const location = useLocation();
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState(location.state?.email || "");
  const [otpCode, setOtpCode] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [notice, setNotice] = useState("");
  const [devMode, setDevMode] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setCooldown((prev) => (prev <= 1 ? 0 : prev - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const requestCode = async (e) => {
    if (e) e.preventDefault();
    setError("");
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError("Masukkan alamat email akun Anda.");
      return;
    }
    setSending(true);
    try {
      const { data } = await api.post("/auth/forgot-password", { email: cleanEmail });
      setEmail(cleanEmail);
      setStep(2);
      setOtpCode("");
      setCooldown(data.cooldown_seconds || 45);
      setDevMode(Boolean(data.dev_mode));
      setNotice(data.message || `Kode reset dikirim ke ${cleanEmail}.`);
      toast.success("Permintaan kode reset diproses. Cek email Anda.");
    } catch (err) {
      const msg = formatApiError(err.response?.data?.detail) || err.message;
      setError(msg);
      toast.error(msg);
    } finally {
      setSending(false);
    }
  };

  const savePassword = async (e) => {
    e.preventDefault();
    setError("");
    if (otpCode.length !== 6) {
      setError("Masukkan 6 digit kode reset dari email.");
      return;
    }
    if (password.length < 6) {
      setError("Kata sandi baru minimal 6 karakter.");
      return;
    }
    if (password !== password2) {
      setError("Konfirmasi kata sandi tidak sama.");
      return;
    }
    setSaving(true);
    try {
      const { data } = await api.post("/auth/reset-password", {
        email,
        otp_code: otpCode,
        new_password: password,
      });
      toast.success(data.message || "Kata sandi berhasil diubah.");
      nav("/login", { replace: true, state: { email } });
    } catch (err) {
      setError(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-[76vh] max-w-[1100px] mx-auto px-4 sm:px-8 py-8 sm:py-14 flex items-center justify-center">
      <div className="w-full max-w-[430px]">
        <div className="mb-6 sm:mb-8 flex flex-col items-center text-center">
          <img
            src="/images/fodoc-logo-full.png"
            alt="FODOC Foto Dokumentasi"
            className="h-12 sm:h-14 w-auto object-contain mb-3"
          />
          <h1 className="text-[26px] sm:text-[30px] font-normal leading-[1.15] tracking-[-0.025em] text-ink">
            Lupa Kata Sandi
          </h1>
          <p className="text-[13.5px] sm:text-[14px] text-ink-secondary mt-1.5">
            {step === 1
              ? "Kami kirim kode 6 digit ke email akun Anda untuk membuat kata sandi baru."
              : "Masukkan kode dari email dan buat kata sandi baru."}
          </p>
        </div>

        <StackedCard
          accent="sky"
          category={step === 1 ? "Minta Kode Reset" : "Buat Kata Sandi Baru"}
          meta={step === 1 ? "LANGKAH 1/2 · EMAIL" : "LANGKAH 2/2 · KODE"}
          bodyClassName="p-5 sm:p-7"
        >
          {step === 1 ? (
            <form onSubmit={requestCode} className="space-y-4">
              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                  Alamat Email Akun
                </label>
                <div className="relative">
                  <Mail className="size-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    data-testid="forgot-email-input"
                    type="email"
                    required
                    autoFocus
                    placeholder={isAndroid ? "nama@email.com" : "41523010007@student.mercubuana.ac.id"}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2.5 text-[14px] font-mono placeholder:text-ink-faint"
                  />
                </div>
                <p className="mt-1 text-[11px] text-ink-faint">
                  Mahasiswa gunakan email{" "}
                  <span className="font-mono text-[#52524E]">&lt;NIM&gt;@student.mercubuana.ac.id</span>. Non-Mahasiswa
                  dan Panitia gunakan email yang dipakai saat daftar.
                </p>
              </div>

              {error && (
                <div
                  data-testid="forgot-error"
                  className="rounded-[10px] border border-blue-200 bg-blue-50/80 text-[12.5px] text-blue-700 p-3 leading-relaxed"
                >
                  {error}
                </div>
              )}

              <button
                data-testid="forgot-send-button"
                type="submit"
                disabled={sending}
                className="cta-btn-dark w-full mt-2 text-[14px] py-2.5 flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {sending ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />}
                <span>{sending ? "Mengirim Kode..." : "Kirim Kode Reset"}</span>
              </button>
            </form>
          ) : (
            <form onSubmit={savePassword} className="space-y-4">
              <div
                className={`rounded-[12px] border p-3.5 text-[12.5px] flex items-start gap-2.5 leading-relaxed ${
                  devMode
                    ? "bg-slate-50 border-slate-200 text-slate-900"
                    : "bg-sky-50 border-sky-200 text-sky-900"
                }`}
              >
                <Mail className="size-4 shrink-0 mt-0.5" />
                <p>{notice}</p>
              </div>

              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-2">
                  Kode Reset 6 Digit
                </label>
                <div className="relative">
                  <KeyRound className="size-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    data-testid="forgot-otp-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    autoFocus
                    placeholder="000000"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                    className="w-full pl-10 pr-4 py-3 text-center font-mono text-[22px] font-semibold tracking-[0.35em] placeholder:tracking-[0.25em] placeholder:text-[#C5C4C0]"
                  />
                </div>
                <p className="mt-1.5 text-[11.5px] text-ink-faint text-center">
                  Dikirim ke <span className="font-mono text-ink break-all">{email}</span> (berlaku 10 menit)
                </p>
              </div>

              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                  Kata Sandi Baru (Minimal 6 Karakter)
                </label>
                <div className="relative">
                  <Lock className="size-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    data-testid="forgot-new-password-input"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-10 pr-11 py-2.5 text-[14px] placeholder:text-ink-faint"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 size-8 grid place-items-center rounded-[8px] text-ink-secondary hover:text-ink cursor-pointer"
                    title={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
                  >
                    {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                  Ulangi Kata Sandi Baru
                </label>
                <div className="relative">
                  <Lock className="size-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    data-testid="forgot-confirm-password-input"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    placeholder="••••••••"
                    value={password2}
                    onChange={(e) => setPassword2(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2.5 text-[14px] placeholder:text-ink-faint"
                  />
                </div>
                {password2 && password !== password2 && (
                  <p className="mt-1 text-[11.5px] text-blue-600">Konfirmasi kata sandi belum sama.</p>
                )}
              </div>

              {error && (
                <div
                  data-testid="forgot-error"
                  className="rounded-[10px] border border-blue-200 bg-blue-50/80 text-[12.5px] text-blue-700 p-3 leading-relaxed"
                >
                  {error}
                </div>
              )}

              <button
                data-testid="forgot-save-button"
                type="submit"
                disabled={saving || otpCode.length !== 6}
                className="cta-btn-dark w-full text-[14px] py-2.5 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {saving ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>Menyimpan...</span>
                  </>
                ) : (
                  <>
                    <span>Simpan Kata Sandi Baru</span>
                    <ArrowRight className="size-4" />
                  </>
                )}
              </button>

              <div className="flex items-center justify-between gap-2 pt-2 text-[12.5px]">
                <button
                  type="button"
                  onClick={() => {
                    setStep(1);
                    setError("");
                  }}
                  className="inline-flex items-center gap-1 text-ink-secondary hover:text-ink cursor-pointer"
                >
                  <ArrowLeft className="size-3.5" />
                  Ganti email
                </button>
                <button
                  type="button"
                  disabled={cooldown > 0 || sending}
                  onClick={() => requestCode()}
                  className="font-medium text-ink hover:underline disabled:text-ink-faint disabled:no-underline cursor-pointer disabled:cursor-not-allowed"
                >
                  {sending ? "Mengirim..." : cooldown > 0 ? `Kirim ulang (${cooldown}d)` : "Kirim Ulang Kode"}
                </button>
              </div>
            </form>
          )}

          <div className="mt-6 pt-5 border-t border-black/[0.06] text-center text-[13px] text-ink-secondary">
            Sudah ingat kata sandi?{" "}
            <Link to="/login" className="text-ink font-medium underline underline-offset-4 hover:text-ink-secondary">
              Masuk
            </Link>
          </div>
        </StackedCard>
      </div>
    </div>
  );
}
