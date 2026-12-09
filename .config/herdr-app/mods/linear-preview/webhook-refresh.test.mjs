import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

const source = await readFile(new URL("main.js", import.meta.url), "utf8");

async function panelFixture() {
  const requests = [];
  const progressRequests = [];
  const changes = [];
  const bindings = new Map([["linear.project.org.space", { id: "project" }]]);
  const modules = {
    "gpui-kit": { View: class {}, div: null, image: null, svg: null },
    "gpui-base": { Button: null, Input: null, InputState: null, ScrollHandle: null, h_flex: null, v_flex: null },
    herdr: {
      appHome: () => "/fixture",
      exec: (_command, args) => {
        assert.ok(args[3] === "issues" || args[3] === "progress");
        const request = Promise.withResolvers();
        (args[3] === "progress" ? progressRequests : requests).push(request);
        return request.promise;
      },
      window: () => ({ active: true }),
      checking: null, closeOverlay: null, notify: null, props: null,
      setShared: (key, value) => bindings.set(key, value),
      settings: null, shared: key => bindings.get(key), spaces: null, theme: null,
    },
    "./issue-outline.js": { indexIssues: null, outlineIssues: null },
    "./project-progress.js": { projectProgressCard: null },
  };
  const runtime = createContext({
    fetch: url => {
      const request = Promise.withResolvers();
      changes.push({ url: new URL(url), ...request });
      return request.promise;
    },
  });
  const entry = new SourceTextModule(source, { context: runtime });
  await entry.link(name => {
    const exports = modules[name];
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context: runtime });
  });
  await entry.evaluate();
  function makePanel(keyFingerprint = "key") {
    const panel = new entry.namespace.default();
    panel.account = { organization: { id: "org" }, keyFingerprint };
    panel.issueSearch = { focus() {}, set_value() {} };
    panel.issueScroll = { scroll_to_item() {} };
    panel.context = { project: { id: "project" }, issues: [] };
    return panel;
  }
  const cx = { spawn: fn => fn(cx), notify() {} };
  return { panel: makePanel(), makePanel, cx, changes, requests, progressRequests, bindings };
}

const cursor = value => ({ ok: true, json: async () => ({ cursor: value }) });
const emptyIssues = { code: 0, stdout: '{"issues":[]}' };

test("the initial snapshot starts after the cursor and in-flight notifications queue one refresh", async () => {
  const { panel, cx, changes, requests } = await panelFixture();
  panel.showIssues(panel.context, cx, false);
  assert.equal(requests.length, 0, "capture the webhook cursor before reading issues");
  assert.equal(changes[0].url.searchParams.get("project"), "project");
  changes[0].resolve(cursor("first"));
  await setImmediate();
  assert.equal(requests.length, 1);
  assert.equal(changes[1].url.searchParams.get("cursor"), "first");
  changes[1].resolve(cursor("second"));
  await setImmediate();
  changes[2].resolve(cursor("third"));
  await setImmediate();
  assert.equal(requests.length, 1, "do not overlap issue fetches");
  requests[0].resolve(emptyIssues);
  await setImmediate();
  assert.equal(requests.length, 2, "one catch-up fetch after the first snapshot");
  requests[1].resolve(emptyIssues);
  await setImmediate();
  changes[3].resolve(cursor("third"));
  await setImmediate();
  assert.equal(requests.length, 2, "an idle reply does not query Linear");
});

test("fallback reads issues and reconnect takes a fresh snapshot", async () => {
  const { panel, cx, changes, requests } = await panelFixture();
  panel.showIssues(panel.context, cx, false);
  assert.equal(changes.length, 1, "try the local receiver before using polling");
  changes[0].reject(new Error("receiver offline"));
  await setImmediate();
  assert.equal(requests.length, 1);
  requests[0].resolve(emptyIssues);
  await setImmediate();
  panel.watchIssues(panel.context, cx);
  assert.equal(changes[1].url.searchParams.get("cursor"), null);
  changes[1].resolve(cursor("new-generation"));
  await setImmediate();
  assert.equal(requests.length, 2);
});

test("reopening shows the same key's cached issues while a fresh request runs", async () => {
  const { panel, makePanel, cx, changes, requests } = await panelFixture();
  const space = { id: "space" };
  panel.visit(space, cx);
  changes[0].reject(new Error("receiver offline"));
  await setImmediate();
  requests[0].resolve({ code: 0, stdout: '{"issues":[{"id":"cached"}],"keyFingerprint":"key"}' });
  await setImmediate();

  const reopened = makePanel().visit(space, cx);
  assert.equal(reopened.issues[0]?.id, "cached");
  assert.equal(reopened.issuesLoaded, true);
  const differentKey = makePanel("other-key").visit(space, cx);
  assert.equal(differentKey.issues.length, 0);

  changes[1].reject(new Error("receiver offline"));
  await setImmediate();
  assert.equal(requests.length, 2);
  requests[1].resolve({ code: 0, stdout: '{"issues":[{"id":"fresh"}],"keyFingerprint":"key"}' });
  await setImmediate();
  assert.equal(reopened.issues[0]?.id, "fresh");
  assert.equal(makePanel().visit(space, cx).issues[0]?.id, "fresh");
});

test("project history and the binding's icon update independently of issue loading", async () => {
  const { panel, makePanel, cx, requests, progressRequests, bindings } = await panelFixture();
  const space = { id: "space" };
  const context = panel.visit(space, cx);
  panel.loadProgress(context, cx);
  panel.loadProgress(context, cx);
  assert.equal(progressRequests.length, 1);
  assert.equal(requests.length, 0);

  const project = { id: "project", name: "Sample", icon: "Shield", color: "#6c5ce7", scopeHistory: [3, 5] };
  progressRequests[0].resolve({ code: 0, stdout: JSON.stringify({ project, keyFingerprint: "key" }) });
  await setImmediate();
  assert.equal(context.projectHistory?.scopeHistory[1], 5);
  assert.equal(bindings.get("linear.project.org.space").icon, "Shield");
  assert.equal(bindings.get("linear.project.org.space").color, "#6c5ce7");
  assert.equal(makePanel().visit(space, cx).projectHistory?.scopeHistory[1], 5);
  assert.equal(makePanel("different-key").visit(space, cx).projectHistory, null);
});
