"""Run a verified pair of pure-Python wheels without unpacking or invoking pip."""

import hashlib
import importlib.metadata
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import zipfile
from email.parser import BytesParser


def require(condition):
    if not condition:
        raise ValueError("invalid media package")


def wheel(root, package, version, digest, check_contents):
    # A release contains two immutable archives. Never add the writable
    # release directory itself to sys.path or follow a replaced wheel link.
    archive = root / (package + ".whl")
    with os.fdopen(os.open(archive, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        attrs = os.fstat(stream.fileno())
        require(stat.S_ISREG(attrs.st_mode) and 0 < attrs.st_size <= 16 * 1024 * 1024)
        require(hashlib.sha256(stream.read()).hexdigest() == digest)
        if check_contents:
            dist = package + "-" + version
            with zipfile.ZipFile(stream) as z:
                require(0 < len(z.filelist) <= 4096)
                seen = set()
                total = 0
                for info in z.infolist():
                    name = info.orig_filename
                    parts = name.split("/")
                    require(name == info.filename and len(name) < 512 and name.casefold() not in seen)
                    seen.add(name.casefold())
                    require(len(parts) >= 2 and parts[0] in (package, dist + ".dist-info", dist + ".data"))
                    require(all(re.fullmatch(r"[A-Za-z0-9_.+-]+", part) and part not in (".", "..") for part in parts))
                    require(stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG))
                    require(not info.flag_bits & 1 and info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))
                    require(not name.lower().endswith((".pyc", ".pyo", ".pth", ".dylib", ".so", ".pyd")))
                    total += info.file_size
                    require(info.file_size <= 4 * 1024 * 1024 and total <= 48 * 1024 * 1024)
                require(z.testzip() is None)
                metadata = BytesParser().parsebytes(z.read(dist + ".dist-info/METADATA"))
                require(metadata["Name"].lower().replace("-", "_") == package and metadata["Version"] == version)
                tags = BytesParser().parsebytes(z.read(dist + ".dist-info/WHEEL"))
                require("py3-none-any" in tags.get_all("Tag", []))
                if package == "yt_dlp":
                    pins = {r.split(";")[0].strip().lower().replace("_", "-").replace(" ", "")
                            for r in metadata.get_all("Requires-Dist", [])}
                    require("yt-dlp-ejs==" + ejs_version in pins)
    return str(archive)


def launch():
    require(not root.is_symlink() and not root.parent.is_symlink())
    require(re.fullmatch(r"\d{4}\.\d{1,2}\.\d{1,2}", version) and re.fullmatch(r"\d+\.\d+\.\d+", ejs_version))
    core = wheel(root, "yt_dlp", version, core_digest, mode == "check")
    ejs = wheel(root, "yt_dlp_ejs", ejs_version, ejs_digest, mode == "check")
    sys.path[0:0] = [core, ejs]
    import yt_dlp.version
    import yt_dlp_ejs.yt.solver
    require(yt_dlp.version.__file__.startswith(core + "/") and yt_dlp_ejs.yt.solver.__file__.startswith(ejs + "/"))
    require(tuple(map(int, yt_dlp.version.__version__.split("."))) == tuple(map(int, version.split("."))))
    require(yt_dlp_ejs.version == ejs_version)
    if mode == "check":
        require(yt_dlp_ejs.yt.solver.core() and yt_dlp_ejs.yt.solver.lib())
        arguments[:] = ["--version"]
    sys.argv = ["yt-dlp", "--ignore-config", "--no-plugin-dirs", *arguments]
    runpy.run_module("yt_dlp", run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["bundled"]:
            print(importlib.metadata.version("yt-dlp"))
        else:
            _, mode, directory, version, ejs_version, core_digest, ejs_digest, *arguments = sys.argv
            require(mode in ("check", "run"))
            root = Path(directory)
            launch()
    except Exception:
        sys.exit("Media component validation failed.")
