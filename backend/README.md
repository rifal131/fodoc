---
title: FODOC Backend API
emoji: 📸
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# FODOC — Foto Dokumentasi Universitas Mercu Buana (Backend API)

Backend FastAPI (Python 3.12) + MongoDB Atlas. Deteksi wajah (YOLOv11n-face, Harari) dan pengenalan wajah
(AdaFace IR-50 WebFace4M, Vikry) dipanggil lewat REST API layanan pengenalan tim (`paket_rifal`).

## Environment Variables / Secrets (di Hugging Face Space Settings)
- `MONGO_URL`: connection string MongoDB Atlas (`mongodb+srv://...`)
- `DB_NAME`: `fodoc_db`
- `JWT_SECRET`: string acak panjang (rahasia)
- `ADMIN_EMAIL`: `admin@fodoc.ac.id`
- `ADMIN_PASSWORD`: `Admin@123` (atau sandi baru Anda)
- `STORAGE_MODE`: `mongodb`
- `CORS_ORIGINS`: `https://<nama-project>.vercel.app` (atau `*`)
- Opsional SMTP Email OTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `ADMIN_NOTIFY_EMAIL`
- `RECOG_API_URL`: alamat layanan pengenalan wajah tim, mis. `http://127.0.0.1:8100`.
  Kosongkan untuk memakai pipeline lokal (mode cadangan pengembangan).
- Opsional `RECOG_API_TIMEOUT`: batas waktu permintaan ke layanan (detik, default 180).

## Integrasi layanan pengenalan wajah (paket_rifal dari Vikry)

1. Jalankan layanan di port **8100** (port 8000 sudah dipakai backend FODOC), Python 3.12:
   ```powershell
   cd paket_rifal
   py -3.12 -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements_api.txt
   uvicorn api_server:app --host 127.0.0.1 --port 8100
   ```
2. Tambahkan ke `backend/.env`: `RECOG_API_URL=http://127.0.0.1:8100`, lalu jalankan ulang backend.
3. Endpoint yang dipakai backend:
   - pendaftaran 3 pose: `POST /pengguna/{NIM}` (non-mahasiswa: `u<id akun>`)
   - foto acara (resolusi asli, di antrean latar belakang): `POST /kenali`
   - jawaban Ya / Bukan / Bukan Foto Saya: `POST /umpan-balik`
   - hapus akun: `DELETE /pengguna/{id}`
4. Status layanan dipetakan: `accept` -> COCOK, `review` -> PERLU_CEK, `tolak` dan `terlalu_kecil` -> UNKNOWN.
5. Ambang **dikunci** (accept 0,55, review 0,40, wajah acara >= 28 px, foto pendaftaran >= 112 px,
   kecerahan >= 60, ketajaman >= 30). Tidak ada aturan margin/selisih kandidat top-2.
   Admin hanya dapat mengubah `min_resolusi_foto_px` (aturan unggah).
6. Akun yang sudah mendaftar wajah sebelum mode API aktif dikirim otomatis saat backend start,
   atau lewat tombol **Sinkronkan Pendaftaran** di halaman Admin.
7. Galeri bawaan paket berisi pengguna uji `harari`, `rifal`, `vikry` yang tidak terhubung ke akun web.
   Hapus dulu agar tidak "merebut" wajah yang sama dari akun NIM:
   `curl.exe -X DELETE http://127.0.0.1:8100/pengguna/harari` (ulangi untuk `rifal` dan `vikry`).

