import { useEffect, useState } from "react";
import { Link, NavLink, Navigate, useLocation, useNavigate } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, Bell, CalendarDays, ChevronRight, CircleUserRound,
  House, ImagePlus, Images, LogOut, MapPin, ScanFace, UsersRound, WifiOff,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useNotifications } from "@/context/NotificationContext";
import { isPenggunaFoto, userRoleLabel } from "@/lib/roles";
import { homePath } from "./platform";
import UpdatePrompt from "./UpdatePrompt";
import "./mobile.css";

const photoTabs = [
  ["/dashboard", House, "Beranda"],
  ["/gallery", Images, "Galeri"],
  ["/enroll", ScanFace, "Wajah"],
  ["/verification", ImagePlus, "Konfirmasi"],
];
const account = ["/account", CircleUserRound, "Akun"];

function Wordmark() {
  return <img className="fd-logo" src="/images/fodoc-logo-full.png" alt="FODOC" />;
}

export function Welcome() {
  const { user } = useAuth();
  if (user) return <Navigate to={homePath(user)} replace />;
  return (
    <section className="fd-welcome">
      <div className="fd-campus">
        <img src="/images/umb-hero.jpg" alt="Ilustrasi gedung Universitas Mercu Buana" />
        <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
        <span><MapPin size={15} /> Universitas Mercu Buana</span>
      </div>
      <div className="fd-intro">
        <h1>Foto kampusmu,<br /><em>langsung ketemu.</em></h1>
        <p>Verifikasi wajahmu sekali. FODOC akan menemukan fotomu dari berbagai acara kampus dan menyimpannya di galeri pribadi.</p>
      </div>
      <div className="fd-start">
        <Link className="fd-primary" to="/login" data-testid="hero-cta-login">Masuk <ArrowRight size={19} /></Link>
        <p>Belum punya akun? <Link to="/register" data-testid="hero-cta-primary">Daftar sekarang</Link></p>
      </div>
    </section>
  );
}

export function Account() {
  const { user, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    await logout();
  };
  return (
    <section className="fd-page">
      <h1>Akun saya</h1>
      <div className="fd-identity">
        <span>{user.name?.trim().at(0)?.toUpperCase()}</span>
        <div>
          <h2>{user.name}</h2>
          <p>{user.email}</p>
          <strong>{userRoleLabel(user)}{user.role === "mahasiswa" && user.nim && " · " + user.nim}</strong>
        </div>
      </div>
      {isPenggunaFoto(user.role) && (
        <Link className="fd-row" to="/enroll"><ScanFace /> Verifikasi wajah <ChevronRight /></Link>
      )}
      <Link className="fd-row" to="/team"><UsersRound /> Tim FODOC <ChevronRight /></Link>
      <button className="fd-row fd-logout" onClick={signOut} disabled={busy} data-testid="logout-button">
        <LogOut /> {busy ? "Sedang keluar…" : "Keluar dari akun"}
      </button>
    </section>
  );
}

export function MobileLayout({ children }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const { unread } = useNotifications();
  const [offline, setOffline] = useState(!navigator.onLine);
  const home = homePath(user);
  const photo = isPenggunaFoto(user?.role);
  const tabs = photo ? [...photoTabs, account] : [
    [home, House, "Beranda"], ["/events", CalendarDays, "Acara"], account,
  ];
  const welcome = !user && pathname === "/";
  const backPath = pathname === "/lupa-password" ? "/login" :
    pathname.startsWith("/events/") ? "/events" :
    pathname === "/team" && user ? "/account" : home;
  const nested = pathname !== home && !tabs.some(([to]) => pathname === to);
  const showTabs = user && !nested;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    const back = (event) => {
      const close = document.querySelector("[data-android-dismiss]");
      if (close) {
        event.preventDefault();
        close.click();
      } else if (pathname !== home) {
        event.preventDefault();
        navigate(backPath, { replace: true });
      }
    };
    window.addEventListener("fodoc-back", back);
    return () => window.removeEventListener("fodoc-back", back);
  }, [pathname, home, backPath, navigate]);

  useEffect(() => {
    const check = () => setOffline(!navigator.onLine);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, []);

  if (loading) return <div className="fd-splash"><Wordmark /><span>Memuat akun…</span></div>;
  return (
    <div className={"fd-app" + (showTabs ? " fd-with-tabs" : "")} data-page={pathname.split("/")[1] || "welcome"}
      style={{ "--campus": "url('/images/umb-hero.jpg')" }}>
      <header className="fd-bar">
        {nested && <Link to={backPath} replace className="fd-icon" aria-label="Kembali"><ArrowLeft size={21} /></Link>}
        <Link to={home} replace data-testid="brand-link"><Wordmark /></Link>
        {welcome ? (
          <Link to="/team" className="fd-team"><UsersRound size={17} /> Tim kami</Link>
        ) : photo && !nested ? (
          <Link to="/notifications" className="fd-icon" aria-label="Notifikasi" data-testid="notifications-bell">
            <Bell size={21} />
            {unread > 0 && <sup>{unread > 9 ? "9+" : unread}</sup>}
          </Link>
        ) : user && !nested ? <strong>{userRoleLabel(user)}</strong> : <span className="w-11" />}
      </header>
      {offline && <p className="fd-offline" role="alert"><WifiOff size={16} /> Periksa koneksi internetmu.</p>}
      <main>{children}</main>
      {showTabs && (
        <nav className="fd-tabs" aria-label="Navigasi utama">
          {tabs.map(([to, Icon, title]) => (
            <NavLink to={to} key={to} replace onClick={() => window.scrollTo(0, 0)}>
              <span><Icon size={22} strokeWidth={2} /></span>{title}
            </NavLink>
          ))}
        </nav>
      )}
      <UpdatePrompt />
    </div>
  );
}
