import { focused, panes, run, terminalRows } from "herdr";

const motions = {
  h: "left", left: "left", l: "right", right: "right",
  j: "down", down: "down", k: "up", up: "up",
  "ctrl-b": "page_up", pageup: "page_up", "ctrl-f": "page_down", pagedown: "page_down",
  "ctrl-u": "half_up", "ctrl-d": "half_down",
  "0": "line_start", home: "line_start", "$": "line_end", end: "line_end",
};

const codexPageKeys = {
  page_up: "pageup", page_down: "pagedown", half_up: "pageup", half_down: "pagedown",
};

const codexSelectionKeys = {
  left: "left", right: "right", up: "up", down: "down",
  ...codexPageKeys,
  half_up: "ctrl-u", half_down: "ctrl-d",
  line_start: "home", line_end: "end", top: "ctrl-home", bottom: "ctrl-end",
};
const codexSelectionHint = /\bv mark text\b|\b(?:mark|copy)\b.*\bq(?:\/esc)? close\b|\by copy · (?:v\/)?esc clear\b/;

function columnAt(cells, direction, current) {
  let col = 0;
  const positions = cells.map(cell => {
    const position = { col, text: cell.text };
    col += cell.wide ? 2 : 1;
    return position;
  });
  if (direction === "line_start" || direction === "top" || direction === "bottom") return 0;
  if (direction === "line_end") return positions.filter(cell => cell.text.trim()).at(-1)?.col ?? 0;
  if (direction === "right") return positions.find(cell => cell.col > current)?.col ?? positions.at(-1)?.col ?? 0;
  return positions.filter(cell => direction === "left" ? cell.col < current : cell.col <= current).at(-1)?.col ?? 0;
}

export class CopyMode {
  constructor(focus) {
    this.pane = focus?.pane;
    this.terminal = focus?.shown ?? focus?.terminal;
  }

  matches(focus = focused()) {
    return Boolean(this.pane && this.terminal && focus?.pane === this.pane
      && (focus.shown ?? focus.terminal) === this.terminal);
  }

  paneInfo() {
    return panes().find(pane => pane.pane === this.pane);
  }

  fullscreenCodex(pane) {
    return pane?.scroll === null && pane.app === "codex" && pane.terminal === this.terminal;
  }

  start() {
    const focus = focused();
    const total = this.matches(focus) && terminalRows(this.terminal, 0, 0)?.total;
    if (!total) return false;
    const pane = this.paneInfo();
    this.initialScroll = pane?.scroll;
    if (this.fullscreenCodex(pane)) {
      this.nativeCodex = true;
      if (focus.selection) run("terminal.clear_selection", { terminal: this.terminal });
      // Codex's default leader chord enters selection on its transcript.
      this.sendKey("ctrl-x");
      this.sendKey("[");
      return true;
    }

    if (focus.selection) {
      this.cursor = focus.selection.end;
      this.anchor = focus.selection.start;
      this.mode = "cell";
    } else if (this.initialScroll?.from_bottom > 0) {
      this.cursor = { row: Math.max(0, Math.min(total - 1, this.initialScroll.offset + this.initialScroll.len - 1)), col: 0 };
      this.select();
    } else {
      run("terminal.select", { terminal: this.terminal, at: "cursor" });
    }
    return true;
  }

  key(key) {
    const focus = focused();
    if (!this.matches(focus) || key === "escape") return true;
    this.cursor ??= focus.selection?.end;

    const top = key === "g" && this.waitingForG;
    this.waitingForG = key === "g" && !top;
    const direction = top ? "top" : key === "G" ? "bottom" : motions[key];
    if (this.nativeCodex) return this.codexKey(key, direction);
    if (direction) {
      this.move(direction);
      return false;
    }
    if (!this.cursor) return false;
    if (key === "y" && this.anchor) {
      run("terminal.copy");
      return true;
    }
    if (key === "v" || key === "V") {
      const mode = key === "v" ? "cell" : "line";
      this.anchor = this.mode === mode ? null : (this.anchor ?? this.cursor);
      this.mode = this.anchor ? mode : null;
      this.select();
    }
    return false;
  }

  codexSelectionActive() {
    if (!this.fullscreenCodex(this.paneInfo())) return false;
    const total = terminalRows(this.terminal, 0, 0)?.total ?? 0;
    const start = Math.max(0, total - 12);
    return terminalRows(this.terminal, start, total - start)?.rows.some(row =>
      codexSelectionHint.test(row.cells.map(cell => cell.text || " ").join(""))) ?? false;
  }

  codexKey(key, direction) {
    // Wait for Codex to render its selection controls before sending keys that can edit a prompt.
    if (!this.codexSelectionActive()) {
      const pageKey = codexPageKeys[direction];
      if (pageKey && this.fullscreenCodex(this.paneInfo())) this.sendKey(pageKey);
      return false;
    }
    if (key === "y") {
      this.sendKey("ctrl-insert");
      return true;
    }
    const keys = key === "v" ? "v" : key === "V" ? "shift-v" : codexSelectionKeys[direction];
    if (keys) this.sendKey(keys);
    return false;
  }

  sendKey(keys) {
    run("terminal.send_key", { terminal: this.terminal, keys });
  }

  move(direction) {
    const total = terminalRows(this.terminal, 0, 0)?.total;
    if (!total) return;
    if (!this.cursor) return;
    const viewport = this.paneInfo()?.scroll;
    const page = viewport?.len ?? total;
    const halfPage = Math.max(1, Math.floor(page / 2));
    const paging = { page_up: -page, page_down: page, half_up: -halfPage, half_down: halfPage };
    const lines = paging[direction];
    const step = lines ?? ({ up: -1, down: 1 }[direction] ?? 0);
    const next = direction === "top" ? 0 : direction === "bottom" ? total - 1 : this.cursor.row + step;
    const row = Math.max(0, Math.min(total - 1, next));
    const cells = terminalRows(this.terminal, row, 1)?.rows[0]?.cells;
    if (!cells) return;
    this.cursor = { row, col: columnAt(cells, direction, this.cursor.col) };
    if (lines && viewport && total > page) run("terminal.scroll", { terminal: this.terminal, lines });
    this.select();
  }

  select() {
    run("terminal.select", { terminal: this.terminal, at: this.anchor ?? this.cursor, to: this.cursor, mode: this.mode ?? "cell" });
  }

  close() {
    if (this.nativeCodex) {
      if (this.codexSelectionActive()) this.sendKey("q");
      return;
    }
    if (!terminalRows(this.terminal, 0, 0)) return;
    run("terminal.clear_selection", { terminal: this.terminal });
    const scroll = this.matches() && this.paneInfo()?.scroll;
    if (!scroll || !this.initialScroll) return;
    if (!this.initialScroll.from_bottom) {
      run("terminal.scroll", { terminal: this.terminal, to: "bottom" });
    } else {
      const lines = this.initialScroll.offset - scroll.offset;
      if (lines) run("terminal.scroll", { terminal: this.terminal, lines });
    }
  }
}
