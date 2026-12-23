import logging
import json
import re
import shutil
import subprocess
import threading
import time
import tempfile
import socket
import ipaddress
from contextlib import asynccontextmanager
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlparse

import yt_dlp
from fastapi import FastAPI, HTTPException, Request, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, field_validator, Field
from starlette.responses import JSONResponse

from .config import get_settings
from .jobs import job_store
from .validation import media_url, validate_range
from .media_metadata import MetadataError, recover_duration
from .sharing import router as sharing_router, room_store

class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {"timestamp": self.formatTime(record), "level": record.levelname, "logger": record.name, "message": record.getMessage()}
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False)


handler = logging.StreamHandler()
handler.setFormatter(JsonFormatter())
logging.basicConfig(level=logging.INFO, handlers=[handler])
logger = logging.getLogger("cliptrim")
settings = get_settings()
Path(settings.storage_dir).mkdir(parents=True, exist_ok=True)
executor = ThreadPoolExecutor(max_workers=settings.max_workers, thread_name_prefix="cliptrim")
rate_lock = threading.Lock()
rate_events: dict[str, list[float]] = {}
info_lock = threading.Lock()
info_cache: dict[str, tuple[float, dict]] = {}
lookup_slots = threading.BoundedSemaphore(settings.max_workers)
LOCAL_INPUT = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,avi"]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    threading.Thread(target=cleanup_loop, daemon=True, name="cliptrim-cleanup").start()
    yield


app = FastAPI(title="ClipTrim API", version="1.0.0", lifespan=lifespan)
app.include_router(sharing_router)
app.add_middleware(CORSMiddleware, allow_origins=settings.allowed_origins, allow_credentials=False, allow_methods=["GET", "POST", "DELETE"], allow_headers=["*"])


@app.middleware("http")
async def temporary_data(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


class UrlRequest(BaseModel):
    url: str
    @field_validator("url")
    @classmethod
    def check_url(cls, value):
        return media_url(value)


class TrimRequest(UrlRequest):
    start: str
    end: str
    quality: int | None = Field(default=None, ge=1, le=4320)


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception):
    logger.exception("Unhandled API error: %s", exc)
    return JSONResponse(status_code=500, content={"detail": "Something went wrong. Please try again."})


def extract_info(url: str) -> dict:
    opts = {"quiet": True, "no_warnings": True, "no_color": True, "noplaylist": True,
            "playlistend": 2, "socket_timeout": 20, "js_runtimes": {"node": {}}}
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            return ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as exc:
        host = (urlparse(url).hostname or "").lower()
        if not (host == "youtube.com" or host.endswith(".youtube.com") or host == "youtu.be"):
            raise
        if "Sign in to confirm" not in str(exc):
            raise
        # Some public videos expose an embedded playback client even when the
        # default anonymous client is rejected. Keep this fallback scoped to
        # YouTube; other extractors have their own authentication behavior.
        fallback = {**opts, "extractor_args": {"youtube": {"player_client": ["web_embedded", "android_vr"]}}}
        with yt_dlp.YoutubeDL(fallback) as ydl:
            return ydl.extract_info(url, download=False)


def cached_info(url: str) -> dict:
    url = media_url(url)
    hostname = urlparse(url).hostname or ""
    try:
        addresses = {ipaddress.ip_address(item[4][0]) for item in socket.getaddrinfo(hostname, None, type=socket.SOCK_STREAM)}
    except OSError as exc:
        raise ValueError("The video link host could not be resolved.") from exc
    if not addresses or any(not address.is_global for address in addresses):
        raise ValueError("Video links must resolve to a public internet host.")
    now = time.time()
    with info_lock:
        cached = info_cache.get(url)
        if cached and cached[0] > now:
            return cached[1]
    with lookup_slots:
        with info_lock:
            cached = info_cache.get(url)
            if cached and cached[0] > time.time():
                return cached[1]
        data = recover_duration(extract_info(url))
        with info_lock:
            if len(info_cache) >= 16:
                del info_cache[min(info_cache, key=lambda key: info_cache[key][0])]
            info_cache[url] = (time.time() + 300, data)
    return data


def available_qualities(data: dict) -> list[int]:
    heights = {
        int(fmt["height"])
        for fmt in data.get("formats", [])
        if fmt.get("height") and fmt.get("vcodec") not in (None, "none")
        and (settings.max_height is None or int(fmt["height"]) <= settings.max_height)
    }
    return sorted(heights)


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/info")
def info(body: UrlRequest, request: Request):
    enforce_rate_limit(request, "lookup")
    try:
        data = cached_info(body.url)
        if data.get("is_live") or data.get("live_status") in {"is_live", "is_upcoming"}:
            raise HTTPException(422, "Livestreams and upcoming streams are not supported.")
        if data.get("_type") in {"playlist", "multi_video"}:
            raise HTTPException(422, "This link contains multiple videos. Use a link to one video or Reel.")
        if not data.get("duration"):
            raise MetadataError("The video was found, but its duration could not be read. Try another public link or upload the video as a local file.")
        if data["duration"] > settings.max_source_duration:
            raise HTTPException(422, f"Videos longer than {settings.max_source_duration // 3600} hours are not supported.")
        qualities = available_qualities(data)
        if not qualities:
            raise HTTPException(422, "No downloadable video qualities were found for this video.")
        return {"title": data.get("title") or "Video", "thumbnail": data.get("thumbnail"), "duration_seconds": int(data["duration"]), "video_id": str(data.get("id") or body.url), "max_clip_seconds": settings.max_clip_seconds, "available_qualities": qualities, "default_quality": max(qualities) if qualities else None}
    except HTTPException:
        raise
    except MetadataError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        logger.info("Video lookup failed (%s)", type(exc).__name__)
        raise HTTPException(422, "Could not access this video. It may be private, unavailable, unsupported, or the platform may require sign-in.") from exc


def clean_name(value: str) -> str:
    value = re.sub(r"[<>:\\|?*\"/\x00-\x1f]", "", value)
    return re.sub(r"\s+", " ", value).strip(" .")[:120] or "clip"


def enforce_rate_limit(request: Request, action: str = "trim") -> None:
    ip = request.client.host if request.client else "unknown"
    key = f"{action}:{ip}"
    now = time.time()
    with rate_lock:
        for stale in [k for k, events in rate_events.items() if now - events[-1] >= 60]:
            del rate_events[stale]
        recent = [t for t in rate_events.get(key, []) if now - t < 60]
        if len(recent) >= settings.rate_limit_per_minute:
            raise HTTPException(429, "Too many requests. Please wait a minute and try again.")
        rate_events[key] = recent + [now]


def reserve_job(url: str, start: int, end: int):
    try:
        return job_store.create(url, start, end, max_active=settings.max_workers * 4)
    except OverflowError as exc:
        raise HTTPException(503, str(exc)) from exc


def progress_hook(job_id: str):
    def hook(data):
        if data.get("status") == "downloading":
            total = data.get("total_bytes") or data.get("total_bytes_estimate")
            if total:
                value = min(88, 5 + 83 * data.get("downloaded_bytes", 0) / total)
                job_store.update(job_id, status="downloading", phase="downloading", progress=round(value, 1))
            else:
                percent = re.sub(r"\x1b\[[0-9;]*m", "", data.get("_percent_str", "")).replace("%", "").strip()
                try:
                    value = min(88, 5 + 0.83 * float(percent))
                    job_store.update(job_id, status="downloading", phase="downloading", progress=round(value, 1))
                except (TypeError, ValueError):
                    count, total_count = data.get("fragment_index"), data.get("fragment_count")
                    if count and total_count:
                        value = min(88, 5 + 83 * count / total_count)
                        job_store.update(job_id, status="downloading", phase="downloading", progress=round(value, 1))
        elif data.get("status") == "finished":
            job_store.update(job_id, status="processing", phase="encoding", progress=max(90, job_store.get(job_id).progress if job_store.get(job_id) else 90))
    return hook


def run_ffmpeg(job_id: str, args: list[str], expected_duration: int, *, start_progress: int = 90, span: int = 9, phase: str = "encoding"):
    # Limit decoder, filter and encoder threads on small container instances.
    command = [args[0], "-filter_threads", "1"]
    for arg in args[1:-1]:
        if arg == "-i":
            command.extend(["-threads", "1"])
        command.append(arg)
    command.extend(["-threads", "1", "-progress", "pipe:1", "-stats_period", "1", "-nostats", args[-1]])
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1)
    timeout = threading.Timer(settings.download_timeout_seconds, process.kill)
    timeout.daemon = True
    timeout.start()
    try:
        assert process.stdout is not None
        for line in process.stdout:
            key, sep, raw_value = line.strip().partition("=")
            if sep and key == "out_time_ms":
                try:
                    # ffmpeg's out_time_ms is expressed in microseconds.
                    fraction = min(1.0, int(raw_value) / (expected_duration * 1_000_000))
                    status = "downloading" if phase == "streaming" else "processing"
                    job_store.update(job_id, status=status, phase=phase, progress=round(start_progress + span * fraction, 1))
                except (TypeError, ValueError, ZeroDivisionError):
                    pass
        if process.wait(timeout=settings.download_timeout_seconds) != 0:
            raise RuntimeError("ffmpeg could not finish the MP4 output")
    except Exception:
        process.kill()
        process.wait()
        raise
    finally:
        timeout.cancel()


def select_formats(info: dict, quality: int) -> tuple[dict, dict | None]:
    formats = info.get("formats", [])
    video_formats = [fmt for fmt in formats if fmt.get("url") and fmt.get("vcodec") not in (None, "none") and fmt.get("height") and int(fmt["height"]) <= quality]
    if not video_formats:
        raise RuntimeError(f"The source no longer offers {quality}p for this video. Refresh video information and retry.")
    highest_height = max(int(fmt["height"]) for fmt in video_formats)
    video_formats = [fmt for fmt in video_formats if int(fmt["height"]) == highest_height]
    video = max(video_formats, key=lambda fmt: (fmt.get("vcodec", "").startswith("avc1"), fmt.get("fps") or 0, fmt.get("tbr") or 0))
    if video.get("acodec") and video.get("acodec") != "none":
        return video, None
    audio_formats = [fmt for fmt in formats if fmt.get("url") and fmt.get("acodec") not in (None, "none") and fmt.get("vcodec") == "none"]
    if not audio_formats:
        # Silent clips have no audio stream. FFmpeg maps embedded audio if present.
        return video, None
    return video, max(audio_formats, key=lambda fmt: fmt.get("abr") or fmt.get("tbr") or 0)


def ffmpeg_stream_args(video: dict, audio: dict | None, start: int, end: int, output: Path) -> list[str]:
    args = ["ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error"]
    inputs = [(video, "0:v:0", "0:a:0?")] if audio is None else [(video, "0:v:0", None), (audio, "1:a:0", None)]
    for fmt, _, _ in inputs:
        args.extend(["-protocol_whitelist", "http,https,tcp,tls,crypto", "-rw_timeout", "30000000", "-ss", str(start)])
        headers = fmt.get("http_headers") or {}
        if headers:
            args.extend(["-headers", "".join(f"{key}: {value}\r\n" for key, value in headers.items())])
        args.extend(["-i", media_url(fmt["url"])])
    if audio is None:
        args.extend(["-map", "0:v:0", "-map", "0:a:0?"])
    else:
        args.extend(["-map", "0:v:0", "-map", "1:a:0"])
    args.extend(["-t", str(end - start), "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(output)])
    return args


def run_job(job_id: str, url: str, start: int, end: int, quality: int):
    root = Path(settings.storage_dir) / job_id
    output = root / "clip.mp4"
    base = {"quiet": True, "no_warnings": True, "no_color": True, "noplaylist": True, "socket_timeout": min(settings.download_timeout_seconds, 30), "retries": 2, "extractor_retries": 2, "fragment_retries": 2, "concurrent_fragment_downloads": 4, "format": f"bv*[height<={quality}]+ba/b[height<={quality}]", "merge_output_format": "mp4", "outtmpl": str(root / "source.%(ext)s"), "progress_hooks": [progress_hook(job_id)]}
    try:
        root.mkdir(parents=True, exist_ok=True)
        base.update(js_runtimes={"node": {}}, max_filesize=settings.max_upload_bytes, playlistend=1)
        job_store.update(job_id, status="downloading", phase="preparing", progress=2)
        try:
            info = cached_info(url)
            video_fmt, audio_fmt = select_formats(info, quality)
            job_store.update(job_id, status="downloading", phase="streaming", progress=4)
            run_ffmpeg(job_id, ffmpeg_stream_args(video_fmt, audio_fmt, start, end, output), end - start, start_progress=4, span=94, phase="streaming")
        except Exception as ranged_error:
            logger.warning("Using full-download fallback (%s)", type(ranged_error).__name__)
            job_store.update(job_id, status="downloading", phase="fallback", progress=4)
            with yt_dlp.YoutubeDL(base) as ydl:
                ydl.download([url])
            sources = [p for p in root.glob("source.*") if p.suffix.lower() in {".mp4", ".mkv", ".webm", ".m4a"}]
            if not sources:
                raise RuntimeError("Download produced no media file")
            run_ffmpeg(job_id, ["ffmpeg", "-y", "-nostdin", "-ss", str(start), *LOCAL_INPUT, "-i", str(sources[0]), "-t", str(end-start), "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-movflags", "+faststart", str(output)], end - start)
            for source in root.glob("source.*"):
                source.unlink(missing_ok=True)
        title = "ClipTrim"
        try:
            title = cached_info(url).get("title") or title
        except Exception:
            pass
        filename = f"{clean_name(title)}_{start//3600:02}-{(start//60)%60:02}-{start%60:02}-{end//3600:02}-{(end//60)%60:02}-{end%60:02}.mp4"
        job_store.update(job_id, status="done", phase="done", progress=100, filename=str(output), download_name=filename)
    except Exception as exc:
        logger.error("Remote trim failed (%s)", type(exc).__name__)
        job_store.update(job_id, status="error", phase="error", progress=0, error_message="The video could not be trimmed. Check that it is accessible, ffmpeg is installed, and yt-dlp is current.")
        shutil.rmtree(root, ignore_errors=True)


def run_local_job(job_id: str, source_path: str, title: str, start: int, end: int, quality: int):
    root = Path(settings.storage_dir) / job_id
    output = root / "clip.mp4"
    try:
        job_store.update(job_id, status="processing", phase="encoding", progress=4)
        args = ["ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error", "-ss", str(start), *LOCAL_INPUT, "-i", source_path, "-t", str(end - start), "-vf", f"scale=-2:{quality}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(output)]
        run_ffmpeg(job_id, args, end - start, start_progress=4, span=94)
        Path(source_path).unlink(missing_ok=True)
        filename = f"{clean_name(Path(title).stem)}_{start//3600:02}-{(start//60)%60:02}-{start%60:02}-{end//3600:02}-{(end//60)%60:02}-{end%60:02}.mp4"
        job_store.update(job_id, status="done", phase="done", progress=100, filename=str(output), download_name=filename)
    except Exception:
        logger.exception("Local trim job %s failed", job_id)
        job_store.update(job_id, status="error", phase="error", progress=0, error_message="This file could not be trimmed. Check that it is a supported video and try again.")
        shutil.rmtree(root, ignore_errors=True)


@app.post("/api/trim", status_code=202)
def trim(body: TrimRequest, request: Request):
    enforce_rate_limit(request)
    try:
        data = cached_info(body.url)
        if data.get("is_live") or data.get("live_status") in {"is_live", "is_upcoming"}:
            raise ValueError("Livestreams and upcoming streams are not supported.")
        duration = int(data.get("duration") or 0)
        if duration <= 0:
            raise ValueError("Could not determine the video duration.")
        if duration > settings.max_source_duration:
            raise ValueError(f"Videos longer than {settings.max_source_duration // 3600} hours are not supported.")
        start, end = validate_range(body.start, body.end, duration, settings.max_clip_seconds)
        qualities = available_qualities(data)
        if not qualities:
            raise ValueError("No downloadable video quality was found for this video.")
        quality = body.quality or max(qualities)
        if quality not in qualities:
            raise ValueError("Choose a quality available for this video.")
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        logger.info("Trim validation failed (%s)", type(exc).__name__)
        raise HTTPException(422, "Could not access this video. Check the link and video availability.") from exc
    job = reserve_job(body.url, start, end)
    try:
        executor.submit(run_job, job.job_id, body.url, start, end, quality)
    except RuntimeError as exc:
        job_store.update(job.job_id, status="error")
        raise HTTPException(503, "The server is restarting. Retry shortly.") from exc
    return {"job_id": job.job_id}


@app.post("/api/local/trim", status_code=202)
def local_trim(request: Request, file: UploadFile = File(...), start: str = Form(...), end: str = Form(...), quality: int = Form(...)):
    enforce_rate_limit(request)
    allowed_extensions = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
    original_name = Path(file.filename or "video.mp4").name
    extension = Path(original_name).suffix.lower()
    if extension not in allowed_extensions:
        raise HTTPException(422, "Choose an MP4, MOV, MKV, WebM, M4V, or AVI video file.")
    if file.size is not None and file.size > settings.max_upload_bytes:
        raise HTTPException(413, f"This file is larger than the {settings.max_upload_bytes // (1024 * 1024)} MB upload limit.")
    if file.size == 0:
        raise HTTPException(422, "The selected file is empty.")

    scratch_path = None
    try:
        with tempfile.NamedTemporaryFile(prefix="cliptrim-upload-", suffix=extension, dir=settings.storage_dir, delete=False) as scratch:
            scratch_path = Path(scratch.name)
            file.file.seek(0)
            copied = 0
            while chunk := file.file.read(1024 * 1024):
                copied += len(chunk)
                if copied > settings.max_upload_bytes:
                    raise HTTPException(413, f"This file is larger than the {settings.max_upload_bytes // (1024 * 1024)} MB upload limit.")
                scratch.write(chunk)
        probe = subprocess.run(["ffprobe", "-v", "error", *LOCAL_INPUT, "-show_entries", "format=duration:stream=codec_type,height", "-of", "json", str(scratch_path)], check=True, timeout=45, capture_output=True, text=True)
        details = json.loads(probe.stdout)
        duration = int(float(details.get("format", {}).get("duration") or 0))
        video_stream = next((stream for stream in details.get("streams", []) if stream.get("codec_type") == "video"), None)
        height = int(video_stream.get("height") or 0) if video_stream else 0
        if duration <= 0 or height <= 0:
            raise HTTPException(422, "This file does not contain a readable video stream.")
        if duration > settings.max_source_duration:
            raise HTTPException(422, f"Videos longer than {settings.max_source_duration // 3600} hours are not supported.")
        try:
            start_seconds, end_seconds = validate_range(start, end, duration, settings.max_clip_seconds)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if quality < 1 or quality > height:
            raise HTTPException(422, f"Choose an output quality of {height}p or lower.")

        job = reserve_job("", start_seconds, end_seconds)
        root = Path(settings.storage_dir) / job.job_id
        source = root / f"source{extension}"
        try:
            root.mkdir(parents=True, exist_ok=True)
            shutil.move(str(scratch_path), source)
            scratch_path = None
            job_store.update(job.job_id, phase="queued", source_path=str(source), source_title=original_name)
            executor.submit(run_local_job, job.job_id, str(source), original_name, start_seconds, end_seconds, quality)
        except (OSError, RuntimeError) as exc:
            job_store.update(job.job_id, status="error")
            shutil.rmtree(root, ignore_errors=True)
            raise HTTPException(503, "The server could not queue this file. Retry shortly.") from exc
        return {"job_id": job.job_id}
    except HTTPException:
        raise
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
        logger.info("Local video probe failed: %s", exc)
        raise HTTPException(422, "Could not read this video file. Try MP4, MOV, MKV, WebM, M4V, or AVI.") from exc
    finally:
        if scratch_path:
            scratch_path.unlink(missing_ok=True)
        file.file.close()


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    job = job_store.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found or expired.")
    return {"status": job.status, "phase": job.phase, "progress": job.progress, "error_message": job.error_message, "filename": job.download_name}


@app.get("/api/download/{job_id}")
def download(job_id: str):
    job = job_store.get(job_id)
    if not job or job.status != "done" or not job.filename:
        raise HTTPException(404, "This clip is not ready or has expired.")
    path = Path(job.filename).resolve()
    root = (Path(settings.storage_dir) / job_id).resolve()
    if root not in path.parents or not path.is_file():
        raise HTTPException(404, "Clip file not found.")
    return FileResponse(path, media_type="video/mp4", filename=job.download_name)


def cleanup_loop():
    while True:
        time.sleep(60)
        room_store.cleanup()
        for job in job_store.remove_expired(settings.job_ttl_seconds):
            shutil.rmtree(Path(settings.storage_dir) / job.job_id, ignore_errors=True)


static_dir = Path(__file__).resolve().parent.parent / "static"
if static_dir.is_dir():
    app.mount("/", StaticFiles(directory=static_dir, html=True), name="frontend")
