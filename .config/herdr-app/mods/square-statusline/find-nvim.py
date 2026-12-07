import json
import os
import re
import stat
import sys
from pathlib import Path


def editor_stat(process, terminal):
    if process.stat().st_uid != os.getuid() or (process / "comm").read_text().strip() != "nvim":
        return None
    fields = (process / "stat").read_text().rsplit(")", 1)[1].split()
    if fields[0] in {"T", "t", "Z"}:
        return None
    environment = (process / "environ").read_bytes().split(b"\0")
    if f"HC_TERMINAL_ID={terminal}".encode() not in environment or any(
        value.startswith(b"TMUX=") and value != b"TMUX=" for value in environment
    ):
        return None
    return fields


def is_foreground(fields):
    # Compare the process group with the foreground group on its controlling tty.
    return fields is not None and fields[4] != "0" and fields[2] == fields[5]


def owns_terminal(process, terminal):
    fields = editor_stat(process, terminal)
    if fields is None:
        return False
    if is_foreground(fields):
        return True
    # The terminal UI's detached --embed child owns Neovim's RPC socket.
    if fields[4] != "0" or (process / "cmdline").read_bytes().split(b"\0")[1:2] != [b"--embed"]:
        return False
    return is_foreground(editor_stat(process.parent / fields[1], terminal))


def find_editor(terminal):
    with Path("/proc/net/unix").open(errors="replace") as sockets:
        next(sockets)
        for entry in sockets:
            fields = entry.removesuffix("\n").split(maxsplit=7)
            if len(fields) != 8 or fields[3] != "00010000" or fields[4] != "0001":
                continue
            endpoint = Path(fields[7])
            match = re.fullmatch(r"nvim\.([0-9]+)\.[0-9]+", endpoint.name)
            if not endpoint.is_absolute() or not match:
                continue
            pid = match[1]
            try:
                info = endpoint.lstat()
                if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
                    continue
                if owns_terminal(Path("/proc") / pid, terminal):
                    return {"pid": int(pid), "socket": str(endpoint)}
            except OSError:
                continue
    return None


if __name__ == "__main__":
    print(json.dumps(find_editor(sys.argv[1])))
