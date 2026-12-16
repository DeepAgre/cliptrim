"""Recover missing metadata from accessible media without downloading the video."""
import json
import math
import subprocess

from .validation import media_url


class MetadataError(ValueError):
    pass


def has_duration(value) -> bool:
    try:
        return math.isfinite(float(value)) and float(value) > 0
    except (TypeError, ValueError, OverflowError):
        return False


def recover_duration(data: dict) -> dict:
    # Missing duration is not evidence that a single video is a playlist or live.
    known_duration = has_duration(data.get("duration"))
    formats = [fmt for fmt in data.get("formats", []) if fmt.get("url") and fmt.get("vcodec") != "none"]
    needs_stream_info = bool(formats) and not any(fmt.get("height") and fmt.get("vcodec") for fmt in formats)
    if known_duration and not needs_stream_info:
        return data
    if data.get("_type") in {"playlist", "multi_video"} or data.get("is_live") or data.get("live_status") in {"is_live", "is_upcoming"}:
        return data

    # Prefer a small, identified video stream: ffprobe reads its container metadata.
    formats.sort(key=lambda fmt: (not bool(fmt.get("height")), fmt.get("height") or 0))
    for fmt in formats[:2]:
        try:
            stream_url = media_url(fmt["url"])
            command = ["ffprobe", "-v", "error", "-rw_timeout", "10000000", "-protocol_whitelist", "http,https,tcp,tls,crypto"]
            headers = {**(data.get("http_headers") or {}), **(fmt.get("http_headers") or {})}
            if headers:
                command.extend(["-headers", "".join(f"{key}: {value}\r\n" for key, value in headers.items() if "\r" not in str(value) and "\n" not in str(value))])
            command.extend(["-show_entries", "format=duration:stream=duration,codec_type,codec_name,height", "-of", "json", stream_url])
            result = subprocess.run(command, check=True, capture_output=True, text=True, timeout=18)
            details = json.loads(result.stdout)
            durations = [details.get("format", {}).get("duration"), *(stream.get("duration") for stream in details.get("streams", []))]
            duration = data["duration"] if known_duration else next((float(value) for value in durations if has_duration(value)), None)
            if duration:
                # Direct MP4s often have neither a resolution nor codecs in yt-dlp.
                streams = details.get("streams", [])
                video = next((s for s in streams if s.get("codec_type") == "video" and s.get("height")), None)
                if needs_stream_info and video:
                    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
                    enriched = {**fmt, "height": video["height"], "vcodec": video.get("codec_name") or "video",
                                "acodec": (audio.get("codec_name") or "audio") if audio else "none"}
                    return {**data, "duration": duration,
                            "formats": [enriched if item is fmt else item for item in data["formats"]]}
                return {**data, "duration": duration}
        except (ValueError, OSError, subprocess.SubprocessError):
            # Try the next candidate without exposing signed CDN URLs in errors.
            continue
    if known_duration:
        return data
    raise MetadataError("The video was found, but its duration could not be read. Try another public link or upload the video as a local file.")
