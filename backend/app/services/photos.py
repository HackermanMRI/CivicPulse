"""Photo intake (spec §8 "Photo uploads"): magic bytes, size and pixel limits, Pillow re-encode
(drops metadata and embedded content), random file name outside any web root, SHA-256 + pHash.

`prepare` does all of that in memory; the file is written only by `commit_with`, together with the database commit,
so a request that fails a later check leaves nothing on disk (AUDIT K3). Decoding is bounded (AUDIT L4): JPEGs are
decoded at a reduced size, PNG/WebP have a lower pixel cap, and only a few decodes run at once per process."""
from __future__ import annotations

import hashlib
import io
import threading
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import imagehash
from fastapi import HTTPException, UploadFile
from PIL import Image, ImageOps

from app.config import settings
from app.core.params import get_params
from app.core.timeutil import now_utc

MAGIC = {
    b"\xff\xd8\xff": "image/jpeg",
    b"\x89PNG\r\n\x1a\n": "image/png",
}


@dataclass(frozen=True)
class StoredPhoto:
    relpath: str
    width: int
    height: int
    size: int
    sha256: str
    phash: str      # 64 characters of 0/1
    jpeg: bytes = field(default=b"", repr=False, compare=False)   # the bytes still to write (see commit_with)


def sniff(head: bytes) -> str | None:
    for sig, mime in MAGIC.items():
        if head.startswith(sig):
            return mime
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def read_limited(upload: UploadFile) -> bytes:
    limit = get_params().uploads.max_bytes
    data = upload.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=f"Photo is too big. The limit is {limit // (1024 * 1024)} MB. Retake it.")
    if not data:
        raise HTTPException(status_code=422, detail="The photo is empty. Retake it.")
    return data


_gate: threading.BoundedSemaphore | None = None
_gate_lock = threading.Lock()


@contextmanager
def _decode_slot():
    """At most `uploads.decode_slots` full decodes at once in this process, so a burst of uploads cannot push the
    container out of memory (L4). Waits up to 30 seconds for a free slot."""
    global _gate
    with _gate_lock:
        if _gate is None:
            _gate = threading.BoundedSemaphore(get_params().uploads.decode_slots)
    if not _gate.acquire(timeout=30):
        raise HTTPException(status_code=503, detail="The server is busy with other photos. Try again in a minute.")
    try:
        yield
    finally:
        _gate.release()


def _probe(data: bytes, too_many: str) -> str:
    """Check the header only (no pixels decoded): size limits per format, then Pillow's structure check.
    Returns the format. PNG and WebP are decoded in full (about 3 bytes per pixel), so they get the lower
    `max_pixels_lossless`; JPEG is decoded at a reduced size with draft mode (L4)."""
    up = get_params().uploads
    Image.MAX_IMAGE_PIXELS = up.max_pixels
    with Image.open(io.BytesIO(data)) as probe:
        w, h = probe.size
        fmt = probe.format or ""
        limit = up.max_pixels if fmt == "JPEG" else min(up.max_pixels, up.max_pixels_lossless)
        if w * h > limit:
            raise HTTPException(status_code=413, detail=too_many)
        probe.verify()
    return fmt


def _open_small(data: bytes, fmt: str, side: int) -> Image.Image:
    """Open for decoding; a JPEG is decoded at 1/2, 1/4 or 1/8 size when that still gives at least `side` pixels."""
    im = Image.open(io.BytesIO(data))
    if fmt == "JPEG":
        im.draft("RGB", (side, side))
    return im


def process_image(data: bytes) -> tuple[bytes, int, int, str]:
    """Validate by real content and re-encode to JPEG. Returns (jpeg bytes, w, h, phash bits)."""
    if sniff(data[:16]) is None:
        raise HTTPException(status_code=415, detail="This file is not a photo. Retake it with the camera.")
    up = get_params().uploads
    try:
        fmt = _probe(data, "Photo has too many pixels. Retake it.")
        with _decode_slot(), _open_small(data, fmt, up.max_side_px) as im:
            im = ImageOps.exif_transpose(im)
            im = im.convert("RGB")
            im.thumbnail((up.max_side_px, up.max_side_px))
            out = io.BytesIO()
            im.save(out, format="JPEG", quality=85, optimize=True)   # no EXIF is written
            bits = "".join("1" if b else "0" for b in imagehash.phash(im).hash.flatten())
            return out.getvalue(), im.width, im.height, bits
    except HTTPException:
        raise
    except (Image.DecompressionBombError, Image.UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise HTTPException(status_code=415, detail="This photo could not be read. Retake it.")


def prepare(upload: UploadFile) -> StoredPhoto:
    """Validate, re-encode and hash an upload, and choose its file name. Nothing is written yet."""
    jpeg, w, h, bits = process_image(read_limited(upload))
    now = now_utc()
    rel = Path(f"{now:%Y}") / f"{now:%m}" / f"{uuid.uuid4().hex}.jpg"
    return StoredPhoto(str(rel), w, h, len(jpeg), hashlib.sha256(jpeg).hexdigest(), bits, jpeg)


def store(jpeg: bytes, width: int, height: int, phash: str) -> StoredPhoto:
    """Write a photo at once (the DEMO seed, which builds its own images and commits right after)."""
    now = now_utc()
    rel = Path(f"{now:%Y}") / f"{now:%m}" / f"{uuid.uuid4().hex}.jpg"
    photo = StoredPhoto(str(rel), width, height, len(jpeg), hashlib.sha256(jpeg).hexdigest(), phash, jpeg)
    _write(photo)
    return photo


def _write(photo: StoredPhoto) -> None:
    full = Path(settings.UPLOAD_DIR) / photo.relpath
    full.parent.mkdir(parents=True, exist_ok=True)
    full.write_bytes(photo.jpeg)


def commit_with(db, *photos: StoredPhoto | None) -> None:
    """Write the photos, then commit. If the commit fails, the files are removed again: a file exists only when
    its evidence row does (K3)."""
    written: list[str] = []
    try:
        for ph in photos:
            if ph is not None:
                _write(ph)
                written.append(ph.relpath)
        db.commit()
    except BaseException:
        for rel in written:
            remove_file(rel)
        raise


def abs_path(relpath: str) -> Path:
    base = Path(settings.UPLOAD_DIR).resolve()
    full = (base / relpath).resolve()
    if base not in full.parents:          # never serve anything outside the uploads folder
        raise HTTPException(status_code=404, detail="Not found")
    return full


def hamming(a: str, b: str) -> int:
    return sum(1 for x, y in zip(a, b) if x != y)


# ---------- profile photos (UI v2) ----------
# Same safety rules as report photos (real-content check, pixel limit, Pillow re-encode that drops EXIF and its GPS
# position), then a centre square crop. Unlike report evidence, a profile photo may come from the gallery: it is
# never evidence and never scored. Stored under avatars/ with a random name; served only through the API.

def process_avatar(data: bytes) -> bytes:
    prof = get_params().profile
    if len(data) > prof.avatar_max_bytes:
        raise HTTPException(status_code=413, detail=f"Photo is too big. The limit is {prof.avatar_max_bytes // (1024 * 1024)} MB.")
    if sniff(data[:16]) is None:
        raise HTTPException(status_code=415, detail="Choose a JPEG, PNG or WebP photo.")
    try:
        fmt = _probe(data, "Photo has too many pixels.")
        side = prof.avatar_side_px
        with _decode_slot(), _open_small(data, fmt, side) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im = ImageOps.fit(im, (side, side), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))
            out = io.BytesIO()
            im.save(out, format="JPEG", quality=86, optimize=True)   # no EXIF is written
            return out.getvalue()
    except HTTPException:
        raise
    except (Image.DecompressionBombError, Image.UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise HTTPException(status_code=415, detail="This photo could not be read. Try another one.")


def store_avatar(jpeg: bytes) -> str:
    rel = Path("avatars") / f"{uuid.uuid4().hex}.jpg"
    full = Path(settings.UPLOAD_DIR) / rel
    full.parent.mkdir(parents=True, exist_ok=True)
    full.write_bytes(jpeg)
    return str(rel)


def remove_file(relpath: str | None) -> None:
    """Best effort: a missing file is fine (the row no longer points at it)."""
    if not relpath:
        return
    try:
        abs_path(relpath).unlink(missing_ok=True)
    except HTTPException:
        pass
