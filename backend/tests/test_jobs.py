import time
import pytest
from unittest.mock import patch
from app.jobs import JobStore
from app import main


def test_job_lifecycle_and_expiration():
    store = JobStore()
    job = store.create("https://youtu.be/dQw4w9WgXcQ", 5, 15)
    assert store.get(job.job_id).status == "queued"
    job.created_at = time.time() - 60
    assert store.remove_expired(1) == []
    store.update(job.job_id, status="downloading", progress=42)
    assert store.remove_expired(1) == []
    assert store.get(job.job_id).progress == 42
    store.update(job.job_id, status="done", progress=100, filename="/tmp/clip.mp4")
    assert store.get(job.job_id).status == "done"
    assert store.remove_expired(1) == []
    job.finished_at = time.time() - 60
    assert store.remove_expired(1) == [job]
    assert store.get(job.job_id) is None


def test_queue_capacity_released_on_completion_or_error():
    store = JobStore()
    for status in ["done", "error"]:
        job = store.create("", 0, 1, max_active=1)
        with pytest.raises(OverflowError):
            store.create("", 1, 2, max_active=1)
        store.update(job.job_id, status=status)


def test_worker_records_error_and_cleans_partial_files(tmp_path, monkeypatch):
    monkeypatch.setattr(main.settings, "storage_dir", str(tmp_path))
    job = main.job_store.create("https://youtu.be/dQw4w9WgXcQ", 5, 15)
    with patch.object(main.yt_dlp, "YoutubeDL", side_effect=RuntimeError("mock downloader failure")):
        main.run_job(job.job_id, job.url, job.start, job.end, 720)
    current = main.job_store.get(job.job_id)
    assert current.status == "error"
    assert current.error_message
    assert not (tmp_path / job.job_id).exists()
    with main.job_store._lock:
        main.job_store._jobs.pop(job.job_id, None)


def test_ytdlp_download_progress_is_recorded():
    job = main.job_store.create("https://youtu.be/dQw4w9WgXcQ", 5, 15)
    main.progress_hook(job.job_id)({"status": "downloading", "downloaded_bytes": 50, "total_bytes": 100})
    assert main.job_store.get(job.job_id).progress == 46.5
    assert main.job_store.get(job.job_id).phase == "downloading"
    with main.job_store._lock:
        main.job_store._jobs.pop(job.job_id, None)


def test_available_video_quality_selection():
    formats = [
        {"url": "video360", "height": 360, "vcodec": "avc1", "acodec": "none", "tbr": 400},
        {"url": "video720", "height": 720, "vcodec": "avc1", "acodec": "none", "tbr": 1200},
        {"url": "audio", "height": None, "vcodec": "none", "acodec": "mp4a", "abr": 128},
    ]
    video, audio = main.select_formats({"formats": formats}, 720)
    assert video["height"] == 720
    assert audio["acodec"] == "mp4a"
