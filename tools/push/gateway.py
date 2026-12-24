"""Opt-in, self-hosted new-mail hints. No mail API and no mailbox credentials by default."""
from __future__ import annotations

import argparse
import hashlib
import imaplib
import json
import os
import re
import secrets
import sqlite3
import ssl
import stat
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import timedelta
from http import HTTPStatus
from pathlib import Path

TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
REGISTRATION = re.compile(r"[A-Za-z0-9_-]{22}")
TTL = 300


def digest(value):
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def initialize(directory: Path):
    """Fail if a configuration already exists. Do not write any pairing key to stdout."""
    directory.mkdir(mode=0o700, parents=True, exist_ok=False)
    pair = {"id": "default", "monitors": []}
    for role in ("publisher", "device"):
        key = secrets.token_urlsafe(32)
        with (directory / (role + ".key")).open("x", encoding="ascii") as output:
            output.write(key + "\n")
        pair[role + "s"] = [digest(key)]
    (directory / "config.json").write_text(
        json.dumps({"pairs": [pair]}, indent=2) + "\n", encoding="utf-8"
    )


def private(path: Path):
    if os.name == "posix" and (path.stat().st_mode & (stat.S_IRWXG | stat.S_IRWXO)):
        raise ValueError("Restrict the data directory and mailbox key files to the service user")


class Gateway:
    def __init__(self, directory: Path):
        private(directory)
        self.db = directory / "push.sqlite"
        self.roles = {}
        self.monitors = []
        names = set()
        for pair in json.loads((directory / "config.json").read_text("utf-8"))["pairs"]:
            name = pair["id"]
            if name in names or not re.fullmatch(r"[\w-]{1,64}", name):
                raise ValueError("Pair IDs must be unique")
            names.add(name)
            for role in ("publishers", "devices"):
                for hashed in pair[role]:
                    if hashed in self.roles or not re.fullmatch("[0-9a-f]{64}", hashed):
                        raise ValueError("Each device and publisher requires its own key digest")
                    self.roles[hashed] = (role, name)
            for source in pair.get("monitors", []):
                if source.get("enabled") is True:
                    self.monitors.append(Monitor(self, name, source))
        with self.transaction() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS devices (
                    id TEXT PRIMARY KEY, pair TEXT NOT NULL, fid TEXT UNIQUE NOT NULL);
                CREATE TABLE IF NOT EXISTS events (
                    pair TEXT NOT NULL, event TEXT NOT NULL, created INTEGER NOT NULL,
                    PRIMARY KEY(pair, event));
                CREATE TABLE IF NOT EXISTS queue (
                    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
                    event TEXT NOT NULL, created INTEGER NOT NULL, next INTEGER NOT NULL, tries INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS cursors (
                    source TEXT PRIMARY KEY, epoch INTEGER NOT NULL, next_uid INTEGER NOT NULL);
            """)
            # Removing a device digest from config also revokes pending deliveries after a restart.
            for device, pair in db.execute("SELECT id, pair FROM devices").fetchall():
                if self.roles.get(device) != ("devices", pair):
                    db.execute("DELETE FROM devices WHERE id=?", (device,))

    @contextmanager
    def transaction(self):
        conn = sqlite3.connect(self.db, timeout=5, isolation_level="IMMEDIATE")
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA secure_delete=ON")
            with conn:
                yield conn
        finally:
            conn.close()

    @staticmethod
    def enqueue(db, pair, event, now):
        db.execute("DELETE FROM events WHERE created < ?", (now - 86400,))
        if db.execute("SELECT 1 FROM events WHERE pair=? AND event=?", (pair, event)).fetchone():
            return
        # Remember the IDs of coalesced events too. Keep the first event's timestamp
        # so a steady stream cannot indefinitely extend the 20-second quiet period.
        burst = db.execute("SELECT created FROM events WHERE pair=? AND created>? LIMIT 1",
                           (pair, now - 20)).fetchone()
        db.execute("INSERT INTO events VALUES (?,?,?)", (pair, event, burst[0] if burst else now))
        if burst:
            return
        # At most one pending hint per device. A hint requests a normal local refresh.
        db.execute("""INSERT OR REPLACE INTO queue
            SELECT id, ?, ?, ?, 0 FROM devices WHERE pair=?""", (event, now, now, pair))

    def handle(self, env):
        route = (env["REQUEST_METHOD"], env["PATH_INFO"])
        role = {
            ("POST", "/v1/events"): "publishers",
            ("POST", "/v1/devices"): "devices",
            ("DELETE", "/v1/devices"): "devices",
        }.get(route)
        if not role or env.get("QUERY_STRING"):
            return 404
        auth = env.get("HTTP_AUTHORIZATION", "")
        if not auth.startswith("Bearer ") or not TOKEN.fullmatch(auth[7:]):
            return 401
        key = digest(auth[7:])
        granted, pair = self.roles.get(key, (None, None))
        if granted != role:
            return 403
        try:
            length = int(env.get("CONTENT_LENGTH") or 0)
            if length < 0 or length > 4608:
                return 413
            if route[0] == "DELETE":
                if length:
                    return 400
                with self.transaction() as db:
                    db.execute("DELETE FROM devices WHERE id=?", (key,))
                return 204
            if env.get("CONTENT_TYPE", "").split(";")[0] != "application/json":
                return 415
            data = json.loads(env["wsgi.input"].read(length))
            if not isinstance(data, dict):
                return 400
            with self.transaction() as db:
                if role == "devices":
                    fid = data.get("fid")
                    if set(data) != {"fid"} or not isinstance(fid, str) or not REGISTRATION.fullmatch(fid):
                        return 400
                    db.execute("""INSERT INTO devices VALUES (?,?,?)
                        ON CONFLICT(id) DO UPDATE SET fid=excluded.fid""", (key, pair, fid))
                else:
                    event = data.get("eventId")
                    if set(data) != {"eventId"} or not isinstance(event, str) or str(uuid.UUID(event, version=4)) != event:
                        return 400
                    self.enqueue(db, pair, event, int(time.time()))
            return 204
        except (ValueError, RecursionError, UnicodeError):
            return 400
        except sqlite3.IntegrityError:
            return 409

    def __call__(self, env, start_response):
        try:
            code = self.handle(env)
        except Exception:
            # No authorization headers, IMAP errors or device tokens in logs.
            code = 503
        start_response(f"{code} {HTTPStatus(code).phrase}", [("Cache-Control", "no-store")])
        return [b""]

    def deliver_one(self, sender, now):
        with self.transaction() as db:
            db.execute("DELETE FROM queue WHERE created<=?", (now - TTL,))
            job = db.execute("""SELECT device, event, fid, tries FROM queue
                JOIN devices ON device=id WHERE next<=? ORDER BY next LIMIT 1""", (now,)).fetchone()
        if not job:
            return False
        device, event, fid, tries = job
        try:
            delivered = sender(fid, event)
        except Exception:
            with self.transaction() as db:
                db.execute("UPDATE queue SET next=?, tries=tries+1 WHERE device=? AND event=?",
                           (now + min(60, 5 * 2 ** min(tries, 4)), device, event))
            return True
        with self.transaction() as db:
            if delivered:
                # A device key can be registered to a new installation during the HTTP call.
                db.execute("""DELETE FROM queue WHERE device=? AND event=?
                    AND EXISTS (SELECT 1 FROM devices WHERE id=queue.device AND fid=?)""",
                           (device, event, fid))
            else:
                # FCM reported an invalid registration. Never remove a concurrently rotated fid.
                db.execute("DELETE FROM devices WHERE id=? AND fid=?", (device, fid))
        return True


class Monitor:
    """Per-account opt-in only. Poll metadata over verified IMAPS without fetching messages."""
    def __init__(self, gateway, pair, source):
        self.gateway, self.pair = gateway, pair
        self.host = source["host"]
        self.user = source["user"]
        self.port = int(source.get("port", 993))
        self.interval = max(60, int(source.get("interval", 120)))
        self.password = Path(source["password_file"])
        if not self.password.is_absolute():
            raise ValueError("Use an absolute path for each IMAP password file")
        private(self.password)
        self.source = hashlib.sha256(json.dumps(
            [pair, self.host, self.port, self.user], ensure_ascii=False).encode()).hexdigest()

    def poll(self, connect=imaplib.IMAP4_SSL):
        private(self.password)
        with connect(self.host, self.port, ssl_context=ssl.create_default_context(), timeout=25) as client:
            client.login(self.user, self.password.read_text("utf-8").rstrip("\r\n"))
            status, rows = client.status("INBOX", "(UIDVALIDITY UIDNEXT)")
            if status != "OK":
                raise ValueError("IMAP status failed")
            fields = dict(re.findall(rb"(UIDVALIDITY|UIDNEXT) (\d+)", rows[0].upper()))
            epoch, next_uid = int(fields[b"UIDVALIDITY"]), int(fields[b"UIDNEXT"])
            if not (0 < epoch < 2**32 and 0 < next_uid < 2**32):
                raise ValueError("Invalid IMAP checkpoint")
            with self.gateway.transaction() as db:
                previous = db.execute("SELECT epoch,next_uid FROM cursors WHERE source=?", (self.source,)).fetchone()
            hint = False
            if previous and previous[0] == epoch and previous[1] > next_uid:
                raise ValueError("IMAP UIDNEXT went backwards within one UIDVALIDITY")
            if previous and previous[0] == epoch and previous[1] < next_uid:
                if client.select("INBOX", readonly=True)[0] != "OK":
                    raise ValueError("IMAP examine failed")
                selected = client.response("UIDVALIDITY")[1]
                if not selected or int(selected[0]) != epoch:
                    raise ValueError("IMAP epoch changed")
                status, result = client.uid("SEARCH", None, "UID", f"{previous[1]}:{next_uid-1}", "UNSEEN", "UNDELETED")
                if status != "OK":
                    raise ValueError("IMAP search failed")
                hint = bool(result and result[0])
            with self.gateway.transaction() as db:
                if hint:
                    self.gateway.enqueue(db, self.pair, str(uuid.uuid4()), int(time.time()))
                db.execute("INSERT OR REPLACE INTO cursors VALUES (?,?,?)", (self.source, epoch, next_uid))
        return hint


def firebase_sender():
    import firebase_admin
    from firebase_admin import messaging

    firebase_admin.initialize_app(options={"httpTimeout": 15})

    def send(fid, event):
        message = messaging.Message(
            fid=fid, data={"kind": "new-mail", "eventId": event},
            android=messaging.AndroidConfig(
                priority="high", collapse_key="waft-mail", ttl=timedelta(seconds=TTL),
                restricted_package_name="app.waftmail.android",
            ),
        )
        try:
            messaging.send(message)
        except messaging.UnregisteredError:
            return False
        return True
    return send


def run_periodically(task, delay, drain=False):
    while True:
        try:
            more = task()
        except Exception:
            print("Push worker failed, retrying later", file=sys.stderr)
            more = False
        time.sleep(0.1 if drain and more else delay)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["init", "serve"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    os.umask(0o077)
    if args.action == "init":
        initialize(args.directory)
        return

    from waitress import serve

    gateway = Gateway(args.directory)
    sender = firebase_sender()
    worker = lambda: gateway.deliver_one(sender, int(time.time()))
    threading.Thread(target=run_periodically, args=(worker, 2, True), daemon=True).start()
    for monitor in gateway.monitors:
        threading.Thread(target=run_periodically,
                         args=(monitor.poll, monitor.interval), daemon=True).start()
    serve(gateway, host="127.0.0.1", port=args.port, max_request_body_size=4608,
          max_request_header_size=8192, channel_timeout=20, threads=4)


if __name__ == "__main__":
    main()
