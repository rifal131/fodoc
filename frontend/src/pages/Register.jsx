import { isAndroid } from "@/mobile/platform";
import { useEffect, useState } from "react";
import { useNavigate, Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import api, { formatApiError } from "@/lib/api";
import { toast } from "sonner";
import {
  UserCheck,
  Camera,
  ArrowRight,
  ShieldCheck,
  Users,
  CheckCircle2,
  Clock,
  Search,
  AlertTriangle,
  Building2,
  Loader2,
  Mail,
  KeyRound,
  ArrowLeft,
  UserRound,
  Tag,
} from "lucide-react";
import { StackedCard } from "@/components/StackedCard";
import { KATEGORI_NON_MAHASISWA } from "@/lib/roles";

const STUDENT_DOMAIN = "student.mercubuana.ac.id";

export default function Register() {
  const { register } = useAuth();
  const nav = useNavigate();
  const [searchParams] = useSearchParams();
  // /register?tipe=non-mahasiswa langsung membuka tab Non-Mahasiswa (untuk QR code di booth PHKM)
  const initialRole = searchParams.get("tipe") === "non-mahasiswa" ? "non_mahasiswa" : "mahasiswa";
  const [role, setRole] = useState(initialRole); // "mahasiswa" | "non_mahasiswa" | "panitia"
  const [kategori, setKategori] = useState("");
  const [name, setName] = useState("");
  const [nim, setNim] = useState("");
  const [committeeReason, setCommitteeReason] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Status cek data mahasiswa
  const [checkingStudent, setCheckingStudent] = useState(false);
  const [studentCheck, setStudentCheck] = useState(null);

  // OTP Email 2-step state (khusus mahasiswa)
  const [otpStep, setOtpStep] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [sendingOtp, setSendingOtp] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [otpDevMode, setOtpDevMode] = useState(false);
  const [otpNotice, setOtpNotice] = useState("");

  // Status menunggu ACC Admin untuk Panitia
  const [pendingInfo, setPendingInfo] = useState(null);

  const cleanNim = nim.replace(/\s+/g, "");
  const expectedEmail = cleanNim ? `${cleanNim}@${STUDENT_DOMAIN}` : "";

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [otpCooldown]);

  const handleRoleSwitch = (nextRole) => {
    setRole(nextRole);
    setError("");
    setStudentCheck(null);
    setOtpStep(false);
    setOtpCode("");
    setOtpNotice("");
    setOtpDevMode(false);
    setNim("");
    setCommitteeReason("");
    setEmail("");
    setKategori("");
  };

  const handleCheckStudentData = async () => {
    if (!cleanNim || !name.trim()) {
      toast.error("Isi Nama Lengkap dan NIM terlebih dahulu untuk cek data mahasiswa.");
      return;
    }
    setCheckingStudent(true);
    setError("");
    try {
      const { data } = await api.post("/pddikti/verify", {
        nim: cleanNim,
        name: name.trim(),
      });
      setStudentCheck(data);
      if (data.valid) {
        if (!email.trim() && data.expected_email) {
          setEmail(data.expected_email);
        }
        toast.success("Data mahasiswa Universitas Mercu Buana cocok!");
      } else {
        toast.error(data.message);
      }
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal memeriksa data mahasiswa");
    } finally {
      setCheckingStudent(false);
    }
  };

  const handleRequestOtp = async () => {
    setError("");
    if (name.trim().length < 2) {
      setError("Nama lengkap wajib diisi.");
      return;
    }
    if (!/^\d{6,15}$/.test(cleanNim)) {
      setError("Format NIM tidak valid. NIM harus berupa angka 6 sampai 15 digit.");
      return;
    }
    const lowerEmail = email.trim().toLowerCase();
    if (lowerEmail !== expectedEmail) {
      setError(
        `Email mahasiswa wajib berformat <NIM>@${STUDENT_DOMAIN}. Untuk NIM ${cleanNim}, gunakan ${expectedEmail}.`
      );
      return;
    }
    if (password.length < 6) {
      setError("Kata sandi minimal 6 karakter.");
      return;
    }

    setSendingOtp(true);
    try {
      const { data } = await api.post("/auth/send-otp", {
        name: name.trim(),
        nim: cleanNim,
        email: lowerEmail,
      });
      setOtpStep(true);
      setOtpCode("");
      setOtpCooldown(data.cooldown_seconds || 45);
      setOtpDevMode(Boolean(data.dev_mode));
      setOtpNotice(data.message || `Kode verifikasi 6 digit telah dikirim ke ${lowerEmail}.`);
      toast.success(data.dev_mode ? "Kode OTP dicetak di terminal backend (mode uji coba)." : `Kode OTP dikirim ke ${lowerEmail}!`);
    } catch (err) {
      const msg = formatApiError(err.response?.data?.detail) || err.message;
      setError(msg);
      toast.error(msg);
    } finally {
      setSendingOtp(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setError("");

    // Mahasiswa: langkah 1 -> kirim OTP ke email terlebih dahulu
    if (role === "mahasiswa" && !otpStep) {
      await handleRequestOtp();
      return;
    }

    if (role === "mahasiswa") {
      if (otpCode.trim().length !== 6) {
        setError("Masukkan 6 digit kode verifikasi OTP yang dikirim ke email Anda.");
        return;
      }
    } else if (role === "non_mahasiswa") {
      if (name.trim().length < 2) {
        setError("Nama lengkap wajib diisi.");
        return;
      }
      if (!kategori) {
        setError("Pilih kategori Anda (Dosen, Alumni, Siswa, Tamu, dan lainnya).");
        return;
      }
      if (password.length < 6) {
        setError("Kata sandi minimal 6 karakter.");
        return;
      }
    } else {
      if (nim.trim().length < 2) {
        setError("Wajib mengisi nama Unit / Organisasi / Kepanitiaan Anda agar Admin dapat memverifikasi.");
        return;
      }
    }

    setLoading(true);
    try {
      const res = await register({
        name: name.trim(),
        nim: role === "mahasiswa" ? cleanNim : role === "panitia" ? nim.trim() : null,
        committee_reason: role === "panitia" ? committeeReason.trim() : null,
        email: email.trim().toLowerCase(),
        password,
        role,
        otp_code: role === "mahasiswa" ? otpCode.trim() : null,
        kategori: role === "non_mahasiswa" ? kategori : null,
      });

      if (res?.pending_approval) {
        setPendingInfo({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          organization: nim.trim(),
          message: res.message,
        });
        toast.success("Permohonan akun Panitia berhasil dikirim! Menunggu ACC Admin.");
      } else {
        toast.success(
          role === "non_mahasiswa"
            ? "Akun berhasil dibuat! Lanjutkan verifikasi profil wajah."
            : "Verifikasi email & pendaftaran berhasil! Lanjutkan verifikasi wajah."
        );
        nav("/enroll");
      }
    } catch (err) {
      setError(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setLoading(false);
    }
  };

  if (pendingInfo) {
    return (
      <div className="min-h-[80vh] max-w-[1100px] mx-auto px-4 sm:px-8 py-10 sm:py-14 flex items-center justify-center">
        <div className="w-full max-w-[460px]">
          <StackedCard
            accent="steel"
            category="Permohonan Panitia Terkirim"
            meta="MENUNGGU ACC ADMIN"
            bodyClassName="p-6 sm:p-8 text-center"
          >
            <div className="size-14 rounded-2xl bg-slate-50 border border-slate-200 text-slate-700 grid place-items-center mx-auto mb-4">
              <Clock className="size-7" />
            </div>
            <h1 className="text-[22px] sm:text-[25px] font-medium tracking-[-0.02em] text-ink">
              Menunggu Persetujuan Admin
            </h1>
            <p className="text-[13.5px] text-ink-secondary mt-2 leading-relaxed">
              {pendingInfo.message}
            </p>

            <div className="mt-5 rounded-[12px] bg-paper border border-black/[0.08] p-4 text-left space-y-2 text-[12.5px]">
              <div className="flex justify-between gap-2">
                <span className="text-ink-faint">Nama</span>
                <span className="font-medium text-ink text-right">{pendingInfo.name}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-ink-faint">Email</span>
                <span className="font-mono text-ink text-right break-all">{pendingInfo.email}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-ink-faint">Kepanitiaan / Unit</span>
                <span className="font-medium text-ink text-right">{pendingInfo.organization}</span>
              </div>
            </div>

            <div className="mt-6 flex flex-col sm:flex-row gap-2.5">
              <Link
                to="/login"
                className="cta-btn-dark flex-1 py-2.5 text-[13.5px] inline-flex items-center justify-center"
              >
                Ke Halaman Masuk
              </Link>
              <Link
                to="/"
                className="cta-btn-light flex-1 py-2.5 text-[13.5px] inline-flex items-center justify-center"
              >
                Kembali ke Beranda
              </Link>
            </div>
          </StackedCard>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[80vh] max-w-[1100px] mx-auto px-4 sm:px-8 py-7 sm:py-12 flex items-center justify-center">
      <div className="w-full max-w-[460px]">
        <div className="mb-5 sm:mb-6 flex flex-col items-center text-center">
          <img
            src="/images/fodoc-logo-full.png"
            alt="FODOC Foto Dokumentasi"
            className="h-12 sm:h-14 w-auto object-contain mb-3"
          />
          <h1 className="text-[26px] sm:text-[30px] font-normal leading-[1.15] tracking-[-0.025em] text-ink">
            Daftar Akun Baru
          </h1>
          <p className="text-[13.5px] sm:text-[14px] text-ink-secondary mt-1.5">
            {role === "mahasiswa"
              ? "Khusus mahasiswa aktif Universitas Mercu Buana yang terdaftar pada data kampus."
              : role === "non_mahasiswa"
              ? "Untuk dosen, tendik, alumni, siswa, tamu, atau mahasiswa yang belum terdata. Tanpa NIM dan OTP."
              : "Ajukan akun Panitia Acara (memerlukan verifikasi & ACC dari Admin)."}
          </p>
        </div>

        {/* Cofounder Soft Pill Role Switcher */}
        <div aria-label="Jenis akun" className="fd-roles mb-5 grid grid-cols-3 gap-1 sm:gap-1.5 p-1 bg-black/[0.05] rounded-[12px] border border-black/[0.06]">
          <button
            type="button"
            aria-pressed={role === "mahasiswa"}
            onClick={() => handleRoleSwitch("mahasiswa")}
            className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2 px-1.5 sm:px-3 rounded-[9px] text-[12px] sm:text-[13px] leading-tight text-center transition-all cursor-pointer ${
              role === "mahasiswa"
                ? "bg-white text-ink font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)] border border-black/[0.06]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            <Users className="size-3.5 shrink-0 hidden sm:block" />
            Mahasiswa
          </button>
          <button
            type="button"
            data-testid="register-role-non-mahasiswa"
            aria-pressed={role === "non_mahasiswa"}
            onClick={() => handleRoleSwitch("non_mahasiswa")}
            className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2 px-1.5 sm:px-3 rounded-[9px] text-[12px] sm:text-[13px] leading-tight text-center transition-all cursor-pointer ${
              role === "non_mahasiswa"
                ? "bg-white text-ink font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)] border border-black/[0.06]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            <UserRound className="size-3.5 shrink-0 hidden sm:block" />
            Non-Mahasiswa
          </button>
          <button
            type="button"
            aria-pressed={role === "panitia"}
            onClick={() => handleRoleSwitch("panitia")}
            className={`flex items-center justify-center gap-1.5 sm:gap-2 py-2 px-1.5 sm:px-3 rounded-[9px] text-[12px] sm:text-[13px] leading-tight text-center transition-all cursor-pointer ${
              role === "panitia"
                ? "bg-white text-ink font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)] border border-black/[0.06]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            <Camera className="size-3.5 shrink-0 hidden sm:block" />
            Panitia Acara
          </button>
        </div>

        <StackedCard
          accent={role === "mahasiswa" ? "sky" : role === "non_mahasiswa" ? "navy" : "steel"}
          category={
            role === "mahasiswa"
              ? otpStep
                ? "Verifikasi Kode OTP Email"
                : "Pendaftaran Mahasiswa UMB"
              : role === "non_mahasiswa"
              ? "Pendaftaran Non-Mahasiswa"
              : "Pengajuan Akun Panitia"
          }
          meta={
            role === "mahasiswa"
              ? otpStep
                ? "LANGKAH 2/2 · OTP"
                : "LANGKAH 1/2 · DATA"
              : role === "non_mahasiswa"
              ? "TANPA OTP"
              : "PERLU ACC ADMIN"
          }
          bodyClassName="p-5 sm:p-7"
        >
          {/* STEP 2 MAHASISWA: INPUT KODE OTP 6 DIGIT */}
          {role === "mahasiswa" && otpStep ? (
            <form onSubmit={submit} className="space-y-4">
              <div
                className={`rounded-[12px] border p-3.5 text-[12.5px] flex items-start gap-2.5 leading-relaxed ${
                  otpDevMode
                    ? "bg-slate-50 border-slate-200 text-slate-900"
                    : "bg-sky-50 border-sky-200 text-sky-900"
                }`}
              >
                <Mail className="size-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold mb-0.5">
                    {otpDevMode ? "Mode Uji Coba Email (SMTP Belum Diisi)" : "Kode Verifikasi Terkirim"}
                  </div>
                  <p>{otpNotice}</p>
                </div>
              </div>

              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-2">
                  Masukkan 6 Digit Kode OTP
                </label>
                <div className="relative">
                  <KeyRound className="size-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    data-testid="register-otp-input"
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
                  Dikirim ke <span className="font-mono text-ink">{email}</span> (berlaku 5 menit)
                </p>
              </div>

              {error && (
                <div
                  data-testid="register-error"
                  className="rounded-[10px] border border-blue-200 bg-blue-50/80 text-[12.5px] text-blue-700 p-3 leading-relaxed"
                >
                  {error}
                </div>
              )}

              <button
                data-testid="register-verify-otp-button"
                type="submit"
                disabled={loading || otpCode.length !== 6}
                className="cta-btn-dark w-full text-[14px] py-2.5 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>Memverifikasi Kode OTP...</span>
                  </>
                ) : (
                  <>
                    <span>Verifikasi OTP &amp; Selesaikan Daftar</span>
                    <ArrowRight className="size-4" />
                  </>
                )}
              </button>

              <div className="flex items-center justify-between gap-2 pt-2 text-[12.5px]">
                <button
                  type="button"
                  onClick={() => {
                    setOtpStep(false);
                    setError("");
                  }}
                  className="inline-flex items-center gap-1 text-ink-secondary hover:text-ink cursor-pointer"
                >
                  <ArrowLeft className="size-3.5" />
                  Ubah data
                </button>

                <button
                  type="button"
                  disabled={otpCooldown > 0 || sendingOtp}
                  onClick={handleRequestOtp}
                  className="font-medium text-ink hover:underline disabled:text-ink-faint disabled:no-underline cursor-pointer disabled:cursor-not-allowed"
                >
                  {sendingOtp
                    ? "Mengirim..."
                    : otpCooldown > 0
                    ? `Kirim ulang (${otpCooldown}d)`
                    : "Kirim Ulang OTP"}
                </button>
              </div>
            </form>
          ) : (
            <>
              {role === "mahasiswa" ? (
                <div className="mb-4 rounded-[11px] bg-paper border border-black/[0.08] p-3 text-[12px] text-[#52524E] flex items-start gap-2.5 leading-relaxed">
                  <Building2 className="size-4 text-ink shrink-0 mt-0.5" />
                  <div>
                    Wajib terdaftar sebagai mahasiswa aktif <strong className="text-ink">UNIVERSITAS MERCU BUANA</strong>, menggunakan email{" "}
                    <span className="font-mono text-ink font-medium">&lt;NIM&gt;@{STUDENT_DOMAIN}</span>, dan memverifikasi kode OTP 6 digit di email.
                  </div>
                </div>
              ) : role === "non_mahasiswa" ? (
                <div className="mb-4 rounded-[11px] bg-paper border border-black/[0.08] p-3 text-[12px] text-[#52524E] flex items-start gap-2.5 leading-relaxed">
                  <UserRound className="size-4 text-ink shrink-0 mt-0.5" />
                  <div>
                    Cukup isi nama, kategori, email (Gmail atau email lain), dan kata sandi. Setelah daftar, Anda{" "}
                    <strong className="text-ink">langsung diarahkan ke verifikasi profil wajah</strong> agar foto acara yang memuat wajah Anda bisa ditemukan.
                  </div>
                </div>
              ) : (
                <div className="mb-4 rounded-[11px] bg-slate-50 border border-slate-200 p-3 text-[12px] text-slate-900 flex items-start gap-2.5 leading-relaxed">
                  <AlertTriangle className="size-4 text-slate-700 shrink-0 mt-0.5" />
                  <div>
                    Untuk menjaga keamanan dokumentasi kampus, pendaftaran Panitia akan dikirim ke <strong>Admin untuk ditinjau &amp; di-ACC</strong> terlebih dahulu sebelum bisa login dan mengunggah foto.
                  </div>
                </div>
              )}

              <form onSubmit={submit} className="space-y-4">
                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    {role === "mahasiswa"
                      ? "Nama Lengkap Mahasiswa"
                      : role === "non_mahasiswa"
                      ? "Nama Lengkap"
                      : "Nama Lengkap Penanggung Jawab"}
                  </label>
                  <input
                    data-testid="register-name-input"
                    type="text"
                    required
                    placeholder={
                      role === "mahasiswa"
                        ? "misal: Nur Rifal"
                        : role === "non_mahasiswa"
                        ? "misal: Dr. Andi Pratama"
                        : "misal: Agil Pratama"
                    }
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setStudentCheck(null);
                    }}
                    className="w-full px-3.5 py-2.5 text-[14px] placeholder:text-ink-faint"
                  />
                </div>

                {role === "mahasiswa" ? (
                  <div className="space-y-2">
                    <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block">
                      NIM (Nomor Induk Mahasiswa)
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        data-testid="register-nim-input"
                        type="text"
                        inputMode="numeric"
                        required
                        placeholder="misal: 41523010007"
                        value={nim}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^\d]/g, "");
                          setNim(val);
                          setStudentCheck(null);
                          if (val) {
                            setEmail(`${val}@${STUDENT_DOMAIN}`);
                          } else {
                            setEmail("");
                          }
                        }}
                        className="flex-1 px-3.5 py-2.5 text-[14px] font-mono placeholder:text-ink-faint"
                      />
                      <button
                        type="button"
                        onClick={handleCheckStudentData}
                        disabled={checkingStudent || !cleanNim || !name.trim()}
                        data-testid="check-pddikti-button"
                        className="cta-btn-light px-3.5 py-2.5 text-[12.5px] inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-45 cursor-pointer"
                      >
                        {checkingStudent ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Search className="size-3.5" />
                        )}
                        <span>Cek Data Mahasiswa</span>
                      </button>
                    </div>

                    {studentCheck && (
                      <div
                        className={`rounded-[10px] border p-2.5 text-[12px] flex items-start gap-2 leading-snug ${
                          studentCheck.valid
                            ? "bg-sky-50 border-sky-200 text-sky-800"
                            : "bg-blue-50 border-blue-200 text-blue-700"
                        }`}
                      >
                        {studentCheck.valid ? (
                          <CheckCircle2 className="size-4 text-sky-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="size-4 text-blue-600 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <div className="font-medium">{studentCheck.message}</div>
                          {studentCheck.valid && studentCheck.prodi && (
                            <div className="font-mono text-[11px] mt-0.5 text-sky-700">
                              {studentCheck.kampus} · {studentCheck.prodi} ({studentCheck.status})
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : role === "non_mahasiswa" ? (
                  <div>
                    <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                      Kategori *
                    </label>
                    <div className="relative">
                      <Tag className="size-4 text-ink-faint absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <select
                        data-testid="register-kategori-select"
                        required
                        value={kategori}
                        onChange={(e) => setKategori(e.target.value)}
                        className="w-full pl-10 pr-3.5 py-2.5 text-[14px] bg-white"
                      >
                        <option value="" disabled>
                          Pilih kategori Anda
                        </option>
                        {KATEGORI_NON_MAHASISWA.map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                        Asal Kepanitiaan / Unit / Organisasi *
                      </label>
                      <input
                        data-testid="register-nim-input"
                        type="text"
                        required
                        placeholder="misal: Panitia Wisuda 2026 / BEM Fasilkom / Humas UMB"
                        value={nim}
                        onChange={(e) => setNim(e.target.value)}
                        className="w-full px-3.5 py-2.5 text-[14px] placeholder:text-ink-faint"
                      />
                    </div>

                    <div>
                      <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                        Keterangan / Acara yang Didokumentasikan
                      </label>
                      <textarea
                        rows={2}
                        placeholder="misal: Dokumentasi Seminar Nasional & Wisuda Fakultas Ilmu Komputer UMB"
                        value={committeeReason}
                        onChange={(e) => setCommitteeReason(e.target.value)}
                        className="w-full px-3.5 py-2 text-[13.5px] placeholder:text-ink-faint"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    {role === "mahasiswa"
                      ? `Email Mahasiswa (@${STUDENT_DOMAIN})`
                      : role === "non_mahasiswa"
                      ? "Alamat Email (Gmail atau lainnya)"
                      : "Alamat Email Panitia"}
                  </label>
                  <input
                    data-testid="register-email-input"
                    type="email"
                    required
                    placeholder={
                      role === "mahasiswa"
                        ? expectedEmail || (isAndroid ? "Otomatis dari NIM" : `41523010007@${STUDENT_DOMAIN}`)
                        : role === "non_mahasiswa"
                        ? "nama@gmail.com"
                        : "panitia@mercubuana.ac.id"
                    }
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-[14px] font-mono placeholder:text-ink-faint"
                  />
                  {role === "mahasiswa" && (
                    <p className="mt-1 text-[11px] text-ink-faint">
                      Otomatis mengikuti format{" "}
                      <span className="font-mono text-ink">
                        {expectedEmail || `<NIM>@${STUDENT_DOMAIN}`}
                      </span>
                    </p>
                  )}
                </div>

                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    Kata Sandi (Minimal 6 Karakter)
                  </label>
                  <input
                    data-testid="register-password-input"
                    type="password"
                    required
                    minLength={6}
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-[14px] placeholder:text-ink-faint"
                  />
                </div>

                {error && (
                  <div
                    data-testid="register-error"
                    className="rounded-[10px] border border-blue-200 bg-blue-50/80 text-[12.5px] text-blue-700 p-3 leading-relaxed"
                  >
                    {error}
                  </div>
                )}

                <button
                  data-testid="register-submit-button"
                  type="submit"
                  disabled={loading || sendingOtp}
                  className="cta-btn-dark w-full mt-2 text-[14px] py-2.5 flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  {sendingOtp || loading ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      <span>
                        {role === "mahasiswa"
                          ? "Mengirim Kode OTP..."
                          : role === "non_mahasiswa"
                          ? "Membuat Akun..."
                          : "Mengirim Permohonan..."}
                      </span>
                    </>
                  ) : (
                    <>
                      {role === "mahasiswa" ? (
                        <Mail className="size-4" />
                      ) : null}
                      <span>
                        {role === "panitia"
                          ? "Ajukan Akun Panitia (Minta ACC Admin)"
                          : role === "non_mahasiswa"
                          ? "Daftar & Lanjut Verifikasi Wajah"
                          : "Kirim Kode OTP ke Email"}
                      </span>
                      <ArrowRight className="size-4" />
                    </>
                  )}
                </button>
              </form>
            </>
          )}

          <div className="mt-6 pt-5 border-t border-black/[0.06] text-center text-[13px] text-ink-secondary">
            Sudah memiliki akun?{" "}
            <Link to="/login" className="text-ink font-medium underline underline-offset-4 hover:text-ink-secondary">
              Masuk
            </Link>
          </div>
        </StackedCard>

        <div className="mt-6 text-center">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-faint">
            {role === "mahasiswa" ? (
              <>
                <ShieldCheck className="size-3.5 text-sky-700 shrink-0" />
                Verifikasi Email OTP 6 Digit · Universitas Mercu Buana
              </>
            ) : role === "non_mahasiswa" ? (
              <>
                <Camera className="size-3.5 text-ink shrink-0" />
                Tanpa OTP · Langsung verifikasi profil wajah 3 pose
              </>
            ) : (
              <>
                <UserCheck className="size-3.5 text-ink shrink-0" />
                Akses unggah foto panitia aktif setelah disetujui (ACC) Admin
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
