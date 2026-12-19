import { Link } from "react-router-dom";
import {
  ArrowRight, CalendarDays, Camera, CheckCircle2, ChevronRight,
  ImagePlus, Images, MapPin, ScanFace, UserRoundCheck,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { fileSrc } from "@/lib/api";
import { userRoleLabel } from "@/lib/roles";

function Greeting() {
  const { user } = useAuth();
  return (
    <div className="fd-greeting">
      <p>{userRoleLabel(user)}{user.role === "mahasiswa" && user.nim && " · " + user.nim}</p>
      <h1>Halo, {user.name?.trim().split(" ")[0]}!</h1>
    </div>
  );
}

function Metric({ to, icon: Icon, count, label }) {
  return (
    <Link className="fd-metric" to={to}>
      <div><Icon size={21} /> <strong>{count ?? "–"}</strong><ChevronRight size={16} /></div>
      <p>{label}</p>
    </Link>
  );
}

function AllLink({ to, children }) {
  return (
    <div className="fd-all">
      <h2>{children}</h2>
      <Link to={to}>Lihat semua <ArrowRight size={15} /></Link>
    </div>
  );
}

export function MobileDashboard({ status, gallery, pendingCount, failed, retry }) {
  const active = status?.enrolled && !status?.needs_re_enrollment;
  return (
    <section className="fd-page" data-testid="student-dashboard">
      <Greeting />
      {failed ? (
        <div className="fd-empty" role="alert">
          <p>Beranda belum bisa dimuat.</p>
          <button className="fd-primary" onClick={retry}>Coba lagi</button>
        </div>
      ) : !status ? <p className="fd-empty" role="status">Memuat koleksi…</p> : (
        <>
          <Link to="/enroll" className="fd-hero">
            {active ? <CheckCircle2 /> : <ScanFace />}
            <h2>{active ? "Wajah terverifikasi" : status.needs_re_enrollment ? "Perbarui data wajah" : "Verifikasi wajahmu"}</h2>
            <p>{active ? "Foto yang cocok akan langsung masuk ke galerimu." : "Rekam atau unggah 3 pose agar FODOC bisa menemukan fotomu."}</p>
            <span>{active ? "Perbarui wajah" : "Mulai verifikasi"} <ArrowRight size={16} /></span>
          </Link>
          <div className="fd-metrics">
            <Metric to="/gallery" icon={Images} count={gallery.length} label="Foto di galeri" />
            <Metric to="/verification" icon={UserRoundCheck} count={pendingCount} label="Perlu konfirmasi" />
          </div>
          <AllLink to="/gallery">Foto terbaru</AllLink>
          {gallery.length ? (
            <div className="fd-previews">
              {gallery.slice(0, 6).map((p) => (
                <Link key={p.id} to={"/gallery?photoId=" + p.id} state={{ preview: p, width: 280 }}>
                  <img src={fileSrc(p.url, 280)} alt={p.event_name || "Foto acara"} />
                </Link>
              ))}
            </div>
          ) : (
            <div className="fd-empty">
              <Camera size={26} />
              <h3>Belum ada foto</h3>
              <p>{active ? "Foto yang cocok akan muncul di sini setelah panitia mengunggahnya." : "Lengkapi verifikasi wajah agar fotomu bisa masuk ke galeri."}</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function OrganizerDashboard({ events, totalPhotos }) {
  return (
    <section className="fd-page">
      <Greeting />
      <Link className="fd-hero" to="/events">
        <ImagePlus />
        <h2>Dokumentasi acara</h2>
        <p>Buat album kampus dan unggah foto untuk peserta acara.</p>
        <span>Kelola acara <ArrowRight size={16} /></span>
      </Link>
      <div className="fd-metrics">
        <Metric to="/events" icon={CalendarDays} count={events.length} label="Total acara" />
        <Metric to="/events" icon={Images} count={totalPhotos} label="Foto diunggah" />
      </div>
      <AllLink to="/events">Acara terbaru</AllLink>
      {events.length === 0 && <div className="fd-empty"><CalendarDays /><h3>Belum ada acara</h3><p>Pilih Kelola acara untuk membuat album pertama.</p></div>}
      {events.slice(0, 6).map((event) => (
        <Link key={event.id} to={"/events/" + event.id} className="fd-row">
          <CalendarDays />
          <div>{event.name}<p><MapPin size={13} />{event.location || "Kampus"} · {event.photo_count || 0} foto</p></div>
          <ChevronRight />
        </Link>
      ))}
    </section>
  );
}
