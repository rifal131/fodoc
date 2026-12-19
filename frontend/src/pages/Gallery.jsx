import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { ArrowUpRight, Check, Heart, Images, LayoutGrid, Library, ChevronLeft, ChevronRight } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import api, { fileSrc } from "@/lib/api";
import PhotoViewer from "@/components/PhotoViewer";
import "./Gallery.css";

const albumId = (photo) => photo.event_id || "general";
const albumName = (photo) => photo.event_name || "Acara Kampus";
const galleryModes = [
  ["photos", LayoutGrid, "Foto"],
  ["albums", Library, "Album"],
  ["favorites", Heart, "Favorit"],
];

function Thumbnail({ photo, eager, width = 420 }) {
  const [failed, setFailed] = useState(false);
  if (failed || !photo.url) return <span className="fg-missing"><Images size={22} /> Foto tidak tersedia</span>;
  return <img src={fileSrc(photo.url, width)} alt="" loading={eager ? "eager" : "lazy"}
    decoding="async" onError={() => setFailed(true)} />;
}

const AlbumStrip = memo(function AlbumStrip({ albums, active, onSelect, photos }) {
  const scroll = (e, direction) => {
    const strip = e.currentTarget.closest("section").querySelector(".fg-strip");
    strip.scrollBy({ left: direction * strip.clientWidth * 0.8, behavior: "smooth" });
  };
  return (
    <section aria-label="Filter album">
      <div className="fg-label">
        <h2>Album acara</h2>
        <div className="fg-scroll">
          <button aria-label="Album sebelumnya" onClick={(e) => scroll(e, -1)}><ChevronLeft /></button>
          <button aria-label="Album berikutnya" onClick={(e) => scroll(e, 1)}><ChevronRight /></button>
        </div>
      </div>
      <div className="fg-strip">
        {[{ id: "all", name: "Semua foto", items: photos }, ...albums].map((album) => (
          <button key={album.id} aria-pressed={active === album.id}
            onClick={() => onSelect(album.id)} title={album.name}>
            <span className={"fg-cover" + (album.id === "all" && photos.length >= 3 ? " fg-mosaic" : "")}>
              {album.id === "all" && photos.length >= 3
                ? photos.slice(0, 3).map((p) => <Thumbnail key={p.id} photo={p} width={224} />)
                : <Thumbnail photo={album.items[0]} width={224} />}
              {active === album.id && <span><Check size={13} strokeWidth={3} /></span>}
            </span>
            <span className="fg-name">{album.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
});

function Favorite({ active, toggle }) {
  return (
    <button className="fg-heart" onClick={toggle} aria-pressed={active}
      aria-label={active ? "Hapus dari favorit" : "Tambah ke favorit"}>
      <Heart size={18} fill={active ? "currentColor" : "none"} />
    </button>
  );
}

// Opening a photo must not rebuild hundreds of thumbnails before the dialog can paint.
const PhotoGrid = memo(function PhotoGrid({ items, favorites, toggleFavorite, onOpen }) {
  return (
    <div className="fg-grid" data-testid="gallery-grid">
      {items.map((photo, index) => (
        <article key={photo.id} className="fg-tile">
          <button className="fg-open" data-testid={`gallery-photo-${photo.id}`}
            aria-label={`Buka foto ${index + 1}, ${albumName(photo)}`} onClick={() => onOpen(photo.id)}>
            <Thumbnail photo={photo} eager={index < 4} />
            <span className="fg-caption">{albumName(photo)}</span>
          </button>
          <Favorite active={favorites.has(photo.id)} toggle={() => toggleFavorite(photo.id)} />
        </article>
      ))}
    </div>
  );
});

export default function Gallery() {
  const { user } = useAuth();
  const storageKey = "fodoc_favorites_" + user.id;
  const [favorites, setFavorites] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(storageKey) || "[]")); }
    catch { return new Set(); }
  });
  const { state } = useLocation();
  const [params, setParams] = useSearchParams();
  const [photos, setPhotos] = useState([]);
  const [selected, setSelected] = useState(null);
  const [album, setAlbum] = useState("all");
  const [mode, setMode] = useState("photos");
  const [status, setStatus] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  const photoId = selected || params.get("photoId");
  const fromLink = state?.preview?.id === photoId && state.preview.url ? state.preview : null;

  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    api.get("/me/gallery", { signal: controller.signal }).then(({ data }) => {
      setPhotos(data);
      setStatus("ready");
    }).catch(() => { if (!controller.signal.aborted) setStatus("failed"); });
    return () => controller.abort();
  }, [attempt]);

  const albums = useMemo(() => {
    const groups = new Map();
    for (const photo of photos) {
      const id = albumId(photo);
      if (!groups.has(id)) groups.set(id, { id, name: albumName(photo), items: [] });
      groups.get(id).items.push(photo);
    }
    return [...groups.values()];
  }, [photos]);

  const current = albums.find((a) => a.id === album);
  const shown = useMemo(() => mode === "favorites"
    ? photos.filter((p) => favorites.has(p.id)) : current?.items || photos, [mode, photos, favorites, current]);
  const opened = photoId ? photos.find((p) => p.id === photoId) : null;
  const toggleFavorite = useCallback((id) => {
    const next = new Set(favorites);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFavorites(next);
    try { localStorage.setItem(storageKey, JSON.stringify([...next])); }
    catch { /* Keep the in-memory selection if device storage is unavailable. */ }
  }, [favorites, storageKey]);
  const close = () => {
    setSelected(null);
    if (params.has("photoId")) {
      const next = new URLSearchParams(params);
      next.delete("photoId");
      setParams(next, { replace: true, state: null });
    }
  };

  return (
    <div className="fg-gallery" data-testid="gallery-page">
      <div className="fg-heading">
        <h1>Galeri pribadi</h1>
        <span data-testid="gallery-count">{mode === "albums" ? albums.length + " album" : shown.length + " foto"}</span>
      </div>
      <nav className="fg-modes" aria-label="Tampilan galeri">
        {galleryModes.map(([key, Icon, label]) => (
          <button key={key} onClick={() => { setMode(key); setAlbum("all"); }} aria-pressed={mode === key}>
            <Icon size={17} />{label}
          </button>
        ))}
      </nav>
      {status === "failed" ? (
        <div className="fg-empty" role="alert">
          <p>Galeri belum bisa dimuat.</p>
          <button onClick={() => setAttempt((n) => n + 1)}>Coba lagi</button>
        </div>
      ) : status === "loading" ? (
        <div className="fg-grid" aria-label="Memuat galeri" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => <div className="fg-tile" key={i} />)}
        </div>
      ) : !shown.length ? (
        <div className="fg-empty">
          {mode === "favorites" ? <Heart /> : <Images />}
          <h2>{mode === "favorites" ? "Belum ada favorit" : "Belum ada foto"}</h2>
          <p>{mode === "favorites" ? "Ketuk ikon hati pada foto untuk menyimpannya di perangkat ini."
            : "Foto acara yang cocok dengan wajah Anda akan muncul di sini."}</p>
        </div>
      ) : mode === "albums" ? (
        <div className="fg-albums">
          {albums.map((item) => (
            <button key={item.id} className="fg-album" onClick={() => { setAlbum(item.id); setMode("photos"); }}>
              <div className="fg-collage" data-size={Math.min(3, item.items.length)}>
                {item.items.slice(0, 3).map((p) => <Thumbnail key={p.id} photo={p} />)}
              </div>
              <div className="fg-summary">
                <span><strong>{item.name}</strong><small>{item.items.length} foto</small></span>
                <ArrowUpRight size={18} />
              </div>
            </button>
          ))}
        </div>
      ) : (
        <>
          {mode === "photos" && <AlbumStrip photos={photos} albums={albums} active={current?.id || "all"} onSelect={setAlbum} />}
          <PhotoGrid items={shown} favorites={favorites} toggleFavorite={toggleFavorite} onOpen={setSelected} />
        </>
      )}
      {photoId && (
        <PhotoViewer key={photoId} photoId={photoId} photo={opened || fromLink}
          previewWidth={fromLink ? state.width : 420}
          favorite={favorites.has(photoId)} onFavorite={() => toggleFavorite(photoId)}
          onClose={close} onNotMyPhoto={(id) => {
            if (favorites.has(id)) toggleFavorite(id);
            setPhotos((items) => items.filter((p) => p.id !== id));
          }} />
      )}
    </div>
  );
}
