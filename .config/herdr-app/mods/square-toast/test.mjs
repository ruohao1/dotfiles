import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const calls = [];
let options;
let checking = false;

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
  "gpui-kit": { View: class {}, div: node, image: node },
  "gpui-base": { h_flex: node, v_flex: node },
  herdr: {
    checking: () => checking,
    closeOverlay: id => calls.push(["close", id]),
    openOverlay: spec => calls.push(["open", JSON.parse(JSON.stringify(spec))]),
    props: () => options,
    run: (name, args) => calls.push([name, args]),
    theme: () => ({ border: "border", popover: "#282936", hover: "#ffffff0e" }),
  },
};
const context = vm.createContext({});
const mod = new vm.SourceTextModule(readFileSync(new URL("./main.js", import.meta.url), "utf8"), { context });
await mod.link(name => new vm.SyntheticModule(Object.keys(mocks[name]), function () {
  for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value);
}, { context }));
await mod.evaluate();

const notice = {
  title: "Agent ready",
  body: "First line\nSecond line",
  level: "warning",
  timeout: 9000,
  icon: "icons/codex.svg",
  action: { name: "agent.focus", args: { address: "t1" } },
};
function mount(p) {
  options = p;
  const toast = new mod.namespace.default();
  toast.init();
  return toast.render().tree;
}

mount({ ...notice, overlay: "original" });
const [[command, spec], close] = calls.splice(0);
assert.equal(command, "open");
assert.equal(spec.kind, "toast");
assert.equal(spec.frame, "none");
assert.equal(spec.mod, "square-toast");
assert.ok(spec.height > 72);
assert.deepEqual(spec.notification, { ...notice, squareFrame: true });
assert.deepEqual(close, ["close", "original"]);

const surface = mount({ ...spec.notification, overlay: "square" });
assert.deepEqual(calls, [], "The square toast must not open another overlay");
assert.equal(surface.bg, "#282936");
assert.equal(surface.hover, undefined, "Hover must leave the solid backdrop in place");
const [card] = surface.children;
const hoverStyle = node();
card.hover(hoverStyle);
assert.equal(hoverStyle.tree.bg, "#ffffff0e");
assert.equal(card.rounded, undefined);
assert.equal(card.border_color, "border");
assert.equal(card.children[1].children[1].children[0], notice.body);
card.on_click();
assert.deepEqual(calls.splice(0), [[notice.action.name, notice.action.args], ["close", "square"]]);

const [login] = mount({ body: "machine needs login; run hc machine login machine", squareFrame: true, overlay: "login" }).children;
const copy = login.children[1].children[1].children[1];
copy.on_click(null, {
  stop_propagation: () => calls.push(["stop"]),
  write_to_clipboard: value => calls.push(["copy", value]),
  notify() {},
});
assert.deepEqual(calls.splice(0), [["stop"], ["copy", "hc machine login machine"]]);

checking = true;
mount({ ...notice, overlay: "check" });
assert.deepEqual(calls, [], "Checking the mod must not open any overlays");
console.log("Square notifications keep their solid backdrop on hover and preserve their actions");
