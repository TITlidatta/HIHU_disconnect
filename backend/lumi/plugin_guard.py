"""Runs one plug-in tool in its own process: python -I -S plugin_guard.py <folder> <tool>

The guard is set before any plug-in code runs. Inside it the plug-in can read Python itself and its own folder,
write only in its folder `data`, and has no network, no other programs and no native libraries.
It stops mistakes and simple misuse. It is not a wall against an expert attacker, so only add plug-ins you trust."""

import json
import os
import runpy
import sys

folder, tool = os.path.realpath(sys.argv[1]), sys.argv[2]
data = os.path.join(folder, "data")
python = [os.path.realpath(p) for p in {sys.base_prefix, sys.base_exec_prefix}]
FORBIDDEN = ("socket.", "subprocess.", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.startfile", "os.kill", "os.putenv", "ctypes.", "winreg.", "_winapi.", "msvcrt.",
             "shutil.", "ftplib.", "smtplib.", "imaplib.", "poplib.", "http.", "urllib.", "webbrowser.", "sys.addaudithook", "gc.", "code.", "pty.", "mmap.", "sqlite3.enable_load_extension")  # fmt: skip
CHANGES = (
    "os.remove",
    "os.rename",
    "os.rmdir",
    "os.mkdir",
    "os.truncate",
    "os.chmod",
    "os.chown",
    "os.link",
    "os.symlink",
    "os.utime",
)
LISTS = ("os.listdir", "os.scandir", "os.walk", "glob.glob", "os.chdir")


def make_guard():
    # Everything the guard needs is held here, so a plug-in cannot change it through the module.
    forbidden, changes, lists = FORBIDDEN, CHANGES, LISTS
    own, own_data, py = folder, data, tuple(python)
    real, norm, sep, fsdecode = os.path.realpath, os.path.normcase, os.sep, os.fsdecode
    writing = os.O_WRONLY | os.O_RDWR | os.O_CREAT
    natives = ("_ctypes", "_socket", "_overlapped", "_multiprocessing", "_posixsubprocess")

    def inside(path, where):
        path, where = norm(real(path)), norm(where)
        return path == where or path.startswith(where + sep)

    def guard(event, args):
        if event == "import" and args[0] in natives:
            raise PermissionError(f"This plug-in may not use {args[0].strip('_')}")
        if event.startswith(forbidden):
            raise PermissionError(f"This plug-in may not use {event}")
        if event == "open" or event in changes or event in lists or event == "sqlite3.connect":
            path = args[0] if args else None
            if path is None or isinstance(path, int):
                if event == "open":
                    return
                path = "."
            path = fsdecode(path)
            writes = event in changes or event == "sqlite3.connect"
            if event == "open":
                writes = any(c in (args[1] or "") for c in "wax+") or bool((args[2] or 0) & writing)
            ok = inside(path, own_data) if writes else inside(path, own) or any(inside(path, p) for p in py)
            if ok and event in ("os.rename", "os.link", "os.symlink"):
                ok = inside(fsdecode(args[1]), own_data)
            if not ok:
                raise PermissionError(f"This plug-in may not {'write' if writes else 'read'} {path}")

    return guard, inside


def main():
    guard, inside = make_guard()
    args = json.loads(sys.stdin.buffer.read())
    out, sys.stdout = sys.stdout, sys.stderr  # what the plug-in prints is not its answer
    os.makedirs(data, exist_ok=True)
    os.chdir(folder)
    sys.dont_write_bytecode = True
    sys.path[:] = [p for p in sys.path if any(inside(p, x) for x in python)] + [folder]
    main_file = os.path.join(folder, "main.py")
    sys.addaudithook(guard)
    try:
        answer = {"ok": True, "text": str(runpy.run_path(main_file)[tool](**args))[:100_000]}
    except BaseException as e:  # noqa: BLE001 - also SystemExit from the plug-in
        answer = {"ok": False, "text": f"{type(e).__name__}: {e}"[:1000]}
    out.reconfigure(encoding="utf-8")
    out.write("\n" + json.dumps(answer))
    out.flush()


main()
