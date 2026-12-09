import { View, div } from "gpui-kit";
import { agents, checking, closeOverlay, focused, nextCommand, notify, props, run, shared } from "herdr";
import { CopyMode } from "./copy.js";

const actions = {
  agents: "mod.open:square-agents",
  spaces: "mod.open:square-sheet-side",
  files: "mod.open:square-files",
  changes: "mod.open:square-changes",
  linear: "mod.open:linear-preview",
};

export default class SquarePrefix extends View {
  init(_props, cx) {
    const options = props() ?? {};
    this.overlay = options.overlay;
    if (checking() || !this.overlay) return;

    this.square = shared("layout") === "square";
    this.source = focused();
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (this.square) run("square-statusline.prefix");
    cx.spawn(async () => {
      while (!this.closed) this.command(await nextCommand());
    });
    cx.timer.every(150, () => {
      if (this.copy && (!this.copy.matches() || shared("layout") !== "square")) this.finish();
    });
  }

  command(command) {
    if (this.closed) return;
    if (this.copy) {
      if (command === "forward" || (command === "copy" && this.copy.key("v"))) this.finish();
    } else if (command === "copy" && this.square) {
      const copy = new CopyMode(this.source);
      if (copy.start()) {
        this.copy = copy;
        run("square-statusline.copy");
      } else {
        notify({ title: "Copy mode", body: "Focus a terminal pane to copy its scrollback." });
        this.finish();
      }
    } else {
      this.finish(command);
    }
  }

  finish(command) {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(this.overlay);

    const terminal = this.source?.shown ?? this.source?.terminal;
    if (command === "forward" && terminal) {
      run("terminal.send_key", { terminal, keys: "alt-space" });
    } else if (command === "next" || command === "prev") {
      const list = agents();
      if (command === "prev") list.reverse();
      const current = terminal ?? this.source?.agent;
      const index = list.findIndex(agent => agent.address === current);
      const needsInput = agent => agent.status === "blocked";
      const next = list.slice(index + 1).find(needsInput)
        ?? list.slice(0, Math.max(index, 0)).find(needsInput);
      if (next) run("agent.focus", { terminal: next.address });
    } else if ((this.square || command === "linear") && Object.hasOwn(actions, command)) {
      run(actions[command]);
    }
  }

  close() {
    this.closed = true;
    this.copy?.close();
    if (this.square && shared("layout") === "square") run("square-statusline.normal");
  }

  render() {
    const capture = div().size(1);
    if (!this.handle) return capture;
    return capture.track_focus(this.handle).on_key_down((event, cx) => {
      cx.stop_propagation();
      if (!this.copy) return this.finish();
      const { control, shift, alt, platform } = event.modifiers;
      if (alt || platform) return;
      const key = event.key.toLowerCase();
      const input = control ? `ctrl-${key}`
        : shift && (key === "v" || key === "g") ? key.toUpperCase() : (event.key_char || key);
      if (this.copy.key(input)) this.finish();
    });
  }
}
