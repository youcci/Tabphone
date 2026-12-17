# SPDX-License-Identifier: AGPL-3.0-only
# Optional legacy website adapter. Executed together with install-ipa.py.
def public_data_files(archive, files, bundle):
    """Adapt only the disposable moschee.io test build, before guest installation."""
    if bundle != "com.youcci.moschee.io":
        return {}
    import hashlib
    root = "/".join(files[0].filename.split("/")[:2]) + "/"
    code = root + "main.jsbundle"
    plist = root + "Info.plist"
    if code not in archive.namelist() or archive.getinfo(code).file_size > 32 * MIB:
        raise Invalid("This moschee.io build has no supported JavaScript bundle.")
    data = archive.read(code)
    # Hermes 98/99 bytecode has a fixed-size string table and a SHA-1
    # file footer. Change one API base without shifting bytecode offsets.
    digest = lambda b: hashlib.sha1(b, usedforsecurity=False).digest()
    if (len(data) < 148 or data[:8] != bytes.fromhex("c61fbc03c103191f")
            or struct.unpack_from("<I", data, 8)[0] not in (98, 99)
            or struct.unpack_from("<I", data, 32)[0] != len(data)
            or digest(data[:-20]) != data[-20:]):
        raise Invalid("Unsupported moschee.io bundle. Turn off public data to install it unchanged.")
    routes = {"app.moschee-stage.de": "moschee-stage-v1.test", "app.moschee.io": "moschee-v1.test"}
    matches = [(f"https://{host}/api".encode(), local) for host, local in routes.items()
               if f"https://{host}/api".encode() in data]
    if len(matches) != 1 or data.count(matches[0][0]) != 1:
        raise Invalid("Unrecognized moschee.io API configuration. Turn off public data and retry.")
    original, local = matches[0]
    replacement = f"http://{local}/api".encode()
    if len(original) != len(replacement):
        raise Invalid("Incompatible API address.")
    body = data[:-20].replace(original, replacement, 1)
    info = plistlib.loads(archive.read(plist))
    ats = info.setdefault("NSAppTransportSecurity", {})
    if not isinstance(ats, dict) or not isinstance(ats.setdefault("NSExceptionDomains", {}), dict):
        raise Invalid("Unexpected network configuration.")
    # The HTTP hop to this reserved .test name stays within the worker.
    ats["NSExceptionDomains"][local] = {"NSExceptionAllowsInsecureHTTPLoads": True}
    return {code: body + digest(body), plist: plistlib.dumps(info, fmt=plistlib.FMT_BINARY)}
