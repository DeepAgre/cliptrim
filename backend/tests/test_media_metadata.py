import json
import subprocess

import pytest

from app import media_metadata


def reel_info():
    return {
        "id": "sample-reel", "duration": None, "http_headers": {"Referer": "https://www.instagram.com/"},
        "formats": [
            {"url": "https://cdn.example.org/audio.m4a", "vcodec": "none"},
            {"url": "https://cdn.example.org/video-1920.mp4", "vcodec": "vp9", "height": 1920},
            {"url": "https://cdn.example.org/video-640.mp4", "vcodec": "vp9", "height": 640},
        ],
    }


def test_missing_duration_is_read_from_video_container(monkeypatch):
    calls = []

    def probe(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps({"format": {"duration": "28.466667"}}))

    monkeypatch.setattr(media_metadata.subprocess, "run", probe)
    data = reel_info()
    result = media_metadata.recover_duration(data)
    assert result["duration"] == pytest.approx(28.466667)
    assert data["duration"] is None
    assert calls[0][0][-1] == "https://cdn.example.org/video-640.mp4"
    assert "Referer: https://www.instagram.com/\r\n" in calls[0][0]
    assert calls[0][1]["timeout"] == 18


def test_duration_probe_tries_another_stream_after_timeout(monkeypatch):
    calls = []

    def probe(command, **kwargs):
        calls.append(command)
        if len(calls) == 1:
            raise subprocess.TimeoutExpired(command, 18)
        return subprocess.CompletedProcess(command, 0, stdout=json.dumps({"streams": [{"duration": "12.25"}]}))

    monkeypatch.setattr(media_metadata.subprocess, "run", probe)
    assert media_metadata.recover_duration(reel_info())["duration"] == 12.25
    assert len(calls) == 2


@pytest.mark.parametrize("duration", [None, 5])
def test_direct_video_without_format_metadata(monkeypatch, duration):
    info = {"duration": duration, "formats": [{"url": "https://cdn.example.org/flower.mp4"}]}
    details = {"format": {"duration": "5"}, "streams": [{"codec_type": "video", "codec_name": "h264", "height": 720}]}
    monkeypatch.setattr(subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess(a, 0, stdout=json.dumps(details)))
    result = media_metadata.recover_duration(info)
    assert result["duration"] == 5
    assert result["formats"][0]["height"] == 720
    assert result["formats"][0]["vcodec"] == "h264"
    assert result["formats"][0]["acodec"] == "none"


@pytest.mark.parametrize("data", [
    {"duration": 25}, {"_type": "playlist", "entries": []},
    {"is_live": True}, {"live_status": "is_upcoming"},
])
def test_known_duration_and_non_videos_are_not_probed(monkeypatch, data):
    def unexpected_probe(*args, **kwargs):
        raise AssertionError("ffprobe should not run")

    monkeypatch.setattr(media_metadata.subprocess, "run", unexpected_probe)
    assert media_metadata.recover_duration(data) is data


def test_failed_duration_probe_reports_metadata_problem(monkeypatch):
    monkeypatch.setattr(media_metadata.subprocess, "run", lambda *args, **kwargs: subprocess.CompletedProcess(args[0], 0, stdout="{}"))
    with pytest.raises(media_metadata.MetadataError, match="duration could not be read"):
        media_metadata.recover_duration(reel_info())
