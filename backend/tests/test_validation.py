import pytest
from app.validation import media_url, parse_time, validate_range, youtube_video_id


def test_parse_time():
    assert parse_time("01:02:03") == 3723
    assert parse_time("100:00:00") == 360000


@pytest.mark.parametrize("value", ["1:02:03", "00:60:00", "00:00:60", "abc", "00:00"])
def test_bad_time(value):
    with pytest.raises(ValueError):
        parse_time(value)


def test_validate_range():
    assert validate_range("00:00:05", "00:00:15", 60, 1800) == (5, 15)
    for start, end, duration, maximum in [("00:00:15", "00:00:05", 60, 1800), ("00:00:00", "00:01:01", 60, 1800), ("00:00:00", "00:31:00", 3600, 1800)]:
        with pytest.raises(ValueError):
            validate_range(start, end, duration, maximum)


@pytest.mark.parametrize("url", ["https://youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ", "https://youtube.com/shorts/dQw4w9WgXcQ", "https://youtube.com/embed/dQw4w9WgXcQ"])
def test_youtube_urls(url):
    assert youtube_video_id(url) == "dQw4w9WgXcQ"


@pytest.mark.parametrize("url", ["https://evil.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/watch?v=dQw4w9WgXcQ&list=PL123", "file:///etc/passwd", "https://youtube.com/watch?v=no"])
def test_reject_urls(url):
    with pytest.raises(ValueError):
        youtube_video_id(url)


@pytest.mark.parametrize("url", [
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.tiktok.com/@creator/video/1234567890",
    "https://www.instagram.com/reel/example/",
    "https://drive.google.com/file/d/example/view",
    "https://cdn.example.com/videos/clip.mp4?token=abc",
])
def test_public_media_urls(url):
    assert media_url(url) == url


@pytest.mark.parametrize("url", [
    "file:///etc/passwd",
    "http://localhost/video.mp4",
    "http://127.0.0.1/video.mp4",
    "http://192.168.1.20/video.mp4",
    "https://user:password@example.com/video.mp4",
    "http://example.com:8080/video.mp4",
])
def test_reject_unsafe_media_urls(url):
    with pytest.raises(ValueError):
        media_url(url)
