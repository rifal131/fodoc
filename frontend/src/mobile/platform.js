import { toast } from "sonner";

export const isAndroid = process.env.REACT_APP_ANDROID === "true";

// Filled in by android/web.gradle from android/app/build.gradle.
export const appVersion = {
  code: Number(process.env.REACT_APP_ANDROID_VERSION_CODE || 0),
  name: process.env.REACT_APP_ANDROID_VERSION_NAME || "",
};

// Public website that hosts /app/android.json and the latest APK.
export const WEB_URL = (process.env.REACT_APP_WEB_URL || "https://fodoc.app").replace(/\/+$/, "");

// Lets the Android app show "foto baru" notifications while it is closed (see PhotoNotifier.java).
export function syncNative(payload) {
  if (isAndroid && window.FodocSession) window.FodocSession.postMessage(JSON.stringify(payload));
}

export function saveDocument(payload) {
  if (!window.FodocFiles) {
    toast.error("Perbarui Android System WebView untuk menyimpan berkas.");
    return;
  }
  window.FodocFiles.postMessage(JSON.stringify(payload));
}

export function homePath(user) {
  if (!user) return "/";
  if (user.role === "admin") return "/admin";
  if (user.role === "panitia") return "/panitia";
  return "/dashboard";
}
