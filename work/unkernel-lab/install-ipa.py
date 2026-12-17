# SPDX-License-Identifier: AGPL-3.0-only
"""Run inside the disposable ARM64 Linux VM. stdin is a single local IPA."""
import contextlib
import errno
import json
import os
import plistlib
import re
import shutil
import stat
import struct
import sys
import tempfile
import time
import zipfile
import zlib

MIB = 1024 * 1024
MAX_ARCHIVE = 128 * MIB
MAX_PAYLOAD = 384 * MIB
MAX_ENTRIES = 16000
DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW
READ_FILE = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9.-]{0,254}")
STAGES = {"waiting", "checking", "moving", "registering", "restoring", "recovery",
          "installed", "invalid", "failed", "restored"}


class Invalid(Exception):
    pass


def report(state, **data):
    print(json.dumps(dict(state=state, **data)), flush=True)


def plain(text, limit):
    return " ".join("".join(c if c.isprintable() else " " for c in text).split())[:limit]


def directory(parent, name, create=False):
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
    return os.open(name, DIRECTORY, dir_fd=parent)


def regular(parent, name):
    return stat.S_ISREG(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode)


def check_directory(source, size):
    # Bound central directory allocation before ZipFile builds its index.
    source.seek(max(0, size - 65557))
    tail = source.read()
    end = tail.rfind(b"PK\x05\x06")
    if end < 0 or end + 22 > len(tail):
        raise Invalid("This file is not a valid IPA archive.")
    disk, start, here, count, length, offset, comment = struct.unpack_from("<4H2IH", tail, end + 4)
    if (disk or start or count != here or count > MAX_ENTRIES or length > 6 * MIB
            or end + 22 + comment != len(tail) or offset + length + 22 + comment != size
            or (end >= 20 and tail[end-20:end-16] == b"PK\x06\x07")):
        raise Invalid("Use a regular single-volume IPA with at most 16,000 entries.")
    source.seek(offset)
    block = source.read(length)
    pos = 0
    for _ in range(count):
        if pos + 46 > length or block[pos:pos+4] != b"PK\x01\x02":
            raise Invalid("The IPA directory is damaged.")
        pos += 46 + sum(struct.unpack_from("<3H", block, pos + 28))
    if pos != length:
        raise Invalid("The IPA directory size is inconsistent.")


def manifest(archive):
    roots, paths, files = set(), set(), []
    expanded = 0
    for entry in archive.infolist():
        raw = entry.orig_filename
        parts = raw.removesuffix("/").split("/")
        if (raw != entry.filename or "\\" in raw or len(raw.encode()) > 840 or len(parts) > 48
                or any(p in ("", ".", "..") or len(p.encode()) > 255 or
                       not p.isprintable() for p in parts)):
            raise Invalid("Unsafe path in the IPA.")
        if parts[0] != "Payload":
            continue
        if entry.is_dir() and len(parts) == 1:
            continue
        if len(parts) < 2 or not parts[1].endswith(".app") or len(parts[1]) <= 4:
            raise Invalid("Expected one app under Payload/.")
        roots.add(parts[1])
        mode = stat.S_IFMT(entry.external_attr >> 16)
        if mode not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG):
            raise Invalid("This importer does not support links or special files.")
        if entry.flag_bits & 1 or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise Invalid("Use an unencrypted IPA with stored or deflated files.")
        key = "/".join(parts)
        if key in paths:
            raise Invalid("Duplicate path in the IPA.")
        paths.add(key)
        if entry.is_dir():
            continue
        if len(parts) < 3:
            raise Invalid("The .app must be a directory.")
        expanded += entry.file_size
        if expanded > MAX_PAYLOAD:
            raise Invalid("The expanded app exceeds 384 MiB.")
        files.append(entry)
    if len(roots) != 1 or not files:
        raise Invalid("The IPA must contain exactly one Payload/*.app bundle.")
    root = "Payload/" + roots.pop() + "/"
    metadata = root + "Info.plist"
    if metadata not in paths or archive.getinfo(metadata).file_size > 2 * MIB:
        raise Invalid("Missing or oversized Info.plist.")
    try:
        info = plistlib.loads(archive.read(metadata))
        executable = info.get("CFBundleExecutable")
        bundle = info.get("CFBundleIdentifier")
    except Exception as exc:
        raise Invalid("Unable to read the app’s Info.plist.") from exc
    if (not isinstance(bundle, str) or not IDENTIFIER.fullmatch(bundle) or ".." in bundle or
            not isinstance(executable, str) or "/" in executable or root + executable not in paths):
        raise Invalid("Check the bundle identifier and executable in Info.plist.")
    name = info.get("CFBundleDisplayName") or info.get("CFBundleName")
    name = plain(name, 80) if isinstance(name, str) else ""
    return files, expanded, bundle, name or bundle


def extract(archive, files, stage, overrides=None):
    # Never extract archive-supplied permissions, links, owners or timestamps.
    # Pin each parent directory even if another guest process renames it.
    for entry in files:
        parts = entry.filename.split("/")
        parent = os.dup(stage)
        try:
            for part in parts[:-1]:
                child = directory(parent, part, create=True)
                os.close(parent)
                parent = child
            with archive.open(entry) as src:
                fd = os.open(parts[-1], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=parent)
                with os.fdopen(fd, "wb") as target:
                    if overrides and entry.filename in overrides:
                        target.write(overrides[entry.filename])
                        continue
                    shutil.copyfileobj(src, target, 128 * 1024)
                    if target.tell() != entry.file_size:
                        raise Invalid("An app file is incomplete.")
        finally:
            os.close(parent)


def publish(source, size, inbox, jobs, ticket, public_data=False):
    check_directory(source, size)
    with zipfile.ZipFile(source) as archive:
        files, total, bundle, name = manifest(archive)
        disk = os.fstatvfs(inbox)
        if disk.f_bavail * disk.f_frsize < total + 32 * MIB:
            raise Invalid("Not enough free space in the guest data disk.")
        report("extracting", name=name)
        part = ticket + ".part"
        os.mkdir(part, 0o700, dir_fd=inbox)
        marked = False
        try:
            stage = directory(inbox, part)
            try:
                adapter = globals().get("public_data_files") if public_data else None
                if public_data and adapter is None:
                    raise Invalid("The public data adapter is unavailable in this build.")
                overrides = adapter(archive, files, bundle) if adapter else None
                extract(archive, files, stage, overrides)
            finally:
                os.close(stage)
            fd = os.open(ticket, os.O_CREAT | os.O_WRONLY | os.O_EXCL | os.O_NOFOLLOW,
                         0o600, dir_fd=jobs)
            marked = True
            with os.fdopen(fd, "w", encoding="utf-8") as job:
                job.write(f"{name}\n{size}\nwaiting\n")
            os.rename(part, ticket, src_dir_fd=inbox, dst_dir_fd=inbox)
        except BaseException:
            if marked:
                os.unlink(ticket, dir_fd=jobs)
            shutil.rmtree(part, dir_fd=inbox)
            raise
        return bundle, name


def write_fifo(parent, path, data):
    if not stat.S_ISFIFO(os.stat(path, dir_fd=parent, follow_symlinks=False).st_mode):
        raise Invalid("The installer channel is unavailable.")
    fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    try:
        if not stat.S_ISFIFO(os.fstat(fd).st_mode) or os.write(fd, data) != len(data):
            raise Invalid("The installer channel is unavailable.")
    finally:
        os.close(fd)


def receipt(inbox, ticket):
    try:
        results = directory(inbox, ".results")
        try:
            fd = os.open(ticket, READ_FILE, dir_fd=results)
        finally:
            os.close(results)
    except FileNotFoundError:
        return None, ""
    with os.fdopen(fd, "rb") as result:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise Invalid("Invalid installation receipt.")
        state, _, detail = result.read(4096).decode("utf-8", "replace").partition("\n")
        if state not in STAGES:
            raise Invalid("Unrecognized installation receipt.")
        return state, plain(detail, 240)


def wait_for_install(inbox, ticket, bundle, name, seconds=720):
    previous = None
    notified = False
    start = time.monotonic()
    deadline = start + seconds
    while time.monotonic() < deadline:
        state, detail = receipt(inbox, ticket)
        if state in ("installed", "invalid", "failed", "restored"):
            report(state, detail=detail, name=name, bundle=bundle)
            return
        if not notified and not state:
            try:
                write_fifo(inbox, ".wake", b"x")
                notified = True
            except (FileNotFoundError, BrokenPipeError):
                pass
            except OSError as exc:
                if exc.errno != errno.ENXIO:
                    raise
        stage = state or "queued"
        # A full LaunchServices rebuild can take several minutes under WASM.
        elapsed = int(time.monotonic() - start)
        if (stage, elapsed // 15) != previous:
            report(stage, name=name, seconds=elapsed)
            previous = stage, elapsed // 15
        time.sleep(0.75)
    report("unconfirmed", name=name)


def main(action, arg):
    os.umask(0o077)
    with contextlib.ExitStack() as stack:
        def keep(fd):
            stack.callback(os.close, fd)
            return fd
        data = keep(os.open("/data", DIRECTORY))
        if action == "open":
            if not IDENTIFIER.fullmatch(arg) or ".." in arg:
                raise Invalid("Invalid app identifier.")
            write_fifo(data, "open-app.fifo", (arg + "\n").encode("ascii"))
            report("requested")
            return
        size = int(arg)
        if action not in ("install", "install-public") or size < 22 or size > MAX_ARCHIVE:
            raise Invalid("Choose a valid IPA up to 128 MiB.")
        root = keep(directory(data, "root"))
        libexec = keep(directory(keep(directory(root, "usr")), "libexec"))
        if not regular(libexec, "idroid-installd"):
            raise Invalid("This image needs Carryseed’s app installer.")
        var = keep(directory(keep(directory(root, "private")), "var"))
        media = keep(directory(keep(directory(var, "mobile")), "Media"))
        inbox = keep(directory(media, "iDroidInbox", create=True))
        jobs = keep(directory(keep(directory(var, "idroid", create=True)), "install-jobs", create=True))
        ticket = f"{time.time_ns()}-{os.urandom(8).hex()}"
        with tempfile.TemporaryFile(dir="/tmp") as source:
            shutil.copyfileobj(sys.stdin.buffer, source, 128 * 1024)
            if source.tell() != size:
                raise Invalid("The IPA transfer was interrupted.")
            report("validating")
            bundle, name = publish(source, size, inbox, jobs, ticket, action == "install-public")
        wait_for_install(inbox, ticket, bundle, name)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except Invalid as exc:
        report("error", detail=str(exc))
    except (zipfile.BadZipFile, UnicodeError, ValueError, EOFError, zlib.error, NotImplementedError):
        report("error", detail="Invalid, damaged or unsupported IPA archive.")
    except OSError as exc:
        report("error", detail=f"Guest installer unavailable. {exc.strerror or 'Check the prepared images.'}")
