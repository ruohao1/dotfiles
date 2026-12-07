import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Scrollbar, ScrollHandle } from "gpui-base";
import {
  agents, checking, closeOverlay, focused, home, keys, openOverlay, panes, props, run,
  setAgentOrder, setShared, settings, spaces, theme, window,
} from "herdr";
import { groupedBySpace } from "./agents.js";
import {
  agentRows, matchingLabel, readTerminalFrame, searchPattern, statuses, terminalPicture, terminalScreen,
  terminalTail, terminalViewport, TERMINAL_PREVIEW_PADDING, TERMINAL_TAIL_ROWS,
} from "./agent-browser.js";
import { draftPosition, writeDraft } from "./draft.js";
import { SidebarMenu, icon } from "./menus.js";
import { modalButton, modalFrame } from "./modal.js";
import { linearProjectMark, place } from "./spaces.js";

const DRAFT_ROW = "new-entry-draft";
const OUTPUT_LINE_HEIGHT = 17;
const stop = (_event, cx) => cx.stop_propagation();
const liveTabs = space => space.tabs.filter(tab => !tab.settled);

function tabName(tab, activeAgents) {
  if (tab.named) return tab.name;
  return activeAgents.find(agent => agent.tab === tab.id)?.program?.name || "Tab " + tab.name;
}

function shortPath(path) {
  const localHome = home();
  if (path === localHome) return "~";
  return path.startsWith(localHome + "/") ? "~" + path.slice(localHome.length) : path;
}

export default class Navigator extends View {
  init(_props, cx) {
    const options = props() ?? {};
    if (options.menu) {
      this.menu = new SidebarMenu(options, cx);
      return;
    }
    this.list = options.list ?? "spaces";
    this.overlay = options.overlay;
    this.parents = [];
    this.cursor = 0;
    this.previewVisible = true;
    this.mode = "normal";
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    this.focus.focus();
    if (this.list === "spaces") {
      this.nameInput = InputState.new({ placeholder: "Name" });
      this.nameInput.on("submit", (_e, cx) => this.leaveInput(cx));
      this.commandInput = InputState.new();
      this.commandInput.on("submit", (_e, cx) => this.submitCommand(cx));
    } else {
      this.agentFrames = new Map();
      this.searchInput = InputState.new({ placeholder: "Search agents…" });
      this.searchInput.on("change", (_e, cx) => this.updateSearch(cx));
      this.searchInput.on("submit", (_e, cx) => this.updateSearch(cx, true));
      if (!checking()) this.outputTimer = cx.timer.every(500, task => this.refreshAgentOutput(task));
    }
  }

  close(cx, discard = false) {
    if (this.saving) return false;
    if (this.draft && !discard) {
      this.message = "Write with :w or discard with :q!";
      cx.notify();
      return false;
    }
    this.outputTimer?.cancel();
    this.outputTimer = null;
    this.agentOutput = null;
    closeOverlay(this.overlay);
    return true;
  }

  editDraft(anchor, before, cx) {
    if (this.saving || this.draft?.uncertain) return;
    if (!this.draft) {
      this.draft = {
        anchor: anchor?.id,
        before,
        space: this.parents[this.parents.length - 1]?.id,
        machine: anchor?.machine ?? "",
      };
      this.nameInput.set_value("");
    }
    this.selectedId = DRAFT_ROW;
    this.message = null;
    this.mode = "insert";
    this.nameInput.focus();
    cx.notify();
  }

  leaveInput(cx) {
    this.mode = "normal";
    this.focus.focus();
    cx.notify();
  }

  submitCommand(cx) {
    const command = this.commandInput.value().trim();
    this.leaveInput(cx);
    if (command === "q" || command === "q!") return this.close(cx, command === "q!");
    if (command === "w") return this.saveDraft(cx);
    this.message = "Use :w to write, :q to close, or :q! to discard.";
  }

  saveDraft(cx) {
    const draft = this.draft;
    if (this.saving || draft?.uncertain) return;
    const name = this.nameInput.value().trim();
    if (!draft || !name) {
      this.message = draft ? "Give the draft a name before writing." : "No draft to write.";
      cx.notify();
      return;
    }
    this.saving = true;
    this.message = "Writing…";
    cx.notify();
    cx.spawn(async task => {
      const result = await writeDraft(draft, name);
      this.saving = false;
      if (result.id) {
        this.draft = null;
        this.selectedId = result.id;
        this.message = result.message ?? (draft.space ? "Tab created." : "Space created.");
      } else {
        draft.uncertain = result.uncertain;
        this.message = result.error;
      }
      task.notify();
    });
  }

  spaceRows(parent) {
    const all = spaces();
    if (parent) {
      const space = all.find(entry => entry.id === parent.id);
      if (!space) return [];
      const current = focused()?.tab;
      const activeAgents = agents();
      return liveTabs(space).map(tab => ({
        id: tab.id, name: tabName(tab, activeAgents), current: tab.id === current, status: tab.status,
        command: "tab.select", args: { id: tab.id },
        details: [["Space", space.name], ["Status", statuses[tab.status]?.label]],
      }));
    }
    const allPanes = panes();
    return all.map(space => {
      const folder = place(space, allPanes);
      const tabs = liveTabs(space);
      return {
        id: space.id, name: space.name, current: space.active, status: space.status, machine: space.machine,
        directory: tabs.length > 0, command: "space.select", args: { id: space.id }, tabs,
        details: [
          ["Folder", folder && (space.machine ? folder : shortPath(folder))],
          ["Machine", space.machine ?? "This computer"],
          ["Branch", space.branch],
        ],
      };
    });
  }

  startSearch(cx) {
    this.searchStart = { id: this.selectedId, index: this.cursor };
    this.mode = "search";
    this.message = null;
    this.searchInput.set_value("");
    this.searchInput.focus();
    cx.notify();
  }

  searchStartIndex(rows) {
    const index = rows.findIndex(row => row.id === this.searchStart.id);
    return index < 0 ? Math.max(0, Math.min(this.searchStart.index, rows.length - 1)) : index;
  }

  search(rows, value, start, direction, cx) {
    const pattern = searchPattern(value);
    let match = pattern ? -1 : start;
    for (let step = 1; match < 0 && step <= rows.length; step++) {
      const index = (start + direction * step + rows.length) % rows.length;
      const { name, context, group } = rows[index];
      if ([name, context, group?.label].some(text => text && pattern.test(text))) match = index;
    }
    this.message = match < 0 ? "No matching agents" : null;
    if (match >= 0 && rows.length) this.move(rows, match, cx);
    else cx.notify();
    return match >= 0;
  }

  updateSearch(cx, submit = false) {
    if (this.mode !== "search") return;
    const rows = agentRows(this.parents.at(-1));
    const value = this.searchInput.value();
    if (this.search(rows, value, this.searchStartIndex(rows), 1, cx) && submit) {
      if (value) this.lastSearch = value;
      this.leaveInput(cx);
    }
  }

  refreshAgentOutput(cx) {
    const preview = this.agentOutput;
    const view = window();
    if (!preview || !this.previewVisible || view?.active === false || view?.visible === false) return;
    if (!preview.frame && preview.text !== undefined) {
      const text = terminalTail(preview.address);
      if (text !== null) this.showAgentOutput(preview, text, cx);
    }
    const size = this.outputSize;
    if (this.readingAgentOutput || !size) return;
    const viewport = terminalViewport(size, settings());
    const resized = viewport.cols !== preview.viewport?.cols || viewport.rows !== preview.viewport?.rows;
    if (!resized && Date.now() < preview.nextRead) return;
    this.readingAgentOutput = true;
    preview.viewport = viewport;
    preview.nextRead = Date.now() + 1200;
    cx.spawn(async task => {
      try {
        const { frame, error } = await readTerminalFrame(preview.address, theme(), viewport);
        if (this.agentOutput !== preview || this.selectedId !== preview.address || !this.previewVisible || this.outputSize !== size) return;
        if (frame) {
          if (preview.frame?.source === frame.source) return;
          preview.frame = frame;
          this.agentFrames.delete(preview.address);
          this.agentFrames.set(preview.address, frame);
          if (this.agentFrames.size > 8) this.agentFrames.delete(this.agentFrames.keys().next().value);
          task.notify();
        } else if (!preview.frame) {
          const text = terminalTail(preview.address);
          const screen = text ?? await terminalScreen(preview.address);
          this.showAgentOutput(preview, terminalTail(preview.address) ?? screen, task, error);
        }
      } finally {
        this.readingAgentOutput = false;
      }
    });
  }

  showAgentOutput(preview, text, cx, error = preview.error) {
    if (this.agentOutput !== preview || this.selectedId !== preview.address || !this.previewVisible) return;
    if (preview.text === text && preview.error === error) return;
    preview.text = text;
    preview.error = error;
    cx.notify();
  }

  move(rows, index, cx) {
    if (!rows.length) return;
    this.cursor = Math.max(0, Math.min(index, rows.length - 1));
    this.selectedId = rows[this.cursor].id;
    this.scroll.scroll_to_item(this.cursor);
    cx.notify();
  }

  open(row, cx) {
    if (!row) return;
    if (row.id === DRAFT_ROW) return this.editDraft(null, false, cx);
    if (this.close(cx)) run(row.command, row.args);
  }

  closeRow(row, cx) {
    if (!row?.command || !this.close(cx)) return;
    if (row.command === "space.select") return run("space.close", row.args);
    if (row.command === "tab.select") {
      return openOverlay({ mod: "close-tab", modal: true, frame: "none", props: row.args });
    }
    openOverlay({ mod: "confirm", kind: "dialog", modal: true, width: 400, height: 148, props: {
      title: `End “${row.name}”?`,
      detail: "This ends the terminal and may end its helpers.",
      command: { name: "terminal.kill", args: row.args },
    } });
  }

  peekAgent(row, cx) {
    if (row && this.mode === "normal" && this.close(cx)) run("terminal.peek", { terminal: row.id });
  }

  keyDown(event, cx, rows, selected) {
    const key = event.key.toLowerCase();
    const { control, shift, alt, platform } = event.modifiers;
    if (this.mode !== "normal") {
      if (key === "escape" || (this.mode === "search" && key === "c" && control)) {
        cx.stop_propagation();
        if (this.mode === "search") {
          this.message = null;
          this.move(rows, this.searchStartIndex(rows), cx);
        }
        this.leaveInput(cx);
      }
      return;
    }
    cx.stop_propagation();
    if (this.saving) return;
    const plain = event.key === key && !shift && !control && !alt && !platform;
    if (key === "d" && plain && event.is_held) return;
    const prefix = this.prefix;
    this.prefix = plain && (key === "g" || key === "d") && prefix?.key !== key
      ? { key, id: selected?.id } : null;
    if (key === "escape" || (key === "c" && control)) return this.close(cx);
    if (key === "p" && control && !alt && !platform) {
      this.previewVisible = !this.previewVisible;
      cx.notify();
      return;
    }
    if (control || alt || platform) return;
    if (this.list === "agents") {
      if (key === "/" || event.key_char === "/") return this.startSearch(cx);
      if (key === "n" && this.lastSearch) return this.search(rows, this.lastSearch, this.cursor, shift || event.key === "N" ? -1 : 1, cx);
      if (key === "p") return this.peekAgent(selected, cx);
    }
    if (this.list === "spaces") {
      if (key === "o") return this.editDraft(selected, shift || event.key === "O", cx);
      if (key === "i" && selected?.id === DRAFT_ROW) return this.editDraft(null, false, cx);
      if (key === ":" || event.key_char === ":") {
        this.commandInput.set_value("");
        this.mode = "command";
        this.commandInput.focus();
        cx.notify();
        return;
      }
    }
    if (key === "q") return this.close(cx);
    if (key === "j" || key === "down") return this.move(rows, this.cursor + 1, cx);
    if (key === "k" || key === "up") return this.move(rows, this.cursor - 1, cx);
    if (key === "g" && (shift || event.key === "G")) return this.move(rows, rows.length - 1, cx);
    if (key === "g" && prefix?.key === "g") return this.move(rows, 0, cx);
    if (key === "d" && plain && prefix?.key === "d" && prefix.id === selected?.id) return this.closeRow(selected, cx);
    if (key === "s" && prefix?.key === "g" && this.list === "agents") {
      setShared("agents.sort", groupedBySpace() ? "priority" : "grouped");
      cx.notify();
      return;
    }
    if (key === "enter") return this.open(selected, cx);
    if (this.draft) return;
    if ((key === "l" || key === "right") && selected?.directory) {
      this.parents.push(selected);
      this.selectedId = null;
      this.cursor = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    } else if ((key === "h" || key === "left" || key === "-") && this.parents.length) {
      this.selectedId = this.parents.pop().id;
      this.cursor = -1;
      cx.notify();
    }
  }

  row(t, entry, selected, matches) {
    if (entry.id === DRAFT_ROW) {
      return h_flex().id("browse-draft").h(25).flex_none().px(9).gap(8).items_center().min_w(0)
        .text_color(t.accent).when(selected, el => el.bg(t.selected))
        .child(div().w(14).flex_none().child("+"))
        .child(icon(this.draft.space ? "terminal" : "folder", 14))
        .child(this.mode === "insert"
          ? Input.new(this.nameInput).flex_1().min_w(0).h_full().text_color(t.foreground)
          : div().flex_1().min_w(0).truncate().child(entry.name || "Unnamed draft"))
        .when(this.mode === "normal", el => el.cursor_pointer().on_click((_e, cx) => this.editDraft(null, false, cx)));
    }
    const status = statuses[entry.status];
    const isAgent = this.list === "agents";
    const title = isAgent ? v_flex().min_w(0).flex_1().items_stretch()
      .child(matchingLabel(t, entry.name, matches))
      .when(Boolean(entry.context), el => el.child(matchingLabel(t, entry.context, matches).text_color(t.muted).text_size(11)))
      : div().min_w(0).flex_1().truncate().child(entry.name + (entry.directory ? "/" : ""));
    return h_flex().id("browse-" + entry.id).h(entry.context ? 37 : isAgent ? 28 : 25).flex_none().px(9).gap(8).items_center().min_w(0)
      .text_color(!isAgent && entry.directory ? t.accent : t.foreground)
      .when(selected, el => el.bg(t.selected))
      .hover(el => el.bg(t.hover)).cursor_pointer().on_click((_e, cx) => {
        if (this.mode !== "search") this.open(entry, cx);
      })
      .when(entry.command === "space.select", el => el.on_mouse_down("right", (event, cx) => {
        stop(event, cx);
        if (this.close(cx)) openOverlay({ mod: "square-sheet-side", kind: "popup", frame: "none", width: 220,
          props: { menu: "space", space: entry.id } });
      }))
      .child(div().w(14).flex_none().text_color(selected ? t.accent : t.dim)
        .child(selected ? ">" : entry.current ? "*" : " "))
      .child((entry.command === "space.select" ? linearProjectMark(entry.id, 14) : null)
        ?? icon(!isAgent && entry.directory ? "folder" : "terminal", 14))
      .child(title)
      .when(isAgent && entry.directory, el => el.child(icon("chevron-right", 12).text_color(t.muted)))
      .when(Boolean(status?.label), el => el.child(div().id("browse-status-" + entry.id).flex_none()
        .accessibility_label(status.label).tooltip(status.label)
        .child(svg(status.icon).size(14).text_color(t[entry.status])
          .when(entry.status === "working", mark => mark.spin(900)))));
  }

  agentListItem(t, entry, previous, selected, matches) {
    const row = this.row(t, entry, selected, matches);
    const group = entry.group;
    if (!group || group.id === previous?.group?.id) return row;

    const heading = h_flex().id("browse-group-" + group.id).h(26).mt(3).px(10).gap(6).min_w(0)
      .items_center().text_color(t[group.id] ?? t.muted).text_size(11)
      .child(matchingLabel(t, group.label, matches).font_semibold())
      .child(div().flex_none().text_color(t.muted).child(String(group.count)));
    // Keep each heading in its first row so the scroll handle still takes row indices.
    return v_flex().flex_none().min_w(0).child(heading).child(row);
  }

  previewItems(entry) {
    if (entry.tabs) {
      const activeAgents = agents();
      return { title: "Tabs", items: entry.tabs.map(tab => ({
        name: tabName(tab, activeAgents), current: tab.active,
      })) };
    }
    if (entry.command === "tab.select") {
      const items = panes().filter(pane => pane.tab === entry.id).map(pane => {
        const title = pane.title?.trim();
        const label = title && title !== pane.terminal && !/^t\d+$/.test(title) ? title : null;
        return { name: pane.name || label || pane.program?.name || pane.mod || "Pane", current: pane.focused };
      });
      return { title: "Panes", items };
    }
    return null;
  }

  preview(t, entry, narrow) {
    const section = this.previewItems(entry);
    return v_flex().id("browse-preview-" + entry.id).min_w(0).min_h(0)
      .when(narrow, el => el.h(116).flex_none().border_t(1))
      .when(!narrow, el => el.flex_1().border_l(1))
      .border_color(t.border).bg(t.surface).p(12).gap(8).overflow_y_scrollbar().mode("hover")
      .child(div().text_color(t.foreground).font_semibold().child(entry.name))
      .when(Boolean(section), el => el.child(v_flex().flex_none().min_w(0).gap(4).pb(8).border_b(1).border_color(t.border)
        .child(div().text_size(11).text_color(t.muted).child(section.title))
        .when(!section.items.length, list => list.child(div().text_color(t.muted).child("No " + section.title.toLowerCase())))
        .children(section.items.map(item => h_flex().h(20).flex_none().gap(7).items_center().min_w(0)
          .text_color(item.current ? t.accent : t.foreground)
          .child(icon("terminal", 12).text_color(item.current ? t.accent : t.dim))
          .child(div().min_w(0).truncate().tooltip(item.name).child(item.name))))))
      .children(entry.details.filter(([, value]) => value).map(([label, value]) => h_flex().gap(9).min_w(0)
        .child(div().w(60).flex_none().text_color(t.muted).child(label))
        .child(div().flex_1().min_w(0).truncate().tooltip(value).text_color(t.foreground).child(value))));
  }

  agentPreview(t, entry, narrow, preferences) {
    const { frame, text, error } = this.agentOutput ?? {};
    const zoom = preferences.zoom || 1;
    const availableHeight = this.outputSize?.height ?? OUTPUT_LINE_HEIGHT * 24;
    const count = Math.max(1, Math.min(TERMINAL_TAIL_ROWS, Math.floor(availableHeight / OUTPUT_LINE_HEIGHT)));
    const lines = text ? text.split("\n").slice(-count) : [];
    const message = text === null ? "Terminal output unavailable" : text === "" ? "No terminal output" : "";
    const body = frame ? terminalPicture(t, frame, preferences)
      : v_flex().absolute().inset_0().p(TERMINAL_PREVIEW_PADDING).overflow_hidden().text_color(t.foreground).text_size(12)
        .when(Boolean(message), el => el.child(div().text_color(t.muted).child(message)))
        .children(lines.map(line => div().h(OUTPUT_LINE_HEIGHT).flex_none().min_w(0).truncate().child(line)));
    const details = (!frame && text ? [...entry.details, "Text preview"] : entry.details).join(" · ");
    const tooltip = !frame && error ? `${details}\n${error}` : details;
    return v_flex().id("browse-preview-" + entry.id).flex_1().min_w(0).min_h(0).bg(t.surface)
      .when(narrow, el => el.border_t(1)).when(!narrow, el => el.border_l(1)).border_color(t.border)
      .child(h_flex().h(32).flex_none().min_w(0).pl(10).pr(4).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().tooltip(tooltip).text_color(t.muted).text_size(11).child(details))
        .child(modalButton(t, "agent-live-peek", "terminal", "Live terminal peek (p)", (_e, cx) => this.peekAgent(entry, cx))))
      .child(div().id("browse-agent-output").relative().flex_1().min_h(0).min_w(0).overflow_hidden()
        .on_size_change(({ width, height }, cx) => {
          const size = {
            width: Math.max(0, Math.floor(width / zoom) - 2 * TERMINAL_PREVIEW_PADDING),
            height: Math.max(0, Math.floor(height / zoom) - 2 * TERMINAL_PREVIEW_PADDING),
          };
          if (size.width === this.outputSize?.width && size.height === this.outputSize?.height) return;
          this.outputSize = size;
          cx.notify();
        })
        .child(body));
  }

  footer(t, isAgents) {
    const footer = h_flex().h(29).flex_none().items_center().px(10).border_t(1).border_color(t.border)
      .text_size(11).text_color(t.muted);
    if (this.mode === "command") {
      return footer.child(":").child(Input.new(this.commandInput).flex_1().min_w(0).h_full().text_color(t.foreground));
    }
    if (this.mode === "search") {
      return footer.gap(6).child("/")
        .child(Input.new(this.searchInput).flex_1().min_w(0).h_full().text_color(t.foreground).accessibility_label("Search agents"))
        .child(div().flex_none().child(this.message ?? "Enter keep match · Esc cancel"));
    }
    const navigation = `j/k move · Enter open · dd close${isAgents ? " · p live peek" : ""} · l browse · - back · Ctrl+p preview`;
    const browsing = navigation + (isAgents ? " · / search · n/N match · gs group" : " · o/O draft");
    const normal = this.draft ? "i edit · :w write · :q! discard" : browsing;
    const hint = this.mode === "insert" ? "Esc normal · :w write" : this.message ?? normal;
    return footer.child(div().flex_1().min_w(0).truncate().child(hint));
  }

  render() {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    const isAgents = this.list === "agents";
    const parent = this.parents[this.parents.length - 1];
    const rows = isAgents ? agentRows(parent) : this.spaceRows(parent);
    if (isAgents && !parent && !checking()) setAgentOrder(rows.map(row => row.id));
    if (this.draft) {
      rows.splice(draftPosition(rows, this.draft), 0, { id: DRAFT_ROW, name: this.nameInput.value() });
    }
    const found = rows.findIndex(row => this.selectedId ? row.id === this.selectedId : row.current);
    const index = found < 0 ? Math.max(0, Math.min(this.cursor, rows.length - 1)) : found;
    const selected = rows[index];
    if (this.selectedId !== selected?.id || this.cursor !== index) {
      this.selectedId = selected?.id;
      this.cursor = index;
      if (selected) this.scroll.scroll_to_item(index);
    }
    const preferences = settings();
    const narrow = this.narrow === true;
    const path = [isAgents ? "Agents" : "Spaces", ...this.parents.map(entry => entry.name)].join(" / ");
    const own = isAgents ? "square-agents" : "square-sheet-side";
    const other = isAgents ? "square-sheet-side" : "square-agents";
    const showPreview = this.previewVisible && selected && selected.id !== DRAFT_ROW;
    const matches = isAgents ? searchPattern(this.mode === "search" ? this.searchInput.value() : this.lastSearch, "giu") : null;
    const list = v_flex().id("browse-list").min_w(0).min_h(0).py(7)
      .when(!rows.length, el => el.child(div().px(12).py(4).text_color(t.muted)
        .child(parent ? "No entries" : isAgents ? "No agents reporting status" : "No spaces")))
      .children(rows.map((row, i) => isAgents
        ? this.agentListItem(t, row, rows[i - 1], i === index, matches) : this.row(t, row, i === index)));
    const content = (narrow ? v_flex() : h_flex()).flex_1().min_h(0).min_w(0);
    if (isAgents) {
      const address = showPreview ? selected.id : null;
      if (!address) this.agentOutput = null;
      else if (this.agentOutput?.address !== address) {
        const frame = this.agentFrames.get(address);
        this.agentOutput = { address, frame };
      }
      content.items_stretch().child(div().relative().min_w(0).min_h(0)
        .when(!showPreview, el => el.flex_1())
        .when(Boolean(showPreview), el => narrow ? el.flex_none().h_2_5() : el.flex_none().w_2_5())
        .child(list.absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll))
        .child(Scrollbar.vertical("browse-list").mode("hover").absolute().inset_0()));
      if (showPreview) content.child(this.agentPreview(t, selected, narrow, preferences));
    } else {
      content.child(list.flex_1().overflow_y_scrollbar().mode("hover").track_scroll(this.scroll));
      if (showPreview) content.child(this.preview(t, selected, narrow));
    }

    const headerAction = !isAgents && !parent
      ? modalButton(t, "browse-new", "plus", "Draft a space", (_e, cx) => this.editDraft(selected, false, cx))
      : null;
    const browser = modalFrame(t, {
      focus: this.focus, title: path + " /", headerAction, onDismiss: cx => this.close(cx),
    }).id("oil-browser")
      .font_family(preferences.font_family ?? "JetBrains Mono").text_size(13)
      .on_size_change(({ width }, cx) => {
        const next = width / preferences.zoom < 465;
        if (next === this.narrow) return;
        this.narrow = next;
        cx.notify();
      })
      .on_key_down((event, cx) => this.keyDown(event, cx, rows, selected))
      .on_action("mod.open:" + own, (event, cx) => {
        stop(event, cx);
        this.close(cx);
      })
      .on_action("mod.open:" + other, (event, cx) => {
        stop(event, cx);
        if (this.close(cx)) run("mod.open", { name: other });
      })
      .child(content)
      .child(this.footer(t, isAgents));

    const shortcuts = new Set(keys().filter(({ section }) => section === "global" || section === "layout:square")
      .map(({ action }) => action));
    shortcuts.delete("mod.open:" + own);
    shortcuts.delete("mod.open:" + other);
    shortcuts.delete("app.reset");
    for (const action of shortcuts) browser.on_action(action, stop);
    return browser;
  }
}
