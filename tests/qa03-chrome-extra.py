"""Independent SQLite failure/isolation tests; all data and keys are synthetic."""
import importlib.util
import sqlite3
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("qa03_fixture", ROOT / "tests/chrome_login_test.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

class ChromeFailureIsolation(unittest.TestCase):
    def setUp(self):
        self.case = fixture.ChromeLoginTests()
        self.case.setUp()
    def tearDown(self):
        self.case.tearDown()
    def test_exclusive_database_lock_fails_bounded_without_decryption_or_raw_path(self):
        self.case.add(name="committed-fixture")
        self.case.connection.execute("BEGIN EXCLUSIVE")
        began = time.monotonic()
        with self.assertRaises(fixture.login.LoginError) as caught:
            self.case.read()
        self.assertLess(time.monotonic() - began, 4.0)
        self.assertEqual(self.case.key_calls, 0)
        self.assertNotIn(str(self.case.database), str(caught.exception))
        self.case.connection.rollback()
        self.assertEqual(self.case.read()["imported"], 1)
    def test_wal_reader_does_not_see_uncommitted_cookie_or_mutate_writer(self):
        self.case.connection.execute("PRAGMA journal_mode=WAL")
        self.case.add(name="committed")
        self.case.connection.execute("BEGIN IMMEDIATE")
        self.case.connection.execute("UPDATE cookies SET name='uncommitted'")
        result = self.case.read()
        self.assertEqual([x["name"] for x in result["cookies"]], ["committed"])
        self.assertTrue(self.case.connection.in_transaction)
        self.case.connection.rollback()
        self.assertEqual([x["name"] for x in self.case.read()["cookies"]], ["committed"])
    def test_target_suffix_only_query_does_not_decrypt_other_google_or_platform_rows(self):
        for domain in (".google.com", "accounts.google.com", ".bilibili.com", "youtube.com.attacker.invalid", "youtube.com."):
            self.case.add(domain=domain, name="unrelated", ciphertext=b"v10" + bytes(16))
        result = self.case.read()
        self.assertEqual(result["cookies"], [])
        self.assertEqual(self.case.key_calls, 0)

if __name__ == "__main__":
    unittest.main(verbosity=2)
