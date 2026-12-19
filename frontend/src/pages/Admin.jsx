import { isAndroid, saveDocument } from "@/mobile/platform";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { toast } from "sonner";
import {
  CheckCircle2,
  Trash2,
  RefreshCw,
  AlertTriangle,
  Check,
  X,
  UserCheck,
  Upload,
  Download,
  Search,
  Plus,
  Building2,
  Lock,
  Link2,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  ExternalLink,
  Pencil,
} from "lucide-react";
import { StackedCard } from "@/components/StackedCard";
import { isPenggunaFoto } from "@/lib/roles";

const PAGE_SIZE = 10;
const PRESENCE_POLL_MS = 30000;

function formatLastSeen(p) {
  const sec = p?.last_seen_seconds_ago;
  if (sec == null) return "Belum tercatat";
  if (sec < 60) return "Aktif baru saja";
  const min = Math.floor(sec / 60);
  if (min < 60) return `Aktif ${min} menit lalu`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `Aktif ${hr} jam lalu`;
  const day = Math.floor(hr / 24);
  if (day <= 30) return `Aktif ${day} hari lalu`;
  const d = p.last_seen_at ? new Date(p.last_seen_at) : null;
  return d && !Number.isNaN(d.getTime())
    ? `Aktif ${d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}`
    : "Aktif lebih dari 30 hari lalu";
}

// Titik status: biru = sedang membuka FODOC, abu-abu = tidak sedang membuka
function PresenceDot({ online }) {
  return (
    <span className="relative inline-flex size-2.5 shrink-0" aria-hidden="true">
      {online && (
        <span className="absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-60 motion-safe:animate-ping" />
      )}
      <span
        className={`relative inline-flex size-2.5 rounded-full ring-2 ring-white ${
          online ? "bg-sky-500" : "bg-slate-400"
        }`}
      />
    </span>
  );
}

function getPageNumbers(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("...");
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 1) pages.push("...");
  pages.push(total);
  return pages;
}

function PaginationBar({ page, totalItems, pageSize = PAGE_SIZE, onChange }) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems === 0 || totalPages <= 1) return null;
  const startItem = (page - 1) * pageSize + 1;
  const endItem = Math.min(totalItems, page * pageSize);
  const items = getPageNumbers(page, totalPages);

  return (
    <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-3 px-1">
      <div className="font-mono text-[11.5px] text-ink-faint">
        Menampilkan {startItem}–{endItem} dari {totalItems} data (Hal. {page}/{totalPages})
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => onChange(Math.max(1, page - 1))}
          disabled={page <= 1}
          aria-label="Halaman sebelumnya"
          className="h-8 px-2.5 rounded-[8px] border border-black/[0.1] bg-white text-ink hover:bg-paper disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center cursor-pointer"
        >
          <ChevronLeft className="size-3.5" />
        </button>

        {items.map((it, idx) =>
          it === "..." ? (
            <span key={`dots-${idx}`} className="px-1.5 font-mono text-[12px] text-ink-faint">
              …
            </span>
          ) : (
            <button
              key={it}
              type="button"
              onClick={() => onChange(it)}
              className={`min-w-[32px] h-8 px-2 rounded-[8px] font-mono text-[12px] border transition-colors cursor-pointer ${
                it === page
                  ? "bg-ink text-white border-ink font-medium"
                  : "bg-white text-ink border-black/[0.1] hover:bg-paper"
              }`}
            >
              {it}
            </button>
          )
        )}

        <button
          type="button"
          onClick={() => onChange(Math.min(totalPages, page + 1))}
          disabled={page >= totalPages}
          aria-label="Halaman berikutnya"
          className="h-8 px-2.5 rounded-[8px] border border-black/[0.1] bg-white text-ink hover:bg-paper disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center cursor-pointer"
        >
          <ChevronRight className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export default function Admin() {
  const { user: currentUser } = useAuth();
  const [stats, setStats] = useState(null);
  const [users, setUsers] = useState([]);
  const [usersPage, setUsersPage] = useState(1);
  const [usersQuery, setUsersQuery] = useState("");
  const [presence, setPresence] = useState({});
  const [deletingUserId, setDeletingUserId] = useState(null);
  const [pendingPanitia, setPendingPanitia] = useState([]);
  const [eventsList, setEventsList] = useState([]);
  const [eventsPage, setEventsPage] = useState(1);
  const [eventsQuery, setEventsQuery] = useState("");
  const [deletingEventId, setDeletingEventId] = useState(null);
  const [editingEventItem, setEditingEventItem] = useState(null);
  const [editEventForm, setEditEventForm] = useState({ name: "", location: "", date: "", description: "" });
  const [savingEventEdit, setSavingEventEdit] = useState(false);
  const [pddiktiList, setPddiktiList] = useState([]);
  const [pddiktiPage, setPddiktiPage] = useState(1);
  const [pddiktiQuery, setPddiktiQuery] = useState("");
  const [feedbackSummary, setFeedbackSummary] = useState(null);
  const [reprocessing, setReprocessing] = useState(false);
  const [recogStatus, setRecogStatus] = useState(null);
  const [syncingRecog, setSyncingRecog] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [busyPanitiaId, setBusyPanitiaId] = useState(null);
  const [savingPddikti, setSavingPddikti] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);

  const [pddiktiForm, setPddiktiForm] = useState({
    nim: "",
    nama: "",
    kampus: "UNIVERSITAS MERCU BUANA",
    prodi: "Teknik Informatika",
    status: "Aktif",
  });

  // Ambang keputusan dikunci di backend (hasil eksperimen tim, sama dengan layanan pengenalan Vikry).
  // Hanya min_resolusi_foto_px yang dapat diubah Admin.
  const [settings, setSettings] = useState({
    ambang_cocok: 0.55,
    ambang_perlu_cek: 0.40,
    min_wajah_px: 28,
    min_wajah_acuan_px: 112,
    min_kecerahan: 60,
    ambang_ketajaman: 30.0,
    confidence_deteksi: 0.4639,
    min_resolusi_foto_px: 2000,
  });

  const loadPddikti = async (q = pddiktiQuery) => {
    try {
      const { data } = await api.get("/admin/pddikti", { params: q ? { q } : {} });
      setPddiktiList(data);
    } catch {}
  };

  const loadData = async () => {
    try {
      const [s, cfg, u, fb, pp, pd, evs] = await Promise.all([
        api.get("/admin/stats"),
        api.get("/admin/settings"),
        api.get("/admin/users"),
        api.get("/admin/feedback-summary"),
        api.get("/admin/panitia/pending").catch(() => ({ data: [] })),
        api.get("/admin/pddikti", { params: pddiktiQuery ? { q: pddiktiQuery } : {} }).catch(() => ({ data: [] })),
        api.get("/events").catch(() => ({ data: [] })),
      ]);
      setStats(s.data);
      if (cfg.data?.settings) setSettings(cfg.data.settings);
      setUsers(u.data);
      setFeedbackSummary(fb.data);
      setPendingPanitia(pp.data || []);
      setPddiktiList(pd.data || []);
      setEventsList(evs.data || []);
    } catch {
      toast.error("Gagal memuat data admin dashboard");
    }
    loadRecogStatus();
  };

  const loadRecogStatus = async () => {
    try {
      const { data } = await api.get("/admin/recog-status", { timeout: 70000 });
      setRecogStatus(data);
    } catch {
      setRecogStatus({ mode: "api", ok: false, error: "Status layanan pengenalan tidak dapat dibaca." });
    }
  };

  const handleSyncRecog = async () => {
    setSyncingRecog(true);
    try {
      const { data } = await api.post("/admin/recog-sync", null, { timeout: 300000 });
      toast.success(
        `Sinkronisasi selesai: ${data.terkirim} akun terkirim, ${data.dilewati} dilewati, ${data.gagal} gagal.`
      );
      loadRecogStatus();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setSyncingRecog(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Perbarui status online tiap 30 detik tanpa memuat ulang tabel (pencarian & halaman tetap)
  const loadPresence = useCallback(async () => {
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      const { data } = await api.get("/admin/users/presence");
      if (data && data.users) setPresence(data.users);
    } catch {}
  }, []);

  useEffect(() => {
    const timer = setInterval(loadPresence, PRESENCE_POLL_MS);
    const onBack = () => {
      if (!document.hidden) loadPresence();
    };
    document.addEventListener("visibilitychange", onBack);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, [loadPresence]);

  const presenceOf = (u) => presence[u.id] || u;
  const onlineCount = users.filter((u) => presenceOf(u).is_online).length;

  const handleSettingChange = (field, value) => {
    setSettings((prev) => ({
      ...prev,
      [field]: typeof value === "string" ? parseFloat(value) || 0 : value,
    }));
  };

  const saveSettings = async (e) => {
    e?.preventDefault();
    setSavingSettings(true);
    try {
      await api.put("/admin/settings", { min_resolusi_foto_px: settings.min_resolusi_foto_px });
      toast.success("Pengaturan unggah berhasil disimpan!");
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleReprocessDecisions = async () => {
    if (
      !window.confirm(
        "Jalankan 'Proses Ulang Keputusan'? Seluruh foto acara akan dikenali ulang (mode API: dikirim ulang ke layanan pengenalan wajah tim) agar foto pengguna yang baru mendaftar ikut ditemukan. Jawaban Ya/Bukan pengguna tetap dipertahankan."
      )
    ) {
      return;
    }

    setReprocessing(true);
    try {
      const { data } = await api.post("/admin/reprocess-decisions");
      if (data.background) {
        toast.success(data.message || "Proses ulang berjalan di latar belakang.");
      } else {
        toast.success(
          `Proses ulang selesai! ${data.photos_processed} foto diproses. Hasil: ${data.total_cocok} COCOK, ${data.total_perlu_cek} PERLU_CEK, ${data.total_unknown} UNKNOWN.`
        );
      }
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setReprocessing(false);
    }
  };

  const handleApprovePanitia = async (uid) => {
    setBusyPanitiaId(uid);
    try {
      const { data } = await api.post(`/admin/panitia/${uid}/approve`);
      toast.success(data.message || "Akun panitia disetujui (ACC)!");
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setBusyPanitiaId(null);
    }
  };

  const handleRejectPanitia = async (uid) => {
    if (!window.confirm("Tolak permohonan akun Panitia ini?")) return;
    setBusyPanitiaId(uid);
    try {
      const { data } = await api.post(`/admin/panitia/${uid}/reject`);
      toast.success(data.message || "Permohonan panitia ditolak.");
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setBusyPanitiaId(null);
    }
  };

  const handleSavePddikti = async (e) => {
    e.preventDefault();
    setSavingPddikti(true);
    try {
      const { data } = await api.post("/admin/pddikti", pddiktiForm);
      toast.success(data.message || "Data mahasiswa disimpan!");
      setPddiktiForm({
        nim: "",
        nama: "",
        kampus: "UNIVERSITAS MERCU BUANA",
        prodi: "Teknik Informatika",
        status: "Aktif",
      });
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setSavingPddikti(false);
    }
  };

  const handleImportCsv = async (file) => {
    if (!file) return;
    setImportingCsv(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const { data } = await api.post("/admin/pddikti/import-csv", fd, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 120000,
      });
      toast.success(data.message || "Import CSV berhasil!");
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setImportingCsv(false);
    }
  };

  const handleDownloadCsvTemplate = () => {
    const csvContent =
      "nim,nama,kampus,prodi,status\n" +
      "41523010007,Nur Rifal,UNIVERSITAS MERCU BUANA,Teknik Informatika,Aktif\n" +
      "41523010012,Harari Zuhdi,UNIVERSITAS MERCU BUANA,Teknik Informatika,Aktif\n" +
      "41523010006,Vikry Aldiansyah,UNIVERSITAS MERCU BUANA,Teknik Informatika,Aktif\n";
    if (isAndroid) return saveDocument({ csv: csvContent });
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "template_data_mahasiswa_umb.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDeletePddikti = async (nim) => {
    if (!window.confirm(`Hapus data mahasiswa NIM ${nim}?`)) return;
    try {
      await api.delete(`/admin/pddikti/${nim}`);
      toast.success(`Data NIM ${nim} dihapus`);
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    }
  };

  const updateRole = async (uid, role) => {
    try {
      await api.patch(`/admin/users/${uid}/role`, { role });
      toast.success("Peran akun pengguna berhasil diperbarui");
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    }
  };

  const deleteUser = async (u) => {
    const label = u.name ? `${u.name} (${u.email})` : u.email;
    if (!window.confirm(`Hapus akun ${label} secara permanen dari sistem?`)) return;
    setDeletingUserId(u.id);
    try {
      await api.delete(`/admin/users/${u.id}`);
      toast.success(`Akun ${u.email} berhasil dihapus`);
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleDeleteEvent = async (ev) => {
    const creatorLabel = ev.created_by_name || ev.created_by_email || "Panitia";
    if (!window.confirm(`Hapus acara "${ev.name}" (dibuat oleh ${creatorLabel}) beserta seluruh fotonya secara permanen?`)) {
      return;
    }
    setDeletingEventId(ev.id);
    try {
      await api.delete(`/events/${ev.id}`);
      toast.success(`Acara "${ev.name}" berhasil dihapus`);
      loadData();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal menghapus acara");
    } finally {
      setDeletingEventId(null);
    }
  };

  const openAdminEditEvent = (ev) => {
    setEditingEventItem(ev);
    setEditEventForm({
      name: ev.name || "",
      location: ev.location || "",
      date: ev.date || "",
      description: ev.description || "",
    });
  };

  const handleAdminSaveEvent = async (e) => {
    e.preventDefault();
    if (!editingEventItem || !editEventForm.name.trim()) return;
    setSavingEventEdit(true);
    try {
      const { data } = await api.patch(`/events/${editingEventItem.id}`, {
        name: editEventForm.name.trim(),
        location: editEventForm.location,
        date: editEventForm.date || null,
        description: editEventForm.description,
      });
      setEventsList((prev) => prev.map((it) => (it.id === editingEventItem.id ? { ...it, ...data } : it)));
      toast.success(`Acara "${data.name}" berhasil diperbarui`);
      setEditingEventItem(null);
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal memperbarui acara");
    } finally {
      setSavingEventEdit(false);
    }
  };

  if (!stats) {
    return (
      <div className="p-16 text-center text-ink-faint font-mono text-[12px] animate-pulse">
        Memuat Panel Administrasi FODOC...
      </div>
    );
  }

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-8 py-7 sm:py-12" data-testid="admin-panel">
      {/* Header */}
      <div className="mb-7 sm:mb-10 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] sm:text-[12px] text-ink-faint mb-2">
            Pusat Kontrol Sistem, ACC Panitia &amp; Data Mahasiswa UMB
          </div>
          <h1 className="text-[26px] sm:text-[40px] font-normal leading-[1.15] tracking-[-0.025em] text-ink">
            Admin <span className="text-ink-faint">Dashboard</span>
          </h1>
          <p className="text-[13.5px] sm:text-[14px] text-ink-secondary mt-2">
            Kelola persetujuan panitia acara, data master mahasiswa Universitas Mercu Buana, dan konfigurasi sistem.
          </p>
        </div>

        <button
          onClick={handleReprocessDecisions}
          disabled={reprocessing}
          data-testid="reprocess-decisions-button"
          className="cta-btn-dark w-full sm:w-auto inline-flex items-center justify-center gap-2 text-[13.5px] px-4 py-2.5 disabled:opacity-50 cursor-pointer self-start md:self-auto"
        >
          <RefreshCw className={`size-4 ${reprocessing ? "animate-spin" : ""}`} />
          <span>{reprocessing ? "Memproses Ulang..." : "Proses Ulang Keputusan"}</span>
        </button>
      </div>

      {isAndroid && (
        <nav className="fd-filters" aria-label="Bagian administrasi">
          {[
            ["panitia-approval-section", "Panitia"], ["admin-events-section", "Acara"],
            ["pddikti-master-section", "Mahasiswa"], ["settings-section", "Pengaturan"],
            ["feedback-section", "Umpan balik"], ["users-table", "Pengguna"],
          ].map(([section, title]) => (
            <button key={section} onClick={() => document.getElementById(section)?.scrollIntoView()}>
              {title}
            </button>
          ))}
        </nav>
      )}

      {/* METRIC STATS */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5 mb-8 sm:mb-12" data-testid="admin-stats-grid">
        <StackedCard accent="ink" category="Total Pengguna" meta="AKUN" bodyClassName="p-3.5 sm:p-5">
          <div className="font-mono text-[26px] sm:text-[32px] font-medium text-ink leading-none">{stats.users_total}</div>
          <div className="text-[10.5px] sm:text-[11px] text-ink-faint font-mono mt-2">
            {stats.mahasiswa} Mhs · {stats.non_mahasiswa ?? 0} Non-Mhs · {stats.panitia} Panitia
          </div>
        </StackedCard>

        <StackedCard accent="steel" category="Panitia Menunggu ACC" meta="PERSETUJUAN" bodyClassName="p-3.5 sm:p-5">
          <div className="font-mono text-[26px] sm:text-[32px] font-medium text-slate-700 leading-none">
            {stats.pending_panitia ?? pendingPanitia.length}
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-ink-faint font-mono mt-2">Perlu tinjauan Admin</div>
        </StackedCard>

        <StackedCard accent="sky" category="Data Mahasiswa UMB" meta="VERIFIKASI" bodyClassName="p-3.5 sm:p-5">
          <div className="font-mono text-[26px] sm:text-[32px] font-medium text-ink leading-none">
            {stats.pddikti_count ?? pddiktiList.length}
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-ink-faint font-mono mt-2">Data NIM &amp; Nama terdaftar</div>
        </StackedCard>

        <StackedCard accent="royal" category="Status COCOK" meta="TERDISTRIBUSI" bodyClassName="p-3.5 sm:p-5">
          <div className="font-mono text-[26px] sm:text-[32px] font-medium text-sky-700 leading-none">
            {stats.faces_cocok ?? stats.matches_total}
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-ink-faint font-mono mt-2">
            {stats.enrolled_students} Wajah 3 Pose · {stats.faces_perlu_cek ?? 0} Cek
          </div>
        </StackedCard>
      </div>

      {/* PERSETUJUAN (ACC) AKUN PANITIA */}
      <div className="mb-10 sm:mb-12" id="panitia-approval-section" data-testid="panitia-approval-section">
        <StackedCard
          accent="steel"
          category="Keamanan Akses Panitia"
          meta={`${pendingPanitia.length} MENUNGGU ACC`}
          bodyClassName="p-4 sm:p-7"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-black/[0.06]">
            <div>
              <h2 className="text-[19px] sm:text-[22px] font-medium tracking-[-0.02em] text-ink flex items-center gap-2">
                <UserCheck className="size-5 text-slate-700 shrink-0" />
                <span>Persetujuan Akun Panitia (ACC Admin)</span>
              </h2>
              <p className="text-[13px] sm:text-[13.5px] text-ink-secondary mt-1">
                Periksa asal kepanitiaan &amp; email pendaftar sebelum memberi izin mengunggah foto dokumentasi acara kampus.
              </p>
            </div>
          </div>

          {pendingPanitia.length === 0 ? (
            <div className="rounded-[12px] bg-paper border border-black/[0.06] p-5 text-center text-[13px] font-mono text-ink-faint">
              Tidak ada permohonan akun Panitia yang menunggu persetujuan saat ini.
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              {pendingPanitia.map((p) => (
                <div
                  key={p.id}
                  data-testid={`pending-panitia-${p.id}`}
                  className="rounded-[14px] border border-slate-200 bg-slate-50/40 p-4 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[15px] font-semibold text-ink">{p.name}</div>
                        <div className="font-mono text-[12px] text-ink-secondary break-all">{p.email}</div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 border border-slate-200">
                        PENDING ACC
                      </span>
                    </div>

                    <div className="rounded-[10px] bg-white border border-black/[0.07] p-3 space-y-1.5 text-[12.5px]">
                      <div>
                        <span className="font-mono text-[10.5px] uppercase text-ink-faint block">
                          Asal Kepanitiaan / Unit
                        </span>
                        <span className="font-medium text-ink">{p.organization || p.nim || "—"}</span>
                      </div>
                      {p.committee_reason && (
                        <div className="pt-1 border-t border-black/[0.05]">
                          <span className="font-mono text-[10.5px] uppercase text-ink-faint block">
                            Keterangan / Acara
                          </span>
                          <span className="text-[#52524E] leading-snug">{p.committee_reason}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyPanitiaId === p.id}
                      onClick={() => handleApprovePanitia(p.id)}
                      data-testid={`approve-panitia-${p.id}`}
                      className="cta-btn-dark flex-1 py-2 px-3 text-[12.5px] inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <Check className="size-3.5" />
                      <span>Setujui (ACC)</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyPanitiaId === p.id}
                      onClick={() => handleRejectPanitia(p.id)}
                      data-testid={`reject-panitia-${p.id}`}
                      className="cta-btn-light flex-1 py-2 px-3 text-[12.5px] inline-flex items-center justify-center gap-1.5 hover:text-blue-600 hover:border-blue-200 disabled:opacity-50 cursor-pointer"
                    >
                      <X className="size-3.5" />
                      <span>Tolak</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </StackedCard>
      </div>

      {/* PANTAU & KELOLA ACARA (SEMUA PANITIA) */}
      <div className="mb-10 sm:mb-12" id="admin-events-section" data-testid="admin-events-section">
        <StackedCard
          accent="royal"
          category="Moderasi & Pemantauan Acara"
          meta={`${eventsList.length} ACARA`}
          bodyClassName="p-4 sm:p-7"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-black/[0.06]">
            <div>
              <h2 className="text-[19px] sm:text-[22px] font-medium tracking-[-0.02em] text-ink flex items-center gap-2">
                <FolderKanban className="size-5 text-sky-700 shrink-0" />
                <span>Daftar Semua Acara &amp; Pembuatnya</span>
              </h2>
              <p className="text-[13px] sm:text-[13.5px] text-ink-secondary mt-1">
                Pantau acara yang dibuat oleh masing-masing panitia, buka album untuk memeriksa foto, atau hapus acara/foto yang tidak sesuai.
              </p>
            </div>
          </div>

          {(() => {
            const q = eventsQuery.trim().toLowerCase();
            const filteredEvents = q
              ? eventsList.filter((ev) =>
                  [ev.name, ev.location, ev.created_by_name, ev.created_by_email, ev.created_by_org]
                    .filter(Boolean)
                    .some((v) => String(v).toLowerCase().includes(q))
                )
              : eventsList;
            const totalPages = Math.max(1, Math.ceil(filteredEvents.length / PAGE_SIZE));
            const safePage = Math.min(eventsPage, totalPages);
            const pagedEvents = filteredEvents.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

            return (
              <>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 mb-4">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="size-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Cari nama acara, pembuat, atau email..."
                      value={eventsQuery}
                      onChange={(e) => {
                        setEventsQuery(e.target.value);
                        setEventsPage(1);
                      }}
                      className="w-full pl-9 pr-3 py-2 text-[13px]"
                    />
                  </div>
                  <span className="font-mono text-[11.5px] text-ink-faint">
                    Total {filteredEvents.length} acara
                  </span>
                </div>

                <div className="overflow-x-auto rounded-[12px] border border-black/[0.08]">
                  <table className="w-full min-w-[700px] text-left text-[12.5px]">
                    <thead className="bg-paper text-ink-faint border-b border-black/[0.08] font-mono text-[10.5px] uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Nama Acara</th>
                        <th className="px-4 py-2.5 font-medium">Dibuat Oleh (Panitia)</th>
                        <th className="px-4 py-2.5 font-medium">Tanggal / Lokasi</th>
                        <th className="px-4 py-2.5 font-medium">Foto</th>
                        <th className="px-4 py-2.5 font-medium text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.06] bg-white">
                      {pagedEvents.map((ev) => (
                        <tr key={ev.id} className="hover:bg-paper/60">
                          <td className="px-4 py-3 font-medium text-ink">
                            <div>{ev.name}</div>
                            {ev.description && (
                              <div className="text-[11.5px] text-ink-secondary font-normal line-clamp-1">
                                {ev.description}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-medium text-ink">
                              {ev.created_by_name || "Tidak diketahui"}
                            </div>
                            <div className="font-mono text-[11px] text-ink-secondary">
                              {[ev.created_by_email, ev.created_by_org].filter(Boolean).join(" · ") || "—"}
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[11.5px] text-ink-secondary">
                            <div>{ev.date || "—"}</div>
                            <div className="truncate max-w-[180px]">{ev.location || "—"}</div>
                          </td>
                          <td className="px-4 py-3 font-mono text-[12px] text-ink whitespace-nowrap">
                            {ev.photo_count ?? 0} foto
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                            <Link
                              to={`/events/${ev.id}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] border border-black/[0.1] bg-white hover:bg-paper text-ink text-[11.5px] font-medium align-middle"
                              title="Buka & periksa foto acara"
                            >
                              <ExternalLink className="size-3" />
                              <span>Buka</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => openAdminEditEvent(ev)}
                              data-testid={`admin-edit-event-${ev.id}`}
                              className="size-8 rounded-[8px] border border-black/[0.1] bg-white text-ink-secondary hover:bg-paper hover:text-ink inline-grid place-items-center cursor-pointer align-middle"
                              title="Edit nama & detail acara"
                            >
                              <Pencil className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingEventId === ev.id}
                              onClick={() => handleDeleteEvent(ev)}
                              data-testid={`admin-delete-event-${ev.id}`}
                              className="size-8 rounded-[8px] border border-black/[0.1] bg-white text-ink-secondary hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200 inline-grid place-items-center disabled:opacity-50 cursor-pointer align-middle"
                              title="Hapus acara beserta fotonya"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                      {pagedEvents.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-4 py-6 text-center font-mono text-[12px] text-ink-faint">
                            Belum ada acara yang cocok.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <PaginationBar
                  page={safePage}
                  totalItems={filteredEvents.length}
                  onChange={setEventsPage}
                />

                {editingEventItem && (
                  <form
                    onSubmit={handleAdminSaveEvent}
                    className="mt-5 p-4 rounded-[12px] bg-paper border border-black/[0.08] space-y-3"
                    data-testid="admin-edit-event-form"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary">
                        Edit Acara: {editingEventItem.name}
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditingEventItem(null)}
                        className="text-[12px] text-ink-secondary hover:text-ink cursor-pointer"
                      >
                        Tutup
                      </button>
                    </div>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <input
                        type="text"
                        required
                        minLength={2}
                        placeholder="Nama Acara"
                        value={editEventForm.name}
                        onChange={(e) => setEditEventForm({ ...editEventForm, name: e.target.value })}
                        className="px-3 py-2 text-[13px] bg-white"
                        data-testid="admin-edit-event-name-input"
                      />
                      <input
                        type="text"
                        placeholder="Lokasi"
                        value={editEventForm.location}
                        onChange={(e) => setEditEventForm({ ...editEventForm, location: e.target.value })}
                        className="px-3 py-2 text-[13px] bg-white"
                      />
                      <input
                        type="date"
                        value={editEventForm.date}
                        onChange={(e) => setEditEventForm({ ...editEventForm, date: e.target.value })}
                        className="px-3 py-2 text-[13px] bg-white"
                      />
                      <input
                        type="text"
                        placeholder="Deskripsi"
                        value={editEventForm.description}
                        onChange={(e) => setEditEventForm({ ...editEventForm, description: e.target.value })}
                        className="px-3 py-2 text-[13px] bg-white"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingEventItem(null)}
                        className="cta-btn-light px-3.5 py-1.5 text-[12px] cursor-pointer"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        disabled={savingEventEdit}
                        className="cta-btn-dark px-4 py-1.5 text-[12px] disabled:opacity-50 cursor-pointer"
                      >
                        {savingEventEdit ? "Menyimpan..." : "Simpan Perubahan"}
                      </button>
                    </div>
                  </form>
                )}
              </>
            );
          })()}
        </StackedCard>
      </div>

      {/* DATABASE DATA MAHASISWA — UNIVERSITAS MERCU BUANA */}
      <div className="mb-10 sm:mb-12" id="pddikti-master-section" data-testid="pddikti-master-section">
        <StackedCard
          accent="sky"
          category="Database Data Mahasiswa UMB"
          meta="UNIVERSITAS MERCU BUANA"
          bodyClassName="p-4 sm:p-7"
        >
          <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-5 pb-4 border-b border-black/[0.06]">
            <div>
              <h2 className="text-[19px] sm:text-[22px] font-medium tracking-[-0.02em] text-ink flex items-center gap-2">
                <Building2 className="size-5 text-ink shrink-0" />
                <span>Data Mahasiswa UMB</span>
              </h2>
              <p className="text-[13px] sm:text-[13.5px] text-ink-secondary mt-1">
                Hanya mahasiswa dengan NIM, Nama Lengkap, dan Kampus <strong>UNIVERSITAS MERCU BUANA</strong> yang cocok di daftar ini serta email <span className="font-mono text-ink">&lt;NIM&gt;@student.mercubuana.ac.id</span> yang dapat mendaftar &amp; masuk.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDownloadCsvTemplate}
                className="cta-btn-light px-3 py-2 text-[12px] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="size-3.5" />
                <span>Contoh CSV</span>
              </button>

              <label className="cta-btn-dark px-3.5 py-2 text-[12px] inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="size-3.5" />
                <span>{importingCsv ? "Mengimpor..." : "Import CSV"}</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  disabled={importingCsv}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImportCsv(f);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>
          </div>

          {/* Form Tambah 1 Data Mahasiswa */}
          <form onSubmit={handleSavePddikti} className="mb-6 p-4 rounded-[12px] bg-paper border border-black/[0.07] space-y-3">
            <div className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary">
              Tambah / Perbarui Data Mahasiswa UMB
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                type="text"
                required
                placeholder="NIM (mis. 41523010007)"
                value={pddiktiForm.nim}
                onChange={(e) => setPddiktiForm({ ...pddiktiForm, nim: e.target.value.replace(/[^\d]/g, "") })}
                className="px-3 py-2 text-[13px] font-mono"
              />
              <input
                type="text"
                required
                placeholder="Nama Lengkap sesuai data mahasiswa"
                value={pddiktiForm.nama}
                onChange={(e) => setPddiktiForm({ ...pddiktiForm, nama: e.target.value })}
                className="px-3 py-2 text-[13px]"
              />
              <input
                type="text"
                required
                placeholder="Kampus"
                value={pddiktiForm.kampus}
                onChange={(e) => setPddiktiForm({ ...pddiktiForm, kampus: e.target.value })}
                className="px-3 py-2 text-[13px]"
              />
              <input
                type="text"
                placeholder="Program Studi"
                value={pddiktiForm.prodi}
                onChange={(e) => setPddiktiForm({ ...pddiktiForm, prodi: e.target.value })}
                className="px-3 py-2 text-[13px]"
              />
              <button
                type="submit"
                disabled={savingPddikti}
                className="cta-btn-dark px-4 py-2 text-[13px] inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="size-3.5" />
                <span>{savingPddikti ? "Menyimpan..." : "Simpan"}</span>
              </button>
            </div>
          </form>

          {/* Search Bar Data Mahasiswa */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 mb-4">
            <div className="relative flex-1 max-w-sm">
              <Search className="size-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Cari NIM, Nama, atau Prodi..."
                value={pddiktiQuery}
                onChange={(e) => {
                  setPddiktiQuery(e.target.value);
                  setPddiktiPage(1);
                  loadPddikti(e.target.value);
                }}
                className="w-full pl-9 pr-3 py-2 text-[13px]"
              />
            </div>
            <span className="font-mono text-[11.5px] text-ink-faint">
              Menampilkan {pddiktiList.length} dari {stats.pddikti_count ?? pddiktiList.length} data mahasiswa
            </span>
          </div>

          <div className="overflow-x-auto rounded-[12px] border border-black/[0.08]">
            <table className="w-full min-w-[620px] text-left text-[12.5px]">
              <thead className="bg-paper text-ink-faint border-b border-black/[0.08] font-mono text-[10.5px] uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-2.5 font-medium">NIM</th>
                  <th className="px-4 py-2.5 font-medium">Nama Lengkap</th>
                  <th className="px-4 py-2.5 font-medium">Perguruan Tinggi</th>
                  <th className="px-4 py-2.5 font-medium">Prodi</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Hapus</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] bg-white">
                {(() => {
                  const totalPages = Math.max(1, Math.ceil(pddiktiList.length / PAGE_SIZE));
                  const safePage = Math.min(pddiktiPage, totalPages);
                  return pddiktiList
                    .slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)
                    .map((st) => (
                      <tr key={st.nim} className="hover:bg-paper/60">
                        <td className="px-4 py-2.5 font-mono font-medium text-ink whitespace-nowrap">{st.nim}</td>
                        <td className="px-4 py-2.5 font-medium text-ink whitespace-nowrap">{st.nama}</td>
                        <td className="px-4 py-2.5 text-[#52524E] whitespace-nowrap">{st.kampus}</td>
                        <td className="px-4 py-2.5 text-ink-secondary whitespace-nowrap">{st.prodi || "—"}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className="inline-flex rounded-full bg-sky-50 text-sky-800 border border-sky-200 px-2 py-0.5 font-mono text-[10.5px]">
                            {st.status || "Aktif"}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeletePddikti(st.nim)}
                            className="size-7 rounded-[7px] border border-black/[0.1] bg-white text-ink-secondary hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200 inline-grid place-items-center cursor-pointer"
                            title="Hapus data mahasiswa"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </td>
                      </tr>
                    ));
                })()}
                {pddiktiList.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center font-mono text-[12px] text-ink-faint">
                      Belum ada data mahasiswa yang cocok.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <PaginationBar
            page={Math.min(pddiktiPage, Math.max(1, Math.ceil(pddiktiList.length / PAGE_SIZE)))}
            totalItems={pddiktiList.length}
            onChange={setPddiktiPage}
          />
        </StackedCard>
      </div>

      {/* LAYANAN PENGENALAN WAJAH & AMBANG KEPUTUSAN (DIKUNCI) */}
      <div className="mb-10 sm:mb-12" id="settings-section" data-testid="settings-section">
        <StackedCard accent="navy" category="Layanan Pengenalan Wajah Tim" meta="PARAMETER" bodyClassName="p-4 sm:p-8">
          <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 mb-6 pb-5 border-b border-black/[0.06]">
            <div>
              <h2 className="text-[19px] sm:text-[22px] font-medium tracking-[-0.02em] text-ink">
                Ambang Keputusan &amp; Koneksi Layanan
              </h2>
              <p className="text-[13px] sm:text-[13.5px] text-ink-secondary mt-1">
                Ambang hasil eksperimen modul deteksi (Harari) dan modul pengenalan (Vikry). Nilai dikunci dan hanya
                diubah lewat koordinasi tim. Status layanan: accept = COCOK, review = PERLU_CEK, tolak/terlalu_kecil = UNKNOWN.
              </p>
            </div>

            <div
              className={`text-[12px] p-3 rounded-[12px] max-w-sm border ${
                recogStatus?.ok === false
                  ? "bg-blue-50 border-blue-200 text-blue-800"
                  : "bg-paper border-black/[0.08] text-ink-secondary"
              }`}
              data-testid="recog-status"
            >
              <div className="flex items-center gap-1.5 font-medium text-ink mb-1">
                <Link2 className="size-3.5" />
                {recogStatus?.mode === "api" ? "Mode API (paket_rifal)" : recogStatus ? "Mode lokal (cadangan)" : "Memeriksa layanan..."}
              </div>
              {recogStatus?.mode === "api" && (
                <div className="font-mono break-all">
                  {recogStatus.url}
                  {recogStatus.ok ? (
                    <>
                      <div>model: {recogStatus.model} · pengguna: {recogStatus.jumlah_pengguna}</div>
                      <div>belum sinkron: {recogStatus.belum_sinkron ?? 0} akun</div>
                    </>
                  ) : (
                    <div className="mt-1">{recogStatus.error}</div>
                  )}
                </div>
              )}
              {recogStatus?.mode === "lokal" && (
                <div>Isi RECOG_API_URL di backend/.env untuk memakai layanan pengenalan wajah tim.</div>
              )}
              {recogStatus?.mode === "api" && (
                <button
                  type="button"
                  onClick={handleSyncRecog}
                  disabled={syncingRecog || !recogStatus.ok}
                  data-testid="recog-sync-button"
                  className="mt-2 inline-flex items-center gap-1.5 rounded-[8px] border border-black/15 bg-white px-3 py-1.5 text-[12px] font-medium text-ink disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`size-3.5 ${syncingRecog ? "animate-spin" : ""}`} />
                  {syncingRecog ? "Menyinkronkan..." : "Sinkronkan Pendaftaran"}
                </button>
              )}
            </div>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
            {[
              { key: "ambang_cocok", label: "Ambang accept (COCOK)", desc: "Skor minimal agar foto langsung masuk galeri." },
              { key: "ambang_perlu_cek", label: "Ambang review (PERLU_CEK)", desc: "Skor minimal untuk ditanyakan ke pengguna." },
              { key: "min_wajah_px", label: "Sisi wajah foto acara", desc: "Di bawah ini berstatus terlalu_kecil (px).", suffix: " px" },
              { key: "min_wajah_acuan_px", label: "Sisi wajah pendaftaran", desc: "Sisi terpendek wajah pada foto asli (px).", suffix: " px" },
              { key: "min_kecerahan", label: "Kecerahan pendaftaran", desc: "Rata-rata intensitas crop wajah (0-255)." },
              { key: "ambang_ketajaman", label: "Ketajaman pendaftaran", desc: "Variansi Laplacian crop wajah 112x112." },
              { key: "confidence_deteksi", label: "Keyakinan deteksi", desc: "Ambang aplikasi detektor YOLOv11n-face." },
            ].map((f) => (
              <div key={f.key} className="bg-paper p-4 rounded-[12px] border border-black/[0.06]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="block font-mono text-[12px] font-medium text-ink">{f.label}</span>
                  <Lock className="size-3.5 text-ink-faint" aria-label="dikunci" />
                </div>
                <p className="text-[11.5px] text-ink-faint mb-2.5">{f.desc}</p>
                <div className="font-mono text-[18px] font-medium text-ink" data-testid={`locked-${f.key}`}>
                  {settings[f.key]}
                  {f.suffix || ""}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={saveSettings} className="space-y-4 pt-5 border-t border-black/[0.06]">
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="bg-paper p-4 rounded-[12px] border border-black/[0.06]">
                <label className="block font-mono text-[12px] font-medium text-ink mb-1">
                  min_resolusi_foto_px (Upload)
                </label>
                <p className="text-[11.5px] text-ink-faint mb-2.5">
                  Sisi terpanjang minimal foto acara. Foto WhatsApp (~1200 px) ditolak. Isi 0 untuk mematikan.
                </p>
                <input
                  type="number"
                  step="100"
                  min="0"
                  max="8000"
                  value={settings.min_resolusi_foto_px}
                  onChange={(e) => handleSettingChange("min_resolusi_foto_px", parseInt(e.target.value, 10) || 0)}
                  className="w-full px-3 py-2 text-[14px] font-mono font-medium"
                  required
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <button
                type="submit"
                disabled={savingSettings}
                data-testid="save-settings-button"
                className="cta-btn-dark text-[13.5px] px-5 py-2.5 disabled:opacity-50 cursor-pointer"
              >
                {savingSettings ? "Menyimpan..." : "Simpan Pengaturan Unggah"}
              </button>
            </div>
          </form>
        </StackedCard>
      </div>

      {/* EVALUASI FALSE ACCEPTANCE */}
      <div className="mb-10 sm:mb-12" id="feedback-section" data-testid="feedback-section">
        <StackedCard accent="blue" category="Evaluasi False Acceptance" meta="FEEDBACK" bodyClassName="p-4 sm:p-8">
          <h2 className="text-[19px] sm:text-[20px] font-medium tracking-[-0.015em] text-ink">
            Umpan Balik &quot;Bukan Foto Saya&quot;
          </h2>
          <p className="text-[13px] sm:text-[13.5px] text-ink-secondary mt-1 mb-6">
            Rekapitulasi jumlah penolakan foto oleh mahasiswa per acara kampus.
          </p>

          {!feedbackSummary || feedbackSummary.per_event?.length === 0 ? (
            <div className="text-[13px] font-mono text-ink-faint p-6 bg-paper rounded-[12px] border border-black/[0.06] text-center">
              Belum ada laporan umpan balik &quot;Bukan Foto Saya&quot; dari mahasiswa.
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {feedbackSummary.per_event.map((ev) => (
                <div
                  key={ev.event_id}
                  className="p-4 rounded-[12px] border border-black/[0.08] bg-paper flex items-center justify-between"
                >
                  <div>
                    <div className="font-medium text-ink text-[14px]">{ev.event_name}</div>
                    <div className="text-[11.5px] text-ink-faint mt-0.5">Penolakan dilaporkan</div>
                  </div>
                  <div className="font-mono text-[22px] font-medium text-blue-700 bg-blue-50 border border-blue-200 px-3 py-1 rounded-[10px]">
                    {ev.count}
                  </div>
                </div>
              ))}
            </div>
          )}
        </StackedCard>
      </div>

      {/* USERS TABLE */}
      <div id="users-table" data-testid="users-table">
        <StackedCard accent="ink" category="Manajemen Pengguna & Peran" meta={`${users.length} akun · ${onlineCount} online`} bodyClassName="p-0 overflow-hidden">
          {(() => {
            const uq = usersQuery.trim().toLowerCase();
            const filteredUsers = uq
              ? users.filter((u) =>
                  [u.name, u.email, u.nim, u.organization, u.kategori, u.role]
                    .filter(Boolean)
                    .some((v) => String(v).toLowerCase().includes(uq))
                )
              : users;
            const totalPages = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE));
            const safePage = Math.min(usersPage, totalPages);
            const pagedUsers = filteredUsers.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

            return (
              <>
                <div className="px-4 sm:px-6 py-4 border-b border-black/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="font-medium text-ink text-[15px] sm:text-[16px]">Daftar Akun Terdaftar</h3>
                    <span className="text-[11.5px] sm:text-[12px] font-mono text-ink-faint inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>{filteredUsers.length} dari {users.length} Total Akun</span>
                      <span className="inline-flex items-center gap-1.5 text-sky-700" data-testid="users-online-count">
                        <span className="size-1.5 rounded-full bg-sky-500" aria-hidden="true" />
                        {onlineCount} sedang online
                      </span>
                    </span>
                  </div>
                  <div className="relative w-full sm:w-72">
                    <Search className="size-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Cari nama, email, NIM, atau peran..."
                      value={usersQuery}
                      onChange={(e) => {
                        setUsersQuery(e.target.value);
                        setUsersPage(1);
                      }}
                      className="w-full pl-9 pr-3 py-2 text-[13px]"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-[13px]">
                    <thead className="bg-paper text-ink-faint border-b border-black/[0.08] font-mono text-[11px] uppercase tracking-wider">
                      <tr>
                        <th className="px-4 sm:px-6 py-3 font-medium">Nama</th>
                        <th className="px-4 sm:px-6 py-3 font-medium">Email</th>
                        <th className="px-4 sm:px-6 py-3 font-medium">NIM / Unit</th>
                        <th className="px-4 sm:px-6 py-3 font-medium">Status</th>
                        <th className="px-4 sm:px-6 py-3 font-medium">Peran</th>
                        <th className="px-4 sm:px-6 py-3 font-medium text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.06] text-ink">
                      {pagedUsers.map((u) => {
                        const isSelf = currentUser?.id === u.id;
                        const pres = presenceOf(u);
                        const online = !!pres.is_online;
                        const seenText = online ? "Online" : formatLastSeen(pres);
                        return (
                          <tr key={u.id} className="hover:bg-paper/60 transition-colors">
                            <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                              <div
                                className="flex items-center gap-2.5"
                                title={online ? "Online: sedang membuka FODOC" : `Offline. ${seenText}`}
                                data-testid={`presence-${u.id}`}
                              >
                                <PresenceDot online={online} />
                                <div className="min-w-0 leading-tight">
                                  <div className="font-medium">{u.name}</div>
                                  <div
                                    className={`font-mono text-[10.5px] mt-0.5 ${
                                      online ? "text-sky-700" : "text-ink-faint"
                                    }`}
                                  >
                                    {seenText}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 sm:px-6 py-3.5 font-mono text-[12px] text-ink-secondary">{u.email}</td>
                            <td className="px-4 sm:px-6 py-3.5 font-mono text-[12px] text-ink-secondary whitespace-nowrap">
                              {u.nim || u.organization || u.kategori || "—"}
                            </td>
                            <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                              {u.role === "panitia" ? (
                                u.approval_status === "pending" ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 text-slate-800 border border-slate-200 px-2.5 py-0.5 text-[10.5px] font-mono">
                                    MENUNGGU ACC
                                  </span>
                                ) : u.approval_status === "rejected" ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-0.5 text-[10.5px] font-mono">
                                    DITOLAK
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 text-sky-800 border border-sky-200 px-2.5 py-0.5 text-[10.5px] font-mono">
                                    <CheckCircle2 className="size-3" /> DISETUJUI
                                  </span>
                                )
                              ) : !isPenggunaFoto(u.role) ? (
                                <span className="text-ink-faint font-mono text-[11px]">ADMIN</span>
                              ) : u.needs_re_enrollment ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 text-slate-800 border border-slate-200 px-2.5 py-0.5 text-[10.5px] font-mono">
                                  <AlertTriangle className="size-3" /> PERLU 3 POSE
                                </span>
                              ) : u.has_enrollment ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 text-sky-800 border border-sky-200 px-2.5 py-0.5 text-[10.5px] font-mono">
                                  <CheckCircle2 className="size-3" /> 3 POSE LENGKAP
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.05] text-ink-secondary px-2.5 py-0.5 text-[10.5px] font-mono">
                                  BELUM VERIFIKASI
                                </span>
                              )}
                            </td>
                            <td className="px-4 sm:px-6 py-3.5 whitespace-nowrap">
                              <select
                                value={u.role}
                                onChange={(e) => updateRole(u.id, e.target.value)}
                                data-testid={`role-select-${u.id}`}
                                className="px-2.5 py-1 text-[12px] bg-white"
                              >
                                <option value="mahasiswa">Mahasiswa</option>
                                <option value="non_mahasiswa">Non-Mahasiswa</option>
                                <option value="panitia">Panitia</option>
                                <option value="admin">Admin</option>
                              </select>
                            </td>
                            <td className="px-4 sm:px-6 py-3.5 text-right whitespace-nowrap space-x-1.5">
                              {u.role === "panitia" && u.approval_status !== "approved" && (
                                <button
                                  onClick={() => handleApprovePanitia(u.id)}
                                  className="px-2.5 py-1.5 rounded-[8px] bg-sky-600 hover:bg-sky-700 text-white text-[11.5px] font-medium cursor-pointer"
                                  title="ACC Panitia"
                                >
                                  ACC
                                </button>
                              )}
                              {isSelf ? (
                                <span className="font-mono text-[11px] text-ink-faint px-2">Akun Anda</span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={deletingUserId === u.id}
                                  onClick={() => deleteUser(u)}
                                  data-testid={`delete-user-${u.id}`}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-600 hover:text-white text-[11.5px] font-medium transition-colors disabled:opacity-50 cursor-pointer align-middle"
                                  title="Hapus akun pengguna"
                                >
                                  <Trash2 className="size-3.5" />
                                  <span>{deletingUserId === u.id ? "Menghapus..." : "Hapus"}</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {pagedUsers.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-6 text-center font-mono text-[12px] text-ink-faint">
                            Tidak ada akun yang cocok dengan pencarian.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="px-4 sm:px-6 pb-4">
                  <PaginationBar
                    page={safePage}
                    totalItems={filteredUsers.length}
                    onChange={setUsersPage}
                  />
                </div>
              </>
            );
          })()}
        </StackedCard>
      </div>
    </div>
  );
}
