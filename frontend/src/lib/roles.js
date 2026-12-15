// Role pengguna FODOC.
// "Pengguna foto" = role yang mendaftarkan wajah 3 pose dan punya Galeri Pribadi.
// Arahan Bimbingan 5: Non-Mahasiswa (dosen, tendik, alumni, siswa, tamu) bypass NIM & OTP.

export const PENGGUNA_FOTO = ["mahasiswa", "non_mahasiswa"];

export const isPenggunaFoto = (role) => PENGGUNA_FOTO.includes(role);

export const ROLE_LABEL = {
  mahasiswa: "Mahasiswa",
  non_mahasiswa: "Non-Mahasiswa",
  panitia: "Panitia",
  admin: "Admin",
};

export const roleLabel = (role) => ROLE_LABEL[role] || role;

export const KATEGORI_NON_MAHASISWA = [
  "Dosen",
  "Tenaga Kependidikan",
  "Alumni",
  "Mahasiswa (Belum Terdata)",
  "Siswa / Pelajar",
  "Tamu / Industri",
  "Lainnya",
];
