import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const calls = [];
const space = { name: "Project", active: true, tabs: [] };
let options;
function node() {
  const tree = { children: [] };
  const builder = new Proxy({}, { get(_, method) {
    if (method === "tree") return tree;
    return (...args) => {
      if (method === "child") tree.children.push(args[0]?.tree ?? args[0]);
      else if (method === "when") { if (args[0]) args[1](builder); }
      else tree[method] = args[0];
      return builder;
    };
  } });
  return builder;
}
const mocks = {
  "gpui-kit": { View: class {}, div: node },
  "gpui-base": { h_flex: node, v_flex: node },
  herdr: {
    closeOverlay: id => calls.push(["dismiss", id]),
    props: () => options,
    run: (command, args) => calls.push([command, JSON.parse(JSON.stringify(args))]),
    spaces: () => [space],
    theme: () => ({}),
  },
};
const context = vm.createContext({});
const mod = new vm.SourceTextModule(readFileSync(new URL("./main.js", import.meta.url), "utf8"), { context });
await mod.link(name => new vm.SyntheticModule(Object.keys(mocks[name]), function () {
  for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value);
}, { context }));
await mod.evaluate();

const editor = { id: "editor", name: "Editor", named: true, active: true };
const shell = { id: "shell", name: "Shell", named: true, active: false };
function open(id) {
  options = { overlay: "close-tab", id };
  const dialog = new mod.namespace.default();
  dialog.init(null, { focus_handle: () => ({ focus() {} }) });
  return dialog.render().tree;
}
function key(dialog, key, is_held = false) {
  dialog.on_key_down({ key, is_held, modifiers: {} }, { stop_propagation() {} });
}

space.tabs = [editor, shell];
const cancel = open();
assert.match(cancel.children[0].children[0], /Editor/);
assert.deepEqual(calls, [], "opening the dialog must leave the tab running");
key(cancel, "escape");
assert.deepEqual(calls.splice(0), [["dismiss", "close-tab"]]);

const background = open("shell");
key(background, "enter", true);
assert.deepEqual(calls, [], "holding Enter in the tab menu must not confirm the next dialog");
key(background, "enter");
assert.deepEqual(calls.splice(0), [["dismiss", "close-tab"], ["tab.close", { id: "shell", confirmed: false }]]);

space.tabs = [editor];
const last = open();
assert.match(last.children[1].children[0], /closes the space/);
key(last, "enter");
assert.deepEqual(calls.splice(0), [["dismiss", "close-tab"], ["tab.close", { id: "editor", confirmed: true }]]);

space.tabs = [editor, shell];
const vanished = open("shell");
space.tabs = [editor];
key(vanished, "enter");
assert.deepEqual(calls, [["dismiss", "close-tab"]], "a vanished target must not close the active tab");
console.log("Tab close confirms the selected tab, allows cancellation, and warns before closing a space");
