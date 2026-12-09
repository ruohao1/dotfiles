const OUT_OF_SCOPE = new Set(["canceled", "duplicate", "triage"]);

export function issueInProjectScope(issue) {
  return !OUT_OF_SCOPE.has(issue.state.type);
}

export function indexIssues(issues) {
  const byId = new Map(issues.map(issue => [issue.id, issue]));
  const progress = new Map();
  const projectProgress = { scope: 0, started: 0, completed: 0 };
  for (const issue of issues) {
    const type = issue.state.type;
    if (issueInProjectScope(issue)) {
      projectProgress.scope += 1;
      if (type === "started") projectProgress.started += 1;
      if (type === "completed") projectProgress.completed += 1;
    }
    const parent = issue.parent?.id;
    if (!parent || parent === issue.id || !byId.has(parent)) continue;
    if (!progress.has(parent)) progress.set(parent, { completed: 0, total: 0 });
    const count = progress.get(parent);
    count.total += 1;
    if (type === "completed") count.completed += 1;
  }
  return { byId, progress, projectProgress };
}

export function outlineIssues(issues, byId, nested = true) {
  if (!nested) return issues.map(issue => ({ issue, depth: 0, reference: false }));

  const nodes = new Map(issues.map(issue => [issue.id, { issue, reference: false, children: [] }]));
  const roots = new Map();
  for (const node of nodes.values()) {
    const { issue } = node;
    const parentId = issue.parent?.id;
    if (!parentId || parentId === issue.id) {
      roots.set(issue.id, node);
      continue;
    }
    const parent = nodes.get(parentId);
    if (parent) {
      parent.children.push(node);
      continue;
    }
    const reference = byId.get(parentId);
    if (!reference) {
      roots.set(issue.id, node);
      continue;
    }
    if (!roots.has(parentId)) roots.set(parentId, { issue: reference, reference: true, children: [] });
    roots.get(parentId).children.push(node);
  }

  const rows = [];
  const seen = new Set();
  function append(root) {
    const stack = [{ node: root, depth: 0 }];
    while (stack.length) {
      const { node, depth } = stack.pop();
      if (seen.has(node.issue.id)) continue;
      seen.add(node.issue.id);
      rows.push({ issue: node.issue, reference: node.reference, depth });
      for (let index = node.children.length - 1; index >= 0; index--) {
        stack.push({ node: node.children[index], depth: depth + 1 });
      }
    }
  }
  for (const root of roots.values()) append(root);
  // An inconsistent parent cycle has no root. Its rows still belong to the group.
  for (const node of nodes.values()) if (!seen.has(node.issue.id)) append(node);
  return rows;
}
