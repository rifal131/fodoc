import { isAndroid, syncNative } from "@/mobile/platform";
import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import api from "@/lib/api";

const AuthCtx = createContext(null);

// Sinyal "masih membuka FODOC" untuk titik status online di Admin Panel.
// Backend menganggap online bila sinyal terakhir masuk dalam 90 detik.
const HEARTBEAT_MS = 30000;

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null); // null = loading | false = anon | obj = authed
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      if (isAndroid && !localStorage.getItem("fodoc_token")) {
        setUser(false);
        return;
      }
      const { data } = await api.get("/auth/me", isAndroid ? { timeout: 10000 } : undefined);
      setUser(data);
    } catch {
      setUser(false);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Android: hand the session to the app so it can check for new photos in the background.
  useEffect(() => {
    if (!isAndroid || loading) return;
    syncNative(user
      ? { type: "session", token: localStorage.getItem("fodoc_token") || "", role: user.role, id: user.id }
      : { type: "session", token: "" });
  }, [user, loading]);

  const userId = user ? user.id : null;
  const leaving = useRef(false);
  useEffect(() => {
    if (!userId) return undefined;
    leaving.current = false;
    let stopped = false;
    let lastSent = 0;
    const beat = () => {
      if (stopped || leaving.current) return;
      if (Date.now() - lastSent < 5000) return; // fokus + pindah tab bisa terpicu bersamaan
      lastSent = Date.now();
      api.post("/presence/heartbeat").catch(() => {});
    };
    const onBack = () => {
      if (document.visibilityState === "visible") beat();
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [userId]);

  const login = async (email, password) => {
    const { data } = await api.post("/auth/login", { email, password });
    if (data.access_token) localStorage.setItem("fodoc_token", data.access_token);
    setUser(data.user);
    return data.user;
  };

  const register = async (payload) => {
    const { data } = await api.post("/auth/register", payload);
    if (data.pending_approval) {
      return data;
    }
    if (data.access_token) localStorage.setItem("fodoc_token", data.access_token);
    setUser(data.user);
    return data;
  };

  const logout = async () => {
    leaving.current = true; // hentikan sinyal online dulu supaya status langsung diperbarui
    try { await api.post("/auth/logout", null, isAndroid ? { timeout: 5000 } : undefined); } catch {}
    localStorage.removeItem("fodoc_token");
    setUser(false);
  };

  return (
    <AuthCtx.Provider value={{ user, loading, login, register, logout, refresh }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
