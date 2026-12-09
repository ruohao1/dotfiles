import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const manifest = JSON.parse(readFileSync(new URL("../square-agents/mod.json", import.meta.url), "utf8"));
assert.deepEqual(manifest.overlay.layout.content, { mod: "square-sheet-side", props: { list: "agents" } });

const agent = (address, status, title, space, pinned = false) => ({
  address, status, title, space, pinned, space_name: space === "alpha" ? "Alpha" : "Beta",
  tab_name: "main", program: { name: "Codex" },
});
const agents = [
  agent("t4", "working", "Deploy", "beta"),
  agent("t2", "blocked", "Fix [CI]", "alpha"),
  agent("t3", "idle", "Check [ci]", "alpha"),
  agent("t1", "done", "Review", "beta"),
  agent("t5", "working", "Pinned agent", "alpha", true),
];
const output = new Map([["t2", ["Initial output", "   "]]]);
const paneDetails = new Map();
const reads = [], captures = [], orders = [], actions = [];
let sort = "priority", finishRead;
let panel = "agents", spaces = [];
let capture = async () => ({ code: 1 });

function element() {
  const tree = { children: [] };
  const chain = new Proxy({}, {
    get(_target, name) {
      if (name === "tree") return tree;
      return (...args) => {
        if (name === "child") tree.children.push(args[0]?.tree ?? args[0]);
        else if (name === "children") tree.children.push(...args[0].map(child => child.tree));
        else if (name === "when") {
          if (args[0]) args[1](chain);
        } else tree[name] = args[0];
        return chain;
      };
    },
  });
  return chain;
}

const mock = {
  "gpui-kit": { View: class {}, div: element, svg: path => element().svgPath(path), image: element },
  "gpui-base": {
    h_flex: element, v_flex: element, Input: { new: state => element().inputState(state) },
    InputState: { new: () => ({
      text: "", handlers: {}, value() { return this.text; }, set_value(value) { this.text = value; },
      on(event, handler) { this.handlers[event] = handler; }, focus() {}, release() {},
    }) },
    ScrollHandle: { new: () => ({ scroll_to_item(index) { scrolls.push(index); }, release() {} }) },
    Scrollbar: { vertical: id => element().scrollbar(id) },
  },
  herdr: {
    agents: () => agents.slice(), checking: () => false, closeOverlay: id => actions.push(["close", id]),
    appHome: () => "/home/local/.config/herdr-app",
    focused: () => ({ terminal: "t2" }), home: () => "/home/local", keys: () => [],
    openOverlay: spec => actions.push(["open", structuredClone(spec)]),
    panes: () => Array.from(paneDetails.values()),
    props: () => ({ list: panel, overlay: panel }), run: (command, args) => actions.push([command, structuredClone(args)]),
    spaces: () => spaces,
    setAgentOrder: order => orders.push(Array.from(order)), setShared: (_key, value) => { sort = value; },
    settings: () => ({ zoom: 1 }), shared: () => sort, terminals: () => [],
    theme: () => new Proxy({}, { get: () => "#444444" }), window: () => ({ visible: true, active: true }),
    exec: (command, args) => {
      captures.push([command, ...args]);
      return capture();
    },
    hc: args => {
      reads.push(Array.from(args));
      return new Promise(resolve => { finishRead = resolve; });
    },
    terminalRows: (address, from, count) => {
      const lines = output.get(address);
      if (!lines) return null;
      return { total: lines.length, rows: lines.slice(from, from + count).map(line => ({
        cells: Array.from(line, text => ({ text, wide: false })), wrapped: false,
      })) };
    },
  },
};
for (const name of ["layoutOptions", "machines", "watchFolder"]) {
  mock.herdr[name] = () => [];
}

let now = 0;
const context = vm.createContext({ Date: { now: () => now } });
const modules = new Map();
function load(name) {
  if (!modules.has(name)) {
    const exports = mock[name];
    modules.set(name, exports
      ? new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
      }, { context })
      : new vm.SourceTextModule(readFileSync(new URL(name, import.meta.url), "utf8"), { context }));
  }
  return modules.get(name);
}

const mod = load("./main.js");
await mod.link(load);
await mod.evaluate();
const scrolls = [], timers = [];
const cx = {
  focus_handle: () => ({ focus() {} }), notify() {}, spawn(task) { return task(cx); }, stop_propagation() {},
  timer: { every(_delay, callback) { timers.push(callback); return { cancel() {} }; } },
};
const view = new mod.namespace.default();
view.init(null, cx);
const descendants = node => [node, ...(node.children ?? []).flatMap(descendants)];
const rendered = () => descendants(view.render().tree);
const selected = () => rendered().find(node => /^browse-t\d+$/.test(node.id) && node.bg)?.id;
const groups = () => rendered().map(node => node.id).filter(id => id?.startsWith("browse-group-"));
function press(target, key, event = {}) {
  target.render().tree.on_key_down({ key, modifiers: {}, ...event }, cx);
}
function key(key, modifiers = {}) {
  press(view, key, { modifiers });
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const resizeOutput = (width, height) => rendered().find(node => node.id === "browse-agent-output")
  .on_size_change({ width, height }, cx);
async function refresh() {
  rendered();
  now += 1500;
  timers[0](cx);
  await tick();
}

assert.deepEqual(groups(), ["browse-group-pinned", "browse-group-blocked", "browse-group-done", "browse-group-idle", "browse-group-working"]);
assert.deepEqual(orders.at(-1), ["t5", "t2", "t1", "t3", "t4"]);
assert.equal(scrolls.at(-1), 1, "A section heading must not take a navigation slot");
assert.ok(!rendered().includes("Initial output"), "Wait for the styled frame before showing terminal output");
const preview = () => rendered().find(node => node.id === "browse-preview-t2");
assert.ok(!descendants(preview()).includes("Fix [CI]"), "The selected row provides the title");
assert.ok(descendants(preview()).includes("Needs you · Alpha · main · Codex"), "Keep the compact preview metadata");
output.set("t2", ["Old scrollback", "Earlier update", "Updated output"]);
resizeOutput(460, 206);
let finishFirstCapture;
capture = () => new Promise(resolve => { finishFirstCapture = resolve; });
await refresh();
assert.ok(!rendered().includes("Updated output"), "Wait for an in-flight styled capture before falling back to text");
finishFirstCapture({ code: 1, stderr: "capture: TimeoutError\n" });
capture = async () => ({ code: 1 });
await tick();
assert.ok(rendered().includes("Updated output"));
assert.ok(descendants(preview()).includes("Needs you · Alpha · main · Codex · Text preview"),
  "Label the text fallback when the painted screen is unavailable");
assert.ok(descendants(preview()).some(node => node.tooltip?.includes("Herdr Core terminal capture failed (TimeoutError)")),
  "Explain where the styled capture failed");
resizeOutput(460, 50);
assert.ok(rendered().includes("Earlier update") && !rendered().includes("Old scrollback"), "The preview must fit the newest rows in its height");
assert.equal(reads.length, 0, "An attached terminal can provide its preview without a core read");

key("/");
const input = rendered().find(node => node.inputState)?.inputState;
assert.ok(input, "Slash must open agent search");
input.set_value("[Ci]");
input.handlers.change({}, cx);
assert.equal(selected(), "browse-t3", "Searching moves to the next matching agent");
assert.ok(rendered().some(node => node.bg && node.children.includes("[CI]")), "Highlight matching text in unselected agents");
input.handlers.submit({}, cx);
key("N", { shift: true });
assert.equal(selected(), "browse-t2");
key("n");
assert.equal(selected(), "browse-t3");
key("/");
input.set_value("review");
input.handlers.change({}, cx);
assert.equal(selected(), "browse-t1");
key("escape");
assert.equal(selected(), "browse-t3");

await refresh();
assert.deepEqual(reads, [["read", "t3", "--lines", "0", "--json"]]);
key("N", { shift: true });
assert.equal(selected(), "browse-t2");
finishRead({ code: 0, stdout: JSON.stringify({ text: "Stale output" }) });
await tick();
assert.ok(!rendered().includes("Stale output"), "An old text read must not replace the current preview");

key("n");
assert.equal(selected(), "browse-t3");
await refresh();
finishRead({ code: 0, stdout: JSON.stringify({ text: "Detached terminal output" }) });
await tick();
assert.ok(rendered().includes("Detached terminal output"));
key("p", { control: true });
assert.ok(!rendered().some(node => node.id === "browse-agent-output"));
const beforeHidden = captures.length;
await refresh();
assert.equal(reads.length, 2, "A hidden preview must not read the terminal");
assert.equal(captures.length, beforeHidden, "A hidden preview must not attach an observer");
key("p", { control: true });
rendered();
await refresh();
output.set("t3", ["Attached output"]);
finishRead({ code: 0, stdout: JSON.stringify({ text: "Old screen snapshot" }) });
await tick();
assert.ok(rendered().includes("Attached output") && !rendered().includes("Old screen snapshot"));

function frame(text) {
  const [cols, rows] = captures.at(-1).slice(-2).map(Number);
  return { code: 0, stdout: JSON.stringify({
    cols, rows: [...Array.from({ length: rows - 1 }, () => []), [[text, text.length, 1]]],
    styles: { 1: { foreground: 0xffaa44, background: 0x112233, bold: true } },
  }) };
}
let finishCapture;
capture = () => new Promise(resolve => { finishCapture = resolve; });
resizeOutput(460, 206);
await refresh();
assert.equal(captures.at(-1)?.[2], "t3", "Capture the selected terminal");
assert.deepEqual(captures.at(-1)?.slice(-2), ["56", "10"], "Use the preview pane's own columns and rows");
key("N", { shift: true });
finishCapture(frame("Stale colored screen"));
await tick();
assert.ok(!rendered().includes("Stale colored screen"), "An old capture must not replace the current preview");
key("n");
capture = async () => frame("Colored screen");
await refresh();
const colored = rendered().find(node => node.children?.includes("Colored screen"));
assert.equal(colored?.text_color, "#ffaa44");
assert.equal(colored?.bg, "#112233");
assert.ok(!rendered().includes("Attached output"));
assert.ok(!rendered().some(node => typeof node === "string" && node.endsWith(" · Text preview")),
  "Remove the fallback label when a painted screen arrives");
key("N", { shift: true });
assert.ok(!rendered().includes("Colored screen"));
key("n");
assert.ok(rendered().includes("Colored screen"), "Revisiting an agent should show its cached frame immediately");
capture = async () => frame("Updated frame");
await refresh();
assert.ok(rendered().includes("Updated frame"), "Refresh the visual copy while the agent stays selected");
resizeOutput(640, 322);
capture = async () => frame("Resized frame");
timers[0](cx);
await tick();
assert.deepEqual(captures.at(-1).slice(-2), ["80", "16"], "A new preview size requires a new grid immediately");
assert.ok(rendered().includes("Resized frame"));

key("g");
key("s");
assert.deepEqual(groups(), ["browse-group-pinned", "browse-group-space:beta", "browse-group-space:alpha"]);
assert.equal(selected(), "browse-t3", "Switching group modes must keep the selected agent");

const rowText = address => descendants(rendered().find(node => node.id === "browse-" + address))
  .filter(node => typeof node === "string").join("");
paneDetails.set("t3", { terminal: "t3", branch: "cedric/isq-123-fix-preview" });
assert.ok(rowText("t3").includes("ISQ-123"), "An agent's own issue branch must provide its label");
assert.ok(rowText("t3").includes("Check [ci]"), "Keep the agent's task title visible with the issue key");
assert.ok(rowText("t2").includes("Fix [CI]") && !rowText("t2").includes("ISQ-123"), "Each agent must use its own pane's branch");
assert.ok(!descendants(rendered().find(node => node.id === "browse-preview-t3")).includes("ISQ-123"));

key("/");
input.set_value("isq-123");
input.handlers.change({}, cx);
assert.equal(selected(), "browse-t3", "Search must use the automatic issue label");
input.handlers.submit({}, cx);
const pane = paneDetails.get("t3");
pane.branch = "feature/ISQ-456-follow-up";
assert.ok(rowText("t3").includes("ISQ-456"), "Branch changes must update the label on the same agent");
pane.name = "My agent name";
assert.ok(rowText("t3").includes("My agent name"), "A manual pane name takes precedence");
pane.name = null;
pane.branch = "feature/preview-check-2026";
assert.ok(rowText("t3").includes("Check [ci]"), "Branches without a leading issue key use the task title");

assert.deepEqual(actions, [], "Previewing and searching must not send commands to agents");
assert.ok(rendered().some(node => node.id === "agent-live-peek" && typeof node.on_click === "function"));
key("p");
assert.deepEqual(actions, [["close", "agents"], ["terminal.peek", { terminal: "t3" }]],
  "Live peek must open the selected agent's native terminal");
console.log("Agent groups, search highlights, terminal previews, and Linear branch labels passed");

panel = "spaces";
spaces = [{ id: "space-1", name: "Project", folder: "/project", active: true, status: "working", tabs: [
  { id: "tab-1", name: "Agent", named: true, status: "blocked" },
] }];
const spaceView = new mod.namespace.default();
spaceView.init(null, cx);
function statusIcon(id) {
  const badge = descendants(spaceView.render().tree).find(node => node.id === "browse-status-" + id);
  assert.ok(badge, "Spaces and tabs must show a status icon");
  assert.equal(badge.tooltip, badge.accessibility_label);
  return badge.children[0];
}
const spinner = statusIcon("space-1");
assert.equal(spinner.svgPath, "mods/workspace-chrome/spinner.svg");
assert.equal(spinner.spin, 900);
spaceView.render().tree.on_key_down({ key: "l", modifiers: {} }, cx);
assert.equal(statusIcon("tab-1").svgPath, "frame/settings/bell.svg");
console.log("Space and tab rows use the agent status icons");

actions.length = 0;
press(spaceView, "d");
press(spaceView, "d", { is_held: true });
assert.deepEqual(actions, [], "Holding d must not count as dd");
press(spaceView, "D", { modifiers: { shift: true } });
press(spaceView, "d");
assert.deepEqual(actions, [], "Shift-D must break the sequence");
press(spaceView, "d");
assert.deepEqual(actions.splice(0), [
  ["close", "spaces"],
  ["open", { mod: "close-tab", modal: true, frame: "none", props: { id: "tab-1" } }],
], "dd on a tab must open its close confirmation");

const otherSpace = { id: "space-2", name: "Other", tabs: [] };
spaces.push(otherSpace);
const topSpaces = new mod.namespace.default();
topSpaces.init(null, cx);
press(topSpaces, "j");
press(topSpaces, "d");
spaces.pop();
press(topSpaces, "d");
assert.deepEqual(actions, [], "A disappearing row must not close the next space");
spaces.push(otherSpace);
press(topSpaces, "j");
press(topSpaces, "d");
press(topSpaces, "d");
assert.deepEqual(actions.splice(0), [["close", "spaces"], ["space.close", { id: "space-2" }]],
  "dd must ask Herdr to close the selected space with confirmation");

panel = "agents";
sort = "priority";
const closeAgent = new mod.namespace.default();
closeAgent.init(null, cx);
press(closeAgent, "j");
press(closeAgent, "d");
press(closeAgent, "d");
assert.equal(actions.length, 2, "dd must open confirmation without ending the agent");
assert.deepEqual(actions[0], ["close", "agents"]);
const [action, confirmation] = actions[1];
assert.equal(action, "open");
assert.equal(confirmation.mod, "confirm");
assert.deepEqual(confirmation.props.command, { name: "terminal.kill", args: { terminal: "t1" } });
console.log("Space, tab, and agent rows confirm close with dd");
