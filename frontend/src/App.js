import { isAndroid } from "@/mobile/platform";
import { MobileLayout, Account, Welcome } from "@/mobile/MobileLayout";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "sonner";
import "@/App.css";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { NotificationProvider } from "@/context/NotificationContext";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import Protected from "@/components/Protected";
import Landing from "@/pages/Landing";
import Login from "@/pages/Login";
import Register from "@/pages/Register";
import ForgotPassword from "@/pages/ForgotPassword";
import Dashboard from "@/pages/Dashboard";
import Enroll from "@/pages/Enroll";
import Gallery from "@/pages/Gallery";
import Notifications from "@/pages/Notifications";
import Events from "@/pages/Events";
import EventDetail from "@/pages/EventDetail";
import Admin from "@/pages/Admin";
import PanitiaDashboard from "@/pages/PanitiaDashboard";
import VerificationQueue from "@/pages/VerificationQueue";
import Team from "@/pages/Team";
import { PENGGUNA_FOTO } from "@/lib/roles";

function HomeRouter() {
  const { loading } = useAuth();
  if (loading) return null;
  return isAndroid ? <Welcome /> : <Landing />;
}

function WebLayout({ children }) {
  return (
    <div className="min-h-screen flex flex-col bg-paper text-ink overflow-x-clip">
      <Navbar />
      <main className="flex-1 w-full min-w-0">{children}</main>
      <Footer />
    </div>
  );
}

const Layout = isAndroid ? MobileLayout : WebLayout;

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <NotificationProvider>
          <Layout>
            <Routes>
              <Route path="/" element={<HomeRouter />} />
              {isAndroid && <Route path="/account" element={<Protected><Account /></Protected>} />}
              <Route path="/team" element={<Team />} />
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/lupa-password" element={<ForgotPassword />} />

              <Route path="/dashboard" element={<Protected roles={PENGGUNA_FOTO}><Dashboard /></Protected>} />
              <Route path="/enroll" element={<Protected roles={PENGGUNA_FOTO}><Enroll /></Protected>} />
              <Route path="/gallery" element={<Protected roles={PENGGUNA_FOTO}><Gallery /></Protected>} />
              <Route path="/notifications" element={<Protected roles={PENGGUNA_FOTO}><Notifications /></Protected>} />

              <Route path="/panitia" element={<Protected roles={["panitia", "admin"]}><PanitiaDashboard /></Protected>} />
              <Route path="/verification" element={<Protected roles={PENGGUNA_FOTO}><VerificationQueue /></Protected>} />
              <Route path="/events" element={<Protected roles={[...PENGGUNA_FOTO, "panitia", "admin"]}><Events /></Protected>} />
              <Route path="/events/:id" element={<Protected roles={[...PENGGUNA_FOTO, "panitia", "admin"]}><EventDetail /></Protected>} />

              <Route path="/admin" element={<Protected roles={["admin"]}><Admin /></Protected>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Layout>
          <Toaster position={isAndroid ? "top-center" : "bottom-right"} richColors closeButton />
        </NotificationProvider>
      </BrowserRouter>
    </AuthProvider>
  );
}
