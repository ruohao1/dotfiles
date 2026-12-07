import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const gpui = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "gpui-kit") return { url: "data:text/javascript,export let div, PathBuilder", shortCircuit: true };
    if (specifier === "gpui-base") return { url: "data:text/javascript,export let Button, h_flex, v_flex", shortCircuit: true };
    return next(specifier, context);
  },
});
const { historySamples, progressGroups } = await import("./project-progress.js");
gpui.deregister();

const project = {
  startedAt: "2025-11-01T00:00:00Z",
  startDate: "2025-10-28",
  completedAt: "2025-11-19T12:00:00Z",
  scopeHistory: [5, 8],
  inProgressScopeHistory: [3, 1],
  completedScopeHistory: [1, 6],
};

test("weekly Started includes the completed points", () => {
  assert.deepEqual(historySamples(project), [
    { at: Date.parse("2025-11-08"), scope: 5, started: 4, completed: 1 },
    { at: Date.parse("2025-11-15"), scope: 8, started: 7, completed: 6 },
  ]);
});

test("history keeps usable values when the sample dates cannot be derived", () => {
  assert.deepEqual(historySamples({ ...project, completedAt: "2025-11-11" }).map(sample => sample.at), [null, null]);
  assert.deepEqual(historySamples({ ...project, startedAt: null }).map(sample => sample.at), [null, null]);
});

test("missing and mismatched history have no chart points", () => {
  assert.deepEqual(historySamples(null), []);
  assert.deepEqual(historySamples({ ...project, completedScopeHistory: [2] }), []);
  assert.deepEqual(historySamples({ ...project, completedScopeHistory: [2, -1] }), []);
});

const alice = { id: "alice", name: "Alice" };
const backend = { id: "backend", name: "Backend" };
const platform = { id: "platform", name: "Platform" };
const issue = (type, assignee, nodes = []) => ({ state: { type }, assignee, labels: { nodes } });
const issues = [
  issue("completed", alice, [backend, platform]),
  issue("started", alice, [backend]),
  issue("unstarted", null),
  issue("canceled", alice, [backend]),
  issue("duplicate", alice, [backend]),
  issue("triage", alice, [backend]),
];

test("assignees include unassigned issues and exclude issues outside project scope", () => {
  assert.deepEqual(progressGroups(issues, "assignees"), [
    { item: alice, total: 2, completed: 1 },
    { item: null, total: 1, completed: 0 },
  ]);
});

test("labels count an issue in each of its labels", () => {
  assert.deepEqual(progressGroups(issues, "labels"), [
    { item: backend, total: 2, completed: 1 },
    { item: platform, total: 1, completed: 1 },
    { item: null, total: 1, completed: 0 },
  ]);
});
