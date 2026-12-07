import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const manifest = JSON.parse(readFileSync(new URL("./mod.json", import.meta.url), "utf8"));
const keys = JSON.parse(readFileSync(new URL("../../keys.json", import.meta.url), "utf8"));
assert.deepEqual([manifest.overlay?.width, manifest.overlay?.height], [0.8, 0.8]);
assert.equal(keys["mod:square-prefix"].tab, "square-prefix.files");

const root = "/work tree";
const windowsRoot = "C:\\work tree";
const paths = new Map([
  [root, [["d", "notes"], ["f", "1 slow.md"], ["f", "2 雪.md"], ["f", "3 binary.txt"]]],
  [root + "/notes", [["f", "inside.txt"]]],
  [windowsRoot, [["f", "inside.txt"]]],
  ["C:\\", [["d", "work tree"], ["f", "root.txt"]]],
]);
const calls = [];
const previewReads = [];
const changedText = new Map();
const liveEditors = new Set();
const editorRequests = [];
let editorBuilds = 0, now = 0;
let finishSlowRead, motionFolder, editFolder, cwd = root, platform = "linux";
let editorPanes = [], editorTabs = [];
let editorResult = { code: 0, stdout: "1" };
let linkMimeType = "text/plain; charset=utf-8";

function scratchExec(command, args, folder, env = process.env) {
  const stdout = join(folder, "stdout"), stderr = join(folder, "stderr");
  const output = openSync(stdout, "w"), errors = openSync(stderr, "w");
  let code = 0;
  try { execFileSync(command, args, { env, stdio: ["ignore", output, errors] }); }
  catch (error) { if (typeof error.status !== "number") throw error; code = error.status; }
  finally { closeSync(output); closeSync(errors); }
  return { code, stdout: readFileSync(stdout, "utf8"), stderr: readFileSync(stderr, "utf8") };
}

const host = {
  appHome: () => "/home/local/.config/herdr-app",
  checking: () => false,
  closeOverlay: id => calls.push(["close", id]),
  exec: async (command, args) => {
    if (command === "file") {
      assert.deepEqual(Array.from(args).slice(0, -1), ["-bL", "--mime", "--"]);
      return { code: 0, stdout: linkMimeType + "\n" };
    }
    if (command === "python3") {
      assert.deepEqual(Array.from(args), [host.appHome() + "/mods/square-statusline/find-nvim.py", "t42"]);
      return { code: 0, stdout: JSON.stringify({ pid: 123, socket: "/tmp/nvim.123.0" }) };
    }
    if (command === "/proc/123/exe") {
      editorRequests.push(Array.from(args));
      return editorResult;
    }
    if (editFolder && cwd === editFolder) {
      const fixture = join(editFolder, "..");
      assert.ok(args.some(value => value === editFolder || value.startsWith(editFolder + "/")));
      return scratchExec(command, args, fixture, { ...process.env, XDG_DATA_HOME: join(fixture, "data") });
    }
    const windows = platform === "windows";
    assert.equal(command, windows ? "powershell" : "sh");
    const path = windows ? args.at(-1).match(/ '([^']*)'$/)[1] : args.at(-1);
    if (motionFolder && path === motionFolder) return scratchExec(command, args, join(motionFolder, ".."));
    const entries = paths.get(path);
    const output = windows
      ? JSON.stringify(entries?.map(([kind, name]) => ({ dir: kind === "d", name })) ?? [])
      : entries ? entries.flat().join("\0") + "\0" : "";
    return { code: entries ? 0 : 1, stderr: "Folder unavailable",
      stdout: output };
  },
  focused: () => ({ pane: "pane", cwd }),
  home: () => "/home/local",
  panes: () => [{ pane: "pane", cwd }, ...editorPanes],
  props: () => ({ ...manifest.overlay.layout.content.props, overlay: "files" }),
  readTextFile: path => {
    previewReads.push(path);
    if (path.endsWith("slow.md")) return new Promise(resolve => { finishSlowRead = resolve; });
    if (path.endsWith("binary.txt")) return Promise.resolve("\0");
    return Promise.resolve(changedText.get(path) ?? "Contents of " + path);
  },
  run: (command, args) => calls.push([command, JSON.parse(JSON.stringify(args))]),
  settings: () => ({ font_family: "JetBrains Mono", font_size: 14, zoom: 1 }),
  spaces: () => [{ id: "local", machine: null, active: true, tabs: editorTabs }],
  theme: () => new Proxy({}, { get: () => "#444444" }),
  watchFolder: () => assert.fail("The modal should browse its own folder"),
  window: () => ({ platform, active: true }),
};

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

const context = vm.createContext({ Date: class extends Date { static now() { return now; } } });
const mocks = {
  "gpui-kit": { View: class {}, div: element, svg: element },
  "gpui-base": {
    v_flex: element, h_flex: element,
    EditorState: { new: options => {
      editorBuilds++;
      const code = { ...options, release() { assert.ok(liveEditors.delete(code), "Preview released twice"); } };
      liveEditors.add(code);
      return code;
    } },
    Editor: { new: code => {
      assert.ok(liveEditors.has(code), "Released previews cannot render");
      return element().code(code);
    } },
    InputState: { new: () => ({
      text: "", handlers: {}, value() { return this.text; }, set_value(value) { this.text = value; },
      set_selected_range() {}, focus() {}, release() {}, on(name, callback) { this.handlers[name] = callback; },
    }) },
    Input: { new: state => element().inputState(state) },
    Scrollbar: { vertical: id => element().scrollbar(id) },
    ScrollHandle: { new: () => ({ viewport_size: () => ({ height: 118 }), scroll_to_item() {}, release() {} }) },
  },
  herdr: host,
};
const modules = new Map();
function load(name) {
  if (!modules.has(name)) {
    const exports = mocks[name];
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

const previewTimers = new Set();
const cx = {
  focus_handle: () => ({ focus() {} }),
  notify() {},
  spawn(task) { task(cx); },
  stop_propagation() {},
  timer: { after(_delay, handler) {
    previewTimers.add(handler);
    return { cancel() { previewTimers.delete(handler); } };
  } },
};
let view = new mod.namespace.default();
view.init(null, cx);
const tick = () => new Promise(resolve => setImmediate(resolve));
async function settlePreview() {
  for (const handler of [...previewTimers]) {
    if (previewTimers.delete(handler)) handler(cx);
  }
  await tick();
}
function key(key, modifiers = {}) {
  view.render(cx).tree.on_key_down({ key, modifiers }, cx);
}
function descendants(node) {
  return [node, ...(node.children ?? []).flatMap(descendants)];
}
const rendered = () => descendants(view.render(cx).tree);
const preview = () => rendered().find(node => node.code)?.code.value;

await tick();
const openTree = rendered();
const folderPreview = openTree.find(node => node.id === "files-browser-preview");
assert.ok(folderPreview && descendants(folderPreview).includes("inside.txt"),
  "Opening the dialog should preview the selected folder");
const rows = openTree.find(node => node.id === "files-browser-list");
const listPane = openTree.find(node => node.children?.includes(rows));
assert.ok(listPane && Object.hasOwn(listPane, "w_2_5"),
  "The directory width should be set on the pane around the scroll area");
const split = openTree.find(node => node.children?.includes(listPane) && node.children.includes(folderPreview));
assert.ok(split && Object.hasOwn(split, "items_stretch"), "The split must stretch both panes to the body height");
const folderRows = descendants(folderPreview).find(node => node.id === "files-browser-preview-list");
assert.ok(Object.hasOwn(descendants(folderPreview).find(node => node.children?.includes(folderRows)), "size_full"),
  "The folder preview pane around the scroll area should fill its slot");
key("enter");
await tick();
assert.equal(preview(), "Contents of " + root + "/notes/inside.txt");
assert.ok(Object.hasOwn(rendered().find(node => node.code), "size_full"), "The file preview should fill its pane");
key("-");
await tick();
key("j");
assert.ok(!rendered().includes("Loading file…"), "Queued movement must not flash a loading message");
await settlePreview();
assert.ok(!rendered().includes("Loading file…"), "A newly started read should give the preview time to appear");
await settlePreview();
assert.ok(rendered().includes("Loading file…"), "A slow file read must show a loading message");
key("j");
await settlePreview();
assert.equal(preview(), "Contents of " + root + "/2 雪.md");
finishSlowRead("An older selection");
await tick();
assert.equal(preview(), "Contents of " + root + "/2 雪.md", "A stale read must never replace the preview");
key("p", { control: true });
assert.ok(!rendered().some(node => node.id === "files-browser-preview"));
key("p", { control: true });
await tick();
key("j");
await settlePreview();
assert.ok(rendered().includes("Binary file · no text preview"));
key("k");
await settlePreview();
key("p", { control: true });
key("enter");
assert.deepEqual(calls, [
  ["close", "files"],
  ["tab.new", { space: "local", folder: root, argv: ["nvim", "--", root + "/2 雪.md"] }],
]);
view.close();
cwd = windowsRoot;
platform = "windows";
view = new mod.namespace.default();
view.init(null, cx);
await tick();
assert.equal(preview(), "Contents of " + windowsRoot + "\\inside.txt");
key("-");
await tick();
key("j");
await settlePreview();
assert.equal(preview(), "Contents of C:\\root.txt");
key("-");
await tick();
assert.equal(preview(), "Contents of C:\\root.txt", "Parent navigation must stop at the drive root");
view.close();
console.log("Files dialog, default preview, navigation, preview races, file open, and Windows paths passed");

cwd = "/editor reuse";
platform = "linux";
const fileNames = ["1.txt", "2 O'Brien | 雪.txt"];
paths.set(cwd, fileNames.map(name => ["f", name]));
editorTabs = [{ id: "editor-tab", active: false }];
editorPanes = [
  { pane: "other-editor", tab: "other-tab", terminal: "t1", program: { key: "nvim" }, focused: true },
  { pane: "editor", tab: "editor-tab", terminal: "t42", program: { key: "nvim" } },
];
for (const [index, name] of fileNames.entries()) {
  const before = calls.length;
  view = new mod.namespace.default();
  view.init(null, cx);
  await tick();
  if (index) key("j");
  key("enter");
  key("enter");
  await tick();
  assert.deepEqual(calls.slice(before), [["close", "files"], ["pane.focus", { pane: "editor" }]],
    "Opening a file must focus the existing editor in the same space");
  assert.equal(editorRequests.length, index + 1, "Repeating Enter must not send a second request");
  const request = editorRequests.at(-1);
  assert.deepEqual(request.slice(0, 4), ["--headless", "--server", "/tmp/nvim.123.0", "--remote-expr"]);
  assert.ok(request[4].includes(JSON.stringify(["t42", 123, cwd + "/" + name]).replaceAll("'", "''")));
  view.close();
}
editorResult = { code: 1, stderr: "Editor busy" };
const callsBeforeFailedOpen = calls.length;
view = new mod.namespace.default();
view.init(null, cx);
await tick();
key("enter");
await tick();
assert.equal(calls.length, callsBeforeFailedOpen, "A failed editor request must not open another pane");
assert.ok(rendered().includes("Could not open this file in Neovim"));
view.close();
editorResult = { code: 0, stdout: "1" };
const links = load("./link.js");
await links.link(load);
await links.evaluate();
const openLink = links.namespace.handleLink;
const link = { kind: "file", path: cwd + "/" + fileNames[1], line: 42, column: 8 };
const source = { space: "local", machine: null, cwd };
const beforeLink = calls.length;
assert.equal(await openLink({ link, source }), "handled");
assert.deepEqual(calls.slice(beforeLink), [["pane.focus", { pane: "editor" }]]);
assert.ok(editorRequests.at(-1)[4].includes(JSON.stringify(["t42", 123, link.path, 42, 8]).replaceAll("'", "''")));
editorPanes = [];
editorTabs = [];
console.log("Multiple file opens reuse the Neovim pane in their own space");

assert.equal(await openLink({ link, source }), "handled");
assert.deepEqual(calls.at(-1), ["tab.new", {
  space: "local", folder: cwd, argv: ["nvim", "-c", "call cursor(42, 8)", "--", link.path],
}]);
const beforePass = calls.length;
for (const type of ["image/png; charset=binary", "inode/directory; charset=binary"]) {
  linkMimeType = type;
  assert.equal(await openLink({ link, source }), "pass");
}
assert.equal(await openLink({ link: { kind: "url", url: "https://example.com" }, source }), "pass");
assert.equal(await openLink({ link: { ...link, path: null }, source: { ...source, machine: "remote" } }), "pass");
assert.equal(calls.length, beforePass);
console.log("Text file links open at the requested position in Neovim");

cwd = "/cached previews";
platform = "linux";
paths.set(cwd, Array.from({ length: 10 }, (_, index) => ["f", `${index}.txt`]));
const firstFile = cwd + "/0.txt";
view = new mod.namespace.default();
view.init(null, cx);
await tick();
key("j");
await settlePreview();
const readsBeforeRevisit = previewReads.length;
const buildsBeforeRevisit = editorBuilds;
key("k");
const revisited = preview();
await settlePreview();
assert.equal(previewReads.length - readsBeforeRevisit, 0, "A recent preview must skip the file read");
assert.equal(editorBuilds - buildsBeforeRevisit, 0, "A recent preview must reuse its editor");
assert.equal(revisited, "Contents of " + firstFile, "Cache hits should appear immediately");

changedText.set(firstFile, "Changed on disk");
now += 2001;
key("j");
key("k");
assert.equal(preview(), "Contents of " + firstFile, "An older preview should stay visible while the file is checked");
await settlePreview();
assert.equal(preview(), "Changed on disk", "The preview must update when the file changes");

const buildsBeforeCheck = editorBuilds;
const readsBeforeCheck = previewReads.length;
now += 2001;
key("j");
key("k");
await settlePreview();
assert.deepEqual(previewReads.slice(readsBeforeCheck), [firstFile], "An older preview must check the file again");
assert.equal(editorBuilds, buildsBeforeCheck, "A check of unchanged content must reuse its editor");

let finishRefresh;
changedText.set(firstFile, new Promise(resolve => { finishRefresh = resolve; }));
key("l", { control: true });
await tick();
assert.equal(preview(), "Changed on disk", "The preview should stay visible during an explicit refresh");
finishRefresh("Refreshed on demand");
await tick();
assert.equal(preview(), "Refreshed on demand", "An explicit refresh must read the file again");

let finishReopenedRead;
paths.set("/", [["d", "cached previews"]]);
changedText.set(firstFile, new Promise(resolve => { finishReopenedRead = resolve; }));
key("-");
await tick();
key("enter");
await tick();
assert.equal(preview(), "Refreshed on demand", "Returning to a folder should reuse its cached previews");
finishReopenedRead("Refreshed on demand");
await tick();

changedText.set(firstFile, Promise.resolve(null));
key("l", { control: true });
await tick();
assert.ok(rendered().includes("This file is no longer available"), "A missing file must discard its previous preview");

for (let index = 1; index < 10; index++) {
  key("j");
  await settlePreview();
}
assert.equal(liveEditors.size, 8, "The cache must release older editors as it fills");
const readsBeforeEvictedRevisit = previewReads.length;
key("g");
key("g");
key("j");
assert.ok(!rendered().includes("Loading file…"), "Revisiting an evicted file must not flash a loading message");
await settlePreview();
assert.deepEqual(previewReads.slice(readsBeforeEvictedRevisit), [cwd + "/1.txt"]);
assert.equal(preview(), "Contents of " + cwd + "/1.txt");
view.close();
assert.equal(liveEditors.size, 0, "Closing the browser must release all cached editors");
console.log("File preview reuse during rechecks, refresh, and directory visits passed");

cwd = "/search files";
paths.set(cwd, [["d", "docs"], ["f", "a README.md"], ["f", "b todo.txt"], ["f", "c readme-readme.md"], ["f", "d İ雪 [notes].txt"]]);
paths.set(cwd + "/docs", []);
view = new mod.namespace.default();
view.init(null, cx);
await tick();
const selectedRow = () => rendered().find(node => node.id?.startsWith("files-browser-row-") && Object.hasOwn(node, "bg"))?.id;
const promptInput = () => rendered().find(node => node.inputState)?.inputState;
function highlighted(name) {
  const row = rendered().find(node => node.id === "files-browser-row-" + name);
  return descendants(row).slice(1).filter(node => node.bg).flatMap(node => node.children);
}
function searchFor(value) {
  key("/");
  const input = promptInput();
  assert.ok(input, "Slash must open the file search input");
  input.set_value(value);
  input.handlers.change({}, cx);
  return input;
}
const search = searchFor("README");
assert.equal(selectedRow(), "files-browser-row-a README.md", "Search must ignore case and select a match while typing");
assert.deepEqual(highlighted("a README.md"), ["README"], "Highlight the matching text, including its original case");
assert.deepEqual(highlighted("c readme-readme.md"), ["readme", "readme"], "Highlight every occurrence, even in an unselected row");
assert.deepEqual(highlighted("b todo.txt"), []);
await settlePreview();
assert.equal(preview(), "Contents of " + cwd + "/a README.md");
search.handlers.submit({}, cx);
assert.equal(promptInput(), undefined, "Enter must commit the match and return to the file list");
key("n");
assert.equal(selectedRow(), "files-browser-row-c readme-readme.md");
assert.deepEqual(highlighted("a README.md"), ["README"], "Committed matches stay highlighted during repeat search");
key("n");
assert.equal(selectedRow(), "files-browser-row-a README.md", "Search must wrap at the end of the list");
key("N", { shift: true });
assert.equal(selectedRow(), "files-browser-row-c readme-readme.md");
searchFor("[notes]");
assert.equal(selectedRow(), "files-browser-row-d İ雪 [notes].txt");
assert.deepEqual(highlighted("d İ雪 [notes].txt"), ["[notes]"], "Punctuation must match literally after Unicode text");
key("escape");
searchFor("todo");
assert.equal(selectedRow(), "files-browser-row-b todo.txt");
key("escape");
assert.equal(selectedRow(), "files-browser-row-c readme-readme.md", "Canceling search must restore the starting row");
assert.deepEqual(highlighted("a README.md"), ["README"], "Canceling must restore the previous highlights");
key("n");
assert.equal(selectedRow(), "files-browser-row-a README.md", "Canceling must keep the previous search");
searchFor("missing").handlers.submit({}, cx);
assert.ok(promptInput() && rendered().includes("No matching names"));
key("escape");
view.close();
console.log("Slash search, live preview, wrapped matches, and cancellation passed");

const motionFixture = mkdtempSync(join(tmpdir(), "herdr-files-motions-"));
motionFolder = join(motionFixture, "files");
try {
  mkdirSync(motionFolder);
  for (const name of ["1.txt", "2.txt", "3.txt", "4.txt", "5.txt", "6.txt", ".hidden"]) {
    writeFileSync(join(motionFolder, name), "");
  }
  cwd = motionFolder;
  platform = "linux";
  view = new mod.namespace.default();
  view.init(null, cx);
  await tick();
  assert.ok(rendered().includes("6.txt"));

  const readsBeforeBurst = previewReads.length;
  const buildsBeforeBurst = editorBuilds;
  key("j");
  await tick();
  key("j");
  await tick();
  key("j");
  await tick();
  assert.ok(rendered().some(node => node.id === "files-browser-row-4.txt" && Object.hasOwn(node, "bg")),
    "Selection must move before the preview starts");
  assert.deepEqual({ reads: previewReads.length - readsBeforeBurst, editors: editorBuilds - buildsBeforeBurst },
    { reads: 0, editors: 0 }, "Rapid movement must skip intermediate previews");
  await settlePreview();
  const selectedFile = join(motionFolder, "4.txt");
  assert.deepEqual(previewReads.slice(readsBeforeBurst), [selectedFile]);
  assert.equal(editorBuilds, buildsBeforeBurst + 1);
  assert.equal(preview(), "Contents of " + selectedFile);

  const readsBeforeHide = previewReads.length;
  key("j");
  key("p", { control: true });
  await settlePreview();
  assert.equal(previewReads.length, readsBeforeHide, "Hiding the preview must cancel a pending read");
  key("p", { control: true });
  await tick();
  assert.equal(preview(), "Contents of " + join(motionFolder, "5.txt"));

  key("G");
  await settlePreview();
  assert.equal(preview(), "Contents of " + join(motionFolder, "6.txt"));
  const readsAtEnd = previewReads.length;
  key("j");
  await settlePreview();
  assert.equal(previewReads.length, readsAtEnd, "Movement at the list boundary must keep the existing preview");
  key("g");
  key("g");
  await settlePreview();
  assert.equal(preview(), "Contents of " + join(motionFolder, "1.txt"));
  key("d", { control: true });
  await settlePreview();
  assert.equal(preview(), "Contents of " + join(motionFolder, "3.txt"));
  key("b", { control: true });
  await settlePreview();
  assert.equal(preview(), "Contents of " + join(motionFolder, "1.txt"));
  assert.ok(!rendered().includes(".hidden"));
  key("g");
  key(".");
  await tick();
  assert.ok(rendered().includes(".hidden"));
  assert.equal(preview(), "Contents of " + join(motionFolder, "1.txt"));
  writeFileSync(join(motionFolder, "7.txt"), "");
  key("l", { control: true });
  await tick();
  assert.ok(rendered().includes("7.txt"));
  key("g");
  key("?");
  assert.ok(rendered().some(node => typeof node === "string" && node.includes("gg/G")));
  const readsBeforeClose = previewReads.length;
  key("j");
  view.close();
  await settlePreview();
  assert.equal(previewReads.length, readsBeforeClose, "Closing the browser must cancel a pending preview");
} finally {
  rmSync(motionFixture, { recursive: true, force: true });
}
console.log("Vim motions, hidden files, refresh, and binding help passed");

const editFixture = mkdtempSync(fileURLToPath(new URL("../../.files-edits-test-", import.meta.url)));
editFolder = join(editFixture, "files");
try {
  mkdirSync(editFolder);
  mkdirSync(join(editFixture, "data"));
  const from = join(editFolder, "1 before.txt"), renamed = join(editFolder, "1 after.txt");
  const trashed = join(editFolder, "2 trash.txt"), fresh = join(editFolder, "3 new.txt");
  writeFileSync(from, "old content");
  writeFileSync(trashed, "trash content");
  cwd = editFolder;
  view = new mod.namespace.default();
  view.init(null, cx);
  await tick();

  function submit(value) {
    const input = rendered().find(node => node.inputState)?.inputState;
    assert.ok(input, "The file manager should open a name or command input");
    input.set_value(value);
    input.handlers.submit({}, cx);
  }
  function write() { key(":"); submit("w"); }

  key("o");
  submit("../escape.txt");
  assert.ok(rendered().includes("Enter a single file or folder name"));
  key("escape");
  key("c");
  key("w");
  submit("1 after.txt");
  await tick();
  key("j");
  key("d");
  key("d");
  await tick();
  key("o");
  submit("3 new.txt");
  key("o");
  submit("4 folder/");
  write();
  assert.ok(rendered().some(node => node.id === "files-browser-review"));
  assert.ok(existsSync(from) && existsSync(trashed) && !existsSync(renamed) && !existsSync(fresh));
  key("n");
  assert.ok(existsSync(from) && !existsSync(fresh), "Canceling review must leave the filesystem alone");
  write();
  key("y");
  await tick();
  assert.equal(readFileSync(renamed, "utf8"), "old content");
  assert.equal(readFileSync(fresh, "utf8"), "");
  assert.ok(existsSync(join(editFolder, "4 folder")));
  assert.ok(!existsSync(from) && !existsSync(trashed));
  assert.equal(readFileSync(join(editFixture, "data/Trash/files/2 trash.txt"), "utf8"), "trash content");

  key("g");
  key("g");
  key("d");
  key("d");
  await tick();
  const folder = join(editFolder, "4 folder");
  renameSync(folder, join(editFolder, "original folder"));
  mkdirSync(folder);
  write();
  key("y");
  await tick();
  assert.ok(existsSync(folder), "A replaced entry must not be sent to trash");
  assert.ok(rendered().some(node => typeof node === "string" && node.includes("changed on disk")));

  key(":");
  submit("e!");
  await tick();
  key("o");
  submit("5 earlier.txt");
  key("G");
  key("c");
  key("w");
  submit("6 collision.txt");
  await tick();
  const collision = join(editFolder, "6 collision.txt");
  writeFileSync(collision, "outside change");
  write();
  key("y");
  await tick();
  assert.equal(readFileSync(collision, "utf8"), "outside change", "A later collision must leave the destination intact");
  assert.ok(existsSync(fresh) && existsSync(join(editFolder, "5 earlier.txt")));
  write();
  assert.ok(rendered().includes("Rename  3 new.txt → 6 collision.txt"));
  assert.ok(!rendered().includes("Create  5 earlier.txt"), "A retry must contain only unapplied changes");
  view.close();
} finally {
  rmSync(editFixture, { recursive: true, force: true });
}
console.log("Staged edits, review cancellation, stale entries, and partial writes passed");
