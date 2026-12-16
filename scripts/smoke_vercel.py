"""Live checks for the Vercel deployment. Only synthetic/CC0 input is used."""
import argparse
import json
import subprocess
import tempfile
from pathlib import Path

import httpx


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(origin, checks):
    client = httpx.Client(base_url=origin, timeout=280, headers={"Origin": origin})
    endpoint = "/api/cliptrim"

    def call(action, session=None, **kwargs):
        headers = {} if not session else {"Authorization": "Bearer " + session["token"]}
        if session:
            kwargs["code"] = session["code"]
        response = client.post(endpoint, json={"action": action, **kwargs}, headers=headers)
        if response.status_code != 200:
            detail = response.json().get("detail") if response.headers.get("content-type","").startswith("application/json") else ""
            raise RuntimeError(f"{action} failed ({response.status_code}) {detail}")
        if action != "trim":
            return response.json()
        events = [json.loads(line) for line in response.text.splitlines() if line.strip()]
        result = events[-1]
        require("job_id" in result, result.get("detail", "No clip returned"))
        return result

    def upload(body, name, sender=None, grant=None):
        grant = grant or call("prepareFile" if sender else "prepareVideo", sender, name=name, size=len(body))
        headers = {"Origin": origin, "Access-Control-Request-Method": "PUT",
                   "Access-Control-Request-Headers": "content-type"}
        preflight = httpx.options(grant["url"], headers=headers, timeout=30)
        require(preflight.status_code < 300 and preflight.headers.get("access-control-allow-origin") in ("*", origin),
                f"Storage browser preflight failed ({preflight.status_code})")
        result = httpx.put(grant["url"], content=body, timeout=90,
                           headers={"Origin": origin, "Content-Type": "application/octet-stream"})
        require(result.is_success, f"Direct upload failed ({result.status_code})")
        require(result.headers.get("access-control-allow-origin") in ("*", origin), "Missing upload CORS permission")
        return grant["receipt"]

    def verify(job, height, audio):
        clip = client.get(endpoint, params={"clip": job["job_id"]})
        require(clip.status_code == 200, f"Clip download failed ({clip.status_code})")
        path = Path(temp) / "output.mp4"
        path.write_bytes(clip.content)
        info = json.loads(subprocess.check_output(["ffprobe","-v","error","-show_entries",
            "format=duration:stream=codec_type,height","-of","json",str(path)]))
        require(abs(float(info["format"]["duration"])-2)<.2, "Wrong clip duration")
        require(any(s.get("height")==height for s in info["streams"]), "Wrong resolution")
        if audio:
            require(any(s["codec_type"]=="audio" for s in info["streams"]), "Missing audio")
        return clip.content

    home = client.get("/")
    require(home.status_code == 200 and "ClipTrim" in home.text, f"Home failed ({home.status_code})")
    health = client.get(endpoint)
    require(health.status_code == 200 and health.json()["status"]=="ok", f"API failed ({health.status_code})")
    print("PASS homepage and API", flush=True)
    with tempfile.TemporaryDirectory() as temp:
        times = {"start":"00:00:01","end":"00:00:03"}
        job = None
        if "local" in checks:
            file = Path(temp) / "source.mp4"
            subprocess.run(["ffmpeg","-v","error","-nostdin","-f","lavfi","-i","testsrc2=size=320x240:rate=24",
                            "-f","lavfi","-i","sine=frequency=440","-t","4","-c:v","libx264","-c:a","aac",str(file)],check=True)
            receipt = upload(file.read_bytes(), "source.mp4")
            job = call("trim", receipt=receipt, quality=240, **times)
            original = verify(job,240,True)
            print("PASS local upload and 2-second 240p MP4 with audio", flush=True)
        if "room" in checks:
            sender = call("create")
            try:
                first = call("join", code=sender["code"])
                body = bytes(range(256)) * 20480
                cancelled = call("prepareFile", sender, name="cancelled.bin", size=500*1024*1024)
                before = call("status",first)["incoming"]
                require(before["loaded"] == 0 and before["size"] == 500*1024*1024, "No large-file announcement")
                call("stopUpload",sender,receipt=cancelled["receipt"],cancelled=True)
                require(call("status",first)["incoming"]["state"]=="cancelled","Missing cancellation")
                grant = call("prepareFile",sender,name="example.bin",size=len(body),index=1,count=2)
                receipt = grant["receipt"]
                half = len(body)//2
                call("progress",sender,receipt=receipt,loaded=half)
                call("progress",sender,receipt=receipt,loaded=10)
                members = [first,call("join", code=sender["code"])]
                require(members[0]["token"] != members[1]["token"], "Receiver tokens match")
                for member in members:
                    state=call("status",member)
                    incoming=state["incoming"]
                    require(incoming["loaded"]==half and incoming["count"]==2 and not state["files"],
                            "Mid-upload progress was lost or a partial file was listed")
                upload(body, "example.bin", sender, grant)
                call("progress",sender,receipt=receipt,loaded=len(body))
                state=call("status",first)
                require(state["incoming"]["loaded"]==len(body) and not state["files"],"Published before verification")
                print("PASS cancellation, progress, late join and finalizing",flush=True)
                saved = call("publish",sender,receipt=receipt)
                expected = {saved["file_id"]:body}
                if job:
                    shared = call("shareClip",sender,jobId=job["job_id"])
                    expected[shared["file_id"]] = original
                for receiver in members:
                    status = call("status",receiver)
                    require(not status.get("incoming"), "Stale pending upload")
                    require(status["online_count"]==3, "Wrong participant count")
                    require({f["id"] for f in status["files"]}==set(expected), "Room contents differ")
                    for key, original_data in expected.items():
                        url = call("ticket",receiver,fileId=key)["download_url"]
                        result = client.get(url)
                        require(result.status_code==200 and result.content==original_data,
                                f"Download differs ({result.status_code}, {len(result.content)} bytes)")
            finally:
                call("close",sender)
            require(client.get(url).status_code==404, "Link still works after closing the room")
            print("PASS 5 MiB file" + (" and shared clip" if job else "") + ", two receivers, identical downloads and revocation",flush=True)
        if "remote" in checks:
            url = "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4"
            video = call("info",url=url)
            height = video["default_quality"]
            job = call("trim",url=url,quality=height,**times)
            verify(job,height,False)
            print(f"PASS public link and 2-second {height}p clip",flush=True)
    client.close()


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin")
    parser.add_argument("--checks",nargs="+",default=["local","room","remote"])
    args = parser.parse_args()
    run(args.origin.rstrip("/"),args.checks)
