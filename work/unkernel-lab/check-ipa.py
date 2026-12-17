# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the same helper that is embedded in the browser's worker."""
import importlib.util
import hashlib
import io
import os
from pathlib import Path
import plistlib
import stat
import struct
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('install', Path(__file__).with_name('install-ipa.py'))
ipa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ipa)
public_adapter = Path(__file__).with_name("ipa-public.py").read_text()
BID = "dev.tabphone.hello"
APP = "Payload/Hello.app/"


def archive(extra=(), identifier=BID, fmt=plistlib.FMT_BINARY, compression=zipfile.ZIP_DEFLATED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=compression) as z:
        z.writestr("Payload/", b"")
        z.writestr(APP, b"")
        z.writestr(APP + "Info.plist", plistlib.dumps({
            "CFBundleIdentifier": identifier, "CFBundleExecutable": "Hello",
            "CFBundleDisplayName": "Hello"}, fmt=fmt))
        z.writestr(APP + "Hello", b"fixture data")
        for path, data in extra:
            z.writestr(path, data)
    return buf.getvalue()


class Tests(unittest.TestCase):
    def setUp(self):
        exec(public_adapter, vars(ipa))
        self.addCleanup(vars(ipa).pop, "public_data_files", None)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.inbox = self.root / "inbox"
        self.jobs = self.root / "jobs"
        self.inbox.mkdir()
        self.jobs.mkdir()
        self.i = os.open(self.inbox, ipa.DIRECTORY)
        self.j = os.open(self.jobs, ipa.DIRECTORY)
        self.addCleanup(os.close, self.i)
        self.addCleanup(os.close, self.j)

    def publish(self, buf, ticket="001", public_data=False):
        with patch.object(ipa, "report"):
            return ipa.publish(io.BytesIO(buf), len(buf), self.i, self.j, ticket, public_data)

    @staticmethod
    def bundle(url=b"https://app.moschee-stage.de/api", version=99):
        body = bytearray(128) + url + b"\x00metadata"
        struct.pack_into("<8sI", body, 0, bytes.fromhex("c61fbc03c103191f"), version)
        struct.pack_into("<I", body, 32, len(body) + 20)
        return bytes(body) + hashlib.sha1(body, usedforsecurity=False).digest()

    def test_api_change_only_on_opt_in_for_target_bundle(self):
        code = self.bundle()
        for ticket, identifier, online in [("other", BID, True), ("off", "com.youcci.moschee.io", False)]:
            data = archive([(APP + "main.jsbundle", code)], identifier)
            self.publish(data, ticket, online)
            app = self.inbox / ticket / APP
            self.assertEqual((app / "main.jsbundle").read_bytes(), code)
            self.assertNotIn("NSAppTransportSecurity", plistlib.loads((app / "Info.plist").read_bytes()))

    def test_isolated_app_installer_only_copies_files(self):
        del ipa.public_data_files
        data = archive([(APP + "main.jsbundle", self.bundle())], "com.youcci.moschee.io")
        self.publish(data, "plain")
        with zipfile.ZipFile(io.BytesIO(data)) as original:
            for entry in original.infolist():
                if not entry.is_dir():
                    self.assertEqual((self.inbox / "plain" / entry.filename).read_bytes(), original.read(entry))
        with self.assertRaises(ipa.Invalid):
            self.publish(data, "adapted", True)

    def test_guest_install_command_including_public_data(self):
        root = self.root / "root"
        (root / "usr/libexec").mkdir(parents=True)
        (root / "usr/libexec/idroid-installd").touch()
        media = root / "private/var/mobile/Media"
        media.mkdir(parents=True)
        code = self.bundle()
        data = archive([(APP + "main.jsbundle", code)], "com.youcci.moschee.io")
        real_open = os.open

        def guest_open(path, *args, **kwargs):
            return real_open(self.root if path == "/data" else path, *args, **kwargs)

        for action in ("install", "install-public"):
            with patch.object(os, "open", guest_open), patch.object(os, "umask"), \
                    patch.object(ipa.sys, "stdin", buffer=io.BytesIO(data)), \
                    patch.object(ipa, "report"), patch.object(ipa, "wait_for_install") as wait:
                ipa.main(action, str(len(data)))
                wait.assert_called_once()
                ticket = wait.call_args.args[1]
                guest = media / "iDroidInbox" / ticket / APP / "main.jsbundle"
                expected = code if action == "install" else self.bundle(b"http://moschee-stage-v1.test/api")
                self.assertEqual(guest.read_bytes(), expected)

    def test_preserve_size_and_environment_in_guest_only(self):
        for label, origin, local in [("stage", "app.moschee-stage.de", "moschee-stage-v1.test"),
                                      ("live", "app.moschee.io", "moschee-v1.test")]:
            before = self.bundle(f"https://{origin}/api".encode())
            data = archive([(APP + "main.jsbundle", before)], "com.youcci.moschee.io")
            self.publish(data, label, True)
            app = self.inbox / label / APP
            after = (app / "main.jsbundle").read_bytes()
            self.assertEqual(len(after), len(before))
            self.assertEqual(after, self.bundle(f"http://{local}/api".encode()))
            self.assertEqual((app / "Hello").read_bytes(), b"fixture data")
            ats = plistlib.loads((app / "Info.plist").read_bytes())["NSAppTransportSecurity"]
            self.assertEqual(ats, {"NSExceptionDomains": {local: {"NSExceptionAllowsInsecureHTTPLoads": True}}})
            with zipfile.ZipFile(io.BytesIO(data)) as original:
                self.assertEqual(original.read(APP + "main.jsbundle"), before)

    def test_reject_unrecognized_api_layout_without_publishing(self):
        for code in (b"bad", self.bundle(version=12), self.bundle(b"https://example.org/api"),
                     self.bundle()[:-1]+b"!", self.bundle(b"https://app.moschee.io/api"*2)):
            data = archive([(APP + "main.jsbundle", code)], "com.youcci.moschee.io")
            with self.assertRaises(ipa.Invalid):
                self.publish(data, public_data=True)
            self.assertEqual(list(self.inbox.iterdir()), [])
            self.assertEqual(list(self.jobs.iterdir()), [])

    def test_binary_xml_and_no_unrelated_files(self):
        for ticket, fmt, typ in [("001", plistlib.FMT_BINARY, zipfile.ZIP_DEFLATED),
                                  ("002", plistlib.FMT_XML, zipfile.ZIP_STORED)]:
            data = archive([("other.txt", b"ignore"), (APP + "Data/item", b"test")], fmt=fmt, compression=typ)
            self.assertEqual(self.publish(data, ticket), (BID, "Hello"))
            self.assertEqual((self.inbox / ticket / APP / "Data/item").read_bytes(), b"test")
            self.assertFalse((self.inbox / ticket / "other.txt").exists())
            self.assertFalse((self.inbox / (ticket + ".part")).exists())
            self.assertEqual((self.jobs / ticket).read_text(), f"Hello\n{len(data)}\nwaiting\n")

    def test_unsafe_and_ambiguous(self):
        link = zipfile.ZipInfo(APP + "link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for path in [link, "../escape", APP + "../../escape", "Payload/Two.app/item",
                     "/tmp/file", APP + r"bad\path", APP + ".//nested", APP + "a\nb"]:
            with self.subTest(path=path), self.assertRaises(ipa.Invalid):
                self.publish(archive([(path, b"x")]))
        self.assertEqual(list(self.inbox.iterdir()), [])
        self.assertEqual(list(self.jobs.iterdir()), [])

    def test_no_commands_as_identifiers(self):
        for bid in ("-shutdown", "-uninstall test", "normal\n-shutdown", "bad/id", "a..b"):
            with self.subTest(bid=bid), self.assertRaises(ipa.Invalid):
                self.publish(archive(identifier=bid))

    def test_bad_archive_and_storage_limits(self):
        with self.assertRaises(ipa.Invalid):
            self.publish(archive()[:-7])
        with patch.object(ipa, "MAX_PAYLOAD", 128), self.assertRaises(ipa.Invalid):
            self.publish(archive())
        with patch.object(ipa, "MAX_ENTRIES", 3), self.assertRaises(ipa.Invalid):
            self.publish(archive())

    def test_corruption_and_cancelled_publish_remove_staging(self):
        data = archive(compression=zipfile.ZIP_STORED)
        with self.assertRaises(zipfile.BadZipFile):
            self.publish(data.replace(b"fixture data", b"changed data"))
        with patch("os.rename", side_effect=OSError()), self.assertRaises(OSError):
            self.publish(archive())
        self.assertEqual(list(self.jobs.iterdir()), [])
        self.assertEqual(list(self.inbox.iterdir()), [])

    def test_only_terminal_receipt_counts(self):
        self.assertEqual(ipa.receipt(self.i, "001"), (None, ""))
        path = self.inbox / ".results"
        path.mkdir()
        receipt = path / "001"
        for state in ipa.STAGES:
            receipt.write_text(state + "\nmessage\nnext")
            self.assertEqual(ipa.receipt(self.i, "001"), (state, "message next"))
        receipt.unlink()
        receipt.symlink_to(self.root / "secret")
        with self.assertRaises(OSError):
            ipa.receipt(self.i, "001")

    def test_wake_requires_a_fifo_with_a_reader(self):
        fifo = self.inbox / ".wake"
        fifo.write_bytes(b"untouched")
        with self.assertRaises(ipa.Invalid):
            ipa.write_fifo(self.i, ".wake", b"x")
        self.assertEqual(fifo.read_bytes(), b"untouched")
        fifo.unlink()
        os.mkfifo(fifo)
        with self.assertRaises(OSError):
            ipa.write_fifo(self.i, ".wake", b"x")
        fd = os.open(fifo, ipa.READ_FILE)
        self.addCleanup(os.close, fd)
        ipa.write_fifo(self.i, ".wake", b"x")
        self.assertEqual(os.read(fd, 1), b"x")


if __name__ == "__main__":
    unittest.main()
