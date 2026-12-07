import assert from "node:assert/strict";
import { indexIssues, outlineIssues } from "./issue-outline.js";

const issue = (id, type, parent) => ({ id, state: { type }, parent: parent ? { id: parent } : null });
const parent = issue("parent", "completed");
const active = issue("active", "started", parent.id);
const nested = issue("nested", "started", active.id);
const done = issue("done", "completed", parent.id);
const outsideProject = issue("outside-project", "started", "unknown-parent");
const { byId, progress } = indexIssues([parent, active, nested, done, outsideProject]);
const shape = rows => rows.map(({ issue, depth, reference }) => [issue.id, depth, reference]);

assert.deepEqual(progress.get(parent.id), { completed: 1, total: 2 });
assert.deepEqual(shape(outlineIssues([nested, active, outsideProject], byId)), [
  [parent.id, 0, true], [active.id, 1, false], [nested.id, 2, false], [outsideProject.id, 0, false],
]);
assert.deepEqual(shape(outlineIssues([done, parent], byId)), [[parent.id, 0, false], [done.id, 1, false]]);
assert.deepEqual(shape(outlineIssues([nested, active], byId, false)), [[nested.id, 0, false], [active.id, 0, false]]);

const cycle = [issue("a", "started", "b"), issue("b", "started", "a")];
assert.deepEqual(outlineIssues(cycle, indexIssues(cycle).byId).map(row => row.issue.id), ["a", "b"]);

const projectIssues = [
  parent, active, nested, done, outsideProject, issue("todo", "unstarted"), issue("later", "backlog"),
  issue("canceled", "canceled"), issue("duplicate", "duplicate"), issue("triage", "triage"),
];
assert.deepEqual(indexIssues(projectIssues).projectProgress, { scope: 7, started: 3, completed: 2 });
assert.deepEqual(indexIssues([]).projectProgress, { scope: 0, started: 0, completed: 0 });
