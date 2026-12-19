import { useEffect, useState } from "react";
import { Download, Sparkles } from "lucide-react";
import { appVersion, WEB_URL } from "./platform";

const MANIFEST = WEB_URL + "/app/android.json";
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const laterKey = (code) => "fodoc_update_later_" + code;

// Only accept an APK served from the FODOC website itself.
function apkUrl(value) {
  try {
    const url = new URL(value || "/app/FODOC.apk", WEB_URL + "/");
    return url.protocol === "https:" && url.host === new URL(WEB_URL).host ? url.href : null;
  } catch {
    return null;
  }
}

async function fetchRelease() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(MANIFEST + "?t=" + Date.now(), { cache: "no-store", signal: controller.signal });
    if (!response.ok) return null;
    const data = await response.json();
    const code = Number(data.versionCode);
    const url = apkUrl(data.url);
    if (!Number.isInteger(code) || code <= appVersion.code || !url) return null;
    return {
      code,
      name: String(data.versionName || code),
      url,
      notes: Array.isArray(data.notes) ? data.notes.filter((n) => typeof n === "string").slice(0, 6) : [],
      required: Number(data.minVersionCode) > appVersion.code,
    };
  } catch {
    // Offline, or the website has no manifest yet: keep using the installed version.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default function UpdatePrompt() {
  const [release, setRelease] = useState(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (!appVersion.code) return undefined;
    let last = 0;
    let alive = true;
    const check = async () => {
      if (document.visibilityState === "hidden" || Date.now() - last < CHECK_EVERY_MS) return;
      last = Date.now();
      const found = await fetchRelease();
      if (!alive || !found) return;
      if (!found.required && sessionStorage.getItem(laterKey(found.code))) return;
      setRelease(found);
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  if (!release) return null;
  const later = () => {
    sessionStorage.setItem(laterKey(release.code), "1");
    setRelease(null);
  };

  return (
    <div className="fd-update" role="dialog" aria-modal="true" aria-labelledby="fd-update-title" data-testid="update-prompt">
      <div className="fd-update-card">
        <span className="fd-update-icon"><Sparkles size={22} /></span>
        <h2 id="fd-update-title">Versi baru tersedia</h2>
        <p>
          FODOC {release.name} sudah bisa diunduh.
          {appVersion.name && <> Versi di HP kamu {appVersion.name}.</>}
          {release.required && <> Versi ini wajib dipasang agar aplikasi tetap berjalan.</>}
        </p>
        {release.notes.length > 0 && (
          <ul>{release.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        )}
        {/* MainActivity opens this link in the phone's browser, which downloads the APK. */}
        <a className="fd-primary" href={release.url} onClick={() => setStarted(true)} data-testid="update-download">
          <Download size={19} /> Unduh versi terbaru
        </a>
        {started && (
          <p className="fd-update-hint" role="status">
            Setelah unduhan selesai, buka FODOC.apk dari notifikasi lalu pilih Perbarui. Foto dan akunmu tetap aman.
          </p>
        )}
        {!release.required && (
          <button type="button" className="fd-update-later" onClick={later} data-android-dismiss>Nanti saja</button>
        )}
      </div>
    </div>
  );
}
