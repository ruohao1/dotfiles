import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const calls = [];
const start = { row: 3, col: 0 };
let focus = { pane: "p1", terminal: "t1", selection: null };
let scroll = { offset: 2, len: 3, from_bottom: 0 };
let app = null;
let codexFooter = "";
let agentSessions = [];
let sendCommand;
const row = { cells: [{ text: "a" }, { text: "界", wide: true }, { text: "z" }, { text: "" }] };
const context = vm.createContext({});
const bindings = {
  agents: () => agentSessions.slice(),
  checking: () => false,
  closeOverlay: id => calls.push(["close", id]),
  focused: () => focus,
  nextCommand: () => new Promise(resolve => { sendCommand = resolve; }),
  notify: () => assert.fail("copy mode could not start"),
  panes: () => [{ pane: "p1", terminal: "t1", scroll, app }],
  props: () => ({ overlay: "prefix" }),
  run(name, args) {
    calls.push([name, args ? JSON.parse(JSON.stringify(args)) : null]);
    if (name === "terminal.select") {
      const at = args.at === "cursor" ? start : args.at;
      focus.selection = { start: at, end: args.to ?? at };
    }
    if (name === "terminal.clear_selection") focus.selection = null;
  },
  shared: () => "square",
  terminalRows: (_terminal, from, count) => ({
    total: 5,
    rows: Array.from({ length: Math.min(count, 5 - from) }, (_, index) =>
      from + index === 4 && codexFooter ? { cells: [{ text: codexFooter }] } : row),
  }),
};
const host = new vm.SyntheticModule(Object.keys(bindings), function () {
  for (const [key, value] of Object.entries(bindings)) this.setExport(key, value);
}, { context });
const mod = new vm.SourceTextModule(readFileSync(new URL("./copy.js", import.meta.url), "utf8"), { context });
await mod.link(name => {
  assert.equal(name, "herdr");
  return host;
});
await mod.evaluate();
const copy = new mod.namespace.CopyMode(focus);
assert(copy.start());
assert.equal(copy.key("l"), false);
assert.equal(copy.key("l"), false);
assert.deepEqual(calls.at(-1), ["terminal.select", {
  terminal: "t1", at: { row: 3, col: 3 }, to: { row: 3, col: 3 }, mode: "cell",
}], "horizontal motion must skip the wide character's spacer cell");

copy.key("v");
copy.key("k");
assert.deepEqual(calls.at(-1), ["terminal.select", {
  terminal: "t1", at: { row: 3, col: 3 }, to: { row: 2, col: 3 }, mode: "cell",
}], "visual mode must keep the selection anchor");
copy.key("V");
assert.equal(calls.at(-1)[1].mode, "line");
assert.equal(copy.key("y"), true);
assert.equal(calls.at(-1)[0], "terminal.copy");
copy.close();
assert.deepEqual(calls.slice(-2), [
  ["terminal.clear_selection", { terminal: "t1" }],
  ["terminal.scroll", { terminal: "t1", to: "bottom" }],
]);

focus.selection = null;
const paging = new mod.namespace.CopyMode(focus);
assert(paging.start());
for (const [key, lines, row] of [["ctrl-u", -1, 2], ["pageup", -3, 0], ["pagedown", 3, 3]]) {
  const before = calls.length;
  paging.key(key);
  assert.deepEqual(calls.slice(before), [
    ["terminal.scroll", { terminal: "t1", lines }],
    ["terminal.select", { terminal: "t1", at: { row, col: 0 }, to: { row, col: 0 }, mode: "cell" }],
  ], `${key} must scroll the viewport before selecting the new row`);
}

scroll = { offset: 0, len: 3, from_bottom: 2 };
focus.selection = null;
const history = new mod.namespace.CopyMode(focus);
assert(history.start());
assert.deepEqual(calls.at(-1)[1].at, { row: 2, col: 0 });
focus = { pane: "p2", terminal: "t2", selection: null };
const before = calls.length;
assert.equal(history.key("y"), true);
assert.equal(calls.length, before, "copy must never target a different pane");

const kit = new vm.SyntheticModule(["View", "div"], function () {
  this.setExport("View", class {});
  this.setExport("div", () => ({
    size() { return this; },
    track_focus() { return this; },
    on_key_down(keyDown) { this.keyDown = keyDown; return this; },
  }));
}, { context });
const entry = new vm.SourceTextModule(readFileSync(new URL("./main.js", import.meta.url), "utf8"), { context });
const modules = { "gpui-kit": kit, herdr: host, "./copy.js": mod };
await entry.link(name => modules[name]);
await entry.evaluate();
const idle = () => new Promise(resolve => setImmediate(resolve));
const prefix = new entry.namespace.default();
focus = { pane: "p1", terminal: "t1", selection: null };
scroll = { offset: 2, len: 3, from_bottom: 0 };
app = "codex";
calls.length = 0;
const prefixContext = {
  focus_handle: () => ({ focus() {} }),
  spawn: fn => fn(),
  timer: { every() {} },
};
prefix.init(null, prefixContext);
sendCommand("copy");
await idle();
assert.deepEqual(calls.map(([name]) => name), ["square-statusline.prefix", "terminal.select", "square-statusline.copy"]);
sendCommand("copy");
await idle();
prefix.render().keyDown({ key: "y", modifiers: {} }, { stop_propagation() {} });
assert.deepEqual(calls.slice(-2), [["terminal.copy", null], ["close", "prefix"]]);
prefix.close();
assert.equal(calls.at(-1)[0], "square-statusline.normal");
assert(!calls.some(([name]) => name === "terminal.send_key"));
console.log("Prefix entry, copy navigation, selection, clipboard, and exit passed");

focus.selection = null;
scroll = null;
app = "nvim";
calls.length = 0;
const fullscreenPrefix = new entry.namespace.default();
fullscreenPrefix.init(null, prefixContext);
sendCommand("copy");
await idle();
assert.deepEqual(calls, [
  ["square-statusline.prefix", null],
  ["terminal.select", { terminal: "t1", at: "cursor" }],
  ["square-statusline.copy", null],
], "fullscreen panes must enter Herdr copy mode");
const fullscreenKey = fullscreenPrefix.render().keyDown;
fullscreenKey({ key: "pageup", modifiers: {} }, { stop_propagation() {} });
assert.equal(calls.at(-1)[0], "terminal.select");
assert(!calls.some(([name]) => name === "terminal.send_key"));
fullscreenPrefix.close();
assert.equal(calls.at(-1)[0], "square-statusline.normal");
console.log("Other fullscreen programs use Herdr's own selection");

focus.selection = null;
app = "codex";
calls.length = 0;
const transcriptPrefix = new entry.namespace.default();
transcriptPrefix.init(null, prefixContext);
sendCommand("copy");
await idle();
assert.deepEqual(calls, [
  ["square-statusline.prefix", null],
  ["terminal.send_key", { terminal: "t1", keys: "ctrl-x" }],
  ["terminal.send_key", { terminal: "t1", keys: "[" }],
  ["square-statusline.copy", null],
], "fullscreen Codex must enter its transcript selection in place");

const transcriptKey = transcriptPrefix.render().keyDown;
sendCommand("copy");
await idle();
assert.equal(calls.length, 4, "a Codex prompt must not receive the mark key before selection mode opens");
transcriptKey({ key: "pageup", modifiers: {} }, { stop_propagation() {} });
assert.deepEqual(calls.at(-1), ["terminal.send_key", { terminal: "t1", keys: "pageup" }]);
codexFooter = "v mark · enter/q close";
sendCommand("copy");
await idle();
transcriptKey({ key: "pageup", modifiers: {} }, { stop_propagation() {} });
codexFooter = "y/⌃c copy · enter copy & latest · esc clear · q close";
transcriptKey({ key: "d", modifiers: { control: true } }, { stop_propagation() {} });
transcriptKey({ key: "y", modifiers: {} }, { stop_propagation() {} });
transcriptPrefix.close();
assert.deepEqual(calls.slice(5), [
  ["terminal.send_key", { terminal: "t1", keys: "v" }],
  ["terminal.send_key", { terminal: "t1", keys: "pageup" }],
  ["terminal.send_key", { terminal: "t1", keys: "ctrl-d" }],
  ["terminal.send_key", { terminal: "t1", keys: "ctrl-insert" }],
  ["close", "prefix"],
  ["terminal.send_key", { terminal: "t1", keys: "q" }],
  ["square-statusline.normal", null],
], "paging and yank must use the same Codex selection through the entire range");
codexFooter = "";
console.log("Codex transcript selection receives mark, paging, yank, and exit in place");

const keys = JSON.parse(readFileSync(new URL("../../keys.json", import.meta.url), "utf8"));
for (const [key, name] of [["tab", "square-files"], ["g", "square-changes"]]) {
  const action = keys["mod:square-prefix"][key];
  assert.ok(action?.startsWith("square-prefix."), `${key} must have a prefix binding`);
  const panelPrefix = new entry.namespace.default();
  calls.length = 0;
  panelPrefix.init(null, prefixContext);
  sendCommand(action.slice("square-prefix.".length));
  await idle();
  assert.deepEqual(calls.slice(1), [["close", "prefix"], [`mod.open:${name}`, null]]);
}

async function assertAgentJump(key, terminal, expected) {
  const action = keys["mod:square-prefix"][key];
  assert.ok(action?.startsWith("square-prefix."), `${key} must have a prefix binding`);
  focus = { pane: "p1", terminal, selection: null };
  calls.length = 0;
  const navigator = new entry.namespace.default();
  navigator.init(null, prefixContext);
  sendCommand(action.slice("square-prefix.".length));
  await idle();
  assert.deepEqual(calls.slice(1), [
    ["close", "prefix"],
    ...(expected ? [["agent.focus", { terminal: expected }]] : []),
  ]);
}

agentSessions = [
  { address: "t1", status: "blocked" },
  { address: "t2", status: "done" },
  { address: "remote/t3", status: "blocked" },
  { address: "t4", status: "working" },
  { address: "t5", status: "blocked" },
  { address: "t6", status: "idle" },
];
await assertAgentJump("]", "t1", "remote/t3");
await assertAgentJump("[", "t1", "t5");
await assertAgentJump("]", "t5", "t1");
await assertAgentJump("[", "shell", "t5");
await assertAgentJump("]", "shell", "t1");
agentSessions = agentSessions.slice(0, 2);
await assertAgentJump("]", "t1");
agentSessions = agentSessions.slice(1);
await assertAgentJump("[", "shell");
assert.equal(keys.global["alt-down"], undefined);
assert.equal(keys.global["alt-up"], undefined);
console.log("Bracket navigation skips other states and wraps between blocked agents");
