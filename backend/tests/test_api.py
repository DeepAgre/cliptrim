from fastapi.testclient import TestClient
from app.main import app
import json


def test_health():
    assert TestClient(app).get("/api/health").json() == {"status": "ok"}


def test_info_rejects_invalid_host():
    response = TestClient(app).post("/api/info", json={"url": "http://127.0.0.1/video.mp4"})
    assert response.status_code == 422


def test_info_accepts_non_youtube_video_url(monkeypatch):
    import app.main as main

    monkeypatch.setattr(main, "cached_info", lambda _url: {
        "title": "Public short", "thumbnail": None, "duration": 25,
        "id": "sample", "formats": [{"height": 720, "vcodec": "h264"}],
    })
    response = TestClient(app).post("/api/info", json={"url": "https://www.tiktok.com/@creator/video/1234567890"})

    assert response.status_code == 200
    assert response.json()["title"] == "Public short"
    assert response.json()["available_qualities"] == [720]


def test_reel_with_missing_duration_loads_and_reuses_cached_probe(monkeypatch):
    import app.main as main
    from app import media_metadata

    monkeypatch.setattr(main, "info_cache", {})
    monkeypatch.setattr(main.socket, "getaddrinfo", lambda *args, **kwargs: [(2, 1, 6, "", ("8.8.8.8", 443))])
    monkeypatch.setattr(main, "extract_info", lambda _url: {
        "id": "reel", "title": "Public Reel", "duration": None,
        "formats": [{"url": "https://cdn.example.org/reel.mp4", "height": 1920, "vcodec": "h264"}],
    })
    probes = []

    def probe(*args, **kwargs):
        probes.append(args[0])
        return type("Result", (), {"stdout": '{"format":{"duration":"28.466667"}}'})()

    monkeypatch.setattr(media_metadata.subprocess, "run", probe)
    client = TestClient(app)
    for _ in range(2):
        response = client.post("/api/info", json={"url": "https://www.instagram.com/reel/sample/"})
        assert response.status_code == 200
        assert response.json()["duration_seconds"] == 28
        assert response.json()["available_qualities"] == [1920]
    assert len(probes) == 1


def test_unreadable_duration_does_not_claim_video_is_a_playlist(monkeypatch):
    import app.main as main
    from app.media_metadata import MetadataError

    def unavailable(_url):
        raise MetadataError("The video was found, but its duration could not be read.")

    monkeypatch.setattr(main, "cached_info", unavailable)
    response = TestClient(app).post("/api/info", json={"url": "https://www.instagram.com/reel/sample/"})
    assert response.status_code == 422
    assert "duration could not be read" in response.json()["detail"]
    assert "playlist" not in response.json()["detail"].lower()


def test_local_trim_probes_upload_and_queues_job(monkeypatch, tmp_path):
    import app.main as main

    monkeypatch.setattr(main.settings, "storage_dir", str(tmp_path))
    monkeypatch.setattr(main.settings, "max_upload_bytes", 1024)
    monkeypatch.setattr(main.subprocess, "run", lambda *args, **kwargs: type("Result", (), {"stdout": json.dumps({"format": {"duration": "30"}, "streams": [{"codec_type": "video", "height": 720}]})})())
    queued = []
    monkeypatch.setattr(main.executor, "submit", lambda *args, **kwargs: queued.append((args, kwargs)))

    response = TestClient(app).post(
        "/api/local/trim",
        files={"file": ("sample.mp4", b"test video bytes", "video/mp4")},
        data={"start": "00:00:02", "end": "00:00:08", "quality": "480"},
    )

    assert response.status_code == 202
    job_id = response.json()["job_id"]
    assert len(queued) == 1
    assert main.job_store.get(job_id).source_title == "sample.mp4"
    assert (tmp_path / job_id / "source.mp4").read_bytes() == b"test video bytes"
