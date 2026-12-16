"""Temporary, code-based rooms with one sender and multiple downloaders."""
import hashlib
import hmac
import re
import secrets
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import APIRouter, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .config import get_settings
from .jobs import job_store


settings = get_settings()
router = APIRouter(prefix="/api/share", tags=["File sharing"])
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LEASE_SECONDS = 180


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class SharedFile:
    id: str
    name: str
    size: int
    created_at: float
    path: Path


@dataclass
class Room:
    code: str
    host: str
    expires_at: float
    secret: bytes = field(default_factory=lambda: secrets.token_bytes(32))
    members: dict[str, float] = field(default_factory=dict)
    seen: set[str] = field(default_factory=set)
    files: dict[str, SharedFile] = field(default_factory=dict)
    pending: dict[str, int] = field(default_factory=dict)
    incoming: dict | None = None

    def browser_key(self, browser_id: str) -> str:
        return hmac.new(self.secret, browser_id.encode(), hashlib.sha256).hexdigest()

    def prune(self):
        now = time.time()
        self.members = {key: last for key, last in self.members.items() if now - last < LEASE_SECONDS}
        if self.host not in self.members and self.incoming and self.incoming["state"] in ("uploading", "copying"):
            self.incoming.update(state="interrupted", updated_at=now)


class RoomStore:
    def __init__(self):
        self.rooms: dict[str, Room] = {}
        self.lock = threading.RLock()
        self.rate_events: dict[tuple[str, str], list[float]] = {}

    def directory(self, code: str) -> Path:
        # Only server-generated codes are used to construct filesystem paths.
        if not re.fullmatch(r"[A-Z2-9]{8}", code):
            raise HTTPException(404, "Room not found or expired. Check the code.")
        return Path(settings.storage_dir) / "sharing" / code

    def limit(self, request: Request, action: str, maximum: int):
        key = (request.client.host if request.client else "unknown", action)
        now = time.time()
        with self.lock:
            self.rate_events = {k: [t for t in v if now - t < 60] for k, v in self.rate_events.items() if v and now - v[-1] < 60}
            recent = self.rate_events.setdefault(key, [])
            if len(recent) >= maximum:
                raise HTTPException(429, "Too many requests. Wait a minute and try again.")
            recent.append(now)

    def room(self, code: str) -> Room:
        code = code.upper()
        room = self.rooms.get(code)
        if not room or room.expires_at <= time.time():
            raise HTTPException(404, "Room not found or expired. Check the code.")
        room.prune()
        if not room.members:
            self.remove(room)
            raise HTTPException(404, "Everyone left this room. Ask the sender for a new code.")
        return room

    def remove(self, room: Room):
        self.rooms.pop(room.code)
        shutil.rmtree(self.directory(room.code), ignore_errors=True)

    def authorize(self, code: str, authorization: str | None, host_only=False) -> Room:
        room = self.room(code)
        token = authorization.removeprefix("Bearer ") if authorization else ""
        identity = digest(token)
        if not token or identity not in room.members or (host_only and not hmac.compare_digest(identity, room.host)):
            raise HTTPException(403, "Only the sender can perform this action." if host_only else "Your session ended. Ask the sender for a new code.")
        room.members[identity] = time.time()
        return room

    def snapshot(self, room: Room) -> dict:
        now = time.time()
        incoming = room.incoming.copy() if room.incoming else None
        if incoming:
            age = now - incoming["updated_at"]
            if age > (300 if incoming["state"] in ("uploading", "copying") else 45):
                incoming = None
            elif incoming["state"] == "copying" and age > 120:
                incoming["state"] = "interrupted"
            elif incoming["state"] == "uploading" and age > 35:
                incoming["state"] = "interrupted" if age > 120 else "stalled"
        return {
            "incoming": incoming,
            "code": room.code, "expires_at": room.expires_at,
            "online_count": len(room.members), "sender_present": room.host in room.members,
            "files": [{"id": f.id, "name": f.name, "size": f.size, "created_at": f.created_at} for f in room.files.values()],
            "max_file_bytes": settings.share_max_file_bytes, "max_room_bytes": settings.share_max_room_bytes,
            "used_bytes": sum(f.size for f in room.files.values()),
        }

    def create(self, browser_id: str) -> dict:
        with self.lock:
            if sum(room.expires_at > time.time() for room in self.rooms.values()) >= settings.share_max_rooms:
                raise HTTPException(503, "All sharing rooms are currently in use. Try again later.")
            code = "".join(secrets.choice(ALPHABET) for _ in range(8))
            while code in self.rooms:
                code = "".join(secrets.choice(ALPHABET) for _ in range(8))
            token = secrets.token_urlsafe(32)
            room = Room(code, digest(token), time.time() + settings.share_room_ttl_seconds)
            room.seen.add(room.browser_key(browser_id))
            room.members[room.host] = time.time()
            self.rooms[code] = room
            return {**self.snapshot(room), "token": token, "role": "sender"}

    def join(self, code: str, browser_id: str) -> dict:
        with self.lock:
            room = self.room(code.upper())
            key = room.browser_key(browser_id)
            if key in room.seen:
                raise HTTPException(403, "This browser already used that code. Ask the sender for a new room.")
            if room.host not in room.members:
                raise HTTPException(404, "The sender left. Ask for a new room code.")
            if len(room.members) >= 50:
                raise HTTPException(409, "This room already has 50 connected participants.")
            token = secrets.token_urlsafe(32)
            room.seen.add(key)
            room.members[digest(token)] = time.time()
            return {**self.snapshot(room), "token": token, "role": "receiver"}

    def begin_upload(self, code: str, authorization: str | None, size: int) -> tuple[str, Path]:
        with self.lock:
            room = self.authorize(code, authorization, host_only=True)
            if size < 1 or size > settings.share_max_file_bytes:
                raise HTTPException(413, f"Each file can be up to {settings.share_max_file_bytes // (1024 * 1024)} MB.")
            if len(room.files) + len(room.pending) >= 50:
                raise HTTPException(409, "A room can contain up to 50 files. Create another room to send more.")
            used = sum(f.size for f in room.files.values()) + sum(room.pending.values())
            if used + size > settings.share_max_room_bytes:
                raise HTTPException(413, "This room has reached its storage limit. Create another room.")
            total = sum(sum(f.size for f in r.files.values()) + sum(r.pending.values()) for r in self.rooms.values())
            if total + size > settings.share_max_total_bytes:
                raise HTTPException(503, "Sharing storage is full. Try again after another room expires.")
            file_id = uuid.uuid4().hex
            directory = self.directory(room.code)
            directory.mkdir(parents=True, exist_ok=True)
            room.pending[file_id] = size
            return file_id, directory / file_id

    def finish_upload(self, code: str, file_id: str, path: Path, name: str, size: int, transfer_id: str | None = None):
        with self.lock:
            room = self.room(code)
            if room.host not in room.members:
                raise HTTPException(403, "The sender has left the room.")
            if room.pending.get(file_id) != size:
                raise HTTPException(400, "The file upload was incomplete. Please retry.")
            if room.incoming and room.incoming["id"] == transfer_id:
                if room.incoming["state"] not in ("uploading", "copying") or room.incoming["size"] != size:
                    raise HTTPException(409, "The upload was cancelled or changed.")
                room.incoming = None
            room.pending.pop(file_id)
            safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name or "file").strip(" .")[:180] or "file"
            room.files[file_id] = SharedFile(file_id, safe_name, size, time.time(), path)

    def abort_upload(self, code: str, file_id: str, path: Path):
        with self.lock:
            if code.upper() in self.rooms:
                self.rooms[code.upper()].pending.pop(file_id, None)
        path.unlink(missing_ok=True)

    def cleanup(self):
        with self.lock:
            for room in list(self.rooms.values()):
                room.prune()
                if room.expires_at <= time.time() or not room.members:
                    self.remove(room)
        # Remove leftovers from a previous server process after the normal room lifetime.
        root = Path(settings.storage_dir) / "sharing"
        if root.is_dir():
            for path in root.iterdir():
                if path.is_dir() and re.fullmatch(r"[A-Z2-9]{8}", path.name):
                    with self.lock:
                        active = path.name in self.rooms
                    try:
                        modified = path.stat().st_mtime
                    except FileNotFoundError:
                        continue
                    if not active and time.time() - modified > settings.share_room_ttl_seconds:
                        shutil.rmtree(path, ignore_errors=True)


room_store = RoomStore()


class BrowserRequest(BaseModel):
    browserId: str = Field(pattern=r"^[a-f0-9]{32}$")


@router.post("/rooms", status_code=201)
def create_room(body: BrowserRequest, request: Request):
    room_store.limit(request, "create", 5)
    return room_store.create(body.browserId)


class JoinRequest(BrowserRequest):
    code: str = Field(min_length=8, max_length=8, pattern=r"^[A-Za-z2-9]{8}$")


@router.post("/join")
def join_room(body: JoinRequest, request: Request):
    room_store.limit(request, "join", 30)
    return room_store.join(body.code, body.browserId)


@router.get("/rooms/{code}")
def room_status(code: str, authorization: str | None = Header(default=None)):
    with room_store.lock:
        return room_store.snapshot(room_store.authorize(code, authorization))


class TransferStart(BaseModel):
    name: str = Field(min_length=1, max_length=512)
    size: int = Field(gt=0)
    index: int = Field(default=1, ge=1, le=50)
    count: int = Field(default=1, ge=1, le=50)


class TransferUpdate(BaseModel):
    receipt: str = Field(pattern=r"^[0-9a-f]{32}$")
    loaded: int | None = Field(default=None, ge=0)
    cancelled: bool | None = None


@router.post("/rooms/{code}/transfers")
def start_transfer(code: str, body: TransferStart, authorization: str | None = Header(default=None)):
    with room_store.lock:
        room = room_store.authorize(code, authorization, host_only=True)
        if body.size > settings.share_max_file_bytes or body.index > body.count:
            raise HTTPException(422, "Invalid file size or position.")
        transfer_id = uuid.uuid4().hex
        room.incoming = {**body.model_dump(), "id": transfer_id, "loaded": 0,
                         "state": "uploading", "updated_at": time.time()}
        return {"receipt": transfer_id}


@router.post("/rooms/{code}/transfers/update")
def update_transfer(code: str, body: TransferUpdate, authorization: str | None = Header(default=None)):
    with room_store.lock:
        item = room_store.authorize(code, authorization, host_only=True).incoming
        if item and item["id"] == body.receipt and item["state"] == "uploading":
            if body.cancelled is not None:
                item.update(state="cancelled" if body.cancelled else "failed", updated_at=time.time())
            elif body.loaded is None or body.loaded > item["size"]:
                raise HTTPException(422, "Invalid uploaded byte count.")
            elif body.loaded > item["loaded"]:
                item.update(loaded=body.loaded, updated_at=time.time())
        return {"ok": True}


@router.post("/rooms/{code}/files", status_code=201)
def upload_file(code: str, file: UploadFile = File(...), authorization: str | None = Header(default=None),
                transfer_id: str | None = Form(default=None)):
    file_id, destination = None, None
    try:
        if file.size is None:
            raise HTTPException(400, "File size could not be determined.")
        file_id, destination = room_store.begin_upload(code, authorization, file.size)
        copied = 0
        with destination.open("wb") as output:
            while chunk := file.file.read(1024 * 1024):
                copied += len(chunk)
                if copied > file.size:
                    raise HTTPException(400, "The upload size changed. Please retry.")
                output.write(chunk)
        room_store.finish_upload(code, file_id, destination, file.filename or "file", copied, transfer_id)
        return {"file_id": file_id}
    except Exception:
        if file_id and destination:
            room_store.abort_upload(code, file_id, destination)
        raise
    finally:
        file.file.close()


class ClipRequest(BaseModel):
    job_id: str = Field(pattern=r"^[a-f0-9]{32}$")


@router.post("/rooms/{code}/clip", status_code=201)
def share_clip(code: str, body: ClipRequest, authorization: str | None = Header(default=None)):
    job = job_store.get(body.job_id)
    if not job or job.status != "done" or not job.filename:
        raise HTTPException(404, "This clip is not ready or has expired. Trim it again to share it.")
    source = Path(job.filename).resolve()
    root = (Path(settings.storage_dir) / body.job_id).resolve()
    if root not in source.parents or not source.is_file():
        raise HTTPException(404, "Clip file not found.")
    size = source.stat().st_size
    name = job.download_name or "clip.mp4"
    file_id, destination = room_store.begin_upload(code, authorization, size)
    try:
        with room_store.lock:
            room = room_store.room(code)
            room.incoming = {"id": file_id, "name": name, "size": size, "loaded": 0,
                             "index": 1, "count": 1, "state": "copying", "updated_at": time.time()}
        shutil.copyfile(source, destination)
        room_store.finish_upload(code, file_id, destination, name, destination.stat().st_size, file_id)
    except Exception:
        with room_store.lock:
            room = room_store.rooms.get(code.upper())
            if room and room.incoming and room.incoming["id"] == file_id:
                room.incoming.update(state="failed", updated_at=time.time())
        room_store.abort_upload(code, file_id, destination)
        raise
    return {"file_id": file_id}


@router.post("/rooms/{code}/files/{file_id}/ticket")
def download_ticket(code: str, file_id: str, authorization: str | None = Header(default=None)):
    with room_store.lock:
        room = room_store.authorize(code, authorization)
        if file_id not in room.files:
            raise HTTPException(404, "File not found.")
        expires = min(int(time.time()) + 120, int(room.expires_at))
        member = digest(authorization.removeprefix("Bearer "))
        signature = hmac.new(room.secret, f"{file_id}:{expires}:{member}".encode(), hashlib.sha256).hexdigest()
        return {"download_url": f"/api/share/rooms/{room.code}/files/{file_id}/download?ticket={expires}.{member}.{signature}"}


@router.get("/rooms/{code}/files/{file_id}/download")
def download_shared_file(code: str, file_id: str, ticket: str = ""):
    with room_store.lock:
        room = room_store.room(code)
        expires, _, rest = ticket.partition(".")
        member, _, signature = rest.partition(".")
        if member not in room.members or not re.fullmatch(r"[0-9]{1,12}", expires) or int(expires) < time.time():
            raise HTTPException(403, "Download link expired. Download the file again from the room.")
        expected = hmac.new(room.secret, f"{file_id}:{expires}:{member}".encode(), hashlib.sha256).hexdigest()
        if not signature.isascii() or not hmac.compare_digest(expected, signature):
            raise HTTPException(403, "Invalid download link.")
        shared = room.files.get(file_id)
        if not shared or not shared.path.is_file():
            raise HTTPException(404, "File not found.")
        return FileResponse(shared.path, filename=shared.name, media_type="application/octet-stream", headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})


@router.post("/rooms/{code}/leave")
def leave_room(code: str, authorization: str | None = Header(default=None)):
    with room_store.lock:
        room = room_store.authorize(code, authorization)
        identity = digest(authorization.removeprefix("Bearer "))
        room.members.pop(identity)
        room.prune()
        if not room.members:
            room_store.remove(room)
    return {"left": True}


@router.delete("/rooms/{code}")
def close_room(code: str, authorization: str | None = Header(default=None)):
    with room_store.lock:
        room = room_store.authorize(code, authorization, host_only=True)
        room_store.remove(room)
    return {"closed": True}
