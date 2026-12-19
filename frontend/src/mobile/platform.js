import { toast } from "sonner";

export const isAndroid = process.env.REACT_APP_ANDROID === "true";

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
