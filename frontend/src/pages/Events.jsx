import { useEffect, useState } from "react";
import api, { formatApiError } from "@/lib/api";
import { Calendar, MapPin, Plus, FolderKanban, Trash2, User, Pencil, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { StackedCard } from "@/components/StackedCard";

const ACCENTS = ["royal", "sky", "navy", "steel", "blue"];

export default function Events() {
  const { user } = useAuth();
  const [events, setEvents] = useState([]);
  const [form, setForm] = useState({ name: "", description: "", date: "", location: "" });
  const [open, setOpen] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [editingItem, setEditingItem] = useState(null);
  const [editForm, setEditForm] = useState({ name: "", description: "", date: "", location: "" });
  const [savingEdit, setSavingEdit] = useState(false);
  const canCreate = user?.role === "panitia" || user?.role === "admin";
  const isAdmin = user?.role === "admin";

  const load = async () => {
    const { data } = await api.get("/events");
    setEvents(data);
  };

  useEffect(() => {
    load();
  }, []);

  const create = async (e) => {
    e.preventDefault();
    try {
      await api.post("/events", form);
      toast.success("Acara baru berhasil dibuat");
      setForm({ name: "", description: "", date: "", location: "" });
      setOpen(false);
      load();
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || err.message);
    }
  };

  const handleDeleteEvent = async (evObj, eventItem) => {
    evObj.preventDefault();
    evObj.stopPropagation();
    const creatorLabel = eventItem.created_by_name || eventItem.created_by_email || "Panitia";
    if (!window.confirm(`Hapus acara "${eventItem.name}" (dibuat oleh ${creatorLabel}) beserta seluruh fotonya?`)) {
      return;
    }
    setDeletingId(eventItem.id);
    try {
      await api.delete(`/events/${eventItem.id}`);
      toast.success(`Acara "${eventItem.name}" berhasil dihapus`);
      setEvents((prev) => prev.filter((item) => item.id !== eventItem.id));
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal menghapus acara");
    } finally {
      setDeletingId(null);
    }
  };

  const openEditModal = (evObj, eventItem) => {
    evObj.preventDefault();
    evObj.stopPropagation();
    setEditingItem(eventItem);
    setEditForm({
      name: eventItem.name || "",
      description: eventItem.description || "",
      date: eventItem.date || "",
      location: eventItem.location || "",
    });
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingItem || !editForm.name.trim()) return;
    setSavingEdit(true);
    try {
      const { data } = await api.patch(`/events/${editingItem.id}`, {
        name: editForm.name.trim(),
        description: editForm.description,
        date: editForm.date || null,
        location: editForm.location,
      });
      setEvents((prev) => prev.map((item) => (item.id === editingItem.id ? { ...item, ...data } : item)));
      toast.success("Nama & detail acara berhasil diperbarui");
      setEditingItem(null);
    } catch (err) {
      toast.error(formatApiError(err.response?.data?.detail) || "Gagal memperbarui acara");
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-8 py-7 sm:py-12">
      {/* Header */}
      <div className="mb-7 sm:mb-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] sm:text-[12px] text-ink-faint mb-2">Katalog Acara Kampus</div>
          <h1 className="text-[26px] sm:text-[40px] font-normal leading-[1.15] tracking-[-0.025em] text-ink">
            Daftar <span className="text-ink-faint">Acara</span>
          </h1>
          <p className="text-[13.5px] sm:text-[14px] text-ink-secondary mt-2">
            Daftar dokumentasi kegiatan, wisuda, seminar, dan agenda universitas.
          </p>
        </div>

        {canCreate && (
          <button
            onClick={() => setOpen(!open)}
            data-testid="toggle-create-event"
            className="cta-btn-dark w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-[13.5px] cursor-pointer"
          >
            <Plus className="size-4" />
            {open ? "Tutup Form" : "Buat Acara Baru"}
          </button>
        )}
      </div>

      {/* Form Tambah Acara */}
      {open && canCreate && (
        <div className="mb-10">
          <StackedCard accent="steel" category="Buat Agenda" meta="BARU" bodyClassName="p-6 sm:p-7">
            <form onSubmit={create} className="space-y-4" data-testid="create-event-form">
              <div className="grid md:grid-cols-2 gap-4">
                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    Nama Acara
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="misal: Wisuda Sarjana Angkatan 2026"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full px-3.5 py-2 text-[14px]"
                    data-testid="event-name-input"
                  />
                </div>

                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    Lokasi
                  </label>
                  <input
                    type="text"
                    placeholder="misal: Auditorium Gedung Rektorat"
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    className="w-full px-3.5 py-2 text-[14px]"
                    data-testid="event-location-input"
                  />
                </div>

                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    Tanggal Pelaksanaan
                  </label>
                  <input
                    type="date"
                    value={form.date}
                    onChange={(e) => setForm({ ...form, date: e.target.value })}
                    className="w-full px-3.5 py-2 text-[14px]"
                    data-testid="event-date-input"
                  />
                </div>

                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1.5">
                    Deskripsi Singkat
                  </label>
                  <input
                    type="text"
                    placeholder="misal: Dokumentasi foto resmi & candid"
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    className="w-full px-3.5 py-2 text-[14px]"
                    data-testid="event-desc-input"
                  />
                </div>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  data-testid="submit-create-event"
                  className="cta-btn-dark px-5 py-2 text-[13.5px] cursor-pointer"
                >
                  Simpan Acara
                </button>
              </div>
            </form>
          </StackedCard>
        </div>
      )}

      {/* Grid Acara (Cofounder 3-column Stacked Paper Cards) */}
      {events.length === 0 ? (
        <StackedCard accent="ink" category="Agenda Kosong" meta="0 acara" bodyClassName="p-14 text-center items-center">
          <FolderKanban className="size-8 text-ink-faint mb-3" />
          <div className="text-[18px] font-medium text-ink">Belum ada acara</div>
          <p className="text-[13.5px] text-ink-secondary mt-1">
            {canCreate ? "Klik tombol 'Buat Acara Baru' untuk menambahkan agenda." : "Belum ada agenda acara yang dipublikasikan."}
          </p>
        </StackedCard>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-10" data-testid="events-grid">
          {events.map((e, i) => (
            <StackedCard
              key={e.id}
              to={`/events/${e.id}`}
              data-testid={`event-card-${e.id}`}
              accent={ACCENTS[i % ACCENTS.length]}
              category="Agenda Kampus"
              meta={`${e.photo_count} foto`}
              title={e.name}
              description={e.description || "Dokumentasi kegiatan resmi dan candid kampus."}
              footerText="Buka acara"
            >
              <div className="mt-5 pt-4 border-t border-black/[0.06] text-[12px] font-mono text-ink-faint space-y-1.5">
                {(isAdmin || (user?.role === "panitia" && e.created_by === user?.id)) && (
                  <div className="flex items-center justify-between gap-2 text-ink">
                    <div className="flex items-center gap-2 min-w-0">
                      <User className="size-3.5 shrink-0 text-ink-secondary" />
                      <span className="truncate font-medium">
                        {isAdmin
                          ? `Dibuat oleh: ${e.created_by_name || e.created_by_email || "Panitia"}`
                          : "Acara Anda"}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(evObj) => openEditModal(evObj, e)}
                        data-testid={`edit-event-${e.id}`}
                        title="Edit nama & detail acara"
                        className="size-7 rounded-[7px] border border-black/[0.1] bg-white text-ink-secondary hover:bg-paper hover:text-ink grid place-items-center cursor-pointer"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={deletingId === e.id}
                          onClick={(evObj) => handleDeleteEvent(evObj, e)}
                          data-testid={`delete-event-${e.id}`}
                          title="Hapus acara beserta fotonya"
                          className="size-7 rounded-[7px] border border-black/[0.1] bg-white text-ink-secondary hover:bg-blue-50 hover:text-blue-600 hover:border-blue-200 grid place-items-center disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {e.location && (
                  <div className="flex items-center gap-2">
                    <MapPin className="size-3.5 shrink-0" />
                    <span className="truncate">{e.location}</span>
                  </div>
                )}
                {e.date && (
                  <div className="flex items-center gap-2">
                    <Calendar className="size-3.5 shrink-0" />
                    <span>{e.date}</span>
                  </div>
                )}
              </div>
            </StackedCard>
          ))}
        </div>
      )}

      {editingItem && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-[16px] border border-black/[0.12] shadow-xl p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-black/[0.06]">
              <h3 className="text-[17px] font-medium text-ink">Edit Acara</h3>
              <button
                type="button"
                data-android-dismiss=""
                aria-label="Tutup"
                onClick={() => setEditingItem(null)}
                className="size-8 rounded-full hover:bg-black/[0.06] grid place-items-center text-ink-secondary cursor-pointer"
              >
                <X className="size-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3.5">
              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1">
                  Nama Acara *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full px-3.5 py-2 text-[14px] bg-white"
                  data-testid="modal-edit-event-name"
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1">
                    Lokasi
                  </label>
                  <input
                    type="text"
                    value={editForm.location}
                    onChange={(e) => setEditForm({ ...editForm, location: e.target.value })}
                    className="w-full px-3.5 py-2 text-[14px] bg-white"
                  />
                </div>
                <div>
                  <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1">
                    Tanggal
                  </label>
                  <input
                    type="date"
                    value={editForm.date}
                    onChange={(e) => setEditForm({ ...editForm, date: e.target.value })}
                    className="w-full px-3.5 py-2 text-[14px] bg-white"
                  />
                </div>
              </div>
              <div>
                <label className="font-mono text-[11px] uppercase tracking-wider text-ink-secondary block mb-1">
                  Deskripsi Singkat
                </label>
                <input
                  type="text"
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  className="w-full px-3.5 py-2 text-[14px] bg-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="cta-btn-light px-4 py-2 text-[13px] cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="cta-btn-dark px-5 py-2 text-[13px] disabled:opacity-50 cursor-pointer"
                >
                  {savingEdit ? "Menyimpan..." : "Simpan Perubahan"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
