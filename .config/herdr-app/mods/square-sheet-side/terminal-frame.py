"""Copy a Core terminal's painted screen without taking input or size ownership."""

import json
import os
import select
import struct
import subprocess
import sys
from itertools import groupby
from time import monotonic

HEADER = struct.Struct("<IBI")
INITIAL_CREDIT = 256 * 1024


def read_chunk(process, deadline):
    if not select.select([process.stdout], [], [], max(0, deadline - monotonic()))[0]:
        raise TimeoutError
    data = os.read(process.stdout.fileno(), 65536)
    if not data:
        raise EOFError
    return data


def capture(address, history):
    with subprocess.Popen(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as core:
        pending = bytearray()
        deadline = monotonic() + 1.4

        def take(size):
            while len(pending) < size:
                pending.extend(read_chunk(core, deadline))
            data = bytes(pending[:size])
            del pending[:size]
            return data

        def request(id, method, params):
            return json.dumps({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).encode()

        def frame():
            channel, kind, length = HEADER.unpack(take(HEADER.size))
            if length > INITIAL_CREDIT:
                raise ValueError("Oversized observer frame")
            return channel, kind, take(length)

        try:
            core.stdin.write(request(1, "hello", {"framed": True, "features": ["resize_notifications"]}) + b"\n")
            core.stdin.flush()
            while b"\n" not in pending:
                pending.extend(read_chunk(core, deadline))
                if len(pending) > INITIAL_CREDIT:
                    raise ValueError("Oversized hello reply")
            hello = json.loads(take(pending.index(b"\n") + 1))["result"]
            if not hello.get("framed"):
                raise ValueError("Framed connection unavailable")

            attach = request(2, "terminal.attach", {"terminal": address, "observe": True,
                             "resize_notifications": True, "cols": 80, "rows": 24, "history": history})
            core.stdin.write(HEADER.pack(0, 0, len(attach)) + attach)
            core.stdin.flush()
            channel, kind, payload = frame()
            if (channel, kind) != (0, 0):
                raise ValueError("Missing attach reply")
            observer = json.loads(payload)["result"]
            terminal = observer.get("terminal") or {}
            cols, rows = terminal.get("cols", 0), terminal.get("rows", 0)
            paint = bytearray()
            while monotonic() < deadline:
                try:
                    channel, kind, payload = frame()
                except (TimeoutError, EOFError):
                    break
                if channel != observer["channel"]:
                    continue
                if kind == 3:
                    cols, rows = struct.unpack("<HH", payload)
                    paint.clear()
                elif kind == 0:
                    if not paint:
                        # shortcut: sample the first burst, use a streaming observer for continuous animation.
                        deadline = min(deadline, monotonic() + 0.035)
                    paint.extend(payload)
                    if len(paint) >= INITIAL_CREDIT:
                        raise ValueError("Observer paint exceeded its credit")
                elif kind == 2:
                    break
            if not paint or not all(isinstance(size, int) and size > 0 for size in (cols, rows)) or cols * rows > 80_000:
                raise ValueError("No usable terminal paint")
            return cols, rows, bytes(paint)
        finally:
            core.kill()


def decode(cols, rows, paint, palette, viewport):
    import msgpack

    # Neovim's terminal emulator applies cursor movement, modes and styles for the copied screen.
    view_cols, view_rows = viewport
    with subprocess.Popen(["nvim", "--headless", "--embed", "-u", "NONE", "-i", "NONE", "-n"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          env={**os.environ, "NVIM_LOG_FILE": os.devnull}) as nvim:
        unpack = msgpack.Unpacker(raw=False, unicode_errors="replace")
        grid = [[(" ", 0)] * view_cols for _ in range(view_rows)]
        collect_grid = (cols, rows) == viewport
        styles = {}
        deadline = monotonic() + 1

        def request(id, method, *args):
            nvim.stdin.write(msgpack.packb([0, id, method, args], use_bin_type=True))
            nvim.stdin.flush()
            while True:
                unpack.feed(read_chunk(nvim, deadline))
                for message in unpack:
                    if message[:2] == [1, id]:
                        if message[2] is not None:
                            raise ValueError("Neovim failed to draw a terminal frame")
                        return
                    if message[:2] != [2, "redraw"]:
                        continue
                    for event, *updates in message[2]:
                        if event == "hl_attr_define":
                            styles.update((attr, rgb) for attr, rgb, *_ in updates)
                        elif event == "grid_line" and collect_grid:
                            for grid_id, row, col, cells, *_ in updates:
                                if grid_id != 1 or row >= view_rows:
                                    continue
                                attr = 0
                                for text, *info in cells:
                                    if info:
                                        attr = info[0]
                                    count = min(info[1] if len(info) > 1 else 1, view_cols - col)
                                    grid[row][col:col + count] = [(text, attr)] * count
                                    col += count

        try:
            request(1, "nvim_ui_attach", cols, rows, {"ext_linegrid": True, "rgb": True})
            request(2, "nvim_exec_lua", """
                local paint, palette = ...
                vim.o.laststatus = 0
                vim.o.showtabline = 0
                vim.o.cmdheight = 0
                vim.o.showmode = false
                vim.o.ruler = false
                vim.o.termguicolors = true
                vim.g.loaded_clipboard_provider = 0
                for i, color in ipairs(palette) do
                  vim.g['terminal_color_' .. (i - 1)] = color
                end
                local channel = vim.api.nvim_open_term(0, {})
                vim.api.nvim_chan_send(channel, paint)
                vim.wait(30)
            """, [paint, palette])
            if not collect_grid:
                # Replay at the source grid before resizing the local copy. Paint uses absolute cell positions.
                collect_grid = True
                request(3, "nvim_ui_try_resize", *viewport)
            request(4, "nvim_exec_lua", "vim.wait(30); vim.cmd('normal! G'); vim.cmd('redraw!')", [])
        finally:
            nvim.kill()

    screen = []
    for row in grid:
        line = []
        for attr, cells in groupby(row, key=lambda cell: cell[1]):
            text = [cell[0] for cell in cells]
            line.append(["".join(text), len(text), attr])
        screen.append(line)
    used = {attr for line in screen for _, _, attr in line}
    return {"cols": view_cols, "rows": screen, "styles": {attr: styles.get(attr, {}) for attr in used}}


if __name__ == "__main__":
    stage = "viewport"
    try:
        palette = json.loads(sys.argv[2])
        cols, rows = map(int, sys.argv[3:5])
        if cols < 12 or rows < 2 or cols * rows > 80_000:
            raise ValueError("Invalid preview grid")
        stage = "capture"
        paint = capture(sys.argv[1], min(rows, 64))
        stage = "render"
        print(json.dumps(decode(*paint, palette, (cols, rows)), separators=(",", ":")))
    except (ImportError, OSError, EOFError, KeyError, ValueError, struct.error) as error:
        print(f"{stage}: {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
