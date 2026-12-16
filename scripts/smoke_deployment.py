"""Check an existing ClipTrim deployment using synthetic media and a short-lived room."""

import argparse
import json
import re
import secrets
import subprocess
import tempfile
import time
from pathlib import Path

import httpx


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def payload(response):
    if not response.is_success:
        detail = response.json().get("detail") if "application/json" in response.headers.get("content-type", "") else ""
        raise RuntimeError(f"HTTP {response.status_code} {detail}")
    return response.json()


def verify_clip(client, job_id, directory, height, require_audio):
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        state = payload(client.get(f"/api/jobs/{job_id}"))
        if state["status"] == "done":
            break
        check(state["status"] != "error", state["error_message"])
        time.sleep(1)
    else:
        raise TimeoutError("Trim did not complete in four minutes")
    clip = client.get(f"/api/download/{job_id}")
    check(clip.status_code == 200 and clip.headers["content-type"].startswith("video/mp4"), "Missing MP4")
    output = directory / "clip.mp4"
    output.write_bytes(clip.content)
    probe = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,height:format=duration",
        "-of", "json", str(output),
    ]))
    check(abs(float(probe["format"]["duration"]) - 2) < 0.2, "Unexpected clip duration")
    check(any(s.get("height") == height for s in probe["streams"]), "Unexpected resolution")
    if require_audio:
        check(any(s["codec_type"] == "audio" for s in probe["streams"]), "Audio is missing")
    return clip.content


def verify_room(client, job_id, clip):
    def auth(session):
        return {"Authorization": "Bearer " + session["token"]}

    sender = payload(client.post("/api/share/rooms", json={"browserId": secrets.token_hex(16)}))
    path = "/api/share/rooms/" + sender["code"]
    try:
        members = [payload(client.post("/api/share/join", json={"code": sender["code"], "browserId": secrets.token_hex(16)})) for _ in range(2)]
        check(len({m["token"] for m in members}) == 2, "Receiver sessions must be independent")
        check(payload(client.get(path, headers=auth(sender)))["online_count"] == 3, "Missing participant")
        file_data = bytes(range(256)) * (5 * 4096)
        upload = payload(client.post(path + "/files", headers=auth(sender),
                                     files={"file": ("sample.bin", file_data, "application/octet-stream")}))
        shared = payload(client.post(path + "/clip", headers=auth(sender), json={"job_id": job_id}))
        expected = {upload["file_id"]: file_data, shared["file_id"]: clip}
        for member in members:
            files = payload(client.get(path, headers=auth(member)))["files"]
            check({f["id"] for f in files} == set(expected), "Room contents differ")
            for file_id, original in expected.items():
                ticket = payload(client.post(f"{path}/files/{file_id}/ticket", headers=auth(member)))
                link = ticket["download_url"]
                check(link.startswith(path + "/files/"), "Unexpected download route")
                downloaded = client.get(link)
                check(downloaded.is_success and downloaded.content == original, "Download does not match original")
    finally:
        payload(client.delete(path, headers=auth(sender)))
    check(client.get(link).status_code == 404, "Closed room still serves downloads")
    print("PASS  5 MiB file and MP4 downloaded unchanged by two receivers. Room closed.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="ClipTrim base URL, including https://")
    parser.add_argument("--api-origin", help="Direct API origin for a separate hosting service")
    parser.add_argument("--video-url", help="Optional public video you have permission to trim")
    args = parser.parse_args()
    times = {"start": "00:00:01", "end": "00:00:03"}
    origin = args.origin.rstrip("/")
    api = (args.api_origin or origin).rstrip("/")
    with httpx.Client(base_url=api, timeout=120, headers={"Origin": origin}) as client, tempfile.TemporaryDirectory() as temp:
        health = client.get("/api/health")
        check(payload(health)["status"] == "ok", "API health check failed")
        home = client.get(origin + "/")
        script = re.search(r'src="(/assets/[^"]+\.js)"', home.text)
        check("ClipTrim" in home.text and script, "Production frontend was not served")
        bundle = client.get(origin + script[1])
        check(bundle.is_success and "/api/local/trim" in bundle.text and "/api/share/rooms" in bundle.text,
              "Missing trimmer or sharing bundle")
        if origin != api:
            check(api in bundle.text, "The frontend bundle points to the wrong API")
            check(health.headers.get("access-control-allow-origin") == origin, "Missing CORS permission")
            for path, method in [("/api/trim", "POST"), ("/api/local/trim", "POST"),
                                 ("/api/share/rooms", "POST"), ("/api/share/rooms/TESTCODE", "DELETE")]:
                response = client.options(path, headers={"Access-Control-Request-Method": method,
                                                        "Access-Control-Request-Headers": "authorization,content-type"})
                check(response.is_success and response.headers.get("access-control-allow-origin") == origin,
                      f"Browser preflight failed for {path}")
            print("PASS  Frontend API address and browser CORS checks", flush=True)
        print("PASS  Homepage, production JS and API health", flush=True)
        directory = Path(temp)
        source = directory / "sample.mp4"
        subprocess.run([
            "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=24",
            "-f", "lavfi", "-i", "sine=frequency=440", "-t", "4", "-c:v", "libx264", "-c:a", "aac", str(source),
        ], check=True)
        job = payload(client.post("/api/local/trim", data={**times, "quality": "240"},
                                  files={"file": ("sample.mp4", source.read_bytes(), "video/mp4")}))
        clip = verify_clip(client, job["job_id"], directory, 240, True)
        print("PASS  Local upload, two-second 240p MP4 with audio", flush=True)
        verify_room(client, job["job_id"], clip)
        if args.video_url:
            meta = payload(client.post("/api/info", json={"url": args.video_url}))
            height = min(meta["available_qualities"])
            job = payload(client.post("/api/trim", json={**times, "quality": height, "url": args.video_url}))
            verify_clip(client, job["job_id"], directory, height, False)
            print(f"PASS  Public video link, two-second {height}p MP4", flush=True)


if __name__ == "__main__":
    main()
