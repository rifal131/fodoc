"""FODOC - Foto Dokumentasi (FastAPI Backend)."""
from dotenv import load_dotenv
from pathlib import Path

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

import csv
import hashlib
import hmac
import io
import logging
import os
import re
import secrets
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from bson import ObjectId
from fastapi import APIRouter, BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from pydantic import BaseModel, EmailStr, Field
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware

from auth import create_access_token, create_refresh_token, get_current_user, hash_password, require_role, verify_password
from ml_pipeline import (
    cosine_similarity,
    evaluate_face_matches,
    get_detector,
    get_landmark_model,
    process_event_photo,
    validate_enroll_pose,
    MIN_SISI_ENROLL,
    MIN_KECERAHAN,
    MIN_KETAJAMAN,
)
from storage import APP_NAME, MIME, delete_object, get_object, init_storage, put_object
import recog_client
from recog_client import RecogError
from pddikti_service import (
    DEFAULT_PDDIKTI_SEED,
    REQUIRED_CAMPUS,
    STUDENT_EMAIL_DOMAIN,
    normalize_nim,
    normalize_text,
    validate_student_email,
    verify_student_pddikti,
)
from email_service import (
    is_smtp_configured,
    send_otp_email,
    send_password_reset_email,
    send_panitia_decision_email,
    send_panitia_request_email_to_admin,
)
import asyncio
import jwt as pyjwt
from fastapi import Query, Request
from auth import get_jwt_secret, JWT_ALGORITHM

mongo_url = os.environ["MONGO_URL"]
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ["DB_NAME"]]

app = FastAPI(title="FODOC API - Foto Dokumentasi")
api = APIRouter(prefix="/api")

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
logger = logging.getLogger("fodoc")


class _SkipPresenceAccessLog(logging.Filter):
    """Sinyal status online dikirim tiap 30 detik per pengguna; tidak perlu memenuhi log akses."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            return "/api/presence/heartbeat" not in record.getMessage()
        except Exception:
            return True


logging.getLogger("uvicorn.access").addFilter(_SkipPresenceAccessLog())

# ------------------------------------------------- Ambang Keputusan (DIKUNCI)
# Nilai ini hasil eksperimen modul deteksi (Harari) dan modul pengenalan (Vikry), sama dengan
# config.py layanan pengenalan (paket_rifal). Tidak dapat diubah dari aplikasi web; perubahan
# hanya lewat koordinasi tim. Tidak ada aturan margin/selisih kandidat top-2.
LOCKED_SETTINGS = {
    "ambang_cocok": 0.55,          # accept -> COCOK
    "ambang_perlu_cek": 0.40,      # review -> PERLU_CEK
    "min_wajah_px": 28,            # MIN_SISI_RECOGNITION: wajah lebih kecil = terlalu_kecil
    "min_wajah_acuan_px": MIN_SISI_ENROLL,   # 112 px, foto pendaftaran
    "min_kecerahan": MIN_KECERAHAN,          # 60 (0-255), foto pendaftaran
    "ambang_ketajaman": MIN_KETAJAMAN,       # 30 (variansi Laplacian), foto pendaftaran
    "confidence_deteksi": 0.4639,  # ambang aplikasi detektor YOLOv11n-face
}

# ------------------------------------------------- Pengaturan yang boleh diubah Admin
DEFAULT_SETTINGS = {
    # Arahan Bimbingan 5: foto acara wajib resolusi asli (sisi terpanjang >= 2000 px).
    # Foto kiriman WhatsApp (kompresi ~1200 px) otomatis ditolak. Isi 0 untuk menonaktifkan.
    "min_resolusi_foto_px": 2000,
}

# Kunci lama yang sudah tidak dipakai (dibersihkan dari koleksi settings saat startup)
OBSOLETE_SETTING_KEYS = ["ambang_selisih"] + list(LOCKED_SETTINGS.keys())

# ------------------------------------------------- Role pengguna
# Arahan Bimbingan 5: selain mahasiswa terverifikasi (NIM + OTP), ada akun Non-Mahasiswa
# (dosen, tendik, alumni, siswa, tamu industri, mahasiswa yang belum terdata) yang bypass OTP
# dan langsung diarahkan ke verifikasi profil wajah.
ROLE_MAHASISWA = "mahasiswa"
ROLE_NON_MAHASISWA = "non_mahasiswa"
PENGGUNA_FOTO = (ROLE_MAHASISWA, ROLE_NON_MAHASISWA)  # role yang mendaftarkan wajah & punya galeri pribadi
SEMUA_ROLE = (ROLE_MAHASISWA, ROLE_NON_MAHASISWA, "panitia", "admin")
KATEGORI_NON_MAHASISWA = (
    "Dosen",
    "Tenaga Kependidikan",
    "Alumni",
    "Mahasiswa (Belum Terdata)",
    "Siswa / Pelajar",
    "Tamu / Industri",
    "Lainnya",
)


# ------------------------------------------------- Pydantic schemas
class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=6)
    name: str
    nim: Optional[str] = None
    role: str = Field(default="mahasiswa")  # mahasiswa | non_mahasiswa | panitia | admin
    committee_reason: Optional[str] = None
    otp_code: Optional[str] = None
    kategori: Optional[str] = None  # khusus non_mahasiswa (Dosen, Alumni, Siswa, dst.)


class SendOtpIn(BaseModel):
    email: EmailStr
    name: str
    nim: str


class PddiktiVerifyIn(BaseModel):
    nim: str
    name: str


class PddiktiStudentIn(BaseModel):
    nim: str
    nama: str
    kampus: str = Field(default=REQUIRED_CAMPUS)
    prodi: Optional[str] = ""
    status: Optional[str] = "Aktif"


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class ForgotPasswordIn(BaseModel):
    email: EmailStr


class ResetPasswordIn(BaseModel):
    email: EmailStr
    otp_code: str
    new_password: str = Field(min_length=6)


class EventIn(BaseModel):
    name: str
    description: Optional[str] = ""
    date: Optional[str] = None  # ISO date string
    location: Optional[str] = ""


class EventUpdateIn(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    date: Optional[str] = None
    location: Optional[str] = None


class SettingsIn(BaseModel):
    # Hanya pengaturan aplikasi web. Ambang keputusan dikunci (LOCKED_SETTINGS); field lain diabaikan.
    min_resolusi_foto_px: int = Field(default=2000, ge=0, le=8000)


class UserRoleIn(BaseModel):
    role: str


class FeedbackIn(BaseModel):
    photo_id: str
    face_id: Optional[str] = None
    reason: Optional[str] = "not_me"


# ------------------------------------------------- helpers
def _set_auth_cookies(resp: Response, access: str, refresh: str) -> None:
    resp.set_cookie("access_token", access, httponly=True, secure=True, samesite="none", max_age=12 * 3600, path="/")
    resp.set_cookie("refresh_token", refresh, httponly=True, secure=True, samesite="none", max_age=7 * 86400, path="/")


def _serialize_user(doc: dict) -> dict:
    embs = doc.get("face_embeddings") or []
    has_valid_enrollment = (len(embs) == 3)
    needs_re_enroll = doc.get("needs_re_enrollment", not has_valid_enrollment if doc.get("role") in PENGGUNA_FOTO and bool(doc.get("face_embedding")) else False)
    return {
        "id": str(doc["_id"]),
        "email": doc["email"],
        "name": doc.get("name", ""),
        "nim": doc.get("nim"),
        "role": doc.get("role", "mahasiswa"),
        "approval_status": doc.get("approval_status", "approved"),
        "organization": doc.get("organization") or (doc.get("nim") if doc.get("role") == "panitia" else None),
        "committee_reason": doc.get("committee_reason"),
        "kampus": doc.get("kampus"),
        "prodi": doc.get("prodi"),
        "pddikti_verified": bool(doc.get("pddikti_verified", False)),
        "kategori": doc.get("kategori"),
        "has_enrollment": has_valid_enrollment,
        "needs_re_enrollment": bool(needs_re_enroll),
        "created_at": doc.get("created_at").isoformat() if isinstance(doc.get("created_at"), datetime) else doc.get("created_at"),
    }


async def _get_all_settings() -> dict:
    current = dict(DEFAULT_SETTINGS)
    async for doc in db.settings.find({}):
        k = doc.get("key")
        if k in current:
            current[k] = doc.get("value")
    # Ambang keputusan selalu dari nilai terkunci (nilai lama di database diabaikan)
    current.update(LOCKED_SETTINGS)
    return current


async def _get_setting(key: str, default=None):
    doc = await db.settings.find_one({"key": key})
    return doc.get("value") if doc else default


async def _set_setting(key: str, value):
    await db.settings.update_one(
        {"key": key},
        {"$set": {"key": key, "value": value, "updated_at": datetime.now(timezone.utc)}},
        upsert=True,
    )


async def _load_enrolled_students() -> list[dict[str, Any]]:
    enrolled = []
    # Mahasiswa DAN Non-Mahasiswa ikut dicocokkan, supaya tamu yang baru daftar di booth
    # langsung mendapat rekomendasi foto acara.
    async for u in db.users.find({"role": {"$in": list(PENGGUNA_FOTO)}, "face_embeddings": {"$exists": True, "$ne": None}}):
        embs = u.get("face_embeddings") or []
        if len(embs) == 3:
            enrolled.append({
                "id": str(u["_id"]),
                "name": u.get("name", ""),
                "nim": u.get("nim") or "",
                "face_embeddings": embs,
            })
    return enrolled


async def _manual_decisions(photo_id: str) -> dict[str, str]:
    """Keputusan manual pengguna pada satu foto: user_id -> 'confirmed' | 'rejected'.

    Dipakai saat foto diproses ulang agar jawaban "Ya"/"Bukan"/"Bukan Foto Saya" tidak hilang.
    """
    out: dict[str, str] = {}
    cursor = db.feedback.find(
        {"photo_id": photo_id, "reason": {"$in": ["confirmed", "rejected", "not_me"]}}
    ).sort("reported_at", 1)
    async for fb in cursor:
        uid = fb.get("user_id")
        if uid:
            out[uid] = "confirmed" if fb.get("reason") == "confirmed" else "rejected"
    return out


def _apply_manual_decisions(evaluated: list[dict[str, Any]], manual: dict[str, str]) -> None:
    for ef in evaluated:
        uid = ef.get("top1_user_id")
        if not uid or uid not in manual:
            continue
        if manual[uid] == "rejected":
            ef["status"] = "UNKNOWN"
            ef["manual"] = "rejected"
        elif manual[uid] == "confirmed" and ef.get("status") == "PERLU_CEK":
            ef["status"] = "COCOK"
            ef["manual"] = "confirmed"


async def _save_photo_decisions(
    photo_id: str,
    event_id: str,
    evaluated: list[dict[str, Any]],
    *,
    extra_photo_fields: dict[str, Any] | None = None,
    notify: bool = True,
) -> dict[str, int]:
    """Simpan status setiap wajah, tulis ulang koleksi matches, kirim notifikasi COCOK baru."""
    now = datetime.now(timezone.utc)
    prev_cocok = set(await db.matches.distinct("user_id", {"photo_id": photo_id, "status": "COCOK"}))
    await db.matches.delete_many({"photo_id": photo_id})

    counts = {"cocok": 0, "perlu_cek": 0, "unknown": 0}
    faces_summary = []
    new_cocok_users: set[str] = set()

    for ef in evaluated:
        fid = ef["face_id"]
        status = ef["status"]
        uid = ef.get("top1_user_id")
        if status == "COCOK":
            counts["cocok"] += 1
        elif status == "PERLU_CEK":
            counts["perlu_cek"] += 1
        else:
            counts["unknown"] += 1

        await db.faces.update_one(
            {"face_id": fid},
            {
                "$set": {
                    "status": status,
                    "recog_status": ef.get("recog_status"),
                    "top1_user_id": uid,
                    "top1_name": ef.get("top1_name"),
                    "top1_nim": ef.get("top1_nim"),
                    "top1_score": ef.get("top1_score", 0.0),
                    "data_leakage": ef.get("data_leakage", False),
                    "catatan": ef.get("catatan"),
                    "manual": ef.get("manual"),
                },
                "$unset": {"selisih": "", "top2_score": ""},
            },
        )

        if status in ("COCOK", "PERLU_CEK") and uid:
            match_doc = {
                "user_id": uid,
                "name": ef.get("top1_name"),
                "face_id": fid,
                "photo_id": photo_id,
                "event_id": event_id,
                "similarity": ef.get("top1_score", 0.0),
                "status": status,
                "created_at": now,
            }
            if ef.get("manual") == "confirmed":
                match_doc["confirmed_by"] = uid
            await db.matches.insert_one(match_doc)
            if status == "COCOK" and uid not in prev_cocok:
                new_cocok_users.add(uid)

        crop_url = f"/api/files/{ef.get('crop_path')}" if ef.get("crop_path") else None
        faces_summary.append({
            "face_id": fid,
            "label": ef.get("label"),
            "box": ef["box"],
            "confidence": ef.get("confidence", 0.0),
            "crop_url": crop_url,
            "status": status,
            "top1_name": ef.get("top1_name") if uid else None,
            "top1_score": ef.get("top1_score", 0.0),
        })

    if notify and new_cocok_users:
        ev_doc = await db.events.find_one({"_id": ObjectId(event_id)})
        event_name = ev_doc.get("name", "acara kampus") if ev_doc else "acara kampus"
        for uid in new_cocok_users:
            await db.notifications.insert_one({
                "user_id": uid,
                "message": f"Anda memiliki 1 foto baru terverifikasi dari acara {event_name}",
                "photo_id": photo_id,
                "event_id": event_id,
                "event_name": event_name,
                "read": False,
                "created_at": now,
            })

    update = {"match_count": counts["cocok"], "faces": faces_summary}
    if extra_photo_fields:
        update.update(extra_photo_fields)
    await db.photos.update_one({"id": photo_id}, {"$set": update})
    return counts


async def _reprocess_local_decisions() -> dict[str, Any]:
    """Mode cadangan lokal: hitung ulang status dari embedding yang tersimpan, tanpa ekstraksi ulang."""
    settings = await _get_all_settings()
    students = await _load_enrolled_students()

    photos = await db.photos.find({"status": "done"}).to_list(5000)
    result = {"ok": True, "mode": "lokal", "photos_processed": 0, "total_cocok": 0, "total_perlu_cek": 0, "total_unknown": 0}

    for photo in photos:
        pid = photo["id"]
        faces = await db.faces.find({"photo_id": pid}).to_list(500)
        if not faces:
            continue
        evaluated = evaluate_face_matches(faces, students, settings)
        _apply_manual_decisions(evaluated, await _manual_decisions(pid))
        counts = await _save_photo_decisions(pid, photo.get("event_id"), evaluated, notify=True)
        result["photos_processed"] += 1
        result["total_cocok"] += counts["cocok"]
        result["total_perlu_cek"] += counts["perlu_cek"]
        result["total_unknown"] += counts["unknown"]
    return result


def _make_face_crops(image_bytes: bytes, boxes: list[list[int]], margin: float = 0.15, max_side: int = 256) -> list[bytes | None]:
    """Potongan wajah (JPEG) untuk tampilan antrean konfirmasi. Koordinat kotak = piksel foto asli."""
    from PIL import Image

    crops: list[bytes | None] = []
    try:
        im = Image.open(io.BytesIO(image_bytes))
        im.load()
        im = im.convert("RGB")
    except Exception:
        return [None for _ in boxes]
    W, H = im.size
    for box in boxes:
        try:
            x1, y1, x2, y2 = [int(v) for v in box]
            mw, mh = int((x2 - x1) * margin), int((y2 - y1) * margin)
            c = im.crop((max(0, x1 - mw), max(0, y1 - mh), min(W, x2 + mw), min(H, y2 + mh)))
            c.thumbnail((max_side, max_side))
            buf = io.BytesIO()
            c.save(buf, format="JPEG", quality=88)
            crops.append(buf.getvalue())
        except Exception:
            crops.append(None)
    return crops


async def _process_photo_via_api(
    photo_id: str,
    image_bytes: bytes,
    event_id: str,
    *,
    original_filename: str | None = None,
    notify: bool = True,
) -> dict[str, int]:
    """Kenali wajah lewat layanan REST API tim (POST /kenali) lalu simpan hasilnya.

    Foto dikirim dalam resolusi asli. Status layanan dipetakan:
    accept -> COCOK, review -> PERLU_CEK, tolak/terlalu_kecil -> UNKNOWN.
    """
    fname = original_filename or f"{photo_id}.jpg"
    ext = fname.rsplit(".", 1)[-1].lower() if "." in fname else "jpg"
    res = await recog_client.kenali(image_bytes, fname, MIME.get(ext, "image/jpeg"))

    wajah = res.get("wajah") or []
    names = {w.get("nama") for w in wajah if w.get("nama")}
    users_by_rid: dict[str, dict] = {}
    if names:
        async for u in db.users.find({"recog_id": {"$in": list(names)}}):
            users_by_rid[u["recog_id"]] = u

    size = await asyncio.to_thread(_read_image_size, image_bytes)
    crops = await asyncio.to_thread(_make_face_crops, image_bytes, [w.get("box", [0, 0, 0, 0]) for w in wajah])
    now = datetime.now(timezone.utc)

    # Hasil lama foto ini diganti seluruhnya (face_id deterministik per label agar crop tertimpa)
    await db.faces.delete_many({"photo_id": photo_id})

    evaluated: list[dict[str, Any]] = []
    for idx, (w, crop) in enumerate(zip(wajah, crops), 1):
        label = w.get("label") or f"P{idx}"
        face_id = f"{photo_id}-{label}"
        box = [int(v) for v in (w.get("box") or [0, 0, 0, 0])]

        crop_path = None
        if crop:
            stored = await asyncio.to_thread(put_object, f"{APP_NAME}/faces/{event_id}/{face_id}.jpg", crop, "image/jpeg")
            crop_path = stored["path"]
            await db.files.update_one(
                {"storage_path": crop_path},
                {"$set": {"storage_path": crop_path, "content_type": "image/jpeg", "is_deleted": False, "created_at": now}},
                upsert=True,
            )

        recog_status = w.get("status") or "tolak"
        status = recog_client.STATUS_KE_WEB.get(recog_status, "UNKNOWN")
        catatan = w.get("catatan")
        u = users_by_rid.get(w.get("nama")) if recog_status in ("accept", "review") else None
        if recog_status in ("accept", "review") and u is None:
            # Nama di galeri layanan belum terhubung ke akun web (mis. pengguna uji bawaan paket)
            status = "UNKNOWN"
            catatan = f"nama '{w.get('nama')}' di layanan pengenalan belum terhubung ke akun FODOC"
            logger.warning("Foto %s %s: %s", photo_id, label, catatan)

        face_doc = {
            "face_id": face_id,
            "photo_id": photo_id,
            "event_id": event_id,
            "label": label,
            "box": box,
            "confidence": float(w.get("conf_deteksi") or 0.0),
            "width": box[2] - box[0],
            "height": box[3] - box[1],
            "min_side": int(w.get("sisi_wajah_px") or min(box[2] - box[0], box[3] - box[1])),
            "sharpness": None,
            "landmarks": None,
            "crop_path": crop_path,
            "embedding": None,
            "status": "UNKNOWN",
            "recog_status": recog_status,
            "recog_nama": w.get("nama"),
            "kandidat": w.get("kandidat"),
            "source": "api",
            "created_at": now,
        }
        await db.faces.insert_one(face_doc)
        evaluated.append({
            **face_doc,
            "status": status,
            "top1_user_id": str(u["_id"]) if u else None,
            "top1_name": u.get("name") if u else None,
            "top1_nim": u.get("nim") if u else None,
            "top1_score": float(w.get("skor") or 0.0),
            "data_leakage": False,
            "catatan": catatan,
        })

    _apply_manual_decisions(evaluated, await _manual_decisions(photo_id))
    extra = {
        "status": "done",
        "condition": None,
        "used_restoration": False,
        "image_width": size[0] if size else None,
        "image_height": size[1] if size else None,
        "face_count": len(wajah),
        "processed_at": now,
        "error": None,
        "recog_mode": "api",
        "recog_model": res.get("model"),
        "recog_ambang": res.get("ambang"),
        "recog_waktu_ms": res.get("waktu_ms"),
    }
    return await _save_photo_decisions(photo_id, event_id, evaluated, extra_photo_fields=extra, notify=notify)


async def _reprocess_photos_via_api() -> dict[str, Any]:
    """Kirim ulang seluruh foto acara ke POST /kenali (mis. setelah ada pengguna baru mendaftar)."""
    result = {"ok": True, "mode": "api", "photos_processed": 0, "total_cocok": 0, "total_perlu_cek": 0,
              "total_unknown": 0, "errors": 0}
    photos = await db.photos.find({"status": {"$in": ["done", "failed"]}}).to_list(5000)
    for p in photos:
        data, _ = await asyncio.to_thread(get_object, p["stored_filename"])
        if not data:
            continue
        try:
            counts = await _process_photo_via_api(
                p["id"], data, p["event_id"], original_filename=p.get("original_filename"), notify=True
            )
        except RecogError as exc:
            result["errors"] += 1
            logger.warning("Proses ulang foto %s gagal: %s", p["id"], exc)
            if exc.status_code is None:
                # Layanan tidak dapat dihubungi: hentikan, coba lagi nanti
                result["ok"] = False
                result["error"] = str(exc)
                break
            continue
        result["photos_processed"] += 1
        result["total_cocok"] += counts["cocok"]
        result["total_perlu_cek"] += counts["perlu_cek"]
        result["total_unknown"] += counts["unknown"]
    return result


_reprocess_lock = asyncio.Lock()
_reprocess_pending = False


async def _reprocess_decisions_logic() -> dict[str, Any]:
    """Perbarui keputusan seluruh foto.

    Mode API: kirim ulang foto ke layanan pengenalan (dipanggil setelah ada pendaftaran wajah baru).
    Permintaan yang datang saat proses masih berjalan digabung menjadi satu putaran berikutnya.
    Mode lokal: hitung ulang dari embedding tersimpan.
    """
    global _reprocess_pending
    if not recog_client.is_enabled():
        return await _reprocess_local_decisions()
    if _reprocess_lock.locked():
        _reprocess_pending = True
        return {"ok": True, "mode": "api", "queued": True, "photos_processed": 0,
                "total_cocok": 0, "total_perlu_cek": 0, "total_unknown": 0}
    async with _reprocess_lock:
        result = await _reprocess_photos_via_api()
        while _reprocess_pending:
            _reprocess_pending = False
            result = await _reprocess_photos_via_api()
    return result


async def _sync_enrollments_to_api(only_missing: bool = True) -> dict[str, Any]:
    """Kirim foto 3 pose yang sudah tersimpan ke POST /pengguna/{id} (untuk akun yang mendaftar
    sebelum mode API diaktifkan). Tidak meminta pengguna memotret ulang."""
    out = {"ok": True, "terkirim": 0, "gagal": 0, "dilewati": 0, "detail": []}
    query: dict[str, Any] = {"role": {"$in": list(PENGGUNA_FOTO)}, "face_embeddings": {"$exists": True, "$ne": None}}
    async for u in db.users.find(query):
        if only_missing and u.get("recog_enrolled_at"):
            out["dilewati"] += 1
            continue
        profiles = {p["angle"]: p async for p in db.user_face_profiles.find({"user_id": str(u["_id"])})}
        files = []
        for angle, _label in ANGLES:
            prof = profiles.get(angle)
            if not prof:
                continue
            data, ctype = await asyncio.to_thread(get_object, prof["storage_path"])
            if data:
                files.append((f"{angle}.jpg", data, ctype or "image/jpeg"))
        if len(files) < 2:
            out["dilewati"] += 1
            continue
        rid = recog_client.recog_id_for(u)
        try:
            rep = await recog_client.daftar(rid, files)
        except RecogError as exc:
            out["gagal"] += 1
            out["detail"].append({"user": u.get("name"), "error": str(exc)})
            if exc.status_code is None:
                out["ok"] = False
                break
            continue
        if rep.get("tersimpan"):
            await db.users.update_one(
                {"_id": u["_id"]},
                {"$set": {"recog_id": rid, "recog_enrolled_at": datetime.now(timezone.utc), "recog_peringatan": rep.get("peringatan")}},
            )
            out["terkirim"] += 1
        else:
            out["gagal"] += 1
            out["detail"].append({"user": u.get("name"), "error": rep.get("pesan") or "foto tidak lolos syarat layanan"})
    return out


# ------------------------------------------------- startup
@app.on_event("startup")
async def startup():
    # indexes
    await db.users.create_index("email", unique=True)
    await db.login_attempts.create_index("identifier", unique=True)
    await db.events.create_index("created_at")
    await db.photos.create_index("event_id")
    await db.photos.create_index("status")
    await db.matches.create_index("user_id")
    await db.matches.create_index("photo_id")
    await db.matches.create_index("status")
    await db.faces.create_index("photo_id")
    await db.faces.create_index("face_id", unique=True)
    await db.faces.create_index("status")
    await db.feedback.create_index("user_id")
    await db.feedback.create_index("photo_id")
    await db.notifications.create_index("user_id")
    await db.user_face_profiles.create_index([("user_id", 1), ("angle", 1)])
    await db.pddikti_students.create_index("nim", unique=True)
    await db.email_otps.create_index("email", unique=True)
    await db.email_otps.create_index("expires_at", expireAfterSeconds=0)
    await db.password_resets.create_index("email", unique=True)
    await db.password_resets.create_index("expires_at", expireAfterSeconds=0)
    await db.users.create_index("recog_id", sparse=True)

    # Seed data master mahasiswa contoh Universitas Mercu Buana jika masih kosong
    if await db.pddikti_students.count_documents({}) == 0:
        now_seed = datetime.now(timezone.utc)
        for item in DEFAULT_PDDIKTI_SEED:
            await db.pddikti_students.update_one(
                {"nim": item["nim"]},
                {"$setOnInsert": {**item, "created_at": now_seed, "updated_at": now_seed}},
                upsert=True,
            )
        logger.info("Seeded %d default student master records (UMB)", len(DEFAULT_PDDIKTI_SEED))

    # Backfill panitia lama yang belum punya kolom approval_status menjadi approved
    await db.users.update_many(
        {"role": "panitia", "approval_status": {"$exists": False}},
        {"$set": {"approval_status": "approved"}},
    )

    # Seed Admin
    admin_email = os.environ.get("ADMIN_EMAIL", "admin@fodoc.ac.id")
    admin_password = os.environ.get("ADMIN_PASSWORD", "Admin@123")
    existing = await db.users.find_one({"email": admin_email})
    if existing is None:
        await db.users.insert_one({
            "email": admin_email,
            "password_hash": hash_password(admin_password),
            "name": "FODOC Admin",
            "role": "admin",
            "nim": None,
            "created_at": datetime.now(timezone.utc),
        })
        logger.info("Seeded admin user: %s", admin_email)
    else:
        if not verify_password(admin_password, existing["password_hash"]):
            await db.users.update_one({"_id": existing["_id"]}, {"$set": {"password_hash": hash_password(admin_password)}})

    # Ambang keputusan dikunci di kode (LOCKED_SETTINGS): hapus nilai lama yang pernah disimpan Admin
    await db.settings.delete_many({"key": {"$in": OBSOLETE_SETTING_KEYS}})

    # Inisialisasi Koleksi settings dengan Nilai Awal Standar
    for key, val in DEFAULT_SETTINGS.items():
        doc = await db.settings.find_one({"key": key})
        if doc is None:
            await db.settings.insert_one({
                "key": key,
                "value": val,
                "created_at": datetime.now(timezone.utc),
                "updated_at": datetime.now(timezone.utc),
            })

    # Tandai akun mahasiswa / non-mahasiswa lama yang tidak memiliki tepat 3 pose acuan
    async for u in db.users.find({"role": {"$in": list(PENGGUNA_FOTO)}}):
        embs = u.get("face_embeddings") or []
        if len(embs) != 3:
            await db.users.update_one({"_id": u["_id"]}, {"$set": {"needs_re_enrollment": True}})
        else:
            await db.users.update_one({"_id": u["_id"]}, {"$set": {"needs_re_enrollment": False}})

    try:
        init_storage()
    except Exception as exc:
        logger.error("Storage init failed: %s", exc)

    # Pre-warm model deteksi & landmark di background thread agar verifikasi pertama tidak lambat/timeout
    def _warmup_models():
        try:
            get_detector()
            get_landmark_model()
            logger.info("ML detector & landmark models warmed up")
        except Exception as exc:
            logger.warning("ML warmup warning: %s", exc)

    import threading
    threading.Thread(target=_warmup_models, daemon=True).start()

    # Mode API: cek layanan pengenalan wajah tim, lalu kirim pendaftaran lama yang belum tersinkron
    if recog_client.is_enabled():
        async def _startup_recog_check():
            try:
                st = await recog_client.status()
                logger.info("Layanan pengenalan wajah aktif di %s: %s", recog_client.base_url(), st)
                hasil = await _sync_enrollments_to_api(only_missing=True)
                logger.info("Sinkronisasi pendaftaran wajah ke layanan: %s", hasil)
            except RecogError as exc:
                logger.warning("Layanan pengenalan wajah belum dapat dihubungi (%s). "
                               "Jalankan paket_rifal lalu klik 'Sinkronkan Pendaftaran' di Admin.", exc)
        asyncio.create_task(_startup_recog_check())
    else:
        logger.info("RECOG_API_URL kosong: pengenalan wajah memakai pipeline lokal (mode cadangan).")


from collections import OrderedDict

_THUMB_CACHE: OrderedDict[tuple[str, int], bytes] = OrderedDict()
_THUMB_CACHE_MAX = 256


def _make_thumbnail(data: bytes, max_w: int) -> bytes | None:
    try:
        from PIL import Image, ImageOps
        with Image.open(io.BytesIO(data)) as im:
            im = ImageOps.exif_transpose(im)
            if im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            im.thumbnail((max_w, max_w), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            im.save(out, format="JPEG", quality=80, optimize=True)
            return out.getvalue()
    except Exception:
        return None


@api.get("/files/{path:path}")
async def serve_file(
    path: str,
    request: Request,
    auth: Optional[str] = Query(None),
    w: Optional[int] = Query(None, ge=64, le=1600),
    dl: Optional[int] = Query(None),
    filename: Optional[str] = Query(None),
):
    token = request.cookies.get("access_token") or auth
    hdr = request.headers.get("Authorization", "")
    if not token and hdr.startswith("Bearer "):
        token = hdr[7:]
    try:
        jwt_payload = pyjwt.decode(token or "", get_jwt_secret(), algorithms=[JWT_ALGORITHM])
    except pyjwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Not authenticated")

    if jwt_payload.get("role") == "panitia":
        parts = path.split("/")
        if len(parts) >= 3 and parts[0] == APP_NAME and parts[1] in ("events", "faces"):
            try:
                ev = await db.events.find_one({"_id": ObjectId(parts[2])})
            except Exception:
                ev = None
            if not ev or ev.get("created_by") != jwt_payload.get("sub"):
                raise HTTPException(status_code=403, detail="Anda tidak memiliki akses ke berkas acara panitia lain.")
        elif len(parts) >= 2 and parts[0] == APP_NAME and parts[1] == "enrollments":
            raise HTTPException(status_code=403, detail="Anda tidak memiliki akses ke berkas pendaftaran wajah.")

    record = await db.files.find_one({"storage_path": path, "is_deleted": False})
    if not record:
        raise HTTPException(status_code=404, detail="File not found")

    if w is not None:
        # Bulatkan lebar ke kelipatan 64px agar cache hit tinggi
        bucket_w = max(128, min(1280, ((w + 63) // 64) * 64))
        cache_key = (path, bucket_w)
        cached = _THUMB_CACHE.get(cache_key)
        if cached is not None:
            _THUMB_CACHE.move_to_end(cache_key)
            return Response(
                content=cached,
                media_type="image/jpeg",
                headers={"Cache-Control": "private, max-age=604800"},
            )
        data, ctype = await asyncio.to_thread(get_object, path)
        thumb = await asyncio.to_thread(_make_thumbnail, data, bucket_w)
        if thumb:
            _THUMB_CACHE[cache_key] = thumb
            if len(_THUMB_CACHE) > _THUMB_CACHE_MAX:
                _THUMB_CACHE.popitem(last=False)
            return Response(
                content=thumb,
                media_type="image/jpeg",
                headers={"Cache-Control": "private, max-age=604800"},
            )
        return Response(
            content=data,
            media_type=record.get("content_type", ctype),
            headers={"Cache-Control": "private, max-age=86400"},
        )

    data, ctype = await asyncio.to_thread(get_object, path)
    headers = {"Cache-Control": "private, max-age=86400"}
    if dl:
        raw_name = (filename or path.rsplit("/", 1)[-1] or "foto_fodoc.jpg").strip()
        safe_name = re.sub(r'[^a-zA-Z0-9._ -]', "_", raw_name).strip() or "foto_fodoc.jpg"
        headers = {
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="{safe_name}"',
        }
    return Response(content=data, media_type=record.get("content_type", ctype), headers=headers)


# ====================================================================
# AUTH & VERIFIKASI DATA MAHASISWA + PERSETUJUAN PANITIA
# ====================================================================
@api.post("/pddikti/verify")
async def check_pddikti_student(payload: PddiktiVerifyIn):
    """Pengecekan awal NIM + Nama terhadap data mahasiswa Universitas Mercu Buana (tanpa membocorkan daftar nama)."""
    nim = normalize_nim(payload.nim)
    res = await verify_student_pddikti(db, nim, payload.name)
    if not res["ok"]:
        return {"valid": False, "message": res["error"]}
    rec = res["record"]
    return {
        "valid": True,
        "message": f"Data mahasiswa terverifikasi ({rec['kampus']}).",
        "kampus": rec["kampus"],
        "prodi": rec.get("prodi") or "",
        "status": rec.get("status") or "Aktif",
        "expected_email": f"{nim}@{STUDENT_EMAIL_DOMAIN}",
    }


OTP_EXPIRE_MINUTES = 5
OTP_COOLDOWN_SECONDS = 45
OTP_MAX_ATTEMPTS = 5


def _hash_otp(email: str, otp_code: str) -> str:
    secret = get_jwt_secret()
    return hashlib.sha256(f"{email.lower()}:{otp_code}:{secret}".encode("utf-8")).hexdigest()


@api.post("/auth/send-otp")
async def send_register_otp(payload: SendOtpIn):
    """Kirim kode verifikasi OTP 6 digit ke email mahasiswa (<NIM>@student.mercubuana.ac.id)."""
    email = payload.email.lower().strip()
    name = payload.name.strip()
    nim = normalize_nim(payload.nim)

    ok_email, email_err = validate_student_email(email, nim)
    if not ok_email:
        raise HTTPException(status_code=400, detail=email_err)

    if await db.users.find_one({"email": email}):
        raise HTTPException(status_code=400, detail="Email sudah terdaftar")

    if await db.users.find_one({"role": "mahasiswa", "nim": nim}):
        raise HTTPException(status_code=400, detail=f"NIM {nim} sudah terdaftar pada akun lain.")

    pddikti_res = await verify_student_pddikti(db, nim, name)
    if not pddikti_res["ok"]:
        raise HTTPException(status_code=403, detail=pddikti_res["error"])

    now = datetime.now(timezone.utc)
    existing = await db.email_otps.find_one({"email": email})
    if existing and existing.get("sent_at"):
        sent_at = existing["sent_at"]
        if sent_at.tzinfo is None:
            sent_at = sent_at.replace(tzinfo=timezone.utc)
        elapsed = (now - sent_at).total_seconds()
        if elapsed < OTP_COOLDOWN_SECONDS:
            wait_s = max(1, int(OTP_COOLDOWN_SECONDS - elapsed))
            raise HTTPException(
                status_code=429,
                detail=f"Tunggu {wait_s} detik sebelum mengirim ulang kode verifikasi.",
            )

    otp_code = f"{secrets.randbelow(1000000):06d}"
    otp_hash = _hash_otp(email, otp_code)
    expires_at = now + timedelta(minutes=OTP_EXPIRE_MINUTES)

    await db.email_otps.update_one(
        {"email": email},
        {
            "$set": {
                "email": email,
                "nim": nim,
                "otp_hash": otp_hash,
                "attempts": 0,
                "sent_at": now,
                "expires_at": expires_at,
            }
        },
        upsert=True,
    )

    rec = pddikti_res["record"]
    try:
        mail_res = await asyncio.to_thread(send_otp_email, email, otp_code, rec["nama"], OTP_EXPIRE_MINUTES)
    except Exception as exc:
        await db.email_otps.delete_one({"email": email})
        logger.error("SMTP gagal kirim OTP ke %s: %s", email, exc)
        raise HTTPException(
            status_code=500,
            detail="Gagal mengirim email kode verifikasi. Periksa konfigurasi SMTP_USER/SMTP_PASS di backend/.env.",
        )

    if mail_res.get("dev_mode"):
        return {
            "ok": True,
            "sent_via_email": False,
            "dev_mode": True,
            "cooldown_seconds": OTP_COOLDOWN_SECONDS,
            "expires_minutes": OTP_EXPIRE_MINUTES,
            "message": (
                f"Mode uji coba (SMTP belum diisi di backend/.env): Kode OTP 6 digit untuk {email} "
                "telah dicetak di terminal server backend."
            ),
        }

    return {
        "ok": True,
        "sent_via_email": True,
        "dev_mode": False,
        "cooldown_seconds": OTP_COOLDOWN_SECONDS,
        "expires_minutes": OTP_EXPIRE_MINUTES,
        "message": f"Kode verifikasi 6 digit telah dikirim ke {email}. Cek kotak masuk atau folder Spam.",
    }


@api.post("/auth/register")
async def register(payload: RegisterIn, response: Response, background_tasks: BackgroundTasks):
    email = payload.email.lower().strip()
    name = payload.name.strip()
    if payload.role not in (ROLE_MAHASISWA, ROLE_NON_MAHASISWA, "panitia"):
        raise HTTPException(status_code=400, detail="Role tidak valid untuk pendaftaran mandiri")

    if len(name) < 2:
        raise HTTPException(status_code=400, detail="Nama lengkap wajib diisi")

    exists = await db.users.find_one({"email": email})
    if exists:
        raise HTTPException(status_code=400, detail="Email sudah terdaftar")

    now = datetime.now(timezone.utc)

    # ---------- PENDAFTARAN MAHASISWA: WAJIB <NIM>@student.mercubuana.ac.id + DATA MAHASISWA UMB + OTP EMAIL ----------
    if payload.role == "mahasiswa":
        nim = normalize_nim(payload.nim)
        ok_email, email_err = validate_student_email(email, nim)
        if not ok_email:
            raise HTTPException(status_code=400, detail=email_err)

        nim_exists = await db.users.find_one({"role": "mahasiswa", "nim": nim})
        if nim_exists:
            raise HTTPException(status_code=400, detail=f"NIM {nim} sudah terdaftar pada akun lain.")

        pddikti_res = await verify_student_pddikti(db, nim, name)
        if not pddikti_res["ok"]:
            raise HTTPException(status_code=403, detail=pddikti_res["error"])

        # Verifikasi kode OTP 6 digit dari email
        otp_input = (payload.otp_code or "").strip()
        if not otp_input or len(otp_input) != 6 or not otp_input.isdigit():
            raise HTTPException(
                status_code=400,
                detail="Masukkan kode verifikasi OTP 6 digit yang dikirim ke email Anda terlebih dahulu.",
            )

        otp_doc = await db.email_otps.find_one({"email": email})
        if not otp_doc:
            raise HTTPException(
                status_code=400,
                detail="Kode OTP belum dikirim atau sudah kedaluwarsa. Klik 'Kirim Kode OTP' terlebih dahulu.",
            )

        exp = otp_doc.get("expires_at")
        if exp:
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            if now > exp:
                await db.email_otps.delete_one({"email": email})
                raise HTTPException(status_code=400, detail="Kode OTP sudah kedaluwarsa. Silakan kirim ulang kode baru.")

        attempts = int(otp_doc.get("attempts", 0))
        if attempts >= OTP_MAX_ATTEMPTS:
            await db.email_otps.delete_one({"email": email})
            raise HTTPException(status_code=400, detail="Terlalu banyak percobaan OTP salah. Silakan minta kode OTP baru.")

        expected_hash = otp_doc.get("otp_hash", "")
        if not hmac.compare_digest(_hash_otp(email, otp_input), expected_hash):
            new_attempts = attempts + 1
            if new_attempts >= OTP_MAX_ATTEMPTS:
                await db.email_otps.delete_one({"email": email})
                raise HTTPException(status_code=400, detail="Kode OTP salah (batas percobaan habis). Silakan minta kode OTP baru.")
            await db.email_otps.update_one({"email": email}, {"$set": {"attempts": new_attempts}})
            raise HTTPException(
                status_code=400,
                detail=f"Kode OTP tidak sesuai. Sisa percobaan: {OTP_MAX_ATTEMPTS - new_attempts}.",
            )

        # OTP valid -> hapus OTP agar sekali pakai
        await db.email_otps.delete_one({"email": email})

        rec = pddikti_res["record"]
        doc = {
            "email": email,
            "password_hash": hash_password(payload.password),
            "name": rec["nama"],  # gunakan nama resmi dari data mahasiswa
            "nim": nim,
            "role": "mahasiswa",
            "approval_status": "approved",
            "pddikti_verified": True,
            "email_verified": True,
            "kampus": rec["kampus"],
            "prodi": rec.get("prodi") or "",
            "needs_re_enrollment": True,
            "created_at": now,
        }
        result = await db.users.insert_one(doc)
        user_id = str(result.inserted_id)
        access = create_access_token(user_id, email, "mahasiswa")
        refresh = create_refresh_token(user_id)
        _set_auth_cookies(response, access, refresh)
        doc["_id"] = result.inserted_id
        return {"user": _serialize_user(doc), "access_token": access}

    # ---------- PENDAFTARAN NON-MAHASISWA: BYPASS NIM & OTP, LANGSUNG KE VERIFIKASI WAJAH ----------
    # Untuk dosen, tendik, alumni, siswa, tamu industri, atau mahasiswa yang belum ada di data kampus.
    if payload.role == ROLE_NON_MAHASISWA:
        kategori = (payload.kategori or "").strip()
        if kategori not in KATEGORI_NON_MAHASISWA:
            kategori = "Lainnya"

        doc = {
            "email": email,
            "password_hash": hash_password(payload.password),
            "name": name,
            "nim": None,
            "role": ROLE_NON_MAHASISWA,
            "kategori": kategori,
            "approval_status": "approved",
            "pddikti_verified": False,
            "email_verified": False,
            "needs_re_enrollment": True,
            "created_at": now,
        }
        result = await db.users.insert_one(doc)
        user_id = str(result.inserted_id)
        access = create_access_token(user_id, email, ROLE_NON_MAHASISWA)
        refresh = create_refresh_token(user_id)
        _set_auth_cookies(response, access, refresh)
        doc["_id"] = result.inserted_id
        return {"user": _serialize_user(doc), "access_token": access}

    # ---------- PENDAFTARAN PANITIA: WAJIB PERSETUJUAN (ACC) ADMIN ----------
    organization = (payload.nim or "").strip()
    if len(organization) < 2:
        raise HTTPException(
            status_code=400,
            detail="Wajib mengisi nama Unit / Organisasi / Kepanitiaan Anda agar Admin dapat memverifikasi asal panitia.",
        )

    reason_text = (payload.committee_reason or "").strip()
    doc = {
        "email": email,
        "password_hash": hash_password(payload.password),
        "name": name,
        "nim": organization,
        "organization": organization,
        "committee_reason": reason_text,
        "role": "panitia",
        "approval_status": "pending",
        "needs_re_enrollment": False,
        "created_at": now,
    }
    result = await db.users.insert_one(doc)
    doc["_id"] = result.inserted_id
    background_tasks.add_task(send_panitia_request_email_to_admin, name, email, organization, reason_text)
    return {
        "pending_approval": True,
        "message": (
            "Permohonan akun Panitia berhasil dikirim! Menunggu persetujuan (ACC) dari Admin "
            "untuk memastikan keabsahan panitia sebelum Anda dapat masuk dan mengunggah foto."
        ),
        "user": _serialize_user(doc),
    }


MAX_LOGIN_ATTEMPTS = 5
LOCKOUT_MINUTES = 15


@api.post("/auth/login")
async def login(payload: LoginIn, response: Response):
    email = payload.email.lower().strip()
    identifier = email
    now = datetime.now(timezone.utc)
    try:
        await db.login_attempts.update_one({"identifier": identifier},
                                           {"$setOnInsert": {"count": 0, "locked_until": None}}, upsert=True)
    except DuplicateKeyError:
        pass

    await db.login_attempts.update_one({"identifier": identifier, "locked_until": {"$lte": now}},
                                       {"$set": {"locked_until": None, "count": 0}})

    slot = await db.login_attempts.find_one_and_update(
        {"identifier": identifier, "locked_until": None, "count": {"$lt": MAX_LOGIN_ATTEMPTS}},
        {"$inc": {"count": 1}, "$set": {"last_attempt": now}}, return_document=ReturnDocument.AFTER)
    if slot is None:
        doc = await db.login_attempts.find_one({"identifier": identifier})
        until = doc.get("locked_until") if doc else None
        mins = max(1, int((until.replace(tzinfo=timezone.utc) - now).total_seconds() // 60) + 1) if until else LOCKOUT_MINUTES
        raise HTTPException(status_code=429, detail=f"Akun dikunci sementara karena terlalu banyak percobaan gagal. Coba lagi dalam {mins} menit.")

    user = await db.users.find_one({"email": email})
    if not user or not verify_password(payload.password, user["password_hash"]):
        count = slot["count"]
        if count >= MAX_LOGIN_ATTEMPTS:
            await db.login_attempts.update_one(
                {"identifier": identifier, "locked_until": None},
                {"$set": {"locked_until": now + timedelta(minutes=LOCKOUT_MINUTES)}})
            raise HTTPException(status_code=429, detail=f"Terlalu banyak percobaan gagal. Akun dikunci selama {LOCKOUT_MINUTES} menit.")
        raise HTTPException(status_code=401, detail=f"Email atau password salah. Sisa percobaan: {MAX_LOGIN_ATTEMPTS - count}")

    role = user.get("role", "mahasiswa")

    # Cek persetujuan Admin untuk Panitia
    if role == "panitia":
        approval = user.get("approval_status", "approved")
        if approval == "pending":
            raise HTTPException(
                status_code=403,
                detail="Akun Panitia Anda sedang menunggu persetujuan (ACC) dari Admin. Silakan coba masuk kembali setelah disetujui.",
            )
        if approval == "rejected":
            raise HTTPException(
                status_code=403,
                detail="Permohonan akun Panitia Anda ditolak oleh Admin. Hubungi Admin jika ini keliru.",
            )

    # Cek validitas email <NIM>@student.mercubuana.ac.id & data mahasiswa UMB untuk Mahasiswa
    if role == "mahasiswa":
        ok_email, email_err = validate_student_email(email, user.get("nim"))
        if not ok_email:
            raise HTTPException(status_code=403, detail=email_err)
        pddikti_res = await verify_student_pddikti(db, user.get("nim"), user.get("name"))
        if not pddikti_res["ok"]:
            raise HTTPException(status_code=403, detail=pddikti_res["error"])

    await db.login_attempts.update_one({"identifier": identifier, "locked_until": None}, {"$set": {"count": 0}})
    access = create_access_token(str(user["_id"]), email, role)
    refresh = create_refresh_token(str(user["_id"]))
    _set_auth_cookies(response, access, refresh)
    return {"user": _serialize_user(user), "access_token": access}


# ====================================================================
# LUPA KATA SANDI (kode 6 digit via email, berlaku untuk semua role kecuali admin)
# ====================================================================
RESET_OTP_EXPIRE_MINUTES = 10
RESET_OTP_MAX_ATTEMPTS = 5


def _hash_reset_otp(email: str, otp_code: str) -> str:
    secret = get_jwt_secret()
    return hashlib.sha256(f"reset:{email.lower()}:{otp_code}:{secret}".encode("utf-8")).hexdigest()


@api.post("/auth/forgot-password")
async def forgot_password(payload: ForgotPasswordIn):
    """Kirim kode reset kata sandi 6 digit ke email akun.

    Respons dibuat sama untuk email terdaftar maupun tidak, supaya halaman ini
    tidak bisa dipakai untuk menebak email siapa saja yang punya akun.
    Akun admin tidak bisa di-reset dari sini (sandi admin diatur lewat ADMIN_PASSWORD di .env).
    """
    email = payload.email.lower().strip()
    now = datetime.now(timezone.utc)
    dev_mode = not is_smtp_configured()

    message = f"Jika {email} terdaftar di FODOC, kode reset 6 digit sudah dikirim. Cek Inbox atau folder Spam."
    if dev_mode:
        message += " (Mode uji coba: SMTP belum diisi, kode dicetak di terminal backend.)"
    generic = {
        "ok": True,
        "dev_mode": dev_mode,
        "cooldown_seconds": OTP_COOLDOWN_SECONDS,
        "expires_minutes": RESET_OTP_EXPIRE_MINUTES,
        "message": message,
    }

    existing = await db.password_resets.find_one({"email": email})
    if existing and existing.get("sent_at"):
        sent_at = existing["sent_at"]
        if sent_at.tzinfo is None:
            sent_at = sent_at.replace(tzinfo=timezone.utc)
        elapsed = (now - sent_at).total_seconds()
        if elapsed < OTP_COOLDOWN_SECONDS:
            wait_s = max(1, int(OTP_COOLDOWN_SECONDS - elapsed))
            raise HTTPException(status_code=429, detail=f"Tunggu {wait_s} detik sebelum meminta kode baru.")

    user = await db.users.find_one({"email": email})
    if not user or user.get("role") == "admin":
        return generic

    otp_code = f"{secrets.randbelow(1000000):06d}"
    await db.password_resets.update_one(
        {"email": email},
        {
            "$set": {
                "email": email,
                "user_id": str(user["_id"]),
                "otp_hash": _hash_reset_otp(email, otp_code),
                "attempts": 0,
                "sent_at": now,
                "expires_at": now + timedelta(minutes=RESET_OTP_EXPIRE_MINUTES),
            }
        },
        upsert=True,
    )

    try:
        await asyncio.to_thread(
            send_password_reset_email, email, otp_code, user.get("name") or "Pengguna FODOC", RESET_OTP_EXPIRE_MINUTES
        )
    except Exception as exc:
        await db.password_resets.delete_one({"email": email})
        logger.error("SMTP gagal kirim kode reset ke %s: %s", email, exc)
        raise HTTPException(
            status_code=500,
            detail="Gagal mengirim email kode reset. Coba lagi beberapa saat atau hubungi Admin.",
        )

    return generic


@api.post("/auth/reset-password")
async def reset_password(payload: ResetPasswordIn):
    """Verifikasi kode reset lalu simpan kata sandi baru. Kunci login (salah sandi 5x) ikut dibuka."""
    email = payload.email.lower().strip()
    code = (payload.otp_code or "").strip()
    now = datetime.now(timezone.utc)

    if len(code) != 6 or not code.isdigit():
        raise HTTPException(status_code=400, detail="Masukkan kode reset 6 digit yang dikirim ke email Anda.")

    doc = await db.password_resets.find_one({"email": email})
    if not doc:
        raise HTTPException(status_code=400, detail="Kode reset belum diminta atau sudah kedaluwarsa. Minta kode baru.")

    exp = doc.get("expires_at")
    if exp:
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if now > exp:
            await db.password_resets.delete_one({"email": email})
            raise HTTPException(status_code=400, detail="Kode reset sudah kedaluwarsa. Silakan minta kode baru.")

    attempts = int(doc.get("attempts", 0))
    if attempts >= RESET_OTP_MAX_ATTEMPTS:
        await db.password_resets.delete_one({"email": email})
        raise HTTPException(status_code=400, detail="Terlalu banyak percobaan salah. Silakan minta kode baru.")

    if not hmac.compare_digest(_hash_reset_otp(email, code), doc.get("otp_hash", "")):
        new_attempts = attempts + 1
        if new_attempts >= RESET_OTP_MAX_ATTEMPTS:
            await db.password_resets.delete_one({"email": email})
            raise HTTPException(status_code=400, detail="Kode salah dan batas percobaan habis. Silakan minta kode baru.")
        await db.password_resets.update_one({"email": email}, {"$set": {"attempts": new_attempts}})
        raise HTTPException(
            status_code=400,
            detail=f"Kode reset tidak sesuai. Sisa percobaan: {RESET_OTP_MAX_ATTEMPTS - new_attempts}.",
        )

    user = await db.users.find_one({"email": email})
    if not user or user.get("role") == "admin":
        await db.password_resets.delete_one({"email": email})
        raise HTTPException(status_code=400, detail="Akun tidak ditemukan.")

    await db.users.update_one(
        {"_id": user["_id"]},
        {"$set": {"password_hash": hash_password(payload.new_password), "password_changed_at": now}},
    )
    await db.password_resets.delete_one({"email": email})
    # Buka kunci login jika akun sempat terkunci karena salah sandi berkali-kali
    await db.login_attempts.delete_one({"identifier": email})

    return {"ok": True, "message": "Kata sandi berhasil diubah. Silakan masuk dengan kata sandi baru."}


@api.post("/auth/logout")
async def logout(request: Request, response: Response):
    await _mark_logged_out(request)
    response.delete_cookie("access_token", path="/")
    response.delete_cookie("refresh_token", path="/")
    return {"ok": True}


@api.get("/auth/me")
async def me(user: dict = Depends(get_current_user)):
    doc = await db.users.find_one({"_id": ObjectId(user["id"])})
    return _serialize_user(doc)


# ====================================================================
# STATUS ONLINE (titik hijau/merah di Admin Panel)
# Selama pengguna login dan membuka FODOC, browser mengirim sinyal tiap 30 detik.
# Pengguna dianggap online bila sinyal terakhir masuk dalam 90 detik terakhir
# dan ia belum menekan Keluar setelahnya. Hanya Admin yang dapat melihat status ini.
# ====================================================================
PRESENCE_ONLINE_SECONDS = 90
PRESENCE_WRITE_MIN_SECONDS = 20  # batasi penulisan ke database walau banyak tab terbuka


def _as_utc(value: Any) -> Optional[datetime]:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _presence_fields(doc: dict, now: datetime) -> dict:
    last = _as_utc(doc.get("last_seen_at"))
    if last is None:
        return {"is_online": False, "last_seen_at": None, "last_seen_seconds_ago": None}
    logged_out = _as_utc(doc.get("logged_out_at"))
    ago = max(0, int((now - last).total_seconds()))
    online = ago <= PRESENCE_ONLINE_SECONDS and not (logged_out and logged_out >= last)
    return {"is_online": online, "last_seen_at": last.isoformat(), "last_seen_seconds_ago": ago}


async def _mark_logged_out(request: Request) -> None:
    """Saat Keluar, status langsung merah tanpa menunggu 90 detik. Tidak pernah menggagalkan logout."""
    try:
        auth_header = request.headers.get("Authorization", "")
        token = auth_header[7:] if auth_header.startswith("Bearer ") else request.cookies.get("access_token")
        if not token:
            return
        payload = pyjwt.decode(token, get_jwt_secret(), algorithms=[JWT_ALGORITHM])
        if payload.get("type") != "access":
            return
        await db.users.update_one(
            {"_id": ObjectId(payload["sub"])},
            {"$set": {"logged_out_at": datetime.now(timezone.utc)}},
        )
    except Exception:
        return


@api.post("/presence/heartbeat")
async def presence_heartbeat(user: dict = Depends(get_current_user)):
    """Hanya memperbarui waktu aktif milik akun yang sedang login. Tidak menerima data apa pun."""
    now = datetime.now(timezone.utc)
    last = _as_utc(user.get("last_seen_at"))
    logged_out = _as_utc(user.get("logged_out_at"))
    stale = last is None or (now - last).total_seconds() >= PRESENCE_WRITE_MIN_SECONDS
    came_back = last is not None and logged_out is not None and logged_out >= last
    if stale or came_back:
        await db.users.update_one({"_id": ObjectId(user["id"])}, {"$set": {"last_seen_at": now}})
    return {"ok": True}


# ====================================================================
# FACE ENROLLMENT (Arahan Dosen: Kamera Langsung Wajib 3 Pose)
# ====================================================================
ANGLES = (("front", "Tampak Depan"), ("right", "Menoleh ke Kanan"), ("left", "Menoleh ke Kiri"))


@api.post("/auth/enroll-face")
async def enroll_face(
    background_tasks: BackgroundTasks,
    front: Optional[UploadFile] = File(None),
    right: Optional[UploadFile] = File(None),
    left: Optional[UploadFile] = File(None),
    user: dict = Depends(require_role(*PENGGUNA_FOTO)),
):
    """Perekaman/unggah 3 pose wajah terstandar (Depan, Kanan, Kiri) mahasiswa.

    Setiap pose diperiksa ketat di backend (standar kualitas = layanan pengenalan Vikry):
    - 3 berkas berbeda (anti-duplikat hash & embedding)
    - tepat 1 wajah terdeteksi
    - sisi wajah >= 112 px pada foto asli
    - kecerahan crop wajah 112x112 >= 60 (skala 0-255)
    - ketajaman (variansi Laplacian) crop wajah 112x112 >= 30
    - 5 landmark terdeteksi, arah hadap wajah (yaw) WAJIB sesuai perintah slot (Depan / Kanan / Kiri)
    - konsistensi identitas lintas 3 pose (orang yang sama).
    Mode API: ketiga pose yang lolos dikirim ke POST /pengguna/{NIM} layanan pengenalan wajah tim.
    """
    min_size = int(LOCKED_SETTINGS["min_wajah_acuan_px"])
    min_brightness = float(LOCKED_SETTINGS["min_kecerahan"])
    min_sharpness = float(LOCKED_SETTINGS["ambang_ketajaman"])
    conf_detect = float(LOCKED_SETTINGS["confidence_deteksi"])

    uploads = {"front": front, "right": right, "left": left}
    label_map = dict(ANGLES)
    missing = [label for angle, label in ANGLES if not uploads.get(angle)]
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"Wajib melengkapi tepat 3 pose (Tampak Depan, Menoleh ke Kanan, dan Menoleh ke Kiri). Pose belum lengkap: {', '.join(missing)}.",
        )

    # 1. Baca seluruh berkas & deteksi duplikat identik (jangan berhenti di slot ke-2 agar semua slot salah terdeteksi)
    raw_bytes: dict[str, bytes] = {}
    hashes: dict[str, str] = {}
    for angle, label in ANGLES:
        content = await uploads[angle].read()
        if not content:
            raise HTTPException(status_code=400, detail=f"[{label}] Data foto kosong. Silakan pilih atau ambil ulang.")
        raw_bytes[angle] = content
        hashes[angle] = hashlib.sha256(content).hexdigest()

    duplicate_errors: dict[str, str] = {}
    if hashes["right"] == hashes["front"]:
        duplicate_errors["right"] = (
            "[Menoleh ke Kanan] Foto identik dengan foto Depan. Wajib unggah foto berbeda yang menoleh ke KANAN."
        )
    if hashes["left"] == hashes["front"]:
        duplicate_errors["left"] = (
            "[Menoleh ke Kiri] Foto identik dengan foto Depan. Wajib unggah foto berbeda yang menoleh ke KIRI."
        )
    elif hashes["left"] == hashes["right"]:
        duplicate_errors["left"] = (
            "[Menoleh ke Kiri] Foto identik dengan foto Kanan. Wajib unggah foto berbeda yang menoleh ke KIRI."
        )

    # 2. Validasi kualitas + arah hadap pose (front / right / left) pada tiap slot
    validated = []
    pose_errors: list[str] = []
    for angle, label in ANGLES:
        if angle in duplicate_errors:
            pose_errors.append(duplicate_errors[angle])
            continue

        content = raw_bytes[angle]
        result = await asyncio.to_thread(
            validate_enroll_pose,
            content,
            min_size_px=min_size,
            min_brightness=min_brightness,
            min_sharpness=min_sharpness,
            conf_detect=conf_detect,
            expected_angle=angle,
        )
        if not result["ok"]:
            pose_errors.append(f"[{label}] {result['error']}")
        else:
            validated.append((angle, content, result))

    if pose_errors:
        if len(pose_errors) == 1:
            raise HTTPException(status_code=400, detail=pose_errors[0])
        raise HTTPException(
            status_code=400,
            detail=f"Verifikasi gagal pada {len(pose_errors)} pose: " + " | ".join(pose_errors),
        )

    # 3. Validasi silang lintas-pose: pastikan kanan vs kiri benar-benar berlawanan, bukan foto nyaris sama, dan orang yang sama
    res_by_angle = {angle: res for angle, _, res in validated}
    yaw_right = float(res_by_angle["right"].get("yaw_ratio", 0.5))
    yaw_left = float(res_by_angle["left"].get("yaw_ratio", 0.5))

    if (yaw_left - yaw_right) < 0.26:
        raise HTTPException(
            status_code=400,
            detail="[Menoleh ke Kanan] [Menoleh ke Kiri] Arah menoleh pada foto Kanan dan Kiri kurang berbeda. Pastikan satu foto jelas menoleh ke kanan dan satu lagi jelas menoleh ke kiri.",
        )

    pairs = (("front", "right"), ("front", "left"), ("right", "left"))
    for a, b in pairs:
        sim = cosine_similarity(res_by_angle[a]["embedding"], res_by_angle[b]["embedding"])
        yaw_diff = abs(float(res_by_angle[a].get("yaw_ratio", 0.5)) - float(res_by_angle[b].get("yaw_ratio", 0.5)))
        if sim >= 0.96 and yaw_diff < 0.12:
            raise HTTPException(
                status_code=400,
                detail=f"[{label_map[b]}] Foto terdeteksi hampir identik dengan pose {label_map[a]}. Wajib menggunakan 3 foto dengan arah pose berbeda.",
            )
        if a == "front" and sim < 0.22:
            raise HTTPException(
                status_code=400,
                detail=f"[{label_map[b]}] Wajah tidak tampak seperti orang yang sama dengan foto Depan. Pastikan ketiga foto adalah wajah Anda sendiri.",
            )

    # 4. Mode API: daftarkan ke layanan pengenalan wajah tim sebelum data lokal diganti
    recog_report = None
    recog_id = None
    if recog_client.is_enabled():
        user_doc = await db.users.find_one({"_id": ObjectId(user["id"])})
        recog_id = recog_client.recog_id_for(user_doc or user)
        foto = []
        for angle, label in ANGLES:
            ct = (uploads[angle].content_type or "image/jpeg").lower()
            foto.append((f"{angle}.jpg", raw_bytes[angle], ct))
        try:
            recog_report = await recog_client.daftar(recog_id, foto)
        except RecogError as exc:
            if exc.status_code is None:
                raise HTTPException(status_code=503, detail=f"Pendaftaran wajah belum bisa disimpan: {exc}")
            raise HTTPException(status_code=400, detail=f"Layanan pengenalan wajah menolak foto: {exc}")
        if not recog_report.get("tersimpan"):
            pesan = recog_client.pesan_laporan_daftar(recog_report.get("laporan") or [], [lbl for _, lbl in ANGLES])
            detail = " | ".join(pesan) if pesan else (recog_report.get("pesan") or "Foto belum memenuhi syarat.")
            raise HTTPException(status_code=400, detail=f"Verifikasi gagal di layanan pengenalan: {detail}")

    now = datetime.now(timezone.utc)
    await db.user_face_profiles.delete_many({"user_id": user["id"]})
    profiles_out = []

    for angle, content, result in validated:
        orig_ct = (uploads[angle].content_type or "image/jpeg").lower()
        if orig_ct not in ("image/jpeg", "image/png", "image/webp"):
            orig_ct = "image/jpeg"
        ext = ".png" if orig_ct == "image/png" else (".webp" if orig_ct == "image/webp" else ".jpg")
        stored = await asyncio.to_thread(
            put_object, f"{APP_NAME}/enrollments/{user['id']}/{angle}_{uuid.uuid4()}{ext}", content, orig_ct
        )
        path = stored["path"]
        await db.files.insert_one({
            "storage_path": path, "content_type": orig_ct, "is_deleted": False, "created_at": now
        })
        await db.user_face_profiles.insert_one({
            "user_id": user["id"],
            "angle": angle,
            "embedding": result["embedding"],
            "storage_path": path,
            "confidence": result["confidence"],
            "face_box": result["face_box"],
            "sharpness": result.get("sharpness"),
            "brightness": result.get("brightness"),
            "yaw_ratio": result.get("yaw_ratio"),
            "landmarks": result.get("landmarks"),
            "created_at": now,
        })
        profiles_out.append({"angle": angle, "confidence": result["confidence"], "image_url": f"/api/files/{path}"})

    import numpy as np
    embeddings = [r["embedding"] for _, _, r in validated]
    centroid_arr = np.mean(np.asarray(embeddings, dtype=np.float32), axis=0)
    c_norm = float(np.linalg.norm(centroid_arr))
    centroid_embedding = (centroid_arr / c_norm).tolist() if c_norm > 1e-6 else embeddings[0]

    user_update = {
        "face_embedding": centroid_embedding,
        "face_embeddings": embeddings,
        "reference_image": profiles_out[0]["image_url"][len("/api/files/"):],
        "needs_re_enrollment": False,
        "enrolled_at": now,
    }
    if recog_report is not None:
        user_update.update({
            "recog_id": recog_id,
            "recog_enrolled_at": now,
            "recog_peringatan": recog_report.get("peringatan"),
        })
    await db.users.update_one({"_id": ObjectId(user["id"])}, {"$set": user_update})

    # Sinkronisasi retroaktif keputusan di background agar respons verifikasi langsung cepat (hindari 504 timeout).
    # Mode API: foto acara lama dikirim ulang ke /kenali supaya foto pengguna baru ikut ditemukan.
    background_tasks.add_task(_reprocess_decisions_logic)

    return {
        "ok": True,
        "message": "Perekaman 3 pose biometrik wajah terstandar berhasil diselesaikan.",
        "profiles": profiles_out,
        "recog": {
            "mode": "api" if recog_report is not None else "lokal",
            "foto_lolos": recog_report.get("foto_lolos") if recog_report else None,
            "peringatan": recog_report.get("peringatan") if recog_report else None,
        },
    }


@api.get("/enrollment/status")
async def enrollment_status(user: dict = Depends(get_current_user)):
    doc = await db.users.find_one({"_id": ObjectId(user["id"])})
    profiles = []
    async for p in db.user_face_profiles.find({"user_id": user["id"]}):
        profiles.append({
            "angle": p["angle"],
            "confidence": p.get("confidence"),
            "image_url": f"/api/files/{p['storage_path']}",
        })
    embs = doc.get("face_embeddings") or []
    has_valid_3 = (len(embs) == 3)
    needs_re_enroll = doc.get("needs_re_enrollment", not has_valid_3 if doc.get("role") in PENGGUNA_FOTO else False)

    return {
        "enrolled": has_valid_3,
        "needs_re_enrollment": bool(needs_re_enroll),
        "profiles": profiles,
        "reference_url": f"/api/files/{doc['reference_image']}" if doc.get("reference_image") else None,
        "enrolled_at": doc.get("enrolled_at").isoformat() if isinstance(doc.get("enrolled_at"), datetime) else doc.get("enrolled_at"),
    }


# ====================================================================
# EVENTS (panitia + admin)
# ====================================================================
@api.post("/events")
async def create_event(payload: EventIn, user: dict = Depends(require_role("panitia", "admin"))):
    doc = {
        "name": payload.name.strip(),
        "description": payload.description or "",
        "date": payload.date,
        "location": payload.location or "",
        "created_by": user["id"],
        "created_by_name": user.get("name", ""),
        "created_at": datetime.now(timezone.utc),
        "photo_count": 0,
    }
    result = await db.events.insert_one(doc)
    doc["id"] = str(result.inserted_id)
    doc.pop("_id", None)
    doc["created_at"] = doc["created_at"].isoformat()
    return doc


def _check_event_panitia_access(event: dict, user: dict, action: str = "mengakses") -> None:
    """Pastikan akun panitia hanya bisa mengakses/mengelola acara yang dibuatnya sendiri."""
    if user.get("role") == "panitia" and event.get("created_by") != user.get("id"):
        raise HTTPException(
            status_code=403,
            detail=f"Anda tidak memiliki akses untuk {action} acara milik panitia lain.",
        )


@api.get("/events")
async def list_events(user: dict = Depends(get_current_user)):
    is_admin = user.get("role") == "admin"
    query = {"created_by": user["id"]} if user.get("role") == "panitia" else {}
    raw_events = await db.events.find(query).sort("created_at", -1).to_list(1000)

    creators_by_id: dict[str, dict] = {}
    if is_admin and raw_events:
        creator_oids = []
        for e in raw_events:
            cid = e.get("created_by")
            if cid:
                try:
                    creator_oids.append(ObjectId(cid))
                except Exception:
                    pass
        if creator_oids:
            async for u in db.users.find({"_id": {"$in": creator_oids}}, {"name": 1, "email": 1, "organization": 1, "role": 1}):
                creators_by_id[str(u["_id"])] = u

    events = []
    for e in raw_events:
        cid = e.get("created_by", "")
        item = {
            "id": str(e["_id"]),
            "name": e.get("name", ""),
            "description": e.get("description", ""),
            "date": e.get("date"),
            "location": e.get("location", ""),
            "created_by": cid,
            "created_by_name": e.get("created_by_name", ""),
            "photo_count": e.get("photo_count", 0),
            "created_at": e["created_at"].isoformat() if isinstance(e.get("created_at"), datetime) else e.get("created_at"),
        }
        if is_admin:
            cu = creators_by_id.get(cid)
            if cu:
                if not item["created_by_name"]:
                    item["created_by_name"] = cu.get("name", "")
                item["created_by_email"] = cu.get("email", "")
                item["created_by_org"] = cu.get("organization", "")
                item["created_by_role"] = cu.get("role", "")
        events.append(item)
    return events


@api.get("/events/{event_id}")
async def get_event(event_id: str, user: dict = Depends(get_current_user)):
    try:
        e = await db.events.find_one({"_id": ObjectId(event_id)})
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid event id")
    if not e:
        raise HTTPException(status_code=404, detail="Event tidak ditemukan")
    _check_event_panitia_access(e, user, "melihat")
    cid = e.get("created_by", "")
    res = {
        "id": str(e["_id"]),
        "name": e.get("name", ""),
        "description": e.get("description", ""),
        "date": e.get("date"),
        "location": e.get("location", ""),
        "created_by": cid,
        "created_by_name": e.get("created_by_name", ""),
        "photo_count": e.get("photo_count", 0),
    }
    if user.get("role") == "admin" and cid:
        try:
            cu = await db.users.find_one({"_id": ObjectId(cid)}, {"name": 1, "email": 1, "organization": 1, "role": 1})
        except Exception:
            cu = None
        if cu:
            if not res["created_by_name"]:
                res["created_by_name"] = cu.get("name", "")
            res["created_by_email"] = cu.get("email", "")
            res["created_by_org"] = cu.get("organization", "")
            res["created_by_role"] = cu.get("role", "")
    return res


@api.patch("/events/{event_id}")
@api.put("/events/{event_id}")
async def update_event(
    event_id: str,
    payload: EventUpdateIn,
    user: dict = Depends(require_role("panitia", "admin")),
):
    """Perbarui nama atau detail acara (hanya pemilik acara untuk panitia, atau admin)."""
    try:
        oid = ObjectId(event_id)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid event id")
    ev = await db.events.find_one({"_id": oid})
    if not ev:
        raise HTTPException(status_code=404, detail="Event tidak ditemukan")
    _check_event_panitia_access(ev, user, "mengubah")

    updates: dict[str, Any] = {}
    if payload.name is not None:
        clean_name = payload.name.strip()
        if len(clean_name) < 2:
            raise HTTPException(status_code=400, detail="Nama acara minimal 2 karakter")
        updates["name"] = clean_name
    if payload.description is not None:
        updates["description"] = payload.description.strip()
    if payload.date is not None:
        updates["date"] = payload.date or None
    if payload.location is not None:
        updates["location"] = payload.location.strip()

    if updates:
        updates["updated_at"] = datetime.now(timezone.utc)
        await db.events.update_one({"_id": oid}, {"$set": updates})
        if "name" in updates:
            await db.notifications.update_many(
                {"event_id": event_id},
                {"$set": {"event_name": updates["name"]}},
            )

    updated = await db.events.find_one({"_id": oid})
    cid = (updated or {}).get("created_by", "")
    res = {
        "id": str(updated["_id"]),
        "name": updated.get("name", ""),
        "description": updated.get("description", ""),
        "date": updated.get("date"),
        "location": updated.get("location", ""),
        "created_by": cid,
        "created_by_name": updated.get("created_by_name", ""),
        "photo_count": updated.get("photo_count", 0),
    }
    if user.get("role") == "admin" and cid:
        try:
            cu = await db.users.find_one({"_id": ObjectId(cid)}, {"name": 1, "email": 1, "organization": 1, "role": 1})
        except Exception:
            cu = None
        if cu:
            if not res["created_by_name"]:
                res["created_by_name"] = cu.get("name", "")
            res["created_by_email"] = cu.get("email", "")
            res["created_by_org"] = cu.get("organization", "")
            res["created_by_role"] = cu.get("role", "")
    return res


@api.delete("/events/{event_id}")
async def delete_event(event_id: str, user: dict = Depends(require_role("admin"))):
    try:
        oid = ObjectId(event_id)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid event id")
    ev = await db.events.find_one({"_id": oid})
    if not ev:
        raise HTTPException(status_code=404, detail="Event tidak ditemukan")

    paths_to_delete: list[str] = []
    photos = db.photos.find({"event_id": event_id})
    async for p in photos:
        if p.get("stored_filename"):
            paths_to_delete.append(p["stored_filename"])
        async for fdoc in db.faces.find({"photo_id": p["id"]}):
            if fdoc.get("crop_path"):
                paths_to_delete.append(fdoc["crop_path"])
        await db.faces.delete_many({"photo_id": p["id"]})
        await db.matches.delete_many({"photo_id": p["id"]})
        await db.notifications.delete_many({"photo_id": p["id"]})
        await db.feedback.delete_many({"photo_id": p["id"]})

    await db.photos.delete_many({"event_id": event_id})
    await db.events.delete_one({"_id": oid})

    if paths_to_delete:
        await db.files.update_many({"storage_path": {"$in": paths_to_delete}}, {"$set": {"is_deleted": True}})
        for p_path in paths_to_delete:
            await asyncio.to_thread(delete_object, p_path)

    return {"ok": True, "message": "Acara dan seluruh fotonya berhasil dihapus"}


# ====================================================================
# PHOTO UPLOAD + BACKGROUND PIPELINE
# ====================================================================
async def _process_photo_task(photo_id: str, image_bytes: bytes, event_id: str):
    """Background task pemrosesan foto acara.

    Mode API (RECOG_API_URL diisi): foto resolusi asli dikirim ke POST /kenali layanan tim.
    Mode lokal (cadangan): pipeline enam tahap dijalankan di server ini.
    """
    try:
        await db.photos.update_one({"id": photo_id}, {"$set": {"status": "processing"}})

        if recog_client.is_enabled():
            p = await db.photos.find_one({"id": photo_id})
            await _process_photo_via_api(
                photo_id, image_bytes, event_id,
                original_filename=(p or {}).get("original_filename"), notify=True,
            )
            return

        settings = await _get_all_settings()
        conf_det = float(settings.get("confidence_deteksi", 0.4639))

        # Tahap 1, 2, 3, 4
        result = await asyncio.to_thread(process_event_photo, image_bytes, conf_detect=conf_det, imgsz=1088)
        if not result["ok"]:
            await db.photos.update_one({"id": photo_id}, {"$set": {"status": "failed", "error": result.get("error")}})
            return

        # Simpan crop wajah ke storage & DB
        now = datetime.now(timezone.utc)
        stored_faces = []
        for face in result["faces"]:
            crop_path = None
            if face.get("crop_bytes"):
                stored = await asyncio.to_thread(
                    put_object, f"{APP_NAME}/faces/{event_id}/{face['face_id']}.jpg", face["crop_bytes"], "image/jpeg"
                )
                crop_path = stored["path"]
                await db.files.insert_one({
                    "storage_path": crop_path, "content_type": "image/jpeg", "is_deleted": False, "created_at": now
                })

            face_doc = {
                "face_id": face["face_id"],
                "photo_id": photo_id,
                "event_id": event_id,
                "label": face["label"],
                "box": face["box"],
                "confidence": face["confidence"],
                "width": face["width"],
                "height": face["height"],
                "min_side": face["min_side"],
                "sharpness": face["sharpness"],
                "landmarks": face["landmarks"],
                "crop_path": crop_path,
                "embedding": face["embedding"],
                "status": "UNKNOWN",
                "source": "lokal",
                "created_at": now,
            }
            await db.faces.insert_one(face_doc)
            stored_faces.append(face_doc)

        # Tahap 5 & 6: keputusan per wajah (aturan sama dengan layanan pengenalan tim)
        students = await _load_enrolled_students()
        evaluated = evaluate_face_matches(stored_faces, students, settings)
        _apply_manual_decisions(evaluated, await _manual_decisions(photo_id))

        await _save_photo_decisions(
            photo_id, event_id, evaluated,
            extra_photo_fields={
                "status": "done",
                "condition": result["condition"],
                "used_restoration": result["used_restoration"],
                "image_width": result["image_width"],
                "image_height": result["image_height"],
                "face_count": len(result["faces"]),
                "processed_at": now,
                "error": None,
                "recog_mode": "lokal",
            },
            notify=True,
        )
    except RecogError as exc:
        logger.warning("Layanan pengenalan gagal untuk foto %s: %s", photo_id, exc)
        await db.photos.update_one({"id": photo_id}, {"$set": {"status": "failed", "error": f"Layanan pengenalan wajah: {exc}"}})
    except Exception as exc:
        logger.exception("Pipeline failed for photo %s: %s", photo_id, exc)
        await db.photos.update_one({"id": photo_id}, {"$set": {"status": "failed", "error": str(exc)}})


def _read_image_size(data: bytes) -> tuple[int, int] | None:
    """Baca lebar x tinggi gambar dari header saja (tanpa decode penuh). None jika bukan gambar valid."""
    try:
        from PIL import Image
        with Image.open(io.BytesIO(data)) as im:
            return int(im.size[0]), int(im.size[1])
    except Exception:
        return None


def _check_photo_quality(data: bytes, min_res_px: int) -> tuple[bool, str | None, int, int]:
    """Validasi kualitas piksel foto acara (arahan Bimbingan 5).

    Sisi terpanjang foto wajib >= min_res_px. Foto hasil kompresi WhatsApp (~1200 px)
    akan ditolak agar landmark wajah dari foto jarak jauh tetap terbaca model.
    """
    size = _read_image_size(data)
    if size is None:
        return False, "Berkas bukan gambar yang valid (gunakan JPG, PNG, atau WEBP).", 0, 0
    w, h = size
    if min_res_px > 0 and max(w, h) < min_res_px:
        return (
            False,
            f"Kualitas piksel di bawah {min_res_px} px (foto ini {w}x{h} px). "
            "Gunakan foto asli dari kamera, bukan foto kiriman WhatsApp.",
            w,
            h,
        )
    return True, None, w, h


@api.get("/upload/rules")
async def upload_rules(user: dict = Depends(require_role("panitia", "admin"))):
    """Aturan unggah foto acara, dipakai frontend untuk cek kualitas sebelum upload."""
    settings = await _get_all_settings()
    return {
        "min_resolusi_foto_px": int(settings.get("min_resolusi_foto_px", 2000) or 0),
        "allowed_types": ["image/jpeg", "image/png", "image/webp"],
    }


@api.post("/events/{event_id}/photos")
async def upload_photos(
    event_id: str,
    background: BackgroundTasks,
    files: list[UploadFile] = File(...),
    user: dict = Depends(require_role("panitia", "admin")),
):
    try:
        event = await db.events.find_one({"_id": ObjectId(event_id)})
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid event id")
    if not event:
        raise HTTPException(status_code=404, detail="Event tidak ditemukan")
    _check_event_panitia_access(event, user, "mengunggah foto ke")

    settings = await _get_all_settings()
    min_res_px = int(settings.get("min_resolusi_foto_px", 2000) or 0)

    created = []
    rejected = []
    allowed_exts = {"jpg", "jpeg", "png", "webp"}
    for upload in files:
        content = await upload.read()
        if not content:
            rejected.append({"filename": upload.filename, "reason": "Berkas kosong."})
            continue

        ok_quality, reason, img_w, img_h = await asyncio.to_thread(_check_photo_quality, content, min_res_px)
        if not ok_quality:
            rejected.append({"filename": upload.filename, "width": img_w, "height": img_h, "reason": reason})
            continue

        ext = (upload.filename or "img.jpg").rsplit(".", 1)[-1].lower()
        if ext not in allowed_exts:
            ext = "jpg"

        photo_id = str(uuid.uuid4())
        stored = await asyncio.to_thread(put_object, f"{APP_NAME}/events/{event_id}/{photo_id}.{ext}", content, MIME.get(ext, "image/jpeg"))
        filename = stored["path"]
        await db.files.insert_one({
            "storage_path": filename, "content_type": MIME.get(ext, "image/jpeg"), "is_deleted": False,
            "created_at": datetime.now(timezone.utc),
        })

        doc = {
            "id": photo_id,
            "event_id": event_id,
            "original_filename": upload.filename,
            "stored_filename": filename,
            "uploaded_by": user["id"],
            "status": "queued",
            "created_at": datetime.now(timezone.utc),
            "face_count": 0,
            "match_count": 0,
        }
        await db.photos.insert_one(doc)
        await db.events.update_one({"_id": ObjectId(event_id)}, {"$inc": {"photo_count": 1}})
        background.add_task(_process_photo_task, photo_id, content, event_id)
        created.append({"id": photo_id, "filename": filename, "status": "queued", "width": img_w, "height": img_h})

    # Semua berkas ditolak -> gagal upload dengan keterangan yang jelas
    if not created and rejected:
        if len(rejected) == 1:
            detail = rejected[0]["reason"]
        else:
            detail = f"{len(rejected)} foto ditolak. {rejected[0]['reason']}"
        raise HTTPException(status_code=400, detail=detail)

    return {
        "uploaded": created,
        "count": len(created),
        "rejected": rejected,
        "rejected_count": len(rejected),
        "min_resolusi_foto_px": min_res_px,
    }


@api.get("/events/{event_id}/photos")
async def list_event_photos(event_id: str, user: dict = Depends(get_current_user)):
    try:
        event = await db.events.find_one({"_id": ObjectId(event_id)})
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid event id")
    if not event:
        raise HTTPException(status_code=404, detail="Event tidak ditemukan")
    _check_event_panitia_access(event, user, "melihat foto")
    cursor = db.photos.find({"event_id": event_id}).sort("created_at", -1)
    results = []
    async for p in cursor:
        results.append({
            "id": p["id"],
            "stored_filename": p["stored_filename"],
            "original_filename": p.get("original_filename"),
            "url": f"/api/files/{p['stored_filename']}",
            "status": p.get("status"),
            "face_count": p.get("face_count", 0),
            "match_count": p.get("match_count", 0),
            "condition": p.get("condition"),
            "used_restoration": p.get("used_restoration", False),
            "image_width": p.get("image_width"),
            "image_height": p.get("image_height"),
            "faces": p.get("faces", []),
            "created_at": p["created_at"].isoformat() if isinstance(p.get("created_at"), datetime) else p.get("created_at"),
        })
    return results


@api.get("/photos/{photo_id}")
async def photo_detail(photo_id: str, user: dict = Depends(get_current_user)):
    p = await db.photos.find_one({"id": photo_id})
    if not p:
        raise HTTPException(status_code=404, detail="Photo not found")

    if user.get("role") == "panitia" and p.get("event_id"):
        try:
            ev = await db.events.find_one({"_id": ObjectId(p["event_id"])})
        except Exception:
            ev = None
        if not ev or ev.get("created_by") != user.get("id"):
            raise HTTPException(status_code=403, detail="Anda tidak memiliki akses ke detail foto acara panitia lain.")

    is_student = (user.get("role") in PENGGUNA_FOTO)
    query_match = {"photo_id": photo_id}
    if is_student:
        # PRIVASI MAHASISWA: Mahasiswa HANYA boleh melihat kecocokan dirinya sendiri!
        query_match["user_id"] = user["id"]
        query_match["status"] = "COCOK"

    matches = []
    user_matched_face_ids = set()
    async for m in db.matches.find(query_match):
        u = await db.users.find_one({"_id": ObjectId(m["user_id"])})
        user_matched_face_ids.add(m["face_id"])
        matches.append({
            "user_id": m["user_id"],
            "name": u.get("name", "Mahasiswa") if u else "Mahasiswa",
            "nim": u.get("nim") if u else None,
            "face_id": m["face_id"],
            "similarity": m.get("similarity", 0.0),
            "status": m.get("status", "COCOK"),
        })

    # Ambil daftar wajah (fallback ke db.faces jika p.faces kosong)
    raw_faces = p.get("faces")
    if not raw_faces:
        raw_faces = []
        async for fdoc in db.faces.find({"photo_id": photo_id}):
            raw_faces.append({
                "face_id": fdoc["face_id"],
                "box": fdoc["box"],
                "confidence": fdoc.get("confidence", 0.0),
                "crop_url": f"/api/files/{fdoc['crop_path']}" if fdoc.get("crop_path") else None,
                "status": fdoc.get("status", "UNKNOWN"),
                "top1_name": fdoc.get("top1_name"),
                "top1_score": fdoc.get("top1_score", 0.0),
                "top1_user_id": fdoc.get("top1_user_id"),
            })

    # Filter face details jika mahasiswa: lindungi privasi mahasiswa lain
    faces_out = []
    for f in raw_faces:
        f_item = dict(f)
        if is_student:
            if f_item.get("face_id") in user_matched_face_ids:
                f_item["is_me"] = True
                f_item["status"] = "COCOK"
                f_item["top1_name"] = user.get("name", "Anda")
            else:
                f_item["is_me"] = False
                f_item["status"] = "UNKNOWN"
                f_item.pop("top1_name", None)
                f_item.pop("top1_score", None)
                f_item.pop("top1_user_id", None)
        faces_out.append(f_item)

    return {
        "id": p["id"],
        "url": f"/api/files/{p['stored_filename']}",
        "original_filename": p.get("original_filename"),
        "event_id": p["event_id"],
        "status": p.get("status"),
        "face_count": p.get("face_count", 0),
        "match_count": len(matches) if is_student else p.get("match_count", 0),
        "image_width": p.get("image_width"),
        "image_height": p.get("image_height"),
        "faces": faces_out,
        "matches": matches,
        "condition": p.get("condition"),
        "used_restoration": p.get("used_restoration", False),
    }


@api.delete("/photos/{photo_id}")
async def delete_photo(photo_id: str, user: dict = Depends(require_role("panitia", "admin"))):
    """Hapus satu foto acara beserta wajah, kecocokan, notifikasi, dan berkas penyimpanannya."""
    photo = await db.photos.find_one({"id": photo_id})
    if not photo:
        raise HTTPException(status_code=404, detail="Foto tidak ditemukan")

    event_id = photo.get("event_id")
    event = None
    if event_id:
        try:
            event = await db.events.find_one({"_id": ObjectId(event_id)})
        except Exception:
            event = None

    if event:
        _check_event_panitia_access(event, user, "menghapus foto dari")
    elif user.get("role") == "panitia" and photo.get("uploaded_by") != user.get("id"):
        raise HTTPException(status_code=403, detail="Anda tidak memiliki akses untuk menghapus foto ini.")

    paths_to_delete: list[str] = []
    if photo.get("stored_filename"):
        paths_to_delete.append(photo["stored_filename"])
    async for fdoc in db.faces.find({"photo_id": photo_id}):
        if fdoc.get("crop_path"):
            paths_to_delete.append(fdoc["crop_path"])

    await db.faces.delete_many({"photo_id": photo_id})
    await db.matches.delete_many({"photo_id": photo_id})
    await db.notifications.delete_many({"photo_id": photo_id})
    await db.feedback.delete_many({"photo_id": photo_id})
    await db.photos.delete_one({"id": photo_id})

    if event_id and event:
        new_count = await db.photos.count_documents({"event_id": event_id})
        await db.events.update_one({"_id": ObjectId(event_id)}, {"$set": {"photo_count": new_count}})

    if paths_to_delete:
        await db.files.update_many({"storage_path": {"$in": paths_to_delete}}, {"$set": {"is_deleted": True}})
        for p_path in paths_to_delete:
            await asyncio.to_thread(delete_object, p_path)

    return {"ok": True, "message": "Foto berhasil dihapus"}


# ====================================================================
# STUDENT PERSONAL GALLERY & NOTIFICATIONS
# ====================================================================
@api.get("/me/gallery")
async def my_gallery(
    event_id: Optional[str] = Query(default=None),
    user: dict = Depends(require_role(*PENGGUNA_FOTO)),
):
    """Galeri Pribadi Mahasiswa.

    Aturan:
    - Tanpa filter slider dinamis dari sisi pengguna.
    - HANYA memuat foto yang berstatus COCOK.
    - Foto yang dilaporkan sebagai 'Bukan Foto Saya' dikecualikan.
    """
    rejected = set()
    async for fb in db.feedback.find({"user_id": user["id"], "reason": "not_me"}):
        if fb.get("photo_id"):
            rejected.add(fb["photo_id"])

    match_query = {"user_id": user["id"], "status": "COCOK"}
    if event_id and event_id != "all":
        match_query["event_id"] = event_id

    cursor = db.matches.find(match_query).sort("created_at", -1)
    seen_photos = set()
    sim_map: dict[str, float] = {}
    photo_ids: list[str] = []

    async for m in cursor:
        pid = m["photo_id"]
        if pid in rejected:
            continue
        if pid in seen_photos:
            sim_map[pid] = max(sim_map[pid], m.get("similarity", 0.0))
            continue
        seen_photos.add(pid)
        photo_ids.append(pid)
        sim_map[pid] = m.get("similarity", 0.0)

    photos = []
    for pid in photo_ids:
        p = await db.photos.find_one({"id": pid})
        if not p:
            continue
        ev = await db.events.find_one({"_id": ObjectId(p["event_id"])})
        photos.append({
            "id": p["id"],
            "url": f"/api/files/{p['stored_filename']}",
            "event_name": ev.get("name", "") if ev else "",
            "event_id": p["event_id"],
            "similarity": sim_map.get(pid, 0.0),
            "created_at": p["created_at"].isoformat() if isinstance(p.get("created_at"), datetime) else p.get("created_at"),
        })
    return photos


@api.post("/photos/{photo_id}/not-me")
async def mark_photo_not_me(
    photo_id: str,
    user: dict = Depends(require_role(*PENGGUNA_FOTO)),
):
    """Tandai umpan balik 'Bukan Foto Saya'.

    Foto dikeluarkan dari galeri mahasiswa, status match dihapus,
    dan dicatat di koleksi 'feedback' (user_id, photo_id, face_id, skor, waktu).
    """
    match = await db.matches.find_one({"user_id": user["id"], "photo_id": photo_id})
    score = match.get("similarity", 0.0) if match else 0.0
    face_id = match.get("face_id") if match else None

    # Hapus match
    await db.matches.delete_many({"user_id": user["id"], "photo_id": photo_id})

    # Kurangi match_count pada photo jika sebelumnya COCOK
    p = await db.photos.find_one({"id": photo_id})
    event_id = p.get("event_id") if p else None
    if p and p.get("match_count", 0) > 0:
        await db.photos.update_one({"id": photo_id}, {"$inc": {"match_count": -1}})

    # Catat ke koleksi feedback
    now = datetime.now(timezone.utc)
    await db.feedback.insert_one({
        "user_id": user["id"],
        "photo_id": photo_id,
        "face_id": face_id,
        "event_id": event_id,
        "score": score,
        "reason": "not_me",
        "reported_at": now,
    })

    face_doc = await db.faces.find_one({"face_id": face_id}) if face_id else None
    await _kirim_umpan_balik(user["id"], face_doc, photo_id, False, score)

    return {"ok": True, "message": "Foto berhasil ditandai bukan foto Anda dan dikeluarkan dari galeri."}


@api.post("/me/gallery/feedback")
async def gallery_feedback(
    data: FeedbackIn,
    user: dict = Depends(require_role(*PENGGUNA_FOTO)),
):
    return await mark_photo_not_me(data.photo_id, user)


@api.get("/me/notifications")
async def my_notifications(user: dict = Depends(get_current_user)):
    cursor = db.notifications.find({"user_id": user["id"]}).sort("created_at", -1).limit(50)
    out = []
    async for n in cursor:
        photo = await db.photos.find_one({"id": n.get("photo_id")}) if n.get("photo_id") else None
        event = await db.events.find_one({"_id": ObjectId(photo["event_id"])}) if photo else None
        out.append({
            "id": str(n["_id"]),
            "message": n["message"],
            "photo_id": n.get("photo_id"),
            "photo_url": f"/api/files/{photo['stored_filename']}" if photo else None,
            "event_name": event.get("name") if event else None,
            "read": n.get("read", False),
            "created_at": n["created_at"].isoformat() if isinstance(n.get("created_at"), datetime) else n.get("created_at"),
        })
    return out


@api.post("/me/notifications/read-all")
async def read_all_notifications(user: dict = Depends(get_current_user)):
    await db.notifications.update_many({"user_id": user["id"]}, {"$set": {"read": True}})
    return {"ok": True}


# ====================================================================
# KONFIRMASI FOTO PERLU_CEK (Khusus Akun Mahasiswa Bersangkutan & Admin)
# ====================================================================
async def _kirim_umpan_balik(user_id: str, face: dict | None, photo_id: str, benar: bool, skor: float | None) -> None:
    """Teruskan jawaban pengguna ke POST /umpan-balik layanan pengenalan (mode API)."""
    if not recog_client.is_enabled():
        return
    u = await db.users.find_one({"_id": ObjectId(user_id)})
    if not u:
        return
    nama = u.get("recog_id") or recog_client.recog_id_for(u)
    label = (face or {}).get("label") or "-"
    await recog_client.umpan_balik(photo_id, label, nama, benar, skor)


@api.get("/verification/queue")
async def get_verification_queue(user: dict = Depends(require_role(*PENGGUNA_FOTO, "admin"))):
    """Daftar wajah PERLU_CEK.
    - Mahasiswa: HANYA melihat wajah kandidat dirinya sendiri (top1_user_id == user['id']) demi privasi.
    - Admin: dapat memantau seluruh antrean evaluasi.
    """
    query: dict[str, Any] = {"status": "PERLU_CEK"}
    if user.get("role") in PENGGUNA_FOTO:
        query["top1_user_id"] = user["id"]

    cursor = db.faces.find(query).sort("created_at", -1)
    queue = []
    async for f in cursor:
        pid = f.get("photo_id")
        photo = await db.photos.find_one({"id": pid})
        ev = await db.events.find_one({"_id": ObjectId(f["event_id"])}) if f.get("event_id") else None
        queue.append({
            "face_id": f["face_id"],
            "photo_id": pid,
            "event_id": f.get("event_id"),
            "event_name": ev.get("name", "Acara Kampus") if ev else "Acara Kampus",
            "label": f.get("label", "Wajah"),
            "crop_url": f"/api/files/{f['crop_path']}" if f.get("crop_path") else None,
            "photo_url": f"/api/files/{photo['stored_filename']}" if photo else None,
            "box": f["box"],
            "candidate_user_id": f.get("top1_user_id"),
            "candidate_name": f.get("top1_name", "Kandidat Tidak Diketahui"),
            "candidate_nim": f.get("top1_nim"),
            "score": f.get("top1_score", 0.0),
            "min_side": f.get("min_side", 0),
            "sharpness": f.get("sharpness", 0.0),
            "data_leakage": f.get("data_leakage", False),
            "created_at": f["created_at"].isoformat() if isinstance(f.get("created_at"), datetime) else f.get("created_at"),
        })
    return queue


@api.post("/verification/{face_id}/confirm")
async def confirm_verification_face(face_id: str, user: dict = Depends(require_role(*PENGGUNA_FOTO, "admin"))):
    """Konfirmasi wajah PERLU_CEK menjadi COCOK lalu masukkan ke galeri pribadi mahasiswa."""
    face = await db.faces.find_one({"face_id": face_id})
    if not face:
        raise HTTPException(status_code=404, detail="Wajah tidak ditemukan")

    uid = face.get("top1_user_id")
    if not uid:
        raise HTTPException(status_code=400, detail="Wajah ini tidak memiliki identitas kandidat")

    # Privasi & otorisasi: Mahasiswa hanya boleh mengonfirmasi wajah kandidat miliknya sendiri
    if user.get("role") in PENGGUNA_FOTO and uid != user["id"]:
        raise HTTPException(status_code=403, detail="Anda tidak memiliki akses untuk mengonfirmasi wajah ini")

    now = datetime.now(timezone.utc)
    pid = face["photo_id"]
    eid = face["event_id"]

    await db.faces.update_one({"face_id": face_id}, {"$set": {"status": "COCOK"}})
    await db.matches.update_one(
        {"face_id": face_id},
        {"$set": {
            "user_id": uid,
            "name": face.get("top1_name"),
            "face_id": face_id,
            "photo_id": pid,
            "event_id": eid,
            "similarity": face.get("top1_score", 0.0),
            "status": "COCOK",
            "confirmed_by": user["id"],
            "confirmed_at": now,
        }},
        upsert=True,
    )

    # Catat jawaban "Ya, ini saya" (dipertahankan saat foto diproses ulang) dan teruskan ke layanan pengenalan
    await db.feedback.insert_one({
        "user_id": uid,
        "photo_id": pid,
        "face_id": face_id,
        "event_id": eid,
        "score": face.get("top1_score", 0.0),
        "reason": "confirmed",
        "by": user["id"],
        "reported_at": now,
    })
    await _kirim_umpan_balik(uid, face, pid, True, face.get("top1_score"))

    # Sinkronkan status face & match_count di dokumen foto
    await db.photos.update_one(
        {"id": pid, "faces.face_id": face_id},
        {"$set": {"faces.$.status": "COCOK"}},
    )
    cocok_count = await db.matches.count_documents({"photo_id": pid, "status": "COCOK"})
    await db.photos.update_one({"id": pid}, {"$set": {"match_count": cocok_count}})

    # Jika dikonfirmasi oleh Admin, kirim notifikasi ke mahasiswa
    if user.get("role") not in PENGGUNA_FOTO:
        ev = await db.events.find_one({"_id": ObjectId(eid)}) if eid else None
        ev_name = ev.get("name", "acara kampus") if ev else "acara kampus"
        await db.notifications.insert_one({
            "user_id": uid,
            "message": f"Foto baru Anda dari acara {ev_name} telah dikonfirmasi masuk ke galeri.",
            "photo_id": pid,
            "event_id": eid,
            "event_name": ev_name,
            "read": False,
            "created_at": now,
        })

    return {"ok": True, "message": "Foto berhasil dikonfirmasi dan langsung ditambahkan ke Galeri Pribadi Anda."}


@api.post("/verification/{face_id}/reject")
async def reject_verification_face(face_id: str, user: dict = Depends(require_role(*PENGGUNA_FOTO, "admin"))):
    """Tolak wajah PERLU_CEK menjadi UNKNOWN (tidak masuk ke galeri)."""
    face = await db.faces.find_one({"face_id": face_id})
    if not face:
        raise HTTPException(status_code=404, detail="Wajah tidak ditemukan")

    if user.get("role") in PENGGUNA_FOTO and face.get("top1_user_id") != user["id"]:
        raise HTTPException(status_code=403, detail="Anda tidak memiliki akses untuk menolak wajah ini")

    await db.faces.update_one({"face_id": face_id}, {"$set": {"status": "UNKNOWN", "manual": "rejected"}})
    await db.matches.delete_many({"face_id": face_id})
    await db.photos.update_one(
        {"id": face["photo_id"], "faces.face_id": face_id},
        {"$set": {"faces.$.status": "UNKNOWN"}},
    )

    # Catat jawaban "Bukan" dan teruskan ke layanan pengenalan
    cand_uid = face.get("top1_user_id")
    if cand_uid:
        await db.feedback.insert_one({
            "user_id": cand_uid,
            "photo_id": face["photo_id"],
            "face_id": face_id,
            "event_id": face.get("event_id"),
            "score": face.get("top1_score", 0.0),
            "reason": "rejected",
            "by": user["id"],
            "reported_at": datetime.now(timezone.utc),
        })
        await _kirim_umpan_balik(cand_uid, face, face["photo_id"], False, face.get("top1_score"))

    return {"ok": True, "message": "Wajah ditandai bukan milik Anda dan dihapus dari daftar konfirmasi."}


# ====================================================================
# ADMIN SETTINGS & MANAGEMENT
# ====================================================================
@api.get("/admin/settings")
async def get_admin_settings(user: dict = Depends(require_role("admin"))):
    """Membaca pengaturan. Ambang keputusan dikunci (hanya tampil), min_resolusi_foto_px dapat diubah."""
    settings = await _get_all_settings()
    return {
        "settings": settings,
        "locked_keys": list(LOCKED_SETTINGS.keys()),
        "editable_keys": list(DEFAULT_SETTINGS.keys()),
        "recog_mode": "api" if recog_client.is_enabled() else "lokal",
    }


@api.put("/admin/settings")
async def update_admin_settings(payload: SettingsIn, user: dict = Depends(require_role("admin"))):
    """Mengubah pengaturan aplikasi web. Ambang keputusan tidak dapat diubah dari sini."""
    for k, v in payload.dict().items():
        if k in DEFAULT_SETTINGS:
            await _set_setting(k, v)

    updated = await _get_all_settings()
    return {
        "ok": True,
        "message": "Pengaturan unggah berhasil disimpan. Ambang keputusan dikunci sesuai hasil eksperimen tim.",
        "settings": updated,
        "locked_keys": list(LOCKED_SETTINGS.keys()),
    }


@api.post("/admin/reprocess-decisions")
async def reprocess_decisions(user: dict = Depends(require_role("admin"))):
    """Proses ulang keputusan seluruh foto.

    Mode API: foto dikirim ulang ke layanan pengenalan di latar belakang (bisa beberapa menit).
    Mode lokal: dihitung ulang dari embedding tersimpan.
    """
    if recog_client.is_enabled():
        asyncio.create_task(_reprocess_decisions_logic())
        return {"ok": True, "mode": "api", "background": True, "photos_processed": 0,
                "total_cocok": 0, "total_perlu_cek": 0, "total_unknown": 0,
                "message": "Proses ulang berjalan di latar belakang melalui layanan pengenalan wajah."}
    return await _reprocess_decisions_logic()


@api.get("/admin/recog-status")
async def recog_status(user: dict = Depends(require_role("admin"))):
    """Status koneksi ke layanan pengenalan wajah tim (paket_rifal)."""
    if not recog_client.is_enabled():
        return {"mode": "lokal", "url": None, "ok": True, "ambang": {
            "accept": LOCKED_SETTINGS["ambang_cocok"], "review": LOCKED_SETTINGS["ambang_perlu_cek"]}}
    try:
        st = await recog_client.status()
        belum_sinkron = await db.users.count_documents({
            "role": {"$in": list(PENGGUNA_FOTO)},
            "face_embeddings": {"$exists": True, "$ne": None},
            "recog_enrolled_at": {"$exists": False},
        })
        return {"mode": "api", "url": recog_client.base_url(), "ok": True, **st, "belum_sinkron": belum_sinkron}
    except RecogError as exc:
        return {"mode": "api", "url": recog_client.base_url(), "ok": False, "error": str(exc)}


@api.post("/admin/recog-sync")
async def recog_sync(user: dict = Depends(require_role("admin"))):
    """Kirim foto 3 pose yang sudah tersimpan ke layanan pengenalan (akun lama yang belum tersinkron)."""
    if not recog_client.is_enabled():
        raise HTTPException(status_code=400, detail="RECOG_API_URL belum diisi; mode API tidak aktif.")
    hasil = await _sync_enrollments_to_api(only_missing=True)
    if hasil["terkirim"]:
        asyncio.create_task(_reprocess_decisions_logic())
    return hasil


@api.get("/admin/feedback-summary")
async def get_feedback_summary(user: dict = Depends(require_role("admin"))):
    """Ringkasan umpan balik 'Bukan Foto Saya' per acara untuk evaluasi false acceptance."""
    events = await db.events.find({}).to_list(1000)
    event_map = {str(e["_id"]): e.get("name", "Tanpa Nama") for e in events}

    reports = await db.feedback.find({"reason": "not_me"}).to_list(5000)
    per_event: dict[str, dict] = {}

    for r in reports:
        eid = r.get("event_id") or "other"
        ename = event_map.get(eid, "Acara Lainnya")
        if eid not in per_event:
            per_event[eid] = {
                "event_id": eid,
                "event_name": ename,
                "count": 0,
                "reports": [],
            }
        per_event[eid]["count"] += 1
        per_event[eid]["reports"].append({
            "user_id": r.get("user_id"),
            "photo_id": r.get("photo_id"),
            "score": r.get("score"),
            "reported_at": r["reported_at"].isoformat() if isinstance(r.get("reported_at"), datetime) else r.get("reported_at"),
        })

    summary_list = sorted(list(per_event.values()), key=lambda x: x["count"], reverse=True)
    return {
        "total_feedback": len(reports),
        "per_event": summary_list,
    }


@api.get("/admin/stats")
async def admin_stats(user: dict = Depends(require_role("admin"))):
    users_total = await db.users.count_documents({})
    mhs = await db.users.count_documents({"role": "mahasiswa"})
    panitia = await db.users.count_documents({"role": "panitia"})
    non_mhs = await db.users.count_documents({"role": ROLE_NON_MAHASISWA})
    enrolled = await db.users.count_documents({"role": {"$in": list(PENGGUNA_FOTO)}, "face_embeddings": {"$size": 3}})
    events_total = await db.events.count_documents({})
    photos_total = await db.photos.count_documents({})
    photos_done = await db.photos.count_documents({"status": "done"})
    faces_total = await db.faces.count_documents({})
    faces_cocok = await db.faces.count_documents({"status": "COCOK"})
    faces_perlu_cek = await db.faces.count_documents({"status": "PERLU_CEK"})
    feedback_total = await db.feedback.count_documents({"reason": "not_me"})
    pending_panitia = await db.users.count_documents({"role": "panitia", "approval_status": "pending"})
    pddikti_count = await db.pddikti_students.count_documents({})
    settings = await _get_all_settings()

    return {
        "users_total": users_total,
        "mahasiswa": mhs,
        "non_mahasiswa": non_mhs,
        "panitia": panitia,
        "pending_panitia": pending_panitia,
        "pddikti_count": pddikti_count,
        "enrolled_students": enrolled,
        "events_total": events_total,
        "photos_total": photos_total,
        "photos_done": photos_done,
        "faces_total": faces_total,
        "faces_cocok": faces_cocok,
        "faces_perlu_cek": faces_perlu_cek,
        "feedback_not_me": feedback_total,
        "settings": settings,
    }


# ---------- ADMIN: PERSETUJUAN (ACC) PANITIA ----------
@api.get("/admin/panitia/pending")
async def list_pending_panitia(user: dict = Depends(require_role("admin"))):
    """Daftar permohonan akun Panitia yang menunggu persetujuan (ACC) Admin."""
    cursor = db.users.find({"role": "panitia", "approval_status": "pending"}).sort("created_at", -1)
    return [_serialize_user(u) async for u in cursor]


@api.post("/admin/panitia/{user_id}/approve")
async def approve_panitia(user_id: str, background_tasks: BackgroundTasks, user: dict = Depends(require_role("admin"))):
    """Setujui (ACC) permohonan akun Panitia agar dapat masuk dan mengelola acara."""
    target = await db.users.find_one({"_id": ObjectId(user_id)})
    if not target:
        raise HTTPException(status_code=404, detail="Akun panitia tidak ditemukan")
    now = datetime.now(timezone.utc)
    await db.users.update_one(
        {"_id": ObjectId(user_id)},
        {"$set": {"approval_status": "approved", "approved_by": user["id"], "approved_at": now}},
    )
    background_tasks.add_task(
        send_panitia_decision_email,
        target.get("email", ""),
        target.get("name", ""),
        target.get("organization") or target.get("nim") or "",
        True,
    )
    return {"ok": True, "message": f"Akun panitia {target.get('name')} ({target.get('email')}) telah disetujui (ACC)."}


@api.post("/admin/panitia/{user_id}/reject")
async def reject_panitia(user_id: str, background_tasks: BackgroundTasks, user: dict = Depends(require_role("admin"))):
    """Tolak permohonan akun Panitia."""
    target = await db.users.find_one({"_id": ObjectId(user_id)})
    if not target:
        raise HTTPException(status_code=404, detail="Akun panitia tidak ditemukan")
    now = datetime.now(timezone.utc)
    await db.users.update_one(
        {"_id": ObjectId(user_id)},
        {"$set": {"approval_status": "rejected", "rejected_by": user["id"], "rejected_at": now}},
    )
    background_tasks.add_task(
        send_panitia_decision_email,
        target.get("email", ""),
        target.get("name", ""),
        target.get("organization") or target.get("nim") or "",
        False,
    )
    return {"ok": True, "message": f"Permohonan panitia {target.get('name')} telah ditolak."}


# ---------- ADMIN: DATABASE DATA MAHASISWA (UNIVERSITAS MERCU BUANA) ----------
@api.get("/admin/pddikti")
async def list_pddikti_students(
    q: Optional[str] = Query(None),
    limit: int = Query(10000, ge=1, le=50000),
    skip: int = Query(0, ge=0),
    user: dict = Depends(require_role("admin")),
):
    """Daftar data master mahasiswa yang tersimpan di sistem."""
    query: dict[str, Any] = {}
    if q and q.strip():
        kw = q.strip()
        query = {
            "$or": [
                {"nim": {"$regex": kw, "$options": "i"}},
                {"nama": {"$regex": kw, "$options": "i"}},
                {"prodi": {"$regex": kw, "$options": "i"}},
                {"kampus": {"$regex": kw, "$options": "i"}},
            ]
        }
    cursor = db.pddikti_students.find(query).sort("nim", 1).skip(skip).limit(limit)
    out = []
    async for d in cursor:
        out.append({
            "nim": d.get("nim", ""),
            "nama": d.get("nama", ""),
            "kampus": d.get("kampus", REQUIRED_CAMPUS),
            "prodi": d.get("prodi", ""),
            "status": d.get("status", "Aktif"),
        })
    return out


@api.post("/admin/pddikti")
async def upsert_pddikti_student(payload: PddiktiStudentIn, user: dict = Depends(require_role("admin"))):
    """Tambah atau perbarui satu data mahasiswa."""
    nim = normalize_nim(payload.nim)
    if not nim.isdigit() or not (6 <= len(nim) <= 15):
        raise HTTPException(status_code=400, detail="NIM harus berupa angka 6 sampai 15 digit")
    nama = payload.nama.strip()
    if len(nama) < 2:
        raise HTTPException(status_code=400, detail="Nama lengkap wajib diisi")
    kampus = normalize_text(payload.kampus) or REQUIRED_CAMPUS
    now = datetime.now(timezone.utc)

    await db.pddikti_students.update_one(
        {"nim": nim},
        {
            "$set": {
                "nim": nim,
                "nama": nama,
                "kampus": kampus,
                "prodi": (payload.prodi or "").strip(),
                "status": (payload.status or "Aktif").strip(),
                "updated_at": now,
            },
            "$setOnInsert": {"created_at": now},
        },
        upsert=True,
    )
    return {"ok": True, "message": f"Data mahasiswa untuk {nama} ({nim}) berhasil disimpan."}


@api.post("/admin/pddikti/import-csv")
async def import_pddikti_csv(file: UploadFile = File(...), user: dict = Depends(require_role("admin"))):
    """Import massal data mahasiswa dari berkas CSV (kolom: nim,nama,kampus,prodi,status)."""
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Berkas CSV kosong")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("latin-1", errors="ignore")

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="Header CSV tidak ditemukan. Gunakan kolom: nim,nama,kampus,prodi,status")

    from pymongo import UpdateOne

    now = datetime.now(timezone.utc)
    ops: list[UpdateOne] = []
    skipped = 0

    for row in reader:
        norm_row = {str(k or "").strip().lower(): str(v or "").strip() for k, v in row.items()}
        nim = normalize_nim(norm_row.get("nim") or norm_row.get("npm") or "")
        nama = (norm_row.get("nama") or norm_row.get("nama_lengkap") or norm_row.get("name") or "").strip()
        kampus = normalize_text(norm_row.get("kampus") or norm_row.get("nama_pt") or norm_row.get("perguruan_tinggi") or REQUIRED_CAMPUS)
        prodi = (norm_row.get("prodi") or norm_row.get("nama_prodi") or "").strip()
        status = (norm_row.get("status") or norm_row.get("status_saat_ini") or "Aktif").strip()

        if not nim or not nim.isdigit() or len(nama) < 2:
            skipped += 1
            continue

        ops.append(
            UpdateOne(
                {"nim": nim},
                {
                    "$set": {
                        "nim": nim,
                        "nama": nama,
                        "kampus": kampus,
                        "prodi": prodi,
                        "status": status,
                        "updated_at": now,
                    },
                    "$setOnInsert": {"created_at": now},
                },
                upsert=True,
            )
        )

    imported = len(ops)
    for i in range(0, imported, 1000):
        await db.pddikti_students.bulk_write(ops[i : i + 1000], ordered=False)

    return {
        "ok": True,
        "imported": imported,
        "skipped": skipped,
        "message": f"Import CSV selesai: {imported} data mahasiswa disimpan ({skipped} baris dilewati).",
    }


@api.delete("/admin/pddikti/{nim}")
async def delete_pddikti_student(nim: str, user: dict = Depends(require_role("admin"))):
    """Hapus data mahasiswa dari database data mahasiswa."""
    clean_nim = normalize_nim(nim)
    res = await db.pddikti_students.delete_one({"nim": clean_nim})
    if res.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Data NIM tidak ditemukan")
    return {"ok": True, "message": f"Data mahasiswa NIM {clean_nim} berhasil dihapus."}


@api.get("/admin/users")
async def list_users(user: dict = Depends(require_role("admin"))):
    cursor = db.users.find({}).sort("created_at", -1)
    now = datetime.now(timezone.utc)
    out = []
    async for u in cursor:
        out.append({**_serialize_user(u), **_presence_fields(u, now)})
    return out


@api.get("/admin/users/presence")
async def list_users_presence(user: dict = Depends(require_role("admin"))):
    """Versi ringan untuk diperbarui berkala: hanya status online, tanpa data wajah atau profil."""
    now = datetime.now(timezone.utc)
    out = {}
    async for u in db.users.find({}, {"last_seen_at": 1, "logged_out_at": 1}):
        out[str(u["_id"])] = _presence_fields(u, now)
    return {"online_window_seconds": PRESENCE_ONLINE_SECONDS, "users": out}


@api.patch("/admin/users/{user_id}/role")
async def update_role(user_id: str, payload: UserRoleIn, user: dict = Depends(require_role("admin"))):
    if payload.role not in SEMUA_ROLE:
        raise HTTPException(status_code=400, detail="Role tidak valid")
    await db.users.update_one({"_id": ObjectId(user_id)}, {"$set": {"role": payload.role}})
    return {"ok": True}


@api.delete("/admin/users/{user_id}")
async def delete_user(user_id: str, user: dict = Depends(require_role("admin"))):
    if user_id == user["id"]:
        raise HTTPException(status_code=400, detail="Tidak dapat menghapus akun sendiri")
    try:
        oid = ObjectId(user_id)
    except Exception:
        raise HTTPException(status_code=400, detail="ID akun tidak valid")
    target = await db.users.find_one({"_id": oid})
    if not target:
        raise HTTPException(status_code=404, detail="Akun pengguna tidak ditemukan")

    if target.get("recog_id") and recog_client.is_enabled():
        try:
            await recog_client.hapus(target["recog_id"])
        except RecogError as exc:
            logger.warning("Gagal menghapus templat wajah %s di layanan pengenalan: %s", target["recog_id"], exc)

    enroll_paths: list[str] = []
    async for prof in db.user_face_profiles.find({"user_id": user_id}):
        if prof.get("image_path"):
            enroll_paths.append(prof["image_path"])

    affected_photo_ids = await db.matches.distinct("photo_id", {"user_id": user_id, "status": "COCOK"})

    await db.users.delete_one({"_id": oid})
    await db.matches.delete_many({"user_id": user_id})
    await db.notifications.delete_many({"user_id": user_id})
    await db.user_face_profiles.delete_many({"user_id": user_id})
    await db.feedback.delete_many({"user_id": user_id})
    if target.get("email"):
        await db.email_otps.delete_many({"email": target["email"].lower()})

    for pid in affected_photo_ids:
        cocok_count = await db.matches.count_documents({"photo_id": pid, "status": "COCOK"})
        await db.photos.update_one({"id": pid}, {"$set": {"match_count": cocok_count}})

    if enroll_paths:
        await db.files.update_many({"storage_path": {"$in": enroll_paths}}, {"$set": {"is_deleted": True}})
        for p_path in enroll_paths:
            await asyncio.to_thread(delete_object, p_path)

    return {"ok": True, "message": f"Akun {target.get('email', user_id)} berhasil dihapus"}


@api.get("/")
async def root():
    return {
        "service": "FODOC API",
        "description": "FODOC — Foto Dokumentasi Universitas Mercu Buana",
        "ok": True,
    }


# ------------------------------------------------- mount
app.include_router(api)

# Serve React production build (frontend/build) pada port yang sama agar bisa dibuka lewat 1 link HTTPS di HP
FRONTEND_BUILD_DIR = ROOT_DIR.parent / "frontend" / "build"
if FRONTEND_BUILD_DIR.exists():
    static_dir = FRONTEND_BUILD_DIR / "static"
    if static_dir.exists():
        app.mount("/static", StaticFiles(directory=str(static_dir)), name="frontend-static")

    @app.get("/{full_path:path}")
    async def serve_react_spa(full_path: str):
        if full_path.startswith("api/") or full_path == "api":
            raise HTTPException(status_code=404, detail="Not Found")
        target = (FRONTEND_BUILD_DIR / full_path).resolve()
        if full_path and target.is_file() and str(target).startswith(str(FRONTEND_BUILD_DIR.resolve())):
            cache_hdr = "public, max-age=604800" if full_path.startswith("images/") else "public, max-age=3600"
            return FileResponse(target, headers={"Cache-Control": cache_hdr})
        return FileResponse(FRONTEND_BUILD_DIR / "index.html", headers={"Cache-Control": "no-cache"})

@app.middleware("http")
async def add_static_cache_headers(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/static/"):
        response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
    return response

app.add_middleware(GZipMiddleware, minimum_size=500)

_raw_cors = [o.strip() for o in os.environ.get("CORS_ORIGINS", "*").split(",") if o.strip()]
_cors_is_wildcard = "*" in _raw_cors
app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=[] if _cors_is_wildcard else _raw_cors,
    allow_origin_regex=r"https?://.*" if _cors_is_wildcard else None,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run("server:app", host="0.0.0.0", port=port, reload=False)

