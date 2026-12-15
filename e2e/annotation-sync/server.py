"""The test Storyteller server: the Docker image built from this branch, with
one admin user and the test book, and a few API helpers for the checks."""

from __future__ import annotations

import json
import os
import secrets
import sqlite3
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

USERNAME = "e2e"
PASSWORD = "e2e-password-123"
CONTAINER = "storyteller-e2e"


def sh(*cmd: str, check: bool = True) -> subprocess.CompletedProcess:
    print("+", " ".join(cmd), flush=True)
    return subprocess.run(cmd, check=check, text=True, capture_output=True)


class Server:
    def __init__(self, image: str, data: Path, port: int = 8001):
        self.image = image
        self.data = data
        self.port = port
        self.base = f"http://127.0.0.1:{port}"
        self.token: str | None = None
        self.user_id: str | None = None
        self.book_uuid: str | None = None

    # -- container ---------------------------------------------------------
    def start(self) -> None:
        self.data.mkdir(parents=True, exist_ok=True)
        secret = self.data.parent / "secret_key"
        if not secret.exists():
            secret.write_text(secrets.token_urlsafe(32))
        sh("docker", "rm", "-f", CONTAINER, check=False)
        sh("docker", "run", "-d", "--name", CONTAINER, "-p", f"{self.port}:8001",
           "-e", f"PUID={os.getuid()}", "-e", f"PGID={os.getgid()}",
           "-e", "STORYTELLER_SECRET_KEY_FILE=/run/secret_key",
           "-v", f"{secret}:/run/secret_key:ro", "-v", f"{self.data}:/data", self.image)
        self.wait_ready()

    def wait_ready(self, timeout: float = 180) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(self.base + "/api/v2/server/capabilities", timeout=5) as r:
                    if r.status == 200:
                        print("server is up:", r.read().decode()[:200], flush=True)
                        return
            except urllib.error.HTTPError as e:
                # The endpoint needs a signed-in user: a 401 means it is up.
                if e.code < 500:
                    print("server is up (HTTP", e.code, ")", flush=True)
                    return
            except (urllib.error.URLError, ConnectionError, TimeoutError, OSError):
                pass
            time.sleep(2)
        self.dump_logs()
        raise RuntimeError("Storyteller server did not come up")

    def dump_logs(self, path: Path | None = None) -> None:
        logs = sh("docker", "logs", CONTAINER, check=False)
        text = logs.stdout + logs.stderr
        if path:
            path.write_text(text)
        else:
            print(text[-6000:], flush=True)

    def pause(self) -> None:
        """Take the server off the network, as if the device had no signal."""
        sh("docker", "pause", CONTAINER)

    def resume(self) -> None:
        sh("docker", "unpause", CONTAINER)

    def stop(self) -> None:
        sh("docker", "rm", "-f", CONTAINER, check=False)

    # -- database ----------------------------------------------------------
    def db(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.data / "storyteller.db", timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    def create_admin(self) -> None:
        """What the first-run page does: an admin user with every permission.
        The password hash is argon2id, which the server's verify reads."""
        from argon2 import PasswordHasher

        hashed = PasswordHasher().hash(PASSWORD)
        perm_uuid, user_id = str(uuid.uuid4()), str(uuid.uuid4())
        perms = ["book_create", "book_delete", "book_read", "book_process", "book_download", "book_update",
                 "book_list", "collection_create", "invite_list", "invite_delete", "user_create", "user_list",
                 "user_read", "user_delete", "user_update", "user_password_reset", "settings_update"]
        with self.db() as conn:
            conn.execute(f"INSERT INTO user_permission (uuid, {', '.join(perms)}) VALUES (?{', 1' * len(perms)})",
                         (perm_uuid,))
            conn.execute("INSERT INTO user (id, username, name, email, hashed_password, user_permission_uuid) "
                         "VALUES (?, ?, ?, ?, ?, ?)",
                         (user_id, USERNAME, "E2E Reader", "e2e@example.invalid", hashed, perm_uuid))
        self.user_id = user_id

    def approve_device(self, device_code: str) -> None:
        with self.db() as conn:
            cur = conn.execute("UPDATE device_authorization SET approved_by_user_id = ?, status = 'approved' "
                               "WHERE device_code = ?", (self.user_id, device_code))
            if cur.rowcount != 1:
                raise RuntimeError(f"no device authorization {device_code}")

    # -- API -----------------------------------------------------------------
    def request(self, method: str, path: str, body=None, form: dict | None = None, auth: bool = True,
                timeout: float = 60):
        headers = {}
        data = None
        if form is not None:
            data = urllib.parse.urlencode(form).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        elif body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        if auth and self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"{method} {path}: HTTP {e.code} {e.read()[:500]!r}") from None
        return json.loads(raw) if raw else None

    def login(self) -> dict:
        token = self.request("POST", "/api/v2/token", form={"usernameOrEmail": USERNAME, "password": PASSWORD},
                             auth=False)
        self.token = token["access_token"]
        return token

    def user(self) -> dict:
        return self.request("GET", "/api/v2/user")

    def import_book(self, epub: Path) -> str:
        inbox = self.data / "e2e-import"
        inbox.mkdir(parents=True, exist_ok=True)
        target = inbox / epub.name
        target.write_bytes(epub.read_bytes())
        book = self.request("POST", "/api/v2/books", {
            "paths": [f"/data/e2e-import/{epub.name}"], "importMode": "copy", "epub2Strategy": "replace"},
            timeout=300)
        self.book_uuid = book["uuid"]
        print("imported book", self.book_uuid, book.get("title"), flush=True)
        return self.book_uuid

    def device_code(self) -> str:
        return self.request("POST", "/api/v2/device/start", auth=False)["device_code"]

    def annotations(self, include_deleted: bool = False) -> list[dict]:
        """Every annotation of the test book, newest copy of each."""
        found: dict[str, dict] = {}
        since = "0"
        for _ in range(50):
            page = self.request("GET", f"/api/v3/annotations/changes?book={self.book_uuid}&since={since}&limit=200")
            for a in page["annotations"]:
                found[a["uuid"]] = a
            since = str(page["cursor"])
            if not page.get("more"):
                break
        items = list(found.values())
        return items if include_deleted else [a for a in items if not a.get("deleted")]
