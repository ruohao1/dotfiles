import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

let now = 0;
let active = true;
let visible = true;
let terminal = "t1";
let response = { mode: "INSERT", path: "work/file.lua" };
let promptFile = null;
let promptReads = 0;
let discovery = 0;
let redraws = 0;
const requests = [];
const context = vm.createContext({ Date: class extends Date {
  constructor() { super(now); }
  static now() { return now; }
} });
const mocks = {
  "gpui-kit": { View: class {}, div() {} },
  "gpui-base": { h_flex() {} },
  herdr: {
    appHome: () => "/tmp/herdr",
    checking: () => true,
    exec: async (command, args) => {
      if (command === "python3") {
        discovery++;
        return { code: 0, stdout: '{"pid":123,"socket":"/tmp/nvim.sock"}' };
      }
      assert.equal(command, "/proc/123/exe");
      requests.push({ at: now, owned: args.at(-1).endsWith(", 1, 0])") });
      if (response) return { code: 0, stdout: JSON.stringify(response) };
      now += 800;
      return { code: 1, stdout: "" };
    },
    focused: () => ({ pane: "p1", terminal }),
    panes: () => [{ pane: "p1", terminal, program: { key: terminal ? "nvim" : "shell" } }],
    window: () => ({ platform: "linux", visible, active }),
    readTextFile: async () => {
      promptReads++;
      return JSON.stringify(promptFile);
    },
    watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
    home() {}, nextCommand() {}, settings() {}, theme() {},
  },
};
const mod = new vm.SourceTextModule(readFileSync(new URL("./main.js", import.meta.url), "utf8"), { context });
await mod.link(name => new vm.SyntheticModule(Object.keys(mocks[name]), function() {
  for (const [key, value] of Object.entries(mocks[name])) this.setExport(key, value);
}, { context }));
await mod.evaluate();

const bar = new mod.namespace.default();
let task;
const cx = { spawn(fn) { task = fn(cx); }, notify() { redraws++; } };
bar.init(null, cx);
async function refresh(at) {
  now = at;
  task = undefined;
  bar.refresh(cx);
  await task;
}

await refresh(0);
await refresh(350);
assert.equal(requests.at(-1).owned, true);
const beforeMiss = redraws;
response = null;
await refresh(700);
assert.equal(bar.status?.data.path, "work/file.lua", "one missed reply must not replace the editor status");
assert.equal(redraws, beforeMiss);

response = { path: "work/file.lua", mode: "INSERT" };
await refresh(1750);
assert.equal(discovery, 1, "a brief timeout must reuse the connection");
assert.deepEqual(requests.at(-1), { at: 1750, owned: true }, "retry before Neovim's 1600 ms fallback");
assert.equal(redraws, beforeMiss, "equivalent editor data must not redraw the bar");

active = false;
for (let time = 2100; time <= 3850; time += 350) await refresh(time);
assert.deepEqual(requests.at(-1), { at: 3850, owned: true },
  "a visible window must renew ownership even after losing keyboard focus");
assert.equal(bar.status?.data.mode, "INSERT");
assert.equal(requests[0].owned, true, "the first contact must hide the duplicate native row");

visible = false;
await refresh(4200);
assert.equal(requests.at(-1).at, 3850, "a hidden window must stop renewing ownership");
visible = true;
active = true;
await refresh(4550);
assert.equal(requests.at(-1).owned, true);

response = null;
await refresh(6300);
assert.equal(bar.status, null, "a sustained failure must release the cached status");
response = { mode: "NORMAL", path: "work/new.lua" };
await refresh(8750);
assert.equal(discovery, 2);
assert.equal(bar.status.data.path, "work/new.lua");
terminal = null;
await refresh(9100);
assert.equal(bar.status, null, "switching to a shell must release the editor status");
console.log("A visible Herdr window owns the status row through focus loss and short editor delays");

terminal = "t2";
response = { mode: "NORMAL", path: "work/file.lua", prompt_dir: "/tmp/nvim-prompt" };
let nextRead;
cx.sleep = ms => new Promise(resolve => { nextRead = { ms, resolve }; });
await bar.poll(cx, terminal);
await new Promise(setImmediate);
assert.equal(bar.reader?.ready, true);

async function updatePrompt(parts) {
  promptFile = parts;
  assert.ok(nextRead?.ms <= 40, "prompt edits must refresh before the folder watch batches them");
  nextRead.resolve();
  await new Promise(setImmediate);
}

await updatePrompt([":", ""]);
assert.equal(bar.reader?.parts?.[0], ":");
await updatePrompt([":write", ""]);
assert.equal(bar.reader?.parts?.[0], ":write");
const beforeRepeat = redraws;
await updatePrompt([":write", ""]);
assert.equal(redraws, beforeRepeat, "an unchanged prompt must not redraw the bar");
await updatePrompt(null);
assert.equal(bar.reader?.parts, null, "the prompt must clear when command-line mode ends");

terminal = null;
const beforeBlur = promptReads;
nextRead.resolve();
await task;
assert.equal(promptReads, beforeBlur, "leaving the editor must stop prompt reads");
assert.equal(bar.reader, null);
console.log("Prompt edits reach the statusline without waiting for folder batches");
