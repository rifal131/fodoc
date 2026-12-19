import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft, ChevronDown, ChevronUp, Download, Heart, ImageOff, Minus, Plus,
  ScanFace, Trash2, UserX, RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { isAndroid, saveDocument } from "@/mobile/platform";
import { useAuth } from "@/context/AuthContext";
import api, { fileSrc, formatApiError } from "@/lib/api";
import { isPenggunaFoto } from "@/lib/roles";
import { usePhotoZoom, MAX_ZOOM, MIN_ZOOM } from "./usePhotoZoom";
import "./PhotoViewer.css";

const statusLabels = { queued: "Dalam antrean", processing: "Diproses", done: "Selesai", failed: "Gagal" };

function FaceBoxes({ data, matches, student, user, size }) {
  const width = data.image_width || size.width;
  const height = data.image_height || size.height;
  const byFace = new Map(matches.map((m) => [m.face_id, m]));
  return (
    <svg className="pv-boxes" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {(data.faces || []).map((face) => {
        if (face.box?.length !== 4) return null;
        const [left, top, right, bottom] = face.box;
        const match = byFace.get(face.face_id);
        const recognized = student ? face.is_me || !!match : face.status === "COCOK" || match?.status === "COCOK";
        const label = student ? user.name : match?.name || face.top1_name;
        const fontSize = Math.max(width, height) / 39;
        return (
          <g key={face.face_id} data-testid={`face-box-${face.face_id}`}>
            <rect x={left} y={top} width={right - left} height={bottom - top}
              fill="none" stroke={recognized ? "#62c4ff" : "#fff"} strokeWidth={recognized ? 3 : 2}
              strokeDasharray={recognized ? undefined : "6 4"} vectorEffect="non-scaling-stroke" />
            {recognized && label && (
              <text x={left} y={top > fontSize * 1.5 ? top - fontSize * 0.3 : top + fontSize}
                fontSize={fontSize} stroke="#102f57" strokeWidth={fontSize * 0.2} paintOrder="stroke" fill="white">
                {label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function PhotoStage({ url, preview, name, overlays, retry }) {
  const [size, setSize] = useState(null);
  const [fullReady, setFullReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const { handlers, scale, transform, zoom, reset } = usePhotoZoom(size ? size.width / size.height : 1);

  const loaded = async (event, original) => {
    const image = event.currentTarget;
    if (original && image.decode) {
      try { await image.decode(); }
      catch { if (!image.naturalWidth) return; }
      if (!image.isConnected) return;
    }
    const dimensions = { width: image.naturalWidth, height: image.naturalHeight };
    setSize((prior) => (original || !prior) ? dimensions : prior);
    if (original) setFullReady(true);
  };

  return (
    <>
      <div className="pv-stage" data-testid="photo-stage" data-zoom={scale.toFixed(3)} {...handlers}>
        <div className="pv-transform" style={{ transform }}>
          {preview && !previewFailed && !fullReady && (
            <img src={preview} alt="" draggable={false} data-testid="photo-preview"
              onLoad={(e) => loaded(e, false)} onError={() => setPreviewFailed(true)} />
          )}
          {url && !failed && (
            <img className={fullReady ? "" : "pv-pending"} src={fileSrc(url)}
              alt={name} draggable={false} decoding="async" fetchPriority="high"
              onLoad={(e) => loaded(e, true)} onError={() => setFailed(true)}
              data-testid="photo-original" />
          )}
          {size && overlays && <FaceBoxes {...overlays} size={size} />}
        </div>
        {(!preview || previewFailed) && !size && !failed && !retry && <span className="pv-wait" role="status">Memuat foto…</span>}
      </div>
      {(failed || retry) && (
        <div className="pv-warning" role="alert">
          <ImageOff size={18} />{size ? "Foto asli belum tersedia." : "Foto belum bisa dibuka."}
          <button onClick={() => { setFailed(false); setPreviewFailed(false); retry?.(); }}>Coba lagi</button>
        </div>
      )}
      <div className="pv-tools" role="group" aria-label="Ukuran foto">
        <button onClick={() => zoom(0.8)} disabled={scale <= MIN_ZOOM} aria-label="Perkecil foto"><Minus /></button>
        <button className="pv-reset" onClick={reset} aria-label="Kembalikan ukuran foto" title="Ukuran awal (0)">
          {Math.round(scale * 100)}% {scale !== 1 && <RotateCcw size={13} />}
        </button>
        <button onClick={() => zoom(1.25)} disabled={scale >= MAX_ZOOM} aria-label="Perbesar foto"><Plus /></button>
      </div>
    </>
  );
}

export default function PhotoViewer({
  photoId, photo, eventName, previewWidth, favorite, onFavorite, onClose, onNotMyPhoto,
  canDelete = false, onDeleted,
}) {
  const { user } = useAuth();
  const opener = useRef(document.activeElement);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // Face boxes are visible as soon as a photo opens; the ScanFace button still hides them.
  const [boxes, setBoxes] = useState(true);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [notice, setNotice] = useState("");
  const student = isPenggunaFoto(user.role);
  const source = photo?.url || (photo?.stored_filename ? "/api/files/" + photo.stored_filename : detail?.url);
  const title = photo?.event_name || eventName || detail?.original_filename || "Foto acara";
  const thumbnail = source ? fileSrc(source, previewWidth || 420) : "";
  const matches = (detail?.matches || []).filter((match) => !student ||
    (match.status === "COCOK" && match.user_id === user.id));

  // The gallery already has a usable image. Request metadata independently
  // and keep the fitted preview on screen until the original is decoded.
  useEffect(() => {
    const controller = new AbortController();
    api.get("/photos/" + photoId, { signal: controller.signal, timeout: 20000 })
      .then(({ data }) => { if (!controller.signal.aborted) setDetail(data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [photoId, attempt]);

  const retry = () => {
    setError(false);
    setAttempt((n) => n + 1);
  };
  const remove = async () => {
    const message = canDelete ? "Hapus foto ini secara permanen dari acara dan semua galeri?"
      : "Tandai sebagai bukan foto Anda dan keluarkan dari galeri pribadi?";
    if (!window.confirm(message)) return;
    setBusy(true);
    setNotice("");
    try {
      if (canDelete) {
        await api.delete("/photos/" + photoId);
        onDeleted?.(photoId);
      } else {
        await api.post("/photos/" + photoId + "/not-me");
        onNotMyPhoto?.(photoId);
      }
      toast.success(canDelete ? "Foto berhasil dihapus." : "Foto dikeluarkan dari galeri Anda.");
      onClose();
    } catch (err) {
      setNotice(formatApiError(err.response?.data?.detail));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!source || downloading) return;
    const name = detail?.original_filename || photo?.original_filename || "foto_fodoc_" + photoId.slice(0, 8) + ".jpg";
    const url = new URL(fileSrc(source));
    url.searchParams.set("dl", "1");
    url.searchParams.set("filename", name);
    if (isAndroid) return saveDocument({ url: url.href, name });
    setDownloading(true);
    setNotice("");
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      const link = document.createElement("a");
      const objectUrl = URL.createObjectURL(await res.blob());
      link.href = objectUrl;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    } catch {
      setNotice("Gagal mengunduh foto asli. Periksa koneksi dan coba lagi.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="pv-overlay" />
        <Dialog.Content className="pv-viewer" data-testid="photo-viewer" aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            opener.current?.focus?.({ preventScroll: true });
          }}>
          <Dialog.Title className="sr-only">Pratinjau {title}</Dialog.Title>
          <div className="pv-image">
            {thumbnail && <div className="pv-backdrop" aria-hidden="true"
              style={{ backgroundImage: "url(" + JSON.stringify(thumbnail) + ")" }} />}
            <PhotoStage url={source} preview={thumbnail} name={title} retry={!source && error ? retry : null}
              overlays={boxes && detail ? { data: detail, matches, user, student } : null} />
            <div className="pv-actions">
              <Dialog.Close data-testid="photo-viewer-close" data-android-dismiss="" aria-label="Tutup pratinjau">
                <ArrowLeft />
              </Dialog.Close>
              {onFavorite && (
                <button onClick={onFavorite} aria-pressed={favorite} aria-label={favorite ? "Hapus dari favorit" : "Tambah ke favorit"}>
                  <Heart fill={favorite ? "currentColor" : "none"} />
                </button>
              )}
              {!!detail?.faces?.length && (
                <button onClick={() => setBoxes(!boxes)} aria-pressed={boxes} title="Kotak wajah"
                  aria-label={boxes ? "Sembunyikan kotak wajah" : "Tampilkan kotak wajah"}>
                  <ScanFace />
                </button>
              )}
              <button onClick={download} disabled={!source || downloading} className="pv-download">
                <Download /> <span>{downloading ? "Mengunduh…" : "Unduh Asli"}</span>
              </button>
            </div>
          </div>
          <section className={"pv-sheet" + (expanded ? " pv-expanded" : "")}>
            <button className="pv-toggle" aria-expanded={expanded} aria-controls="photo-info"
              onClick={() => setExpanded(!expanded)}>
              {expanded ? "Tutup detail" : "Detail foto"}
              {expanded ? <ChevronDown /> : <ChevronUp />}
            </button>
            <h2>{title}</h2>
            {notice && <p role="alert">{notice}</p>}
            <div hidden={!expanded} id="photo-info" className="pv-scroll">
              {!detail && !error && <p>Memuat informasi foto…</p>}
              {error && <p role="alert">Detail belum bisa dimuat. <button onClick={retry}>Coba lagi</button></p>}
              {detail && (
                <>
                  <dl>
                    {detail.original_filename && <div><dt>Nama berkas</dt><dd>{detail.original_filename}</dd></div>}
                    {detail.image_width && detail.image_height ? <div><dt>Resolusi</dt><dd>{detail.image_width} × {detail.image_height} px</dd></div> : null}
                    <div><dt>Status</dt><dd>{statusLabels[detail.status] || detail.status || "–"}</dd></div>
                    <div><dt>Wajah terdeteksi</dt><dd>{detail.face_count ?? 0}</dd></div>
                    <div><dt>{student ? "Wajah Anda" : "Pengguna cocok"}</dt>
                      <dd>{student ? (matches.length ? "Cocok" : "Belum terkonfirmasi") : detail.match_count ?? 0}</dd>
                    </div>
                    <div><dt>Kondisi cahaya</dt><dd>{detail.condition || "Normal"}</dd></div>
                    <div><dt>Restorasi adaptif</dt><dd>{detail.used_restoration ? "Aktif" : "Tidak"}</dd></div>
                  </dl>
                  {matches.map((match) => (
                    <div className="pv-match" key={match.face_id}>
                      <span>{match.name} {match.nim && <small>{match.nim}</small>}</span>
                      <strong>{(match.similarity * 100).toFixed(1)}% cocok</strong>
                    </div>
                  ))}
                </>
              )}
              {(canDelete || (student && onNotMyPhoto)) && (
                <button disabled={busy} className="pv-remove" onClick={remove}
                  data-testid={canDelete ? "delete-photo-viewer-button" : "not-my-photo-button"}>
                  {canDelete ? <Trash2 /> : <UserX />}
                  {busy ? "Memproses…" : canDelete ? "Hapus Foto" : "Bukan Foto Saya"}
                </button>
              )}
            </div>
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
