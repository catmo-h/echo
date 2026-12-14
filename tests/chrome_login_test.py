"""Synthetic Chrome databases only. This suite never accesses Chrome or Keychain."""
import hashlib
import importlib.util
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from yt_dlp.aes import aes_cbc_encrypt_bytes

STAGE = Path(__file__).resolve().parents[1]
SCRIPT = STAGE / "scripts/chrome-login.py"
spec = importlib.util.spec_from_file_location("chrome_login", SCRIPT)
login = importlib.util.module_from_spec(spec)
spec.loader.exec_module(login)
KEY = bytes(range(16))  # Explicit synthetic fixture key; not a real browser key.
NOW = 1_800_000_000


def encrypted(value, domain=".youtube.com", version=24, raw=None):
    data = raw if raw is not None else ((hashlib.sha256(domain.encode()).digest() if version >= 24 else b"") + value.encode())
    padding = 16 - len(data) % 16
    padded = data + bytes([padding]) * padding
    return b"v10" + aes_cbc_encrypt_bytes(padded, KEY, b" " * 16, padding_mode="zero")


class ChromeLoginTests(unittest.TestCase):
    def setUp(self):
        temporary = STAGE / "work/chrome-login-tests"
        temporary.mkdir(parents=True, exist_ok=True)
        self.directory = tempfile.TemporaryDirectory(dir=temporary)
        self.root = Path(self.directory.name)
        self.database = self.root / "Cookies"
        self.connection = sqlite3.connect(self.database)
        self.connection.executescript("""
            CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);
            INSERT INTO meta VALUES('version','24');
            CREATE TABLE cookies(host_key TEXT,name TEXT,value TEXT,encrypted_value BLOB,
                path TEXT,expires_utc INTEGER,is_secure INTEGER,is_httponly INTEGER,
                samesite INTEGER,top_frame_site_key TEXT,has_expires INTEGER,is_persistent INTEGER);
        """)
        self.connection.commit()
        self.key_calls = 0

    def tearDown(self):
        self.connection.close()
        self.directory.cleanup()

    def key(self):
        self.key_calls += 1
        return KEY

    def add(self, domain=".youtube.com", name="fixture", value="", ciphertext=None,
            path="/", expires=NOW + 3600, secure=1, http_only=1, same_site=1,
            partition="", persistent=1):
        if ciphertext is None:
            ciphertext = encrypted("synthetic session", domain)
        expiry = int((expires + login.CHROME_EPOCH_SECONDS) * 1_000_000) if expires else 0
        self.connection.execute("INSERT INTO cookies VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (domain, name, value, ciphertext, path, expiry, secure, http_only,
             same_site, partition, int(bool(expires)), persistent))
        self.connection.commit()

    def read(self, provider="youtube"):
        return login.read_cookies(self.database, provider, self.key, now=NOW)

    def test_profile_permission_failure_is_actionable_without_paths(self):
        with patch.object(Path, "is_dir", return_value=True), patch.object(Path, "iterdir", side_effect=PermissionError()):
            with self.assertRaisesRegex(login.LoginError, "macOS 未允许读取 Chrome 用户资料"):
                login.list_profiles(self.root)

    def test_target_domain_filter_and_attributes(self):
        self.add(name="__Secure-fixture", same_site=2, path="/watch")
        self.add(domain="accounts.youtube.com", name="host-only")
        self.add(domain=".bilibili.com", name="other-platform")
        self.add(domain="youtube.com.attacker.example", ciphertext=b"v99malicious")
        self.add(domain="notyoutube.com", ciphertext=b"v99malicious")
        self.add(domain=".google.com", ciphertext=b"v99malicious")
        result = self.read()
        self.assertEqual(result["imported"], 2)
        self.assertEqual(result["skipped"], 0)
        self.assertEqual(self.key_calls, 1)
        first, second = result["cookies"]
        self.assertEqual(first, {"domain": ".youtube.com", "name": "__Secure-fixture", "value": "synthetic session", "path": "/watch", "secure": True, "httpOnly": True, "session": False, "expires": NOW + 3600, "sameSite": "strict"})
        self.assertEqual(second["domain"], "accounts.youtube.com")
        self.assertEqual(self.read("bilibili")["imported"], 1)

    def test_tencent_only_imports_video_and_parent_account_cookies(self):
        for domain in [".qq.com", ".v.qq.com", "player.v.qq.com", ".mail.qq.com", ".weixin.qq.com", ".qq.com.attacker.test"]:
            self.add(domain=domain, name="fixture")
        result = self.read("tencent")
        self.assertEqual(result["imported"], 3)
        self.assertEqual({row["domain"] for row in result["cookies"]}, {".qq.com", ".v.qq.com", "player.v.qq.com"})
        self.assertEqual(result["skipped"], 0)

    def test_partition_expired_and_unknown_cipher_do_not_touch_keychain(self):
        self.add(name="partition", partition="https://youtube.com")
        self.add(name="expired", expires=NOW - 1)
        self.add(name="new cipher", ciphertext=b"v99unknown")
        self.add(name="invalid cipher", ciphertext=b"legacy plaintext")
        self.add(name="..bad", domain="..youtube.com")
        result = self.read()
        self.assertEqual(result["cookies"], [])
        self.assertEqual(result["skipped"], 5)
        self.assertEqual(self.key_calls, 0)

    def test_v24_domain_hash_must_match_exact_stored_domain(self):
        self.add(name="hash swap", ciphertext=encrypted("fixture", ".bilibili.com"))
        self.add(name="wrong host-only", domain="youtube.com", ciphertext=encrypted("fixture", ".youtube.com"))
        self.add(name="good")
        result = self.read()
        self.assertEqual([cookie["name"] for cookie in result["cookies"]], ["good"])
        self.assertEqual(result["skipped"], 2)

    def test_strict_padding_and_block_length(self):
        # AES-encrypt an explicitly invalid PKCS7 tail instead of relying on random damage.
        invalid = b"x" * 14 + b"\x02\x03"
        cipher = b"v10" + aes_cbc_encrypt_bytes(invalid, KEY, b" " * 16, padding_mode="zero")
        for payload in (cipher, b"v10", b"v10abc", b"v11" + b"x" * 16):
            with self.assertRaises(ValueError):
                login.decrypt_cookie(payload, ".youtube.com", 24, KEY)

    def test_pre_v24_and_empty_value_plaintext_session(self):
        self.connection.execute("UPDATE meta SET value='23' WHERE key='version'")
        self.connection.commit()
        self.add(name="old", ciphertext=encrypted("older fixture", version=23))
        self.add(name="empty", ciphertext=b"", value="", expires=0, persistent=0, http_only=0, same_site=-1)
        result = self.read()
        self.assertEqual(result["cookies"][0]["value"], "older fixture")
        empty = result["cookies"][1]
        self.assertEqual(empty["value"], "")
        self.assertTrue(empty["session"])
        self.assertFalse(empty["httpOnly"])
        self.assertNotIn("expires", empty)
        self.assertNotIn("sameSite", empty)

    def test_plaintext_and_cipher_cannot_both_be_present(self):
        self.add(value="ambiguous fixture")
        self.assertEqual(self.read()["skipped"], 1)
        self.assertEqual(self.key_calls, 0)

    def test_cookie_prefix_and_control_char_rules(self):
        self.add(name="__Host-fixture", domain=".youtube.com")
        self.add(name="__Host-fixture", domain="youtube.com", path="/watch")
        self.add(name="__Secure-fixture", secure=0)
        self.add(name="header\r\ninjection")
        self.add(name="value-injection", ciphertext=encrypted("fixture\n"))
        self.assertEqual(self.read()["imported"], 0)

    def test_live_wal_includes_committed_rows_without_checkpoint_or_copy(self):
        self.connection.execute("PRAGMA journal_mode=WAL")
        self.connection.execute("PRAGMA wal_autocheckpoint=0")
        self.add(name="wal-first")
        self.assertTrue(Path(str(self.database) + "-wal").exists())
        self.assertEqual(self.read()["imported"], 1)
        self.add(name="wal-second")
        self.assertEqual(self.read()["imported"], 2)
        self.assertEqual(self.connection.execute("PRAGMA journal_mode").fetchone()[0], "wal")
        self.assertEqual(sorted(path.name for path in self.root.iterdir()), ["Cookies", "Cookies-shm", "Cookies-wal"])

    def test_row_limit_before_decryption(self):
        with patch.object(login, "MAX_ROWS", 1):
            self.add(name="one")
            self.add(name="two")
            with self.assertRaises(login.LoginError):
                self.read()
        self.assertEqual(self.key_calls, 0)

    def test_selected_size_limit_before_decryption(self):
        self.add()
        with patch.object(login, "MAX_MESSAGE_BYTES", 10):
            with self.assertRaises(login.LoginError):
                self.read()
        self.assertEqual(self.key_calls, 0)

    def test_unknown_same_site_is_not_silently_rewritten(self):
        self.add(same_site=9)
        self.assertEqual(self.read()["skipped"], 1)

    def test_keychain_denial_is_fixed_failure_not_partial_import(self):
        self.add()
        def denied():
            raise login.LoginError("未能读取 Chrome 钥匙串。请允许系统提示后重试。")
        with self.assertRaisesRegex(login.LoginError, "未能读取 Chrome 钥匙串"):
            login.read_cookies(self.database, "youtube", denied, now=NOW)

    def test_keychain_uses_fixed_system_command_and_private_pipes(self):
        process = Mock(returncode=0)
        process.communicate.return_value = (b"synthetic-password\n", None)
        with patch.object(login.subprocess, "Popen", return_value=process) as launch:
            with patch.dict(login.os.environ, {"TINGJU_SECRET_KEY": "synthetic-app-secret"}):
                result = login.chrome_key()
        self.assertEqual(result, hashlib.pbkdf2_hmac("sha1", b"synthetic-password", b"saltysalt", 1003, 16))
        args, kwargs = launch.call_args
        self.assertEqual(args[0], ["/usr/bin/security", "find-generic-password", "-w", "-a", "Chrome", "-s", "Chrome Safe Storage"])
        self.assertEqual(kwargs["stdout"], subprocess.PIPE)
        self.assertEqual(kwargs["stderr"], subprocess.DEVNULL)
        self.assertNotIn("TINGJU_SECRET_KEY", kwargs["env"])
        self.assertIsNone(login._keychain_process)

    def test_keychain_timeout_reaps_process_without_raw_errors(self):
        process = Mock()
        process.communicate.side_effect = [subprocess.TimeoutExpired("sensitive-command", 90), (b"", None)]
        with patch.object(login.subprocess, "Popen", return_value=process):
            with self.assertRaisesRegex(login.LoginError, "授权超时") as caught:
                login.chrome_key()
        self.assertNotIn("sensitive-command", str(caught.exception))
        process.kill.assert_called_once()
        self.assertEqual(process.communicate.call_count, 2)
        self.assertIsNone(login._keychain_process)

    def test_cancel_terminates_and_reaps_pending_keychain_child(self):
        process = Mock()
        with patch.object(login, "_keychain_process", process):
            with self.assertRaises(SystemExit):
                login._cancel(None, None)
        process.terminate.assert_called_once()
        process.wait.assert_called_once_with(timeout=1)

    def test_profile_selection_uses_known_directory_and_last_used(self):
        (self.root / "Default").mkdir()
        (self.root / "Profile 2").mkdir()
        (self.root / "unrelated").mkdir()
        (self.root / "Profile 3").symlink_to(self.root.parent)
        (self.root / "Local State").write_text(json.dumps({"profile": {"last_used": "Profile 2", "info_cache": {"Profile 2": {"name": "Fixture profile", "user_name": "must-not-expose@example.invalid"}}}}))
        profiles = login.list_profiles(self.root)
        self.assertEqual(profiles, [{"id": "Profile 2", "name": "Fixture profile", "isDefault": True}, {"id": "Default", "name": "Default", "isDefault": False}])
        with patch.object(login, "chrome_root", lambda: self.root):
            for value in ("../Cookies", "/tmp/Cookies", "Profile 3", "unrelated"):
                with self.assertRaises(login.LoginError):
                    login.handle_request({"method": "import", "provider": "youtube", "profileId": value})

    def test_private_cli_rejects_arbitrary_paths_and_never_emits_traceback(self):
        for request in ({"method": "import", "provider": "youtube", "database": "sensitive-fixture-path"}, {"method": "unknown"}, ["bad"]):
            result = subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(request), text=True, capture_output=True)
            self.assertEqual(result.returncode, 1)
            output = json.loads(result.stdout)
            self.assertEqual(set(output), {"error"})
            self.assertNotIn("sensitive-fixture-path", result.stdout)
            self.assertEqual(result.stderr, "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
