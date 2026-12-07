import { div, svg } from "gpui-kit";
import { Editor, h_flex, Input, InputState, Scrollbar, ScrollHandle, v_flex } from "gpui-base";
import { checking, closeOverlay, home, run, settings, spaces, theme } from "herdr";
import { directory, PER_FOLDER, previewEditor, readPreview, under } from "./filesystem.js";
import { applyEdit, fileIdentity } from "./mutations.js";
import { neovimArgv, neovimPanes, openInNeovim } from "./neovim.js";

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const ROW_HEIGHT = 26;
const LIST_PADDING = 7;
const PREVIEW_DELAY_MS = 80;
const PREVIEW_LOADING_DELAY_MS = 200;
const PREVIEW_CACHE_LIMIT = 8;
const PREVIEW_RECHECK_MS = 2000;
const CTRL_PAGE = { b: -1, u: -0.5, d: 0.5, f: 1 };
const PROMPT_LABELS = { command: ":", search: "/", rename: "Rename", create: "Name (folder/)" };
function parentLocation(folder) {
  const windows = WINDOWS_PATH.test(folder);
  const path = windows ? folder.replace(/\\/g, "/") : folder;
  const root = path.match(windows ? /^(?:[A-Za-z]:\/|\/\/(?:\?\/UNC\/)?[^/]+\/[^/]+\/?)/i : /^\/+/)?.[0];
  if (!root) return null;
  const tail = path.slice(root.length).replace(/\/+$/, "");
  if (!tail) return null;
  const slash = tail.lastIndexOf("/");
  const parent = root + (slash < 0 ? "" : tail.slice(0, slash));
  return { path: windows ? parent.replace(/\//g, "\\") : parent, name: tail.slice(slash + 1) };
}

function childPath(folder, name) {
  if (!WINDOWS_PATH.test(folder)) return under(folder, name);
  return folder.replace(/\//g, "\\").replace(/\\+$/, "") + "\\" + name;
}

function folderListing(entries) {
  return {
    entries: entries.slice(0, PER_FOLDER).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)),
    limited: entries.length > PER_FOLDER,
  };
}

function fileIcon(dir) {
  return svg(`mods/files/${dir ? "folder" : "file"}.svg`).size(14).flex_none();
}

function filenamePattern(query, flags = "iu") {
  return query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags) : null;
}

function fileLabel(name, dir, pattern, t) {
  const suffix = dir ? "/" : "";
  const matches = pattern && Array.from(name.matchAll(pattern));
  if (!matches?.length) return div().min_w(0).flex_1().truncate().child(name + suffix);

  const label = h_flex().min_w(0).flex_1().overflow_hidden();
  let start = 0;
  for (const match of matches) {
    if (match.index > start) {
      label.child(div().flex_none().whitespace_nowrap().child(name.slice(start, match.index)));
    }
    label.child(div().flex_none().whitespace_nowrap().bg(t.accent).text_color(t.accent_foreground).child(match[0]));
    start = match.index + match[0].length;
  }
  return label.child(div().min_w(0).truncate().child(name.slice(start) + suffix));
}

function scrollPane(id, list) {
  return div().relative().min_h(0).min_w(0)
    .child(list.absolute().inset_0())
    .child(Scrollbar.vertical(id).mode("hover").absolute().inset_0());
}

export class FileBrowser {
  constructor(cx, location, overlay) {
    this.on = location.on;
    this.space = location.space;
    this.overlay = overlay;
    this.path = location.cwd || (this.on ? null : home());
    this.entries = [];
    this.index = 0;
    this.narrow = false;
    this.limited = false;
    this.showHidden = false;
    this.previewVisible = true;
    this.previewCache = new Map();
    this.changes = new Map();
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    this.input = InputState.new();
    this.input.on("change", (_event, task) => {
      if (this.prompt?.kind === "search") this.search(this.input.value(), this.prompt.start, 1, task);
    });
    this.input.on("submit", (_event, task) => this.submit(task));
    this.focus.focus();
    if (this.path && !checking()) this.load(this.path, cx);
  }

  load(path, cx, selectName) {
    const request = {};
    this.directoryRequest = request;
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async task => {
      try {
        const listing = folderListing(await directory(path, this.on, this.showHidden));
        if (this.directoryRequest !== request) return;
        for (const preview of this.previewCache.values()) preview.refreshAt = 0;
        this.path = path;
        this.limited = listing.limited;
        this.entries = listing.entries;
        this.loading = false;
        this.select(this.entries.findIndex(entry => entry.name === selectName), task, true);
      } catch (error) {
        if (this.directoryRequest !== request) return;
        this.loading = false;
        this.error = error.message || String(error);
        task.notify();
      }
    });
  }

  select(index, cx, immediate = false) {
    const next = Math.max(0, Math.min(this.entries.length - 1, index));
    if (!immediate && next === this.index) return;
    this.index = next;
    if (this.entries.length) this.scroll.scroll_to_item(this.index);
    this.refreshPreview(cx, !immediate);
  }

  cachedPreview(path) {
    const cached = this.previewCache.get(path);
    if (!cached) return null;
    this.previewCache.delete(path);
    this.previewCache.set(path, cached);
    return cached;
  }

  cachePreview(path, code, text) {
    this.dropPreview(path);
    this.previewCache.set(path, { code, text, refreshAt: Date.now() + PREVIEW_RECHECK_MS });
    if (this.previewCache.size > PREVIEW_CACHE_LIMIT) {
      this.dropPreview(this.previewCache.keys().next().value);
    }
    return code;
  }

  dropPreview(path) {
    const cached = this.previewCache.get(path);
    if (!cached) return;
    if (this.code === cached.code) this.code = null;
    cached.code.release();
    this.previewCache.delete(path);
  }

  clearPreviewCache() {
    this.previewRequest = null;
    this.previewTimer?.cancel();
    this.previewTimer = null;
    this.code = null;
    for (const { code } of this.previewCache.values()) code.release();
    this.previewCache.clear();
  }

  refreshPreview(cx, defer = false) {
    this.previewTimer?.cancel();
    this.previewTimer = null;
    const request = { showLoading: false };
    this.previewRequest = request;
    this.code = null;
    this.folderPreview = null;
    this.previewError = null;
    const entry = this.previewVisible ? this.entries[this.index] : null;
    if (!entry) return cx.notify();
    const path = childPath(this.path, entry.name);
    const cached = entry.dir ? null : this.cachedPreview(path);
    this.code = cached?.code ?? null;
    cx.notify();
    if (cached && Date.now() < cached.refreshAt) return;
    const load = owner => owner.spawn(async task => {
      const notice = cached ? null : task.timer.after(PREVIEW_LOADING_DELAY_MS, slow => {
        if (this.previewRequest !== request) return;
        request.showLoading = true;
        slow.notify();
      });
      try {
        const result = entry.dir ? { entries: await directory(path, this.on, this.showHidden) } : await readPreview(path, this.on);
        if (this.previewRequest !== request) return;
        if (result.text !== undefined) {
          if (cached?.text === result.text) {
            cached.refreshAt = Date.now() + PREVIEW_RECHECK_MS;
            return;
          }
          this.code = this.cachePreview(path, previewEditor(entry.name, result.text), result.text);
        } else {
          this.dropPreview(path);
          this.previewError = result.error;
          if (result.entries) this.folderPreview = folderListing(result.entries);
        }
      } catch {
        if (this.previewRequest !== request) return;
        this.dropPreview(path);
        this.previewError = entry.dir ? "Cannot list this folder" : "Cannot display this file";
      } finally {
        notice?.cancel();
        request.showLoading = false;
      }
      task.notify();
    });
    if (!defer) return load(cx);
    this.previewTimer = cx.timer.after(PREVIEW_DELAY_MS, task => {
      this.previewTimer = null;
      load(task);
    });
  }

  up(cx) {
    if (this.loading || !this.path || this.prompt?.kind === "search") return;
    const parent = parentLocation(this.path);
    if (parent && this.canLeave(cx)) this.load(parent.path, cx, parent.name);
  }

  reload(cx) {
    if (this.path) this.load(this.path, cx, this.entries[this.index]?.name);
  }

  page(amount, cx) {
    const height = this.scroll.viewport_size().height / (settings().zoom ?? 1);
    const rows = Math.floor((height - 2 * LIST_PADDING) / ROW_HEIGHT);
    const step = Math.max(1, Math.floor(rows * Math.abs(amount)));
    this.select(this.index + Math.sign(amount) * step, cx);
  }

  search(value, start, direction, cx) {
    const pattern = filenamePattern(value);
    const count = this.entries.length;
    let match = pattern ? -1 : start;
    for (let step = 1; match < 0 && step <= count; step++) {
      const index = (start + direction * step + count) % count;
      if (pattern.test(this.entries[index].name)) match = index;
    }
    this.notice = match < 0 ? "No matching names" : null;
    if (match >= 0 && match !== this.index) this.select(match, cx);
    else cx.notify();
    return match >= 0;
  }

  canLeave(cx) {
    if (this.busy) return false;
    if (!this.changes.size) return true;
    this.notice = "Use :w to review changes or :e! to discard them";
    cx.notify();
    return false;
  }

  dismiss(cx, discard = false) {
    if (!this.busy && (discard || this.canLeave(cx))) closeOverlay(this.overlay);
  }

  edit(kind, cx) {
    const entry = this.entries[this.index];
    if (!this.path || (kind === "rename" && !entry)) return;
    const pending = entry && this.changes.get(entry.name);
    const value = kind === "rename" ? (pending?.kind === "rename" ? pending.name : entry.name) : "";
    this.prompt = kind === "search" ? { kind, start: this.index } : { kind, entry };
    this.notice = null;
    this.input.set_value(value);
    this.input.set_selected_range({ start: 0, end: value.length });
    this.input.focus();
    cx.notify();
  }

  leavePrompt(cx) {
    this.prompt = null;
    this.notice = null;
    this.focus.focus();
    cx.notify();
  }

  submit(cx) {
    const { kind, entry, start } = this.prompt ?? {};
    if (!kind || this.busy) return;
    const value = this.input.value();
    if (kind === "search") {
      if (!this.search(value, start, 1, cx)) return;
      if (value) this.lastSearch = value;
      return this.leavePrompt(cx);
    }
    if (kind === "command") {
      const command = value.trim();
      this.leavePrompt(cx);
      if (command === "q" || command === "q!") return this.dismiss(cx, command === "q!");
      if (command === "e!") {
        this.changes.clear();
        return this.reload(cx);
      }
      if (command === "w" && this.changes.size) this.review = true;
      else this.notice = command === "w" ? "No pending changes" : "Use :w, :e!, :q, or :q!";
      cx.notify();
      return;
    }
    const dir = kind === "create" && value.endsWith("/");
    const name = dir ? value.slice(0, -1) : value;
    if (!name || name === "." || name === ".." || /[/\0\r\n]/.test(name)
      || (WINDOWS_PATH.test(this.path) && name.includes("\\"))) {
      this.notice = "Enter a single file or folder name";
      cx.notify();
      return;
    }
    this.leavePrompt(cx);
    if (kind === "rename" && name === entry.name) {
      this.changes.delete(entry.name);
      return cx.notify();
    }
    this.stage({
      kind, name, dir,
      from: kind === "rename" ? entry.name : undefined,
      target: childPath(this.path, name),
    }, cx);
  }

  stage(change, cx) {
    const key = change.from ?? change.name;
    if (change.kind !== "trash" && (this.entries.some(entry => entry.name === change.name)
      || [...this.changes].some(([id, edit]) => id !== key && edit.name === change.name))) {
      this.notice = "That name is already in use";
      cx.notify();
      return;
    }
    this.notice = null;
    if (!change.from) {
      this.changes.set(key, change);
      return cx.notify();
    }
    this.busy = true;
    change.source = childPath(this.path, change.from);
    cx.spawn(async task => {
      try {
        change.identity = await fileIdentity(change.source, this.on);
        if (!this.closed) this.changes.set(key, change);
      } catch (error) {
        this.notice = String(error.message || error);
      }
      if (this.closed) return;
      this.busy = false;
      task.notify();
    });
  }

  apply(cx) {
    if (!this.review || this.busy) return;
    this.busy = true;
    this.notice = "Applying changes…";
    cx.notify();
    cx.spawn(async task => {
      let written = 0;
      try {
        for (const [key, change] of this.changes) {
          if (this.closed) return;
          await applyEdit(change, this.on);
          this.changes.delete(key);
          written++;
        }
        this.notice = `${written} ${written === 1 ? "change" : "changes"} applied`;
      } catch (error) {
        const detail = String(error.message || error);
        this.notice = written ? `${written} applied. ${detail}` : detail;
      }
      if (this.closed) return;
      this.busy = false;
      this.review = false;
      if (written) this.clearPreviewCache();
      this.reload(task);
    });
  }

  open(cx) {
    const entry = this.entries[this.index];
    if (this.loading || !entry || !this.canLeave(cx)) return;
    const path = childPath(this.path, entry.name);
    if (entry.dir) return this.load(path, cx);

    const available = spaces();
    const space = available.find(item => item.id === this.space && item.machine === this.on)
      ?? available.find(item => item.machine === this.on);
    const editors = neovimPanes(space);
    if (!editors.length) return this.openNewEditor(path, space);

    this.busy = true;
    cx.notify();
    cx.spawn(async task => {
      try {
        for (const pane of editors) {
          const opened = await openInNeovim(pane.terminal, { path });
          if (this.closed) return;
          if (opened) {
            closeOverlay(this.overlay);
            return run("pane.focus", { pane: pane.pane });
          }
        }
        this.openNewEditor(path, space);
      } catch {
        if (this.closed) return;
        this.busy = false;
        this.notice = "Could not open this file in Neovim";
        task.notify();
      }
    });
  }

  openNewEditor(path, space) {
    const options = { folder: this.path, argv: neovimArgv({ path }) };
    closeOverlay(this.overlay);
    if (space) run("tab.new", { space: space.id, ...options });
    else run("space.new", { machine: this.on ?? "", ...options });
  }

  keyDown(event, cx) {
    const key = event.key.toLowerCase();
    const { control, alt, platform, shift } = event.modifiers;
    const escape = key === "escape" || (control && key === "c");
    if (this.prompt) {
      if (escape) {
        cx.stop_propagation();
        const start = this.prompt.start;
        this.leavePrompt(cx);
        if (start !== undefined) this.select(start, cx);
      }
      return;
    }
    cx.stop_propagation();
    if (this.busy) return;
    if (this.review) {
      if (escape || (!control && !alt && !platform && key === "n")) {
        this.review = false;
        cx.notify();
      } else if (!control && !alt && !platform && key === "y") this.apply(cx);
      return;
    }
    const upperG = shift || event.key === "G";
    const prefix = this.prefix;
    this.prefix = !this.loading && !control && !alt && !platform && !upperG && !prefix && ["g", "c", "d"].includes(key)
      ? key : null;
    if (escape) return this.dismiss(cx);
    if (control && !alt && !platform && !shift && key === "p") {
      this.previewVisible = !this.previewVisible;
      return this.refreshPreview(cx);
    }
    if (alt || platform || this.loading) return;
    if (control) {
      if (shift) return;
      if (key === "l") return this.reload(cx);
      if (CTRL_PAGE[key]) return this.page(CTRL_PAGE[key], cx);
      return;
    }
    if (key === "q") return this.dismiss(cx);
    if (key === "/" || event.key_char === "/") return this.edit("search", cx);
    if (key === "n" && this.lastSearch) return this.search(this.lastSearch, this.index, shift || event.key === "N" ? -1 : 1, cx);
    if (key === ":" || event.key_char === ":") return this.edit("command", cx);
    if (key === "o") return this.edit("create", cx);
    if (key === "w" && prefix === "c") return this.edit("rename", cx);
    if (key === "d" && prefix === "d") {
      const entry = this.entries[this.index];
      if (entry) return this.stage({ kind: "trash", from: entry.name }, cx);
    }
    if (key === "g" && upperG) return this.select(this.entries.length - 1, cx);
    if (key === "g" && prefix === "g") return this.select(0, cx);
    if (prefix === "g" && (key === "." || event.key_char === ".")) {
      this.showHidden = !this.showHidden;
      return this.reload(cx);
    }
    if (prefix === "g" && (key === "?" || event.key_char === "?")) {
      this.showHelp = !this.showHelp;
      return cx.notify();
    }
    if (key === "j" || key === "down") return this.select(this.index + 1, cx);
    if (key === "k" || key === "up") return this.select(this.index - 1, cx);
    if (key === "pageup" || key === "pagedown") return this.page(key === "pageup" ? -1 : 1, cx);
    if (key === "-" || key === "h" || key === "left") return this.up(cx);
    if (key === "enter" || ((key === "l" || key === "right") && this.entries[this.index]?.dir)) return this.open(cx);
  }

  dispose() {
    this.closed = true;
    this.directoryRequest = null;
    this.clearPreviewCache();
    this.input.release();
    this.scroll.release();
  }

  reviewPanel(t) {
    return v_flex().id("files-browser-review").flex_1().min_h(0).min_w(0).p(12).gap(8)
      .child(div().text_color(t.accent).child("Pending changes"))
      .child(v_flex().id("files-browser-change-list").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").gap(5)
        .children([...this.changes.values()].map(change => div().child(
          change.kind === "rename" ? `Rename  ${change.from} → ${change.name}`
            : change.kind === "trash" ? `Trash   ${change.from}`
              : `Create  ${change.name}${change.dir ? "/" : ""}`))))
      .child(h_flex().gap(16).items_center()
        .child(div().id("files-browser-apply").cursor_pointer().text_color(t.accent)
          .accessibility_label("Apply changes").on_click((_event, cx) => this.apply(cx)).child("y  Apply"))
        .child(div().id("files-browser-cancel").cursor_pointer().text_color(t.muted)
          .accessibility_label("Back to files").on_click((_event, cx) => {
            if (this.busy) return;
            this.review = false;
            cx.notify();
          }).child("n  Back")));
  }

  previewContent(t, font, entry) {
    if (this.code) return Editor.new(this.code).font_family(font.font_family).text_size(font.font_size);
    if (this.folderPreview?.entries.length) {
      const list = v_flex().id("files-browser-preview-list").py(7).overflow_y_scroll()
        .children(this.folderPreview.entries.map(({ name, dir }) => h_flex().h(26).flex_none().min_w(0).px(10)
          .gap(8).items_center().text_color(dir ? t.accent : t.foreground)
          .child(fileIcon(dir))
          .child(div().min_w(0).flex_1().truncate().child(name + (dir ? "/" : "")))))
        .when(this.folderPreview.limited, el => el.child(div().p(10).text_color(t.muted).child(`Showing the first ${PER_FOLDER} entries`)));
      return scrollPane("files-browser-preview-list", list);
    }
    const loadingMessage = entry && this.previewRequest?.showLoading ? `Loading ${entry.dir ? "folder" : "file"}…` : "";
    const message = this.previewError || (this.folderPreview ? "Empty folder" : entry ? loadingMessage : "Select a file or folder");
    return div().p(10).text_color(t.muted).child(message);
  }

  render() {
    const t = theme(), font = settings();
    const entry = this.entries[this.index];
    const message = this.error || (this.loading ? "Loading folder…" : !this.path ? "No folder" : !entry ? "Empty folder" : "");
    const searching = this.prompt?.kind === "search";
    const highlights = filenamePattern(searching ? this.input.value() : this.lastSearch, "giu");
    const hints = searching ? ["Enter keep match · Esc cancel"] : this.showHelp ? [
      "j/k move · h/- parent · l browse · Enter open",
      "gg/G first/last · Ctrl+u/d half page · Ctrl+b/f page",
      "/ search · n/N next/previous match",
      "g. hidden files · Ctrl+l refresh · Ctrl+p preview · q close",
      "o create · cw rename · dd trash · :w review · :e! discard",
    ] : ["j/k move · Enter open · - parent · / search · Ctrl+p preview · g? keys"];
    if (this.notice || this.changes.size) {
      hints.unshift(this.notice || `${this.changes.size} pending · :w review`);
    }
    const content = (this.narrow ? v_flex() : h_flex()).flex_1().min_h(0).min_w(0).items_stretch();
    const list = v_flex().id("files-browser-list").py(LIST_PADDING).overflow_y_scroll().track_scroll(this.scroll)
      .children(this.entries.map(({ name, dir }, index) => h_flex().id("files-browser-row-" + name)
        .h(ROW_HEIGHT).flex_none().items_center().min_w(0).px(9).gap(8).cursor_pointer()
        .when(index === this.index, el => el.bg(t.selected))
        .hover(el => el.bg(t.hover)).text_color(dir ? t.accent : t.foreground)
        .on_click((event, cx) => {
          if (this.loading || this.busy || this.prompt) return;
          this.focus.focus();
          if (index !== this.index) this.select(index, cx);
          if (event.click_count >= 2) this.open(cx);
        })
        .child(fileIcon(dir))
        .child(fileLabel(name, dir, highlights, t))
        .when(this.changes.get(name)?.from === name, row => row.child(div().flex_none().text_color(t.muted).text_size(11)
          .child(this.changes.get(name).kind === "trash" ? "Trash" : "Rename")))))
      .when(Boolean(message), el => el.child(div().p(10).text_color(t.muted).child(message)))
      .when(this.limited, el => el.child(div().p(10).text_color(t.muted).child(`Showing the first ${PER_FOLDER} entries`)));
    content.child(scrollPane("files-browser-list", list)
      .when(!this.previewVisible, el => el.flex_1())
      .when(this.previewVisible, el => this.narrow ? el.flex_none().h_2_5() : el.flex_none().w_2_5()));
    if (this.previewVisible) {
      content.child(v_flex().id("files-browser-preview").flex_1().min_h(0).min_w(0).bg(t.surface)
        .when(this.narrow, el => el.border_t(1))
        .when(!this.narrow, el => el.border_l(1))
        .border_color(t.border)
        .child(div().flex_none().px(10).py(6).truncate().border_b(1).border_color(t.border)
          .text_color(t.muted).child(entry?.name || "Preview"))
        .child(div().relative().flex_1().min_h(0).min_w(0).overflow_hidden()
          .child(div().absolute().inset_0().child(this.previewContent(t, font, entry).size_full()))));
    }

    return v_flex().id("files-browser").track_focus(this.focus).size_full().min_h(0).min_w(0)
      .overflow_hidden().bg(t.background).border_1().border_color(t.input).text_color(t.foreground)
      .font_family(font.font_family ?? "JetBrains Mono").text_size(13)
      .on_size_change(({ width }, cx) => {
        const narrow = width / (font.zoom ?? 1) < 560;
        if (narrow === this.narrow) return;
        this.narrow = narrow;
        cx.notify();
      })
      .on_mouse_down_out((event, cx) => {
        if (event.button !== "left") return;
        cx.stop_propagation();
        this.dismiss(cx);
      })
      .when(this.busy === true || this.changes.size > 0, el => el.on_action("mod.open:square-prefix", (_event, cx) => {
        cx.stop_propagation();
        this.canLeave(cx);
      }))
      .on_key_down((event, cx) => this.keyDown(event, cx))
      .child(h_flex().h(36).flex_none().items_center().px(9).gap(8).border_b(1).border_color(t.border)
        .child(div().id("files-browser-up").size(20).flex_none().flex().items_center().justify_center()
          .cursor_pointer().accessibility_label("Parent directory").tooltip("Parent directory")
          .on_click((_event, cx) => this.up(cx)).child(svg("mods/workspace-chrome/chevron-left.svg").size(14)))
        .child(div().min_w(0).flex_1().truncate().text_color(t.accent).child(this.path || "Files"))
        .child(div().id("files-browser-close").size(20).flex_none().flex().items_center().justify_center()
          .cursor_pointer().accessibility_label("Close").tooltip("Close")
          .on_click((_event, cx) => this.dismiss(cx)).child(svg("mods/workspace-chrome/x.svg").size(14))))
      .child(this.review ? this.reviewPanel(t) : content)
      .child(v_flex().flex_none().min_w(0).px(9).py(6).gap(3).border_t(1).border_color(t.border)
        .text_size(11).text_color(t.muted)
        .when(Boolean(this.prompt), el => el.child(h_flex().min_w(0).h(24).gap(6).items_center()
          .child(PROMPT_LABELS[this.prompt.kind])
          .child(Input.new(this.input).h_full().flex_1().min_w(0).text_color(t.foreground)
            .when(searching, input => input.accessibility_label("Search file names")))))
        .children(hints.map(hint => div().min_w(0).child(hint))));
  }
}
