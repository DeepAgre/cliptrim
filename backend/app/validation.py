import re
import ipaddress
from urllib.parse import urlparse, parse_qs

TIME_RE = re.compile(r"^(\d{2,6}):(\d{2}):(\d{2})$")
ALLOWED_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtu.be"}


def parse_time(value: str) -> int:
    match = TIME_RE.fullmatch(value or "")
    if not match:
        raise ValueError("Time must use HH:MM:SS format.")
    hours, minutes, seconds = map(int, match.groups())
    if minutes > 59 or seconds > 59:
        raise ValueError("Minutes and seconds must be between 00 and 59.")
    return hours * 3600 + minutes * 60 + seconds


def youtube_video_id(value: str) -> str:
    try:
        parsed = urlparse(value.strip())
    except Exception as exc:
        raise ValueError("Enter a valid YouTube video URL.") from exc
    if parsed.scheme not in ("http", "https") or parsed.hostname not in ALLOWED_HOSTS:
        raise ValueError("URL must be a YouTube video link.")
    if parsed.username or parsed.password:
        raise ValueError("YouTube URLs must not contain embedded credentials.")
    if parsed.port is not None and parsed.port not in {80, 443}:
        raise ValueError("YouTube URLs must use the standard web port.")
    parts = [p for p in parsed.path.split("/") if p]
    if parsed.hostname.endswith("youtu.be"):
        video_id = parts[0] if parts else ""
    elif len(parts) == 2 and parts[0] in {"shorts", "embed", "live"}:
        video_id = parts[1]
    elif parsed.path == "/watch":
        if parse_qs(parsed.query).get("list"):
            raise ValueError("Playlist URLs are not supported. Use a single video link.")
        video_id = parse_qs(parsed.query).get("v", [""])[0]
    else:
        raise ValueError("URL must link to a YouTube video (watch, youtu.be, shorts, or embed).")
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("That YouTube URL does not contain a valid video ID.")
    return video_id


def media_url(value: str) -> str:
    """Validate a public HTTP(S) media page or direct media URL."""
    try:
        normalized = value.strip()
        parsed = urlparse(normalized)
        hostname = (parsed.hostname or "").rstrip(".").lower()
        port = parsed.port
    except Exception as exc:
        raise ValueError("Enter a valid public video link.") from exc
    if parsed.scheme not in ("http", "https") or not hostname:
        raise ValueError("Use a public HTTP or HTTPS video link.")
    if parsed.username or parsed.password:
        raise ValueError("Links with embedded usernames or passwords are not supported.")
    if port is not None and port not in {80, 443}:
        raise ValueError("Video links must use the standard web port.")
    if hostname == "localhost" or hostname.endswith((".localhost", ".local", ".internal", ".test")):
        raise ValueError("Use a public video link that can be reached from the internet.")
    try:
        address = ipaddress.ip_address(hostname.strip("[]"))
    except ValueError:
        if "." not in hostname:
            raise ValueError("Enter a complete public video link, including its domain name.")
    else:
        if not address.is_global:
            raise ValueError("Private and local network links are not supported.")
    return normalized


def validate_range(start: str, end: str, duration: int, max_clip: int) -> tuple[int, int]:
    a, b = parse_time(start), parse_time(end)
    if a >= b:
        raise ValueError("Start time must be before end time.")
    if b - a < 1:
        raise ValueError("The clip must be at least 1 second long.")
    if b > duration:
        raise ValueError("End time cannot exceed the video duration.")
    if b - a > max_clip:
        raise ValueError(f"Clip length cannot exceed {max_clip // 60} minutes.")
    return a, b
