#!/usr/bin/env python3
"""Private native-helper protocol. Never invoke with stdout attached to a log.

Only selected-site rows leave Chrome's read-only database. Cookie values and the
Chrome key stay in this short-lived process or its private pipe to the native app.
The testable functions accept fixture paths/keys; the public stdin protocol does not.
"""

import hashlib
import hmac
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

MAX_ROWS = 2000
MAX_MESSAGE_BYTES = 2 * 1024 * 1024
CHROME_EPOCH_SECONDS = 11644473600
PROVIDERS = {"youtube": "youtube.com", "bilibili": "bilibili.com", "tencent": "qq.com"}
PROFILE_PATTERN = re.compile(r"(?:Default|Profile [0-9]{1,6})\Z")
DOMAIN_PATTERN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}\Z")
COOKIE_NAME_PATTERN = re.compile(r"[^\x00-\x20\x7f()<>@,;:\\\"/\[\]?={}]+\Z")
_keychain_process = None


class LoginError(Exception):
    """Contains only a fixed user-facing error, never an underlying exception."""


def chrome_root():
    return Path.home() / "Library/Application Support/Google/Chrome"


def _safe_profile_path(root, profile_id):
    if not isinstance(profile_id, str) or not PROFILE_PATTERN.fullmatch(profile_id):
        raise LoginError("Chrome 用户资料无效，请重新选择。")
    path = root / profile_id
    # A profile symlink must not turn the fixed interface into arbitrary file access.
    if not path.is_dir() or path.resolve().parent != root.resolve():
        raise LoginError("没有找到所选 Chrome 用户资料。")
    return path


def list_profiles(root):
    if not root.is_dir():
        return []
    state = {}
    try:
        state_path = root / "Local State"
        if state_path.is_file() and state_path.resolve().parent == root.resolve():
            with state_path.open("rb") as file:
                raw = file.read(MAX_MESSAGE_BYTES + 1)
            if len(raw) <= MAX_MESSAGE_BYTES:
                state = json.loads(raw)
    except (OSError, ValueError, TypeError):
        pass
    profile_state = state.get("profile", {}) if isinstance(state, dict) else {}
    if not isinstance(profile_state, dict):
        profile_state = {}
    info = profile_state.get("info_cache", {})
    if not isinstance(info, dict):
        info = {}
    last_used = profile_state.get("last_used")
    profiles = []
    try:
        candidates = list(root.iterdir())[:1000]
    except PermissionError:
        raise LoginError("macOS 未允许读取 Chrome 用户资料。请在系统隐私设置允许后重试。") from None
    except OSError:
        raise LoginError("暂时无法读取 Chrome 用户资料，请稍后重试。") from None
    for path in candidates:
        if not PROFILE_PATTERN.fullmatch(path.name):
            continue
        try:
            _safe_profile_path(root, path.name)
        except LoginError:
            continue
        entry = info.get(path.name, {})
        name = entry.get("name", path.name) if isinstance(entry, dict) else path.name
        if not isinstance(name, str):
            name = path.name
        name = "".join(character for character in name if ord(character) >= 32 and ord(character) != 127)[:80].strip() or path.name
        profiles.append({"id": path.name, "name": name, "isDefault": path.name == last_used})
    profiles.sort(key=lambda item: (not item["isDefault"], item["id"] != "Default", item["id"]))
    if profiles and not any(item["isDefault"] for item in profiles):
        profiles[0]["isDefault"] = True
    return profiles


def _cookie_database(profile):
    for relative in ("Network/Cookies", "Cookies"):
        path = profile / relative
        if path.is_file() and path.resolve().is_relative_to(profile.resolve()):
            return path
    raise LoginError("所选 Chrome 用户资料没有可读取的登录记录。")


def allowed_domain(domain, provider):
    if not isinstance(domain, str) or len(domain) > 254:
        return False
    normalized = domain.lower().removeprefix(".")
    base = PROVIDERS.get(provider)
    return bool(base and DOMAIN_PATTERN.fullmatch(normalized) and ((normalized == "qq.com" or normalized == "v.qq.com" or normalized.endswith(".v.qq.com")) if provider == "tencent" else (normalized == base or normalized.endswith("." + base))))


def chrome_key():
    """Use the normal system Keychain prompt; never change its ACL or stored item."""
    global _keychain_process
    try:
        _keychain_process = subprocess.Popen(
            ["/usr/bin/security", "find-generic-password", "-w", "-a", "Chrome", "-s", "Chrome Safe Storage"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={key: value for key, value in os.environ.items() if key != "TINGJU_SECRET_KEY"},
        )
        password, _ = _keychain_process.communicate(timeout=90)
        if _keychain_process.returncode != 0 or not password or len(password) > 4096:
            raise LoginError("未能读取 Chrome 钥匙串。请允许系统提示后重试。")
        return hashlib.pbkdf2_hmac("sha1", password.rstrip(b"\n"), b"saltysalt", 1003, 16)
    except subprocess.TimeoutExpired:
        _keychain_process.kill()
        _keychain_process.communicate()
        raise LoginError("等待 Chrome 钥匙串授权超时，请重试。") from None
    except OSError:
        raise LoginError("无法启动 Chrome 钥匙串读取，请稍后重试。") from None
    finally:
        _keychain_process = None


def decrypt_cookie(encrypted, host, version, key):
    # yt-dlp's general cookie decoder accepts unknown prefixes as old plaintext
    # and strips v24 hashes without checking them. The private importer is stricter.
    if not isinstance(encrypted, bytes) or not encrypted.startswith(b"v10"):
        raise ValueError("unsupported ciphertext")
    ciphertext = encrypted[3:]
    if not ciphertext or len(ciphertext) % 16 or len(ciphertext) > 32768 or len(key) != 16:
        raise ValueError("invalid ciphertext")
    from yt_dlp.aes import aes_cbc_decrypt_bytes
    padded = aes_cbc_decrypt_bytes(ciphertext, key, b" " * 16)
    padding = padded[-1]
    if not 1 <= padding <= 16 or not hmac.compare_digest(padded[-padding:], bytes([padding]) * padding):
        raise ValueError("invalid padding")
    plaintext = padded[:-padding]
    if version >= 24:
        digest = hashlib.sha256(host.encode("utf-8")).digest()
        if len(plaintext) < 32 or not hmac.compare_digest(plaintext[:32], digest):
            raise ValueError("domain mismatch")
        plaintext = plaintext[32:]
    return plaintext.decode("utf-8", errors="strict")


def _text(value):
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="strict")
    if not isinstance(value, str):
        raise ValueError("invalid text")
    return value


def _clean_text(value, maximum):
    return len(value.encode("utf-8")) <= maximum and not any(ord(character) < 32 or ord(character) == 127 for character in value)


def read_cookies(database, provider, key_provider=chrome_key, now=None):
    if provider not in PROVIDERS:
        raise LoginError("请选择 YouTube、Bilibili 或腾讯视频。")
    current_time = time.time() if now is None else now
    base = PROVIDERS[provider]
    try:
        # Do not set immutable=1: this is a live Chrome database and may have WAL
        # commits. Do not copy it, checkpoint it, or change its journal mode.
        connection = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
        connection.row_factory = sqlite3.Row
        try:
            deadline = time.monotonic() + 3
            connection.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
            connection.execute("PRAGMA query_only=ON")
            connection.execute("PRAGMA temp_store=MEMORY")
            connection.execute("BEGIN")
            version_row = connection.execute("SELECT value FROM meta WHERE key='version'").fetchone()
            version = int(version_row[0]) if version_row else 0
            if not 1 <= version <= 1000:
                raise LoginError("当前 Chrome 登录记录格式暂不支持。")
            columns = {row[1] for row in connection.execute("PRAGMA table_info(cookies)")}
            required = {"host_key", "name", "value", "encrypted_value", "path", "expires_utc", "is_secure", "is_httponly"}
            if not required.issubset(columns):
                raise LoginError("当前 Chrome 登录记录格式暂不支持。")
            selected = sorted(required | ({"samesite", "top_frame_site_key", "has_expires", "is_persistent"} & columns))
            condition = "lower(host_key) IN (?,?) OR lower(host_key) LIKE ?"
            domains = (base, "." + base, "%." + base)
            if provider == "tencent":
                condition = "lower(host_key) IN (?,?,?,?) OR lower(host_key) LIKE ?"
                domains = ("qq.com", ".qq.com", "v.qq.com", ".v.qq.com", "%.v.qq.com")
            # Check total selected bytes before bringing any values into Python.
            # SQLite can compute BLOB length without materialising it in Python.
            size = connection.execute(
                "SELECT coalesce(sum(length(value)+length(encrypted_value)+length(name)+length(host_key)+length(path)),0) FROM cookies WHERE " + condition,
                domains,
            ).fetchone()[0]
            if size > MAX_MESSAGE_BYTES:
                raise LoginError("该站点的 Chrome 登录记录过大，暂时无法导入。")
            # The WHERE clause filters the site before values enter Python or any
            # decryptor; fake suffixes such as youtube.com.example never match.
            rows = connection.execute(
                "SELECT " + ",".join(selected) + " FROM cookies WHERE " + condition + " LIMIT ?",
                (*domains, MAX_ROWS + 1),
            ).fetchall()
            if len(rows) > MAX_ROWS:
                raise LoginError("该站点的 Chrome 登录记录过多，暂时无法导入。")
        finally:
            connection.close()
    except LoginError:
        raise
    except sqlite3.OperationalError:
        raise LoginError("暂时无法读取 Chrome 登录记录，请稍后重试；如仍失败，请退出 Chrome 后再试。") from None
    except (sqlite3.DatabaseError, OSError, ValueError, TypeError):
        raise LoginError("Chrome 登录记录无法读取或格式不受支持。") from None

    cookies = []
    skipped = 0
    key = None
    for row in rows:
        try:
            domain, name, path = (_text(row[field]) for field in ("host_key", "name", "path"))
            if not allowed_domain(domain, provider) or not COOKIE_NAME_PATTERN.fullmatch(name) or not _clean_text(name, 1024):
                raise ValueError("invalid cookie")
            if not path.startswith("/") or not _clean_text(path, 4096):
                raise ValueError("invalid path")
            if "top_frame_site_key" in row.keys() and row["top_frame_site_key"]:
                # WKHTTPCookieStore's import API cannot preserve this partition.
                # Never silently promote a partitioned cookie into a global one.
                raise ValueError("partitioned cookie")
            expiry = int(row["expires_utc"])
            persistent = expiry > 0 and ("has_expires" not in row.keys() or bool(row["has_expires"])) and ("is_persistent" not in row.keys() or bool(row["is_persistent"]))
            expires = expiry / 1_000_000 - CHROME_EPOCH_SECONDS if persistent else None
            if expires is not None and expires <= current_time:
                raise ValueError("expired cookie")
            value = _text(row["value"])
            encrypted = row["encrypted_value"]
            if encrypted:
                if value or not isinstance(encrypted, bytes) or not encrypted.startswith(b"v10"):
                    raise ValueError("unsupported encrypted cookie")
                if key is None:
                    key = key_provider()
                value = decrypt_cookie(encrypted, domain, version, key)
            if not _clean_text(value, 16384):
                raise ValueError("invalid value")
            secure = bool(row["is_secure"])
            # Prefix rules must still hold when reconstructed in another engine.
            if (name.startswith("__Secure-") and not secure) or (name.startswith("__Host-") and (not secure or path != "/" or domain.startswith("."))):
                raise ValueError("invalid prefix")
            cookie = {"domain": domain, "name": name, "value": value, "path": path, "secure": secure, "httpOnly": bool(row["is_httponly"]), "session": not persistent}
            if expires is not None:
                cookie["expires"] = expires
            if "samesite" in row.keys():
                if row["samesite"] not in (-1, 0, 1, 2):
                    raise ValueError("unsupported same site")
                same_site = {-1: None, 0: "none", 1: "lax", 2: "strict"}.get(row["samesite"])
                if same_site:
                    cookie["sameSite"] = same_site
            cookies.append(cookie)
        except (ValueError, TypeError, UnicodeError, OverflowError):
            skipped += 1
    status = "登录记录已导入，请在视频页面确认账号状态。" if cookies else ("找到 Chrome 记录，但已过期、受分区限制或格式不支持，未能导入。" if skipped else "没有找到该站点登录记录，请先在 Chrome 登录。")
    result = {"cookies": cookies, "imported": len(cookies), "skipped": skipped, "status": status}
    if len(json.dumps(result, ensure_ascii=False).encode("utf-8")) > MAX_MESSAGE_BYTES:
        raise LoginError("该站点的 Chrome 登录记录过大，暂时无法导入。")
    return result


def handle_request(request):
    if not isinstance(request, dict) or set(request) - {"method", "provider", "profileId"}:
        raise LoginError("登录请求无效。")
    root = chrome_root()
    if request.get("method") == "list":
        return {"profiles": list_profiles(root)}
    if request.get("method") != "import" or request.get("provider") not in PROVIDERS:
        raise LoginError("请选择 YouTube、Bilibili 或腾讯视频。")
    profiles = list_profiles(root)
    profile_id = request.get("profileId")
    if profile_id is None:
        profile_id = next((profile["id"] for profile in profiles if profile["isDefault"]), None)
    if profile_id not in {profile["id"] for profile in profiles}:
        raise LoginError("没有找到所选 Chrome 用户资料。")
    return read_cookies(_cookie_database(_safe_profile_path(root, profile_id)), request["provider"])


def _cancel(_signum, _frame):
    if _keychain_process is not None:
        try:
            _keychain_process.terminate()
            try:
                _keychain_process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                _keychain_process.kill()
                _keychain_process.wait(timeout=1)
        except (OSError, subprocess.TimeoutExpired):
            pass
    raise SystemExit(1)


def main():
    signal.signal(signal.SIGTERM, _cancel)
    signal.signal(signal.SIGINT, _cancel)
    try:
        request_bytes = sys.stdin.buffer.read(4097)
        if len(request_bytes) > 4096:
            raise LoginError("登录请求无效。")
        result = handle_request(json.loads(request_bytes))
        status = 0
    except LoginError as error:
        result, status = {"error": str(error)}, 1
    except Exception:
        # Never forward sqlite, file, subprocess or decoder exception details.
        result, status = {"error": "登录导入未完成，请重试。"}, 1
    try:
        sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        return 1
    return status


if __name__ == "__main__":
    raise SystemExit(main())
