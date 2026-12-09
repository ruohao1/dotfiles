import runpy
from pathlib import Path
from tempfile import TemporaryDirectory


owns_terminal = runpy.run_path(Path(__file__).with_name("find-nvim.py"))["owns_terminal"]


def write_process(root, pid, *, parent, tty, foreground, args, terminal="t42"):
    process = root / str(pid)
    process.mkdir(exist_ok=True)
    (process / "comm").write_text("nvim\n")
    (process / "stat").write_text(f"{pid} (nvim) S {parent} {pid} {pid} {tty} {foreground}")
    (process / "cmdline").write_bytes(b"\0".join(args) + b"\0")
    (process / "environ").write_bytes(f"HC_TERMINAL_ID={terminal}\0".encode())
    return process


with TemporaryDirectory() as folder:
    root = Path(folder)
    tui = write_process(root, 100, parent=1, tty=1, foreground=100, args=[b"nvim"])
    server = write_process(root, 101, parent=100, tty=0, foreground=-1, args=[b"nvim", b"--embed"])
    assert owns_terminal(tui, "t42")
    assert owns_terminal(server, "t42"), "Neovim's detached server belongs to its foreground TUI"
    assert not owns_terminal(server, "t43")

    other = write_process(root, 102, parent=100, tty=0, foreground=-1, args=[b"nvim", b"--headless"])
    assert not owns_terminal(other, "t42"), "An unrelated child does not own the pane"
    write_process(root, 100, parent=1, tty=1, foreground=200, args=[b"nvim"])
    assert not owns_terminal(server, "t42"), "A server whose TUI is in the background does not own the pane"

print("Neovim discovery recognizes the foreground TUI and its detached server")
