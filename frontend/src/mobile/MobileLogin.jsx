import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";

export default function MobileLogin({ email, setEmail, password, setPassword, submit, error, loading }) {
  const [visible, setVisible] = useState(false);
  return (
    <section className="fd-page fd-login">
      <div className="fd-login-image" />
      <h1>Selamat datang!</h1>
      <p>Masuk dengan akun FODOC yang kamu gunakan di web.</p>
      <form onSubmit={submit}>
        <label htmlFor="email">Alamat email</label>
        <div className="fd-field">
          <Mail />
          <input id="email" type="email" autoComplete="username" required value={email}
            data-testid="login-email-input" onChange={(e) => setEmail(e.target.value)}
            placeholder="nama@email.com" />
        </div>
        <label htmlFor="password">Kata sandi</label>
        <div className="fd-field">
          <LockKeyhole />
          <input id="password" type={visible ? "text" : "password"} autoComplete="current-password"
            required value={password} onChange={(e) => setPassword(e.target.value)}
            data-testid="login-password-input" placeholder="Masukkan kata sandi" />
          <button type="button" aria-label={visible ? "Sembunyikan kata sandi" : "Lihat kata sandi"}
            onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
        </div>
        <Link to="/lupa-password" state={{ email: email.trim().toLowerCase() }} data-testid="login-forgot-password-link">
          Lupa kata sandi?
        </Link>
        {error && <div className="fd-error" role="alert" data-testid="login-error">{error}</div>}
        <button className="fd-primary" disabled={loading} data-testid="login-submit-button">
          {loading ? "Memeriksa akun…" : "Masuk"} <ArrowRight size={19} />
        </button>
      </form>
      <div className="fd-start"><p>Belum punya akun? <Link to="/register">Daftar sekarang</Link></p></div>
    </section>
  );
}
