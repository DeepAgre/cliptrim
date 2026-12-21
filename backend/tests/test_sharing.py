import secrets
import time
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import sharing
from app.main import app
from app.jobs import job_store


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(sharing, "room_store", sharing.RoomStore())
    monkeypatch.setattr(sharing.settings, "storage_dir", str(tmp_path))
    monkeypatch.setattr(sharing.settings, "share_max_file_bytes", 1024)
    monkeypatch.setattr(sharing.settings, "share_max_room_bytes", 2048)
    monkeypatch.setattr(sharing.settings, "share_max_total_bytes", 4096)
    return TestClient(app)


def create(client, browser=None):
    response = client.post("/api/share/rooms", json={"browserId": browser or secrets.token_hex(16)})
    assert response.status_code == 201
    return response.json()


def auth(session):
    return {"Authorization": f"Bearer {session['token']}"}


def try_join(client, code, browser=None):
    return client.post("/api/share/join", json={"code": code.lower(), "browserId": browser or secrets.token_hex(16)})


def join(client, sender, browser=None):
    response = try_join(client, sender["code"], browser)
    assert response.status_code == 200
    return response.json()


def upload(client, session, name="document.pdf", content=b"file content"):
    return client.post(f"/api/share/rooms/{session['code']}/files", headers=auth(session), files={"file": (name, content)})


def ticket(client, session, file_id):
    response = client.post(f"/api/share/rooms/{session['code']}/files/{file_id}/ticket", headers=auth(session))
    assert response.status_code == 200
    return response.json()["download_url"]


@pytest.mark.parametrize("name", ["photo.jpg", "report.pdf", "document.docx", "archive.zip", "video.mp4", "no-extension"])
def test_any_file_is_available_to_multiple_receivers(client, name):
    sender = create(client)
    receivers = [join(client, sender), join(client, sender)]
    assert len(sender["code"]) == 8
    assert sender["role"] == "sender"
    response = upload(client, sender, name, b"same bytes for every recipient")
    assert response.status_code == 201
    file_id = response.json()["file_id"]
    for receiver in receivers:
        state = client.get(f"/api/share/rooms/{sender['code']}", headers=auth(receiver)).json()
        assert state["online_count"] == 3
        assert state["files"][0]["name"] == name
        assert "token" not in state and "path" not in state["files"][0]
        downloaded = client.get(ticket(client, receiver, file_id))
        assert downloaded.status_code == 200
        assert downloaded.content == b"same bytes for every recipient"
        assert downloaded.headers["content-disposition"].startswith("attachment;")
        assert downloaded.headers["x-content-type-options"] == "nosniff"


def test_receiver_cannot_upload_publish_clip_or_end_room(client):
    sender = create(client)
    receiver = join(client, sender)
    assert upload(client, receiver).status_code == 403
    assert client.delete(f"/api/share/rooms/{sender['code']}", headers=auth(receiver)).status_code == 403


def test_transfer_progress_and_publication(client):
    sender = create(client)
    receiver = join(client, sender)
    room = f"/api/share/rooms/{sender['code']}"
    start = room + "/transfers"
    update = start + "/update"
    meta = {"name": "holiday.mp4", "size": 10, "index": 2, "count": 3}
    assert client.post(start, headers=auth(receiver), json=meta).status_code == 403
    receipt = client.post(start, headers=auth(sender), json=meta).json()["receipt"]
    msg = {"receipt": receipt, "loaded": 6}
    assert client.post(update, headers=auth(receiver), json=msg).status_code == 403
    assert client.post(update, headers=auth(sender), json={**msg, "loaded": 11}).status_code == 422
    for n in [6, 4]:
        assert client.post(update, headers=auth(sender), json={**msg, "loaded": n}).status_code == 200
    incoming = join(client, sender)["incoming"]
    assert incoming["loaded"] == 6
    assert incoming["name"] == "holiday.mp4" and incoming["index"] == 2
    assert client.get(room, headers=auth(receiver)).json()["files"] == []
    client.post(update, headers=auth(sender), json={**msg, "loaded": 10})
    assert client.get(room, headers=auth(receiver)).json()["files"] == []
    result = client.post(room + "/files", headers=auth(sender), data={"transfer_id": receipt},
                         files={"file": ("holiday.mp4", b"0123456789")})
    assert result.status_code == 201
    client.post(update, headers=auth(sender), json=msg)
    state = client.get(room, headers=auth(receiver)).json()
    assert state["incoming"] is None
    assert state["files"][0]["id"] == result.json()["file_id"]


@pytest.mark.parametrize("cancelled,expected", [(True, "cancelled"), (False, "failed")])
def test_transfer_interruptions(client, cancelled, expected):
    sender = create(client)
    receiver = join(client, sender)
    room = f"/api/share/rooms/{sender['code']}"
    start = room + "/transfers"
    meta = {"name": "test.bin", "size": 10}
    receipt = client.post(start, headers=auth(sender), json=meta).json()["receipt"]
    item = sharing.room_store.room(sender["code"]).incoming
    for seconds, state in [(50, "stalled"), (130, "interrupted")]:
        item["updated_at"] = time.time() - seconds
        assert client.get(room, headers=auth(receiver)).json()["incoming"]["state"] == state
    update = start + "/update"
    client.post(update, headers=auth(sender), json={"receipt": receipt, "loaded": 6})
    assert client.get(room, headers=auth(receiver)).json()["incoming"]["state"] == "uploading"
    client.post(update, headers=auth(sender), json={"receipt": receipt, "cancelled": cancelled})
    client.post(update, headers=auth(sender), json={"receipt": receipt, "loaded": 8})
    assert client.get(room, headers=auth(receiver)).json()["incoming"]["state"] == expected
    client.post(start, headers=auth(sender), json=meta)
    client.post(update, headers=auth(sender), json={"receipt": receipt, "cancelled": True})
    assert client.get(room, headers=auth(receiver)).json()["incoming"]["state"] == "uploading"


def test_room_token_does_not_grant_access_to_another_room(client):
    first, second = create(client), create(client)
    assert client.get(f"/api/share/rooms/{second['code']}", headers=auth(first)).status_code == 403
    assert client.get(f"/api/share/rooms/{first['code']}").status_code == 403
    assert try_join(client, "ZZZZZZZZ").status_code == 404


def test_leaving_is_final_and_last_exit_deletes_files(client):
    host_browser, guest_browser = secrets.token_hex(16), secrets.token_hex(16)
    sender = create(client, host_browser)
    code = sender["code"]
    path = f"/api/share/rooms/{code}"
    guest = join(client, sender, guest_browser)
    other = join(client, sender)
    file_id = upload(client, sender).json()["file_id"]
    old = ticket(client, guest, file_id)
    assert try_join(client, code, host_browser).status_code == 403
    assert client.post(path + "/leave", headers=auth(guest)).is_success
    assert client.get(old).status_code == 403
    assert client.get(path, headers=auth(guest)).status_code == 403
    assert try_join(client, code, guest_browser).status_code == 403
    assert client.get(path, headers=auth(other)).json()["online_count"] == 2
    assert client.post(path + "/leave", headers=auth(sender)).is_success
    assert try_join(client, code).status_code == 404
    assert upload(client, sender).status_code == 403
    assert not client.get(path, headers=auth(other)).json()["sender_present"]
    last = ticket(client, other, file_id)
    assert client.get(last).content == b"file content"
    assert client.post(path + "/leave", headers=auth(other)).is_success
    assert client.get(last).status_code == 404
    assert try_join(client, code).status_code == 404
    assert not sharing.room_store.directory(code).exists()
    fresh = create(client, host_browser)
    assert fresh["code"] != code and fresh["files"] == [] and fresh["used_bytes"] == 0
    assert join(client, fresh, guest_browser)["files"] == []


def test_crashed_clients_expire_even_without_cleanup_worker(client, monkeypatch):
    guest_browser = secrets.token_hex(16)
    sender = create(client)
    code = sender["code"]
    guest = join(client, sender, guest_browser)
    upload(client, sender)
    url = f"/api/share/rooms/{code}"
    clock = time.time()
    monkeypatch.setattr(sharing.time, "time", lambda: clock)
    clock += 120
    assert client.get(url, headers=auth(sender)).is_success
    clock += 61
    assert client.get(url, headers=auth(guest)).status_code == 403
    assert try_join(client, code, guest_browser).status_code == 403
    assert client.get(url, headers=auth(sender)).json()["online_count"] == 1
    clock += sharing.LEASE_SECONDS
    assert try_join(client, code).status_code == 404
    assert not sharing.room_store.directory(code).exists()


def test_fifteen_gibibyte_reservation(client, monkeypatch):
    limit = 15 * 1024**3
    for name in ("share_max_file_bytes", "share_max_room_bytes", "share_max_total_bytes"):
        monkeypatch.setattr(sharing.settings, name, limit)
    sender = create(client)
    assert sender["max_file_bytes"] == sender["max_room_bytes"] == limit
    args = sender["code"], auth(sender)["Authorization"]
    with pytest.raises(HTTPException) as err:
        sharing.room_store.begin_upload(*args, limit + 1)
    assert err.value.status_code == 413
    file_id, path = sharing.room_store.begin_upload(*args, limit)
    with pytest.raises(HTTPException) as err:
        sharing.room_store.begin_upload(*args, 1)
    assert err.value.status_code == 413
    sharing.room_store.abort_upload(sender["code"], file_id, path)


def test_tickets_are_scoped_to_one_file_and_cannot_be_forged(client):
    sender = create(client)
    first = upload(client, sender).json()["file_id"]
    second = upload(client, sender, "other.txt").json()["file_id"]
    url = ticket(client, sender, first)
    assert client.get(url.replace(first, second)).status_code == 403
    assert client.get(url + "bad").status_code == 403
    assert client.get(url.split("?")[0]).status_code == 403


def test_expired_ticket_cannot_download(client, monkeypatch):
    sender = create(client)
    file_id = upload(client, sender).json()["file_id"]
    url = ticket(client, sender, file_id)
    now = time.time()
    monkeypatch.setattr(sharing.time, "time", lambda: now + 130)
    assert client.get(url).status_code == 403


def test_storage_limits_and_reservations_are_enforced(client, monkeypatch):
    sender = create(client)
    assert upload(client, sender, content=b"x" * 1025).status_code == 413
    assert upload(client, sender, content=b"x" * 1024).status_code == 201
    identity, path = sharing.room_store.begin_upload(sender["code"], auth(sender)["Authorization"], 1024)
    assert upload(client, sender, content=b"x").status_code == 413
    sharing.room_store.abort_upload(sender["code"], identity, path)
    assert upload(client, sender, content=b"x").status_code == 201
    monkeypatch.setattr(sharing.settings, "share_max_total_bytes", 1025)
    second = create(client)
    assert upload(client, second, content=b"x").status_code == 503


def test_closing_room_removes_files_and_access(client):
    sender = create(client)
    file_id = upload(client, sender).json()["file_id"]
    url = ticket(client, sender, file_id)
    directory = sharing.room_store.directory(sender["code"])
    assert directory.is_dir()
    assert client.delete(f"/api/share/rooms/{sender['code']}", headers=auth(sender)).status_code == 200
    assert not directory.exists()
    assert client.get(url).status_code == 404
    assert try_join(client, sender["code"]).status_code == 404


def test_expired_room_is_unavailable_and_cleaned(client):
    sender = create(client)
    upload(client, sender)
    directory = sharing.room_store.directory(sender["code"])
    sharing.room_store.rooms[sender["code"]].expires_at = time.time() - 1
    assert client.get(f"/api/share/rooms/{sender['code']}", headers=auth(sender)).status_code == 404
    sharing.room_store.cleanup()
    assert not directory.exists()


def test_finished_clip_is_copied_without_upload_and_survives_job_removal(client):
    job = job_store.create("", 1, 3)
    root = Path(sharing.settings.storage_dir) / job.job_id
    root.mkdir()
    source = root / "clip.mp4"
    source.write_bytes(b"finished clip bytes")
    job_store.update(job.job_id, status="done", filename=str(source), download_name="my-clip.mp4")
    sender = create(client)
    receiver = join(client, sender)
    route = f"/api/share/rooms/{sender['code']}/clip"
    assert client.post(route, headers=auth(receiver), json={"job_id": job.job_id}).status_code == 403
    response = client.post(route, headers=auth(sender), json={"job_id": job.job_id})
    assert response.status_code == 201
    source.unlink()
    downloaded = client.get(ticket(client, receiver, response.json()["file_id"]))
    assert downloaded.content == b"finished clip bytes"
    assert 'my-clip.mp4' in downloaded.headers['content-disposition']


def test_failed_upload_does_not_exhaust_room_capacity(client):
    sender = create(client)
    file_id, path = sharing.room_store.begin_upload(sender["code"], auth(sender)["Authorization"], 1024)
    path.write_bytes(b"partial")
    with pytest.raises(HTTPException):
        sharing.room_store.finish_upload(sender["code"], file_id, path, "incomplete.txt", 7)
    sharing.room_store.abort_upload(sender["code"], file_id, path)
    assert not path.exists()
    assert not sharing.room_store.rooms[sender["code"]].pending
    assert upload(client, sender, content=b"x" * 1024).status_code == 201
