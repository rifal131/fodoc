"""Klien REST API layanan pengenalan wajah tim (paket_rifal: deteksi Harari + AdaFace Vikry).

Aktif bila env `RECOG_API_URL` diisi, mis. `RECOG_API_URL=http://127.0.0.1:8100`.
Jika kosong, backend memakai pipeline lokal (mode cadangan untuk pengembangan).

Endpoint yang dipakai (lihat PANDUAN_API.md dari Vikry):
  GET    /status                 model, ambang, jumlah pengguna
  POST   /pengguna/{nama}        daftar/perbarui wajah (form-data `foto` = 2-5 file)
  DELETE /pengguna/{nama}        hapus pengguna
  POST   /kenali                 kenali semua wajah pada 1 foto acara (resolusi asli)
  POST   /umpan-balik            jawaban "Ya, ini saya" / "Bukan foto saya"

Status dari layanan dipetakan ke status aplikasi web:
  accept -> COCOK, review -> PERLU_CEK, tolak -> UNKNOWN, terlalu_kecil -> UNKNOWN.
Ambang (accept 0,55 / review 0,40) ditetapkan di layanan dan tidak dapat diubah dari web.
"""
from __future__ import annotations

import logging
import os
from typing import Any

import httpx

logger = logging.getLogger("fodoc.recog")

# Request pertama ke layanan bisa 10-30 detik karena model baru dimuat; beri batas longgar.
TIMEOUT_DETIK = float(os.environ.get("RECOG_API_TIMEOUT", "180"))

STATUS_KE_WEB = {
    "accept": "COCOK",
    "review": "PERLU_CEK",
    "tolak": "UNKNOWN",
    "terlalu_kecil": "UNKNOWN",
}

# Pesan untuk status foto pendaftaran yang dikembalikan POST /pengguna/{nama}
PESAN_DAFTAR = {
    "wajah_tidak_terdeteksi": "Wajah tidak terdeteksi. Posisikan wajah tepat di depan kamera.",
    "lebih_dari_satu_wajah": "Terdeteksi lebih dari satu wajah. Pastikan hanya Anda yang ada di foto.",
    "wajah_terlalu_kecil": "Wajah terlalu kecil (sisi wajah minimal 112 px). Dekatkan wajah ke kamera.",
    "landmark_gagal": "Mata, hidung, dan mulut belum terlihat jelas. Lepas penutup wajah dan rapikan rambut.",
    "terlalu_gelap": "Foto terlalu gelap. Tambah pencahayaan.",
    "blur": "Foto buram. Bersihkan lensa kamera dan jangan bergerak.",
    "tidak_terbaca": "Berkas foto tidak dapat dibaca.",
}


class RecogError(RuntimeError):
    """Layanan pengenalan wajah tidak dapat dihubungi atau menolak permintaan."""

    def __init__(self, message: str, status_code: int | None = None):
        super().__init__(message)
        self.status_code = status_code


def base_url() -> str:
    return (os.environ.get("RECOG_API_URL") or "").strip().rstrip("/")


def is_enabled() -> bool:
    """True bila backend memakai layanan pengenalan wajah tim lewat REST API."""
    return bool(base_url())


def recog_id_for(user: dict) -> str:
    """ID pengguna di layanan pengenalan: NIM (mahasiswa) atau 'u' + id akun (non-mahasiswa).

    Layanan menyimpan nama dalam huruf kecil tanpa karakter \\ / : * ? \" < > |.
    """
    nim = (user.get("nim") or "").strip().lower()
    if nim and nim.isalnum():
        return nim
    uid = str(user.get("_id") or user.get("id") or "").strip().lower()
    return f"u{uid}"


def _detail(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        if isinstance(data, dict) and data.get("detail"):
            return str(data["detail"])
    except Exception:
        pass
    return resp.text[:300] or f"HTTP {resp.status_code}"


async def _request(method: str, path: str, **kwargs) -> httpx.Response:
    url = base_url()
    if not url:
        raise RecogError("RECOG_API_URL belum diisi di backend/.env")
    try:
        async with httpx.AsyncClient(base_url=url, timeout=TIMEOUT_DETIK) as client:
            resp = await client.request(method, path, **kwargs)
    except httpx.HTTPError as exc:
        raise RecogError(f"Layanan pengenalan wajah tidak dapat dihubungi di {url} ({exc.__class__.__name__}).") from exc
    if resp.status_code >= 400:
        raise RecogError(_detail(resp), resp.status_code)
    return resp


async def status() -> dict[str, Any]:
    resp = await _request("GET", "/status")
    return resp.json()


async def daftar(nama: str, foto: list[tuple[str, bytes, str]]) -> dict[str, Any]:
    """Daftarkan/perbarui templat wajah. `foto` = list (nama_berkas, isi, content_type)."""
    files = [("foto", (fn, data, ct)) for fn, data, ct in foto]
    resp = await _request("POST", f"/pengguna/{nama}", files=files)
    return resp.json()


async def hapus(nama: str) -> bool:
    try:
        await _request("DELETE", f"/pengguna/{nama}")
        return True
    except RecogError as exc:
        if exc.status_code == 404:
            return False
        raise


async def kenali(image_bytes: bytes, filename: str = "foto.jpg", content_type: str = "image/jpeg") -> dict[str, Any]:
    """Kenali seluruh wajah pada foto acara. Kirim foto resolusi asli (jangan diperkecil)."""
    resp = await _request("POST", "/kenali", files=[("foto", (filename, image_bytes, content_type))])
    return resp.json()


async def umpan_balik(foto_id: str, label: str, nama: str, benar: bool, skor: float | None = None) -> None:
    """Kirim jawaban pengguna ke layanan. Gagal kirim hanya dicatat di log (tidak menggagalkan aksi pengguna)."""
    if not is_enabled():
        return
    payload = {"foto_id": foto_id, "label": label or "-", "nama": nama, "benar": bool(benar), "skor": skor}
    try:
        await _request("POST", "/umpan-balik", json=payload)
    except RecogError as exc:
        logger.warning("Umpan balik ke layanan pengenalan gagal dikirim (%s): %s", payload, exc)


def pesan_laporan_daftar(laporan: list[dict[str, Any]], label_slot: list[str]) -> list[str]:
    """Ubah laporan POST /pengguna/{nama} menjadi pesan per slot pose untuk ditampilkan ke pengguna."""
    pesan = []
    for item in laporan or []:
        st = item.get("status")
        if st == "ok":
            continue
        idx = int(item.get("foto", 0)) - 1
        slot = label_slot[idx] if 0 <= idx < len(label_slot) else f"Foto {idx + 1}"
        pesan.append(f"[{slot}] {PESAN_DAFTAR.get(st, st)}")
    return pesan
