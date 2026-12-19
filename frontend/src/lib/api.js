import { isAndroid } from "@/mobile/platform";
import axios from "axios";

const isBrowser = typeof window !== "undefined";
// Mode dev (start.ps1): frontend di port 3000, backend di port 8000 pada komputer yang sama.
// Berlaku untuk localhost maupun IP WiFi laptop (misal 192.168.1.5:3000 dibuka dari HP),
// supaya HP yang satu jaringan otomatis memanggil backend di 192.168.1.5:8000.
const isLocalDev3000 = isBrowser && window.location.port === "3000";

const ENV_BACKEND_URL = (
  process.env.REACT_APP_BACKEND_URL || "https://20.205.112.14.sslip.io"
).trim().replace(/\/+$/, "");

const BACKEND_URL = isLocalDev3000
  ? `${window.location.protocol}//${window.location.hostname}:8000`
  : ENV_BACKEND_URL || "https://20.205.112.14.sslip.io";

export const API_BASE = `${BACKEND_URL}/api`;
export const UPLOADS_BASE = `${BACKEND_URL}`;

export function fileSrc(url, width) {
  if (!url) return "";
  // Preserve externally hosted thumbnails without attaching a FODOC token.
  if (/^https?:\/\//i.test(url)) return url;
  const t = localStorage.getItem("fodoc_token");
  const params = new URLSearchParams();
  if (t) params.set("auth", t);
  if (width) params.set("w", String(width));
  const qs = params.toString();
  const sep = url.includes("?") ? "&" : "?";
  return `${BACKEND_URL}${url}${qs ? `${sep}${qs}` : ""}`;
}

const api = axios.create({
  baseURL: API_BASE,
  withCredentials: !isAndroid,
  ...(isAndroid && { timeout: 60000 }),
});

// Mirror token in header too so cross-domain cookies that get stripped still work.
api.interceptors.request.use((config) => {
  const t = localStorage.getItem("fodoc_token");
  if (t) config.headers.Authorization = `Bearer ${t}`;
  return config;
});

export function formatApiError(detail) {
  if (detail == null) return "Terjadi kesalahan, coba lagi.";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail))
    return detail.map((e) => (e && typeof e.msg === "string" ? e.msg : JSON.stringify(e))).join(" ");
  if (detail && typeof detail.msg === "string") return detail.msg;
  return String(detail);
}

export default api;
