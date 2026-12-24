import io
import json
import secrets
import ssl
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import gateway


class Inbox:
    def __init__(self):
        self.epoch, self.next_uid = 3, 100
        self.searches = []
        self.seen = False
        self.failure = False

    def connect(self, host, port, ssl_context, timeout):
        assert host == "mail.example.test" and port == 993
        assert ssl_context.verify_mode == ssl.CERT_REQUIRED and ssl_context.check_hostname
        return self

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def login(self, user, password):
        assert (user, password) == ("fixture", "app-password")

    def status(self, name, fields):
        assert name == "INBOX" and fields == "(UIDVALIDITY UIDNEXT)"
        return "OK", [f"INBOX (UIDNEXT {self.next_uid} UIDVALIDITY {self.epoch})".encode()]

    def select(self, name, readonly):
        assert readonly and name == "INBOX"
        return "OK", []

    def response(self, name):
        assert name == "UIDVALIDITY"
        return name, [str(self.epoch).encode()]

    def uid(self, command, charset, selector, bounds, unread, deleted):
        assert (command, charset, selector, unread, deleted) == ("SEARCH", None, "UID", "UNSEEN", "UNDELETED")
        self.searches.append(bounds)
        if self.failure:
            raise TimeoutError()
        return "OK", [b"" if self.seen else b"100"]


class GatewayTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "server"
        gateway.initialize(self.path)
        self.key = (self.path / "device.key").read_text().strip()
        self.sender = (self.path / "publisher.key").read_text().strip()
        self.app = gateway.Gateway(self.path)
        self.registration = "c" + "a" * 21
        self.new = {"eventId": str(uuid.uuid4())}
        self.now = int(time.time())
        self.sent = []

    def request(self, path, key, data, method="POST", **options):
        content = json.dumps(data).encode() if data is not None else b""
        env = dict(PATH_INFO="/v1/" + path, REQUEST_METHOD=method,
                   HTTP_AUTHORIZATION="Bearer " + key, CONTENT_TYPE="application/json",
                   CONTENT_LENGTH=str(len(content)))
        env["wsgi.input"] = io.BytesIO(content)
        env.update(options)
        response = []
        self.app(env, lambda status, headers: response.append(int(status.split()[0])))
        return response[0]

    def subscribe(self):
        self.assertEqual(self.request("devices", self.key, {"fid": self.registration}), 204)

    def publish(self):
        self.assertEqual(self.request("events", self.sender, self.new), 204)

    def deliver(self, seconds=1):
        def capture(token, event):
            self.sent.append((token, event))
            return True
        return self.app.deliver_one(capture, self.now + seconds)

    def test_pairing_scopes_reject_reused_keys_and_mail_data(self):
        self.assertEqual(self.request("events", self.key, self.new), 403)
        self.assertEqual(self.request("devices", self.sender, {"fid": self.registration}), 403)
        self.assertEqual(self.request("events", secrets.token_urlsafe(), self.new), 403)
        self.assertEqual(self.request("events", "", self.new), 401)
        self.assertEqual(self.request("events", self.sender, {**self.new, "subject": "ignored"}), 400)
        self.assertEqual(self.request("events", self.sender, {"eventId": "mail"}), 400)
        self.assertEqual(self.request("devices", self.key, {"fid": "x" * 5000}), 413)
        self.assertEqual(self.request("events", self.sender, self.new, QUERY_STRING="token=test"), 404)
        config = self.path / "config.json"
        self.assertNotIn(self.key, config.read_text())
        self.assertNotIn(self.sender, config.read_text())
        self.assertEqual(self.app.monitors, [])
        value = json.loads(config.read_text())
        value["pairs"][0]["devices"].append(gateway.digest(self.sender))
        config.write_text(json.dumps(value))
        with self.assertRaises(ValueError):
            gateway.Gateway(self.path)
        with self.assertRaises(FileExistsError):
            gateway.initialize(self.path)

    def test_rotation_retries_dedup_and_restart(self):
        self.subscribe()
        self.publish()
        self.registration = "d" + "b" * 21
        self.subscribe()
        self.app = gateway.Gateway(self.path)
        self.assertTrue(self.app.deliver_one(lambda *_: 1 / 0, self.now + 1))
        self.assertFalse(self.deliver(4))
        self.assertTrue(self.deliver(7))
        self.publish()
        self.assertFalse(self.deliver(8))
        self.assertEqual(self.sent, [(self.registration, self.new["eventId"])])

    def test_merged_hint_remains_deduplicated_beyond_the_burst(self):
        self.subscribe()
        with patch("gateway.time.time", return_value=self.now):
            self.publish()
        self.assertTrue(self.deliver())
        self.new = {"eventId": str(uuid.uuid4())}
        with patch("gateway.time.time", return_value=self.now + 15):
            self.publish()
        self.assertFalse(self.deliver(16))
        self.app = gateway.Gateway(self.path)
        with patch("gateway.time.time", return_value=self.now + 21):
            self.publish()
            self.assertFalse(self.deliver(22))
            self.new = {"eventId": str(uuid.uuid4())}
            self.publish()
            self.assertTrue(self.deliver(23))

    def test_rotation_during_delivery_keeps_the_hint_for_the_new_installation(self):
        self.subscribe()
        self.publish()

        def rotate(fid, event):
            self.registration = "f" + "b" * 21
            self.subscribe()
            return True

        self.assertTrue(self.app.deliver_one(rotate, self.now + 1))
        self.assertTrue(self.deliver(2))
        self.assertEqual(self.sent, [(self.registration, self.new["eventId"])])

    def test_delete_drops_pending_and_disables_delivery(self):
        self.subscribe()
        self.publish()
        for _ in range(2):
            self.assertEqual(self.request("devices", self.key, None, "DELETE"), 204)
        self.assertFalse(self.deliver())

    def test_server_side_revocation_and_isolation(self):
        self.subscribe()
        self.publish()
        config = self.path / "config.json"
        parsed = json.loads(config.read_text())
        parsed["pairs"][0]["devices"].clear()
        parsed["pairs"].append({"id": "second", "publishers": [], "devices": [gateway.digest(self.key)]})
        config.write_text(json.dumps(parsed))
        self.app = gateway.Gateway(self.path)
        self.assertFalse(self.deliver())
        self.subscribe()
        self.new = {"eventId": str(uuid.uuid4())}
        with patch("gateway.time.time", return_value=self.now + 40):
            self.publish()
        self.assertFalse(self.deliver(42))

    def test_expiry_and_bad_fcm_target(self):
        self.subscribe()
        self.publish()
        self.assertFalse(self.deliver(302))
        self.new = {"eventId": str(uuid.uuid4())}
        with patch("gateway.time.time", return_value=self.now + 400):
            self.publish()
        self.assertTrue(self.app.deliver_one(lambda *_: False, self.now + 401))
        with self.app.transaction() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM devices").fetchone()[0], 0)

    def test_only_explicit_monitor_reads_metadata_and_recovers(self):
        self.subscribe()
        config = self.path / "config.json"
        value = json.loads(config.read_text())
        password = self.path / "imap.key"
        password.write_text("app-password\n")
        password.chmod(0o600)
        monitor = dict(host="mail.example.test", user="fixture", password_file=str(password))
        value["pairs"][0]["monitors"].append(monitor)
        config.write_text(json.dumps(value))
        self.assertEqual(gateway.Gateway(self.path).monitors, [])
        monitor["enabled"] = True
        config.write_text(json.dumps(value))
        mailbox = Inbox()

        def poll():
            return gateway.Gateway(self.path).monitors[0].poll(mailbox.connect)

        self.assertFalse(poll())  # Never notify for the initial backfill.
        mailbox.next_uid += 2
        mailbox.failure = True
        with self.assertRaises(TimeoutError):
            poll()
        mailbox.failure = False
        self.assertTrue(poll())
        self.assertTrue(self.deliver(5))
        self.assertFalse(poll())
        mailbox.next_uid = 99
        with self.assertRaises(ValueError):
            poll()
        mailbox.next_uid = 102
        self.assertFalse(poll())
        mailbox.epoch += 1
        mailbox.next_uid = 1
        self.assertFalse(poll())
        mailbox.next_uid = 2
        mailbox.seen = True
        self.assertFalse(poll())
        self.assertEqual(mailbox.searches, ["100:101", "100:101", "1:1"])
        self.assertFalse(self.deliver(10))

    def test_loopback_pair_publish_retry_and_unpair(self):
        try:
            from waitress import create_server
        except ImportError:
            self.skipTest("Install tools/push/requirements.txt for the HTTP gateway check")
        from http.client import HTTPConnection
        from threading import Thread

        # Use the production WSGI server on a private, ephemeral loopback port.
        server = create_server(self.app, host="127.0.0.1", port=0, threads=2)
        thread = Thread(target=server.run, daemon=True)
        thread.start()

        def call(method, path, key, payload=None):
            client = HTTPConnection("127.0.0.1", int(server.effective_port), timeout=5)
            try:
                body = json.dumps(payload).encode() if payload is not None else None
                client.request(method, "/v1/" + path, body, {
                    "Content-Type": "application/json; charset=utf-8",
                    "Authorization": "Bearer " + key, "Connection": "close",
                })
                response = client.getresponse()
                self.assertEqual(response.getheader("Cache-Control"), "no-store")
                self.assertEqual(response.read(), b"")
                return response.status
            finally:
                client.close()

        try:
            self.assertEqual(call("POST", "devices", self.key, {"fid": self.registration}), 204)
            self.assertEqual(call("POST", "events", self.key, self.new), 403)
            self.assertEqual(call("POST", "events", self.sender, self.new), 204)
            self.assertEqual(call("POST", "events", self.sender, self.new), 204)
            self.assertTrue(self.deliver(10))
            self.assertEqual(self.sent, [(self.registration, self.new["eventId"])])
            self.assertFalse(self.deliver(11))
            self.assertEqual(call("DELETE", "devices", self.key), 204)
            with self.app.transaction() as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM devices").fetchone()[0], 0)
        finally:
            server.task_dispatcher.shutdown()
            server.trigger.pull_trigger(server.close)
            thread.join(5)
            self.assertFalse(thread.is_alive())

    def test_firebase_envelope_is_data_only_and_has_no_mail_fields(self):
        try:
            import firebase_admin
            from firebase_admin import messaging
        except ImportError:
            self.skipTest("Install tools/push/requirements.txt for the SDK envelope check")
        with patch.object(firebase_admin, "initialize_app"), patch.object(messaging, "send") as send:
            sender = gateway.firebase_sender()
            self.assertTrue(sender(self.registration, self.new["eventId"]))
            envelope = json.loads(str(send.call_args.args[0]))
            self.assertEqual(envelope["data"], {"kind": "new-mail", **self.new})
            self.assertEqual(envelope["fid"], self.registration)
            self.assertNotIn("notification", envelope)
            self.assertEqual(envelope["android"]["restricted_package_name"], "app.waftmail.android")
            self.assertEqual(envelope["android"]["ttl"], "300s")
            send.side_effect = messaging.UnregisteredError("revoked")
            self.assertFalse(sender(self.registration, self.new["eventId"]))
