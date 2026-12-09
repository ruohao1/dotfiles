import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { appHome, checking, exec, focused, home, nextCommand, panes, readTextFile, settings, theme, window } from "herdr";

const modeColors = {
  NORMAL: "ansi4", INSERT: "ansi2", VISUAL: "ansi5", SELECT: "ansi5", REPLACE: "ansi1",
  COMMAND: "ansi3", PROMPT: "ansi3", TERMINAL: "ansi6", PREFIX: "ansi3", COPY: "ansi5",
};

const NVIM_STATUS_LEASE_MS = 1600; // The native row's restore delay in nvim.lua.
const NVIM_PROMPT_REFRESH_MS = 25; // Herdr's folder watcher batches changes every 150 ms.

const readEditor = `(function(a)
  if vim.fn.getpid() ~= a[2] or vim.env.HC_TERMINAL_ID ~= a[1] then return "" end
  --[[ Herdr ignores OSC 52 clipboard reads. ]]
  if vim.g.clipboard == "osc52" and (vim.env.DISPLAY or "") ~= "" and vim.fn.executable("xclip") == 1 then
    vim.g.clipboard = "xclip"
    vim.g.loaded_clipboard_provider = nil
    vim.cmd.runtime("autoload/provider/clipboard.vim")
    if vim.g.dotfiles_clipboard_provider == "osc52" then vim.g.dotfiles_clipboard_provider = "xclip" end
  end
  if not _G.herdr_square_editor then _G.herdr_square_editor = dofile(a[3]) end
  return _G.herdr_square_editor(a[4] == 1, a[5] == 1)
end)(_A)`.replace(/\s+/g, " ");

function quote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function focusedPane() {
  const focus = focused();
  return focus?.terminal && panes().find(p => p.pane === focus.pane && p.terminal === focus.terminal);
}

function editorTerminal() {
  const view = window();
  if (view?.platform !== "linux" || !view.visible) return null;
  const pane = focusedPane();
  return pane?.program?.key === "nvim" && /^t[0-9a-z]+$/.test(pane.terminal) ? pane.terminal : null;
}

function shortFolder(path) {
  const base = home();
  if (path === base) return "~";
  return path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path;
}

function localTime() {
  const now = new Date();
  return [now.getHours(), now.getMinutes()].map(part => String(part).padStart(2, "0")).join(":");
}

export default class SquareStatusline extends View {
  init(_props, cx) {
    this.modPath = `${appHome()}/mods/square-statusline`;
    this.time = localTime();
    if (checking()) return;
    cx.timer.every(350, cx => this.refresh(cx));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "normal" || command === "prefix" || command === "copy") {
          this.herdrMode = command === "normal" ? null : command.toUpperCase();
          cx.notify();
        }
      }
    });
  }

  refresh(cx) {
    const time = localTime();
    if (time !== this.time) {
      this.time = time;
      cx.notify();
    }
    if (this.busy || !window()?.visible) return;
    const terminal = editorTerminal();
    if (this.connection?.terminal !== terminal) this.stopWatching(cx);
    if (!terminal) {
      this.connection = null;
      this.show(cx, null);
      return;
    }
    if (this.retry?.terminal === terminal && Date.now() < this.retry.at) return;

    this.busy = true;
    cx.spawn(async cx => {
      try {
        await this.poll(cx, terminal);
      } catch {
        const status = this.status;
        if (status?.terminal === terminal && status.pid === this.connection?.pid
          && Date.now() - status.receivedAt < NVIM_STATUS_LEASE_MS) return;
        this.connection = null;
        this.retry = { terminal, at: Date.now() + 1500 };
        this.stopWatching(cx);
        this.show(cx, null);
      } finally {
        this.busy = false;
      }
    });
  }

  async poll(cx, terminal) {
    if (this.connection?.terminal !== terminal) {
      const result = await exec("python3", [`${this.modPath}/find-nvim.py`, terminal], { timeout: 800 });
      const editor = result.code === 0 && JSON.parse(result.stdout);
      if (!Number.isSafeInteger(editor?.pid) || editor.pid <= 0 || typeof editor.socket !== "string") {
        throw new Error("Editor unavailable");
      }
      this.connection = { ...editor, terminal };
    }

    if (editorTerminal() !== terminal) return;
    const { pid, socket } = this.connection;
    const promptReady = this.reader?.editor === this.connection && this.reader.ready;
    const params = [quote(terminal), pid, quote(`${this.modPath}/nvim.lua`), 1, promptReady ? 1 : 0];
    const expr = `luaeval(${quote(readEditor)}, [${params.join(", ")}])`;
    const result = await exec(`/proc/${pid}/exe`, ["--server", socket, "--remote-expr", expr], { timeout: 800 });
    const data = result.code === 0 && JSON.parse(result.stdout);
    if (typeof data?.mode !== "string" || typeof data.path !== "string") throw new Error("Editor status unavailable");
    if (editorTerminal() !== terminal) return;
    this.show(cx, { terminal, pid, receivedAt: Date.now(), data });
    this.watchPrompt(cx, data.prompt_dir);
  }

  show(cx, status) {
    const previous = this.status;
    this.status = status;
    if (previous?.terminal !== status?.terminal || previous?.data.mode !== status?.data.mode
      || previous?.data.path !== status?.data.path) cx.notify();
  }

  stopWatching(cx) {
    const reader = this.reader;
    this.reader = null;
    if (reader?.parts) cx.notify();
  }

  watchPrompt(cx, directory) {
    if (this.reader?.editor === this.connection && this.reader?.directory === directory) return;
    this.stopWatching(cx);
    if (typeof directory !== "string" || !directory.startsWith("/")) return;
    const reader = { editor: this.connection, directory };
    this.reader = reader;

    cx.spawn(async cx => {
      try {
        while (this.reader === reader && window()?.visible && focused()?.terminal === reader.editor.terminal) {
          const raw = await readTextFile(`${directory}/prompt.json`);
          if (this.reader !== reader) return;
          if (raw === null) break;
          if (reader.raw !== raw) {
            const parts = JSON.parse(raw);
            if (parts !== null && (!Array.isArray(parts) || parts.length !== 2 || parts.some(part => typeof part !== "string"))) break;
            reader.ready = true;
            reader.parts = parts;
            reader.raw = raw;
            cx.notify();
          }
          await cx.sleep(NVIM_PROMPT_REFRESH_MS);
        }
      } catch {
        // A failed reader withdraws the prompt on the next heartbeat.
      } finally {
        if (this.reader === reader) this.stopWatching(cx);
      }
    });
  }

  render() {
    const t = theme();
    const font = settings();
    const tokyoNight = font.theme === "tokyonight-night";
    const focus = focused();
    const pane = focusedPane();
    const status = pane?.program?.key === "nvim" && this.status?.terminal === pane.terminal
      ? this.status.data : null;
    const prompt = !this.herdrMode && status && this.reader?.editor.terminal === pane.terminal ? this.reader.parts : null;
    const mode = this.herdrMode ?? (prompt ? "COMMAND" : status?.mode) ?? "NORMAL";
    const modeColor = tokyoNight && mode === "INSERT" ? "#73daca" : (t[modeColors[mode]] ?? t.accent);
    const folder = pane?.cwd ?? focus?.cwd;
    const path = status?.path ?? (folder ? shortFolder(folder) : "");

    const left = h_flex().flex_1().min_w(0).items_center().overflow_x_hidden();
    if (prompt) {
      left.pl(8).text_color(t.foreground)
        .child(h_flex().min_w(0).justify_end().overflow_x_hidden()
          .child(div().flex_none().whitespace_nowrap().child(prompt[0])))
        .child(div().flex_none().w(1).h(14).bg(t.cursor ?? t.foreground))
        .child(div().min_w(0).truncate().child(prompt[1]));
    }

    return h_flex().size_full().items_center().bg(t.background)
      .font_family(font.font_family ?? "JetBrains Mono").text_size(font.font_size ?? 13)
      .text_color(tokyoNight ? t.ansi7 : t.foreground)
      .child(h_flex().h_full().flex_none().items_center().px(8)
        .bg(modeColor).text_color(t.background).font_bold().child(mode))
      .child(left)
      .child(h_flex().h_full().min_w(0).max_w(prompt ? "46%" : "72%").items_center()
        .px(8).gap(8).bg(tokyoNight ? "#2a2f41" : t.raised)
        .when(Boolean(path), el => el.child(div().min_w(0).truncate().child(path)))
        .child(div().flex_none().child(this.time)));
  }
}
