import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import api, { fileSrc, formatApiError } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { Upload, CheckCircle2, Clock, AlertTriangle, Loader2, MapPin, Calendar, Image as ImageIcon, X, Trash2, User, Pencil } from "lucide-react";
import { toast } from "sonner";
import PhotoViewer from "@/components/PhotoViewer";
import { StackedCard } from "@/components/StackedCard";

const DEFAULT_MIN_RES = 2000;

// Baca lebar x tinggi foto di browser untuk cek kualitas sebelum diunggah.
// Mengembalikan null jika browser tidak bisa membaca (misal HEIC); server tetap memvalidasi.
async function readImageSize(file) {
  try {
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(file);
      const size = { width: bmp.width, height: bmp.height };
      if (bmp.close) bmp.close();
      return size;
    }
  } catch {
    // lanjut ke cara kedua
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

export default function EventDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [event, setEvent] = useState(null);
  const [photos, setPhotos] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [minRes, setMinRes] = useState(DEFAULT_MIN_RES);
  const [rejectedFiles, setRejectedFiles] = useState([]);
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState("all");
  const [accessError, setAccessError] = useState("");
  const [deletingPhotoId, setDeletingPhotoId] = useState(null);
  const [deletingEvent, setDeletingEvent] = useState(false);
  const [editingEvent, setEditingEvent] = useState(false);
  const [savingEvent, setSavingEvent] = useState(false);
  const [editForm, setEditForm] = useState({ name: "", location: "", date: "", description: "" });
  const pollRef = useRef(null);
  const isAdmin = user?.role === "admin";
  const canUpload =
    isAdmin ||
    (user?.role === "panitia" && Boolean(event) && event.created_by === user?.id);

  const load = async () => {
    try {
      setAccessError("");
      const [e, p] = await Promise.all([
        api.get(`/events/${id}`),
        api.get(`/events/${id}/photos`),
      ]);
      setEvent(e.data);
      setPhotos(p.data);
    } catch (err) {
      setEvent(null);
      setPhotos([]);
      setAccessError(
        formatApiError(err.response?.data?.detail) || "Anda tidak memiliki akses ke acara ini."
      );
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Aturan kualitas upload dari server (bisa diubah Admin di Konfigurasi Sistem)
  useEffect(() => {
    if (!canUpload) return;
    api
      .get("/upload/rules")
      .then(({ data }) => {
        if (typeof data?.min_resolusi_foto_px === "number") setMinRes(data.min_resolusi_foto_px);
      })
      .catch(() => {});
  }, [canUpload]);

  // Hanya polling ketika masih ada foto berstatus antrean / diproses agar hemat jaringan di HP
  const hasPending = photos.some((p) => p.status === "queued" || p.status === "processing");
  useEffect(() => {
    if (!hasPending) return;
    pollRef.current = setInterval(() => {
      if (document.hidden) return;
      api.get(`/events/${id}/photos`).then(({ data }) => setPhotos(data)).catch(() => {});
    }, 5000);
    return () => clearInterval(pollRef.current);
  }, [id, hasPending]);

  // Upload satu per satu: aman untuk HP / data seluler dan tiap foto dapat keterangan sendiri
  const upload = async (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setUploading(true);
    setRejectedFiles([]);

    const rejected = [];
    const toSend = [];

    // 1. Cek kualitas piksel di browser (sisi terpanjang >= minRes)
    for (const f of files) {
      const size = await readImageSize(f);
      if (size && minRes > 0 && Math.max(size.width, size.height) < minRes) {
        rejected.push({
          filename: f.name,
          reason: `Kualitas piksel di bawah ${minRes} px (foto ini ${size.width}x${size.height} px). Gunakan foto asli, bukan kiriman WhatsApp.`,
        });
      } else {
        toSend.push(f);
      }
    }

    // 2. Kirim yang lolos, satu foto per request
    let okCount = 0;
    setProgress({ done: 0, total: toSend.length });
    for (let i = 0; i < toSend.length; i++) {
      const f = toSend[i];
      try {
        const fd = new FormData();
        fd.append("files", f);
        const { data } = await api.post(`/events/${id}/photos`, fd, {
          headers: { "Content-Type": "multipart/form-data" },
        });
        okCount += data.count || 0;
        (data.rejected || []).forEach((r) => rejected.push({ filename: r.filename || f.name, reason: r.reason }));
      } catch (err) {
        rejected.push({
          filename: f.name,
          reason: formatApiError(err.response?.data?.detail) || err.message,
        });
      }
      setProgress({ done: i + 1, total: toSend.length });
    }

    if (okCount > 0) {
      toast.success(`${okCount} foto berhasil diunggah dan masuk antrean pemrosesan`);
      load();
    }
    if (rejected.length > 0) {
      toast.error(`${rejected.length} foto ditolak. Lihat keterangan di bawah area unggah.`);
      setRejectedFiles(rejected);
    }
    setUploading(false);
    setProgress({ done: 0, total: 0 });
  };

  const removePhotoFromState = (deletedId) => {
    setPhotos((prev) => prev.filter((p) => p.id !== deletedId));
    setEvent((prev) => (prev ? { ...prev, photo_count: Math.max(0, (prev.photo_count || 1) - 1) } : prev));
  };

  const handleDeletePhoto = async (photoId) => {
    if (!window.confirm("Hapus foto ini secara permanen dari acara dan galeri mahasiswa?")) return;
    setDeletingPhotoId(photoId);
    try {
      await api.delete(`/photos/${photoId}`);
      toast.success("Foto berhasil dihapus");
      removePhotoFromState(photoId);
      if (selected === photoId) setSelected(null);
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal menghapus foto");
    } finally {
      setDeletingPhotoId(null);
    }
  };

  const handleDeleteEvent = async () => {
    if (!event) return;
    const creatorLabel = event.created_by_name || event.created_by_email || "Panitia";
    if (!window.confirm(`Hapus acara "${event.name}" (dibuat oleh ${creatorLabel}) beserta seluruh fotonya secara permanen?`)) {
      return;
    }
    setDeletingEvent(true);
    try {
      await api.delete(`/events/${id}`);
      toast.success(`Acara "${event.name}" berhasil dihapus`);
      navigate("/events");
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal menghapus acara");
      setDeletingEvent(false);
    }
  };

  const openEditEvent = () => {
    if (!event) return;
    setEditForm({
      name: event.name || "",
      location: event.location || "",
      date: event.date || "",
      description: event.description || "",
    });
    setEditingEvent(true);
  };

  const handleSaveEvent = async (e) => {
    e.preventDefault();
    if (!editForm.name.trim()) return;
    setSavingEvent(true);
    try {
      const { data } = await api.patch(`/events/${id}`, {
        name: editForm.name.trim(),
        location: editForm.location,
        date: editForm.date || null,
        description: editForm.description,
      });
      setEvent(data);
      setEditingEvent(false);
      toast.success("Nama & detail acara berhasil diperbarui");
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal memperbarui acara");
    } finally {
      setSavingEvent(false);
    }
  };

  const stats = {
    queued: photos.filter((p) => p.status === "queued").length,
    processing: photos.filter((p) => p.status === "processing").length,
    done: photos.filter((p) => p.status === "done").length,
    failed: photos.filter((p) => p.status === "failed").length,
  };

  const filteredPhotos = photos.filter((p) => {
    if (filter === "matched") return p.match_count > 0;
    if (filter === "unmatched") return p.status === "done" && (!p.match_count || p.match_count === 0);
    if (filter === "processing") return p.status === "processing" || p.status === "queued";
    return true;
  });

  if (accessError) {
    return (
      <div className="max-w-[1100px] mx-auto px-4 sm:px-8 py-12">
        <div className="bg-white rounded-[16px] border border-blue-200 p-8 text-center max-w-lg mx-auto">
          <AlertTriangle className="size-8 text-blue-600 mx-auto mb-3" />
          <div className="text-[17px] font-medium text-ink">Akses Ditolak</div>
          <p className="text-[13.5px] text-ink-secondary mt-1.5 mb-5">{accessError}</p>
          <Link to="/events" className="cta-btn-dark inline-flex items-center px-4 py-2 text-[13px]">
            Kembali ke Daftar Acara
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-8 py-7 sm:py-12">
      {/* Event Header */}
      {event && (
        <div className="mb-6 sm:mb-8">
          <StackedCard accent="royal" category="Dokumentasi Acara Kampus" meta={`${photos.length} foto`} bodyClassName="p-4 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="min-w-0">
                <h1 className="text-[24px] sm:text-[36px] font-normal leading-[1.15] tracking-[-0.025em] text-ink break-words">
                  {event.name}
                </h1>
                {event.description && (
                  <p className="mt-2.5 text-ink-secondary text-[13.5px] sm:text-[14.5px] max-w-2xl leading-relaxed">
                    {event.description}
                  </p>
                )}
              </div>
              {(canUpload || isAdmin) && (
                <div className="flex flex-wrap items-center gap-2 shrink-0 self-start">
                  {canUpload && (
                    <button
                      type="button"
                      onClick={() => (editingEvent ? setEditingEvent(false) : openEditEvent())}
                      data-testid="edit-event-detail-button"
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[10px] border border-black/[0.12] bg-white hover:bg-paper text-ink text-[12.5px] font-medium transition-colors cursor-pointer"
                    >
                      <Pencil className="size-3.5" />
                      <span>{editingEvent ? "Tutup Edit" : "Edit Acara"}</span>
                    </button>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={deletingEvent}
                      onClick={handleDeleteEvent}
                      data-testid="delete-event-detail-button"
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[10px] border border-blue-200 bg-blue-50 hover:bg-blue-600 hover:text-white text-blue-700 text-[12.5px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="size-3.5" />
                      <span>{deletingEvent ? "Menghapus..." : "Hapus Acara"}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
            {editingEvent && canUpload && (
              <form
                onSubmit={handleSaveEvent}
                className="mt-5 p-4 rounded-[12px] bg-paper border border-black/[0.08] space-y-3"
                data-testid="edit-event-detail-form"
              >
                <div className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary">
                  Edit Detail Acara
                </div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-mono text-[11px] text-ink-secondary block mb-1">Nama Acara *</label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={editForm.name}
                      onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                      className="w-full px-3 py-2 text-[13.5px] bg-white"
                      data-testid="edit-event-name-input"
                    />
                  </div>
                  <div>
                    <label className="font-mono text-[11px] text-ink-secondary block mb-1">Lokasi</label>
                    <input
                      type="text"
                      value={editForm.location}
                      onChange={(e) => setEditForm({ ...editForm, location: e.target.value })}
                      className="w-full px-3 py-2 text-[13.5px] bg-white"
                    />
                  </div>
                  <div>
                    <label className="font-mono text-[11px] text-ink-secondary block mb-1">Tanggal</label>
                    <input
                      type="date"
                      value={editForm.date}
                      onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
                      className="w-full px-3 py-2 text-[13.5px] bg-white"
                    />
                  </div>
                  <div>
                    <label className="font-mono text-[11px] text-ink-secondary block mb-1">Deskripsi</label>
                    <input
                      type="text"
                      value={editForm.description}
                      onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                      className="w-full px-3 py-2 text-[13.5px] bg-white"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setEditingEvent(false)}
                    className="cta-btn-light px-3.5 py-1.5 text-[12.5px] cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingEvent}
                    data-testid="submit-edit-event-detail"
                    className="cta-btn-dark px-4 py-1.5 text-[12.5px] disabled:opacity-50 cursor-pointer"
                  >
                    {savingEvent ? "Menyimpan..." : "Simpan Perubahan"}
                  </button>
                </div>
              </form>
            )}
            <div className="mt-4 sm:mt-5 pt-4 border-t border-black/[0.06] flex flex-wrap items-center gap-x-4 gap-y-2 text-[11.5px] sm:text-[12px] text-ink-faint font-mono">
              {isAdmin && (
                <span className="flex items-center gap-1.5 text-ink font-medium">
                  <User className="size-3.5 shrink-0 text-ink-secondary" />
                  Dibuat oleh: {event.created_by_name || "Panitia"}
                  {event.created_by_email ? ` (${event.created_by_email})` : ""}
                </span>
              )}
              {event.location && (
                <span className="flex items-center gap-1.5">
                  <MapPin className="size-3.5 shrink-0" />
                  {event.location}
                </span>
              )}
              {event.date && (
                <span className="flex items-center gap-1.5">
                  <Calendar className="size-3.5 shrink-0" />
                  {event.date}
                </span>
              )}
              <span className="text-ink font-medium">{photos.length} Total Foto</span>
            </div>
          </StackedCard>
        </div>
      )}

      {/* Upload Dropzone */}
      {canUpload && (
        <label
          data-testid="bulk-upload-dropzone"
          className="block rounded-[16px] border border-dashed border-black/[0.2] bg-white hover:bg-white hover:border-ink p-5 sm:p-8 text-center cursor-pointer transition-all mb-6 sm:mb-8"
        >
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            disabled={uploading}
            onChange={(e) => {
              upload(e.target.files);
              e.target.value = "";
            }}
            className="hidden"
            data-testid="bulk-upload-input"
          />
          <div className="flex flex-col items-center gap-2">
            <div className="size-11 sm:size-12 rounded-[12px] bg-paper border border-black/[0.08] text-ink grid place-items-center mb-1">
              {uploading ? <Loader2 className="size-5 animate-spin" /> : <Upload className="size-5" />}
            </div>
            <div className="text-[14px] sm:text-[15px] font-medium text-ink">
              {uploading
                ? progress.total > 0
                  ? `Mengunggah ${progress.done} dari ${progress.total} foto...`
                  : "Memeriksa kualitas foto..."
                : "Pilih Foto Dokumentasi"}
            </div>
            <p className="text-[12.5px] sm:text-[13px] text-ink-secondary max-w-md">
              Mendukung JPG, JPEG, PNG, WebP sekaligus. Foto otomatis diproses dan didistribusikan ke galeri pengguna.
            </p>
            {minRes > 0 && (
              <p className="text-[11.5px] sm:text-[12px] font-mono text-slate-800 bg-slate-50 border border-slate-200 rounded-[8px] px-2.5 py-1 mt-1">
                Minimal {minRes} px (sisi terpanjang). Foto kiriman WhatsApp biasanya ditolak.
              </p>
            )}
          </div>
        </label>
      )}

      {/* Daftar foto yang ditolak karena kualitas */}
      {canUpload && rejectedFiles.length > 0 && (
        <div
          data-testid="upload-rejected-list"
          className="mb-6 sm:mb-8 rounded-[14px] border border-blue-200 bg-blue-50/80 p-4 sm:p-5"
        >
          <div className="flex items-start justify-between gap-3 mb-2.5">
            <div className="flex items-center gap-2 text-[13.5px] font-medium text-blue-800">
              <AlertTriangle className="size-4 shrink-0" />
              {rejectedFiles.length} foto gagal diunggah
            </div>
            <button
              type="button"
              onClick={() => setRejectedFiles([])}
              className="size-7 rounded-[8px] grid place-items-center text-blue-700 hover:bg-blue-100 cursor-pointer"
              title="Tutup"
            >
              <X className="size-4" />
            </button>
          </div>
          <ul className="space-y-1.5 text-[12.5px] text-blue-800 max-h-60 overflow-y-auto">
            {rejectedFiles.map((r, i) => (
              <li key={`${r.filename}-${i}`} className="leading-snug">
                <span className="font-mono break-all">{r.filename}</span>: {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Pipeline Status Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 mb-6 sm:mb-8" data-testid="pipeline-status-bar">
        {[
          { label: "Dalam Antrean", v: stats.queued, Icon: Clock, tint: "text-ink-secondary" },
          { label: "Sedang Diproses", v: stats.processing, Icon: Loader2, tint: "text-slate-700" },
          { label: "Selesai Diproses", v: stats.done, Icon: CheckCircle2, tint: "text-sky-700" },
          { label: "Gagal", v: stats.failed, Icon: AlertTriangle, tint: "text-blue-600" },
        ].map((s) => (
          <div key={s.label} className="bg-white rounded-[14px] border border-black/[0.08] p-3.5 sm:p-4 shadow-[0_1px_4px_rgba(0,0,0,0.02)]">
            <div className="flex items-center justify-between gap-1 text-[11.5px] sm:text-[12px] text-ink-faint mb-2">
              <span className="truncate">{s.label}</span>
              <s.Icon className={`size-3.5 shrink-0 ${s.tint}`} />
            </div>
            <div className="font-mono text-[22px] sm:text-[26px] font-medium text-ink leading-none">{s.v}</div>
          </div>
        ))}
      </div>

      {/* Photo Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-black/[0.08]">
        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] sm:text-[13px]">
          {[
            { key: "all", label: `Semua (${photos.length})` },
            { key: "matched", label: `Cocok (${photos.filter((p) => p.match_count > 0).length})` },
            { key: "unmatched", label: `Wajah Lain (${photos.filter((p) => p.status === "done" && (!p.match_count || p.match_count === 0)).length})` },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setFilter(tab.key)}
              className={`px-3 py-1.5 rounded-[8px] transition-colors cursor-pointer ${
                filter === tab.key
                  ? "bg-black/[0.08] text-ink font-medium"
                  : "text-ink-secondary hover:text-ink hover:bg-black/[0.04]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="text-[11.5px] sm:text-[12px] font-mono text-ink-faint">
          Menampilkan {filteredPhotos.length} foto
        </div>
      </div>

      {/* Photo Grid */}
      {filteredPhotos.length === 0 ? (
        <div className="bg-white rounded-[16px] border border-dashed border-black/[0.15] p-8 sm:p-12 text-center text-ink-secondary">
          <ImageIcon className="size-8 text-ink-faint mx-auto mb-3" />
          <div className="text-[15px] font-medium text-ink">Tidak ada foto dalam kategori ini</div>
          <p className="text-[13px] text-ink-faint mt-1">Silakan pilih kategori lain atau unggah foto baru.</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4" data-testid="event-photos-grid">
          {filteredPhotos.map((p) => (
            <div
              key={p.id}
              onClick={() => setSelected(p.id)}
              className="group relative aspect-square rounded-[14px] overflow-hidden border border-black/[0.08] bg-[#ECECE8] cursor-pointer shadow-[0_2px_6px_rgba(0,0,0,0.03)] hover:border-black/[0.18] transition-all"
              data-testid={`photo-item-${p.id}`}
            >
              <img
                src={fileSrc(`/api/files/${p.stored_filename}`, 420)}
                alt=""
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
              />

              {canUpload && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeletePhoto(p.id);
                  }}
                  disabled={deletingPhotoId === p.id}
                  data-testid={`delete-photo-${p.id}`}
                  title="Hapus foto"
                  aria-label="Hapus foto"
                  className="absolute top-2 left-2 size-7 rounded-full bg-black/65 hover:bg-blue-600 text-white grid place-items-center backdrop-blur-md transition-colors opacity-100 sm:opacity-0 sm:group-hover:opacity-100 disabled:opacity-50 cursor-pointer z-10"
                >
                  {deletingPhotoId === p.id ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="size-3.5" />
                  )}
                </button>
              )}

              <div className="absolute top-2 right-2 flex flex-col items-end gap-1 font-mono text-[9.5px]">
                <span
                  className={`px-2 py-0.5 rounded-full backdrop-blur-md ${
                    p.status === "done"
                      ? "bg-ink/80 text-white"
                      : p.status === "processing"
                      ? "bg-slate-600/90 text-white animate-pulse"
                      : "bg-black/60 text-white"
                  }`}
                >
                  {p.status === "done" ? "Selesai" : p.status === "processing" ? "Memproses" : p.status}
                </span>
                {p.match_count > 0 && (
                  <span className="rounded-full bg-sky-600/95 text-white px-2 py-0.5 font-medium">
                    {p.match_count} cocok
                  </span>
                )}
              </div>

              <div className="absolute inset-x-0 bottom-0 p-2 sm:p-2.5 bg-gradient-to-t from-black/75 via-black/30 to-transparent text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity text-[10.5px] sm:text-[11px] font-mono flex items-center justify-between">
                <span>{p.face_count} wajah</span>
                {p.match_count > 0 && <span className="text-sky-300">{p.match_count} cocok</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {selected && (
        <PhotoViewer
          photoId={selected}
          photo={photos.find((p) => p.id === selected)}
          eventName={event?.name}
          previewWidth={420}
          onClose={() => setSelected(null)}
          canDelete={canUpload}
          onDeleted={removePhotoFromState}
        />
      )}
    </div>
  );
}
