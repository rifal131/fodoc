# FODOC untuk Android

Berkas yang dipasang di HP adalah [release/FODOC.apk](release/FODOC.apk). Salin APK ke HP, buka dari pengelola berkas, lalu pilih **Instal**. Gunakan Android 8 atau lebih baru dengan Android System WebView yang diperbarui.

## Server Azure

Aplikasi memakai server produksi yang sama dengan web. Gradle membaca `REACT_APP_BACKEND_URL` dari [frontend/.env.production](../frontend/.env.production) dan memasukkan nilainya ke antarmuka React dan komponen Android untuk menyimpan foto.

- Server saat ini memakai [API FODOC di Azure](https://20.205.112.14.sslip.io/api/). HP memerlukan internet. Laptop pengembang boleh dimatikan.
- Tampilan, font, modul WebAssembly dan model MediaPipe tersimpan dalam APK. Masuk, OTP, penyimpanan pose, pencocokan foto, acara dan galeri menggunakan API.
- Notifikasi diperbarui ketika aplikasi dibuka. Izin kamera diminta untuk verifikasi langsung. Pemilihan dan penyimpanan berkas memakai dialog Android.
- Jika IP atau domain server berubah, perbarui URL HTTPS produksi lalu bangun ulang APK. Alamat di berkas konfigurasi hanya memuat origin, tanpa `/api` atau garis miring di akhir. Jika server membatasi CORS, sertakan `https://appassets.androidplatform.net` di antara origin yang diizinkan.

## Build di Windows

Gunakan Node.js, dependensi frontend, JDK 17 dan Android SDK Platform 35 serta Build Tools 35.0.1. Versi Gradle sudah ditentukan oleh wrapper. Koneksi internet diperlukan saat pertama kali mengunduh dependensi dan model wajah. Bila folder `frontend/node_modules` belum tersedia, jalankan `yarn install --frozen-lockfile` di folder `frontend`.

Dari direktori utama proyek, jalankan perintah berikut di PowerShell.

```powershell
.\android\build-apk.ps1
```

Script membuat rilis, memeriksa tanda tangan APK, lalu menyalin hasilnya ke `android/release/FODOC.apk`. Untuk pengujian lokal jalankan `.\android\build-apk.ps1 -DebugBuild`. Hasil debug memiliki ID aplikasi tersendiri. Proyek juga bisa dibuka di Android Studio melalui direktori `android`.

**Penting untuk pembaruan aplikasi.** Simpan cadangan pribadi direktori `%USERPROFILE%\.android\fodoc` beserta `release.p12` dan `signing.properties`. File tersebut memuat kunci dan kata sandi. Bagikan hanya APK. Gunakan kembali kunci yang sama dan naikkan `versionCode` di `android/app/build.gradle` saat membuat pembaruan.

## Notifikasi foto baru

Mulai versi 1.3.0, aplikasi menampilkan notifikasi Android (muncul di atas layar) ketika ada foto baru yang memuat wajah pengguna, walaupun aplikasi sedang ditutup. Saat pertama kali masuk, Android 13 ke atas meminta izin notifikasi. Pilih **Izinkan**.

- Pemeriksaan berjalan di latar belakang kira-kira setiap 1 menit. Dua tugas latar belakang bergantian menjadwalkan satu sama lain, dan tugas cadangan setiap 15 menit menyalakan ulang rantai itu kalau Android sempat menghentikannya.
- Android tetap bisa menunda pemeriksaan saat HP lama diam dengan layar mati (mode Doze) atau saat aplikasi jarang dibuka. Di HP Xiaomi, Oppo, dan Vivo, atur baterai FODOC ke **Tanpa batasan** agar pemeriksaan tidak dimatikan.
- Ketika aplikasi sedang dibuka, pemberitahuan muncul sebagai kartu di dalam aplikasi, jadi tidak muncul dua kali.
- Notifikasi hanya untuk akun Mahasiswa dan Non-Mahasiswa. Pemeriksaan berhenti saat keluar akun atau saat sesi login berakhir (12 jam setelah masuk). Buka aplikasi dan masuk lagi untuk mengaktifkannya kembali.
- Ketuk notifikasi untuk membuka Galeri Pribadi.

## Merilis versi baru

Aplikasi versi 1.2.0 ke atas memeriksa `https://fodoc.app/app/android.json` setiap kali dibuka. Jika `versionCode` di sana lebih besar dari versi yang terpasang, muncul jendela **Versi baru tersedia** dengan tombol **Unduh versi terbaru**. Tombol itu membuka `https://fodoc.app/app/FODOC.apk` di browser HP. Setelah unduhan selesai, pengguna membuka berkasnya dan memilih **Perbarui**. Data akun tetap ada karena APK ditandatangani dengan kunci yang sama.

1. Naikkan `versionCode` dan `versionName` di `android/app/build.gradle`.
2. Tulis catatan perubahan di `android/release-notes.txt`, satu baris per poin.
3. Jalankan `.\android\build-apk.ps1`. Script menyalin APK ke `frontend/public/app/FODOC.apk` dan menulis `frontend/public/app/android.json`.
4. Commit dan push folder `frontend`. Setelah Vercel selesai deploy, aplikasi versi lama langsung menampilkan pemberitahuan.

Pilihan **Nanti saja** menyembunyikan pemberitahuan sampai aplikasi dibuka lagi. Untuk memaksa pembaruan, isi `minVersionCode` di `android.json` dengan `versionCode` terbaru sehingga tombol **Nanti saja** tidak muncul. Versi 1.1.1 ke bawah belum memiliki pemeriksaan ini, jadi pengguna versi tersebut perlu memasang versi 1.2.0 sekali secara manual.

## Pengujian antarmuka

Setelah membuat APK, buat juga versi web dan jalankan uji dengan Chrome dan Playwright Core dari direktori utama proyek.

```powershell
npm.cmd --prefix frontend run build
npm.cmd install --prefix android/build/tools --ignore-scripts --no-audit --no-fund playwright-core@1.66.1
$env:NODE_PATH = (Resolve-Path 'android/build/tools/node_modules').Path
node android/tests/smoke.cjs
node android/tests/gallery.cjs
```

Tes ini mencegat permintaan HTTP dan menggunakan respons simulasi untuk mahasiswa, non-mahasiswa, panitia, dan admin. Tangkapan layar disimpan di `android/build/screens`. OTP, pengenalan wajah dengan orang sungguhan, dan operasi data akun produksi perlu diuji terpisah dengan akun yang berwenang.

Uji galeri menjalankan kedua hasil build di Chrome. Uji ini menahan respons foto asli dan detail untuk memastikan pratinjau tetap terlihat, lalu memeriksa album, favorit lokal, zoom, percobaan ulang, dan posisi gulir. Tangkapan layar disimpan di `android/build/gallery-tests`.

## Galeri

Ketuk foto untuk melihatnya. Renggangkan atau rapatkan dua jari, gunakan tombol + dan −, atau putar roda mouse untuk mengatur ukuran dari 50% hingga 600%. Ketuk angka persentase untuk kembali ke 100%. Ketuk dua kali untuk memperbesar dan geser untuk menjelajah. Panel **Detail foto** memuat informasi foto dan tindakan tambahan. Pilihan favorit disimpan per akun di browser atau instalasi aplikasi tersebut.

## Struktur

- `frontend/src/mobile` memuat tampilan khusus Android, navigasi berdasarkan peran, dan penghubung penyimpanan berkas.
- `android/web.gradle` membangun antarmuka terpisah dari `frontend/build`, menyalin aset, dan memeriksa checksum model wajah.
- `android/app/src/main` memuat WebView Android, izin kamera, dialog berkas dan ikon aplikasi.
- [Font dan lisensi](../frontend/public/fonts) Plus Jakarta Sans, Newsreader dan IBM Plex Mono digunakan bersama oleh web dan APK.
