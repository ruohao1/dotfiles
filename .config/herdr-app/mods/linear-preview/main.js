import { View, div, image, svg } from "gpui-kit";
import { Button, Input, InputState, ScrollHandle, h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, notify, props, setShared, settings, shared, spaces, theme, window } from "herdr";
import { indexIssues, outlineIssues } from "./issue-outline.js";
import { projectProgressCard } from "./project-progress.js";

async function linear(command, id) {
  const instance = appHome();
  const args = ["-B", `${instance}/mods/linear-preview/linear.py`, instance, command];
  if (id) args.push(id);
  const result = await exec("/usr/bin/python3", args, { timeout: command === "connect" ? 600000 : 60000 });
  if (result.code !== 0) throw new Error("Could not run the local Linear connection.");
  const output = JSON.parse(result.stdout);
  if (output.error) throw Object.assign(new Error(output.error), { code: output.code });
  return output;
}

function control(t, id, label, selected, onClick) {
  return Button.new(id).tab_stop(true).flex().h(32).px(10).items_center().text_color(selected ? t.accent : t.foreground)
    .bg(selected ? t.selected : t.surface).hover(style => style.bg(t.hover)).focus(style => style.bg(t.selected))
    .accessibility_label(label).cursor_pointer().child(label).on_click(onClick);
}

function toolbarButton(t, id, label, onClick) {
  return Button.new(id).tab_stop(true).h(32).min_w(32).px(8).flex().items_center().justify_center()
    .text_size(12).text_color(t.muted).hover(style => style.bg(t.hover).text_color(t.foreground))
    .focus(style => style.bg(t.selected)).accessibility_label(label).cursor_pointer().on_click(onClick);
}

function groupTab(t, id, label, selected, onClick) {
  return toolbarButton(t, id, label, onClick).h(32).px(10).text_size(13).font_medium()
    .text_color(selected ? t.foreground : t.muted)
    .border_b_2().border_color(selected ? t.accent : "#00000000").child(label);
}

function searchField(t, input, label) {
  return h_flex().id("linear-search-field").w_full().min_w(0).h(34).px(10).gap(8).items_center()
    .bg(t.surface).border_1().border_color(t.border).on_click(() => input.focus())
    .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.muted))
    .child(Input.new(input).flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground).accessibility_label(label));
}

const CONTENT_WIDTH = 1160;
const WEBHOOK_CHANGES = "http://127.0.0.1:18762/changes";
const PROJECT_CACHE_LIMIT = 8;
const projectCache = new Map();
const STATUS_ORDER = { started: 0, unstarted: 1, triage: 2, backlog: 3, completed: 5, canceled: 6, duplicate: 7 };
const STATUS_ICONS = {
  triage: "triage", backlog: "backlog", unstarted: "todo", started: "progress",
  completed: "done", canceled: "canceled", duplicate: "canceled",
};

function cacheProject(key, update) {
  const entry = { ...projectCache.get(key), ...update };
  projectCache.delete(key);
  projectCache.set(key, entry);
  if (projectCache.size > PROJECT_CACHE_LIMIT) projectCache.delete(projectCache.keys().next().value);
}

function statusIcon(t, state) {
  let glyph = STATUS_ICONS[state.type] ?? "todo";
  if (state.type === "started" && /review/i.test(state.name)) glyph = "review";
  const color = /^#[0-9a-f]{6}$/i.test(state.color) ? state.color : t.muted;
  return svg(`mods/linear-preview/status-icons/status-${glyph}.svg`).size(14).flex_none().text_color(color);
}

function priorityIcon(t, priority) {
  const names = ["No priority", "Urgent", "High", "Medium", "Low"];
  if (!priority || !names[priority]) return div().w(14).flex_none().text_color(t.dim).tooltip(names[0]).child("⋯");
  const bars = h_flex().w(14).h(12).gap(1).flex_none().items_end().tooltip(names[priority]);
  const color = priority === 1 ? t.blocked : t.muted;
  return bars.children([3, 5, 7, 9].map((height, index) => div().w(2).h(height)
    .bg(index < 5 - priority ? color : t.border)));
}

function labelChip(t, label) {
  const color = /^#[0-9a-f]{6}$/i.test(label.color) ? label.color : t.dim;
  return h_flex().max_w(98).h(21).gap(4).px(5).flex_none().items_center().border_1().border_color(t.border)
    .child(div().size(5).flex_none().bg(color))
    .child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(label.name));
}

function assigneeBadge(t, assignee, path) {
  const name = assignee.displayName?.trim() || assignee.name?.trim();
  const label = name || "Unknown assignee";
  const badge = div().size(18).flex_none().overflow_hidden().border_1().border_color(t.border)
    .flex().items_center().justify_center().text_color(t.foreground)
    .accessibility_label(label).tooltip(label);
  if (typeof path === "string" && /^data\/linear-preview\/avatars\/[a-z\d_-]+\.png$/i.test(path)) {
    return badge.child(image(path).size_full());
  }
  const initials = name?.split(/\s+/).slice(0, 2).map(part => [...part][0]).join("").toUpperCase();
  return badge.bg(t.selected).font_semibold().text_size(9).child(initials || "?");
}

function issueDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[date.getMonth()]} ${date.getDate()}`;
}

function termScore(term, text) {
  const contiguous = text.indexOf(term);
  if (contiguous !== -1) return 100 - Math.min(contiguous, 50);
  let start;
  let next = 0;
  for (const character of term) {
    const index = text.indexOf(character, next);
    if (index === -1) return 0;
    start ??= index;
    next = index + character.length;
  }
  return Math.max(1, 40 - (next - start - term.length));
}

function findIssues(issues, query) {
  const text = query.trim().toLowerCase();
  if (!text) return issues;
  const terms = text.split(/\s+/);
  return issues.map(issue => {
    const identifier = issue.identifier.toLowerCase();
    const compactId = identifier.replaceAll("-", "");
    const title = issue.title.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (term === identifier || term === compactId) {
        score += 200;
        continue;
      }
      const match = Math.max(termScore(term, identifier), termScore(term, title));
      if (!match) return null;
      score += match;
    }
    return { issue, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score).map(match => match.issue);
}

function issueGroups(issues, grouping, matches = null) {
  const cycleTeams = new Set(issues.map(issue => issue.cycle?.team?.key).filter(Boolean));
  const groups = new Map();
  for (const issue of issues) {
    const { state, cycle } = issue;
    let title = state.name;
    let key = state.id;
    let order = STATUS_ORDER[state.type] ?? 4;
    let date = 0;
    if (grouping === "sprint") {
      key = cycle?.id ?? "none";
      title = "No sprint";
      order = 3;
      if (cycle) {
        title = cycle.name || `Sprint ${cycle.number}`;
        if (cycleTeams.size > 1 && cycle.team?.key) title += ` · ${cycle.team.key}`;
        if (cycle.isActive) title += " · Current";
        order = cycle.isActive ? 0 : cycle.isFuture ? 1 : 2;
        const start = Date.parse(cycle.startsAt) || 0;
        date = order === 2 ? -start : start;
      }
    }
    if (!groups.has(key)) groups.set(key, { key, title, order, date, team: state.team.key, issues: [] });
    groups.get(key).issues.push(issue);
  }
  const result = [...groups.values()];
  if (grouping === "status") {
    const nameCounts = new Map();
    for (const group of result) nameCounts.set(group.title, (nameCounts.get(group.title) ?? 0) + 1);
    for (const group of result) {
      if (nameCounts.get(group.title) > 1) group.title += ` · ${group.team}`;
    }
  }
  if (matches) {
    const rank = new Map(matches.map((issue, index) => [issue.id, index]));
    const byRank = (a, b) => rank.get(a.id) - rank.get(b.id);
    for (const group of result) group.issues = group.issues.filter(issue => rank.has(issue.id)).sort(byRank);
    return result.filter(group => group.issues.length).sort((a, b) => byRank(a.issues[0], b.issues[0]));
  }
  return result.sort((a, b) => a.order - b.order || a.date - b.date || a.title.localeCompare(b.title));
}

export default class LinearPanel extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.search = InputState.new({ placeholder: "Filter projects" });
    this.search.on("change", (_event, cx) => cx.notify());
    this.issueScroll = ScrollHandle.new();
    this.issueSearch = InputState.new({ placeholder: "Find issue by ID or title" });
    this.issueSearch.on("change", (_event, cx) => {
      this.issueScroll.scroll_to_item(0);
      cx.notify();
    });
    this.issueSearch.on("submit", (_event, cx) => {
      const context = this.context;
      const query = this.issueSearch.value().trim();
      if (!query || !this.account || !context?.project || context.picking) return;
      const match = findIssues(context.issues, query)[0];
      if (match) this.openUrl(match.url, cx, true);
    });
    this.account = null;
    this.authError = "";
    this.authBusy = false;
    this.context = null;
    this.avatarPaths = Object.create(null);
    this.avatarSources = new Map();
    if (checking()) return;
    this.loadAccount(cx);
    cx.timer.every(30000, cx => {
      const context = this.context;
      if (window()?.active === false || !this.account || !context?.project || context.picking || context.loading) return;
      if (!context.watch) this.watchIssues(context, cx);
      else if (context.error) this.loadIssues(context, cx);
    });
  }

  loadAccount(cx, connect = false) {
    if (this.authBusy) return;
    this.authBusy = true;
    this.authError = "";
    cx.spawn(async cx => {
      try {
        if (connect && (await linear("connect")).cancelled) return;
        this.account = await linear("account");
        this.context = null;
        const organization = this.account.organization.id;
        if (shared("linear.organizationId") !== organization) setShared("linear.organizationId", organization);
        this.loadMissingProjectIcons(cx);
      } catch (error) {
        if (error.code === "missing" || error.code === "auth") projectCache.clear();
        this.authError = error.message;
      } finally {
        this.authBusy = false;
        cx.notify();
      }
    });
  }

  updateProjectBinding(key, project) {
    const binding = shared(key);
    if (binding?.id !== project.id) return;
    const { name, icon, color } = project;
    if (binding.name === name && binding.icon === icon && binding.color === color) return;
    const updated = { ...binding, name, icon, color };
    setShared(key, updated);
    if (this.context?.key === key && this.context.project?.id === project.id) this.context.project = updated;
  }

  loadMissingProjectIcons(cx) {
    const account = this.account;
    const missing = new Map();
    for (const space of spaces()) {
      const key = `linear.project.${account.organization.id}.${space.id}`;
      const binding = shared(key);
      if (binding?.id && binding.icon === undefined) missing.set(key, binding.id);
    }
    if (!missing.size) return;
    cx.spawn(async cx => {
      try {
        const { projects } = await linear("projects");
        if (this.account !== account) return;
        const byId = new Map(projects.map(project => [project.id, project]));
        for (const [key, id] of missing) {
          const project = byId.get(id);
          if (project && shared(key)?.icon === undefined) this.updateProjectBinding(key, project);
        }
        cx.notify();
      } catch {
        // The space can use its usual marker until Linear metadata is available.
      }
    });
  }

  visit(space, cx) {
    if (!space || !this.account) return null;
    if (this.context?.space === space.id) return this.context;
    const key = `linear.project.${this.account.organization.id}.${space.id}`;
    const project = shared(key) ?? null;
    const context = { space: space.id, key, project, picking: false, issues: [], projects: [] };
    this.context = context;
    if (project) this.showIssues(context, cx);
    else this.loadProjects(context, cx);
    return context;
  }

  request(context, command, id, apply, cx) {
    const ticket = {};
    context.loading = ticket;
    context.error = "";
    const current = () => this.context === context && context.loading === ticket;
    cx.spawn(async cx => {
      try {
        const response = await linear(command, id);
        if (current()) apply(response, cx);
      } catch (error) {
        if (current()) {
          context.error = error.message;
          if (command === "issues" && error.code === "api") {
            projectCache.delete(context.cacheKey);
            context.issues = [];
            context.issuesLoaded = false;
            context.projectHistory = null;
          }
          if (error.code === "missing" || error.code === "auth") {
            projectCache.clear();
            this.account = null;
            this.authError = error.message;
          }
        }
      } finally {
        if (current()) {
          context.loading = null;
          if (command === "issues" && context.refreshPending) {
            context.refreshPending = false;
            if (!context.error) this.loadIssues(context, cx);
          }
          cx.notify();
        }
      }
    });
  }

  loadProjects(context, cx) {
    if (!context.picking) {
      context.picking = true;
      context.watch = null;
      context.refreshPending = false;
      this.search.set_value("");
    }
    this.request(context, "projects", null, ({ projects }) => { context.projects = projects; }, cx);
  }

  watchIssues(context, cx) {
    if (context.watch) return;
    const watch = {};
    context.watch = watch;
    const organization = this.account.organization.id;
    const project = context.project.id;
    const query = `organization=${encodeURIComponent(organization)}&project=${encodeURIComponent(project)}`;
    const current = () => this.context === context && context.watch === watch && this.account?.organization.id === organization;
    cx.spawn(async cx => {
      let cursor = "";
      try {
        while (current()) {
          const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
          const response = await fetch(`${WEBHOOK_CHANGES}?${query}${suffix}`);
          if (!response.ok) throw new Error("Linear webhook receiver is unavailable.");
          const { cursor: next } = await response.json();
          if (typeof next !== "string" || !next || next.length > 128) throw new Error("Invalid webhook cursor.");
          if (current() && cursor !== next) {
            // Read after obtaining the cursor so an event during the snapshot can queue a refresh.
            cursor = next;
            this.loadIssues(context, cx);
          }
        }
      } catch {
        if (!current()) return;
        context.watch = null;
        if (!cursor || window()?.active !== false) this.loadIssues(context, cx);
      }
    });
  }

  loadIssues(context, cx) {
    if (context.loading) {
      context.refreshPending = true;
      return;
    }
    this.request(context, "issues", context.project.id, ({ issues, keyFingerprint }, cx) => {
      context.issues = issues;
      context.issuesLoaded = true;
      if (context.cacheKey && keyFingerprint === this.account?.keyFingerprint) {
        cacheProject(context.cacheKey, { issues });
      }
      this.loadAvatars(issues.map(issue => issue.assignee), cx);
    }, cx);
    cx.notify();
  }

  loadProgress(context, cx) {
    if (context.progressLoading) return;
    const account = this.account;
    const id = context.project.id;
    const ticket = {};
    context.progressRequested = true;
    context.progressLoading = ticket;
    context.progressError = "";
    const current = () => this.context === context && this.account === account &&
      context.project?.id === id && context.progressLoading === ticket;
    cx.spawn(async cx => {
      try {
        const { project, keyFingerprint } = await linear("progress", id);
        if (!current()) return;
        context.projectHistory = project;
        if (context.cacheKey && keyFingerprint === account.keyFingerprint) {
          cacheProject(context.cacheKey, { history: project });
        }
        this.updateProjectBinding(context.key, project);
      } catch (error) {
        if (current()) context.progressError = error.message;
      } finally {
        if (current()) {
          context.progressLoading = null;
          cx.notify();
        }
      }
    });
  }

  loadAvatars(people, cx) {
    const pending = new Map();
    for (const person of people) {
      if (!person?.id || !person.avatarUrl || this.avatarSources.get(person.id) === person.avatarUrl) continue;
      this.avatarSources.set(person.id, person.avatarUrl);
      delete this.avatarPaths[person.id];
      pending.set(person.id, person.avatarUrl);
    }
    if (!pending.size) return;
    cx.spawn(async cx => {
      try {
        const { paths } = await linear("avatars", JSON.stringify([...pending]));
        for (const [id, path] of Object.entries(paths)) {
          if (this.avatarSources.get(id) === pending.get(id)) this.avatarPaths[id] = path;
        }
        cx.notify();
      } catch {
        for (const [id, url] of pending) if (this.avatarSources.get(id) === url) this.avatarSources.delete(id);
      }
    });
  }

  showIssues(context, cx, resetSearch = true) {
    if (resetSearch) {
      this.issueSearch.set_value("");
      this.issueScroll.scroll_to_item(0);
    }
    context.picking = false;
    context.loading = null;
    context.error = "";
    const { organization, keyFingerprint } = this.account;
    context.cacheKey = keyFingerprint ? `${keyFingerprint}/${organization.id}/${context.project.id}` : null;
    const cached = projectCache.get(context.cacheKey);
    context.projectHistory = cached?.history ?? null;
    context.progressRequested = false;
    context.progressLoading = null;
    context.progressError = "";
    if (cached?.issues) {
      context.issues = cached.issues;
      context.issuesLoaded = true;
      this.loadAvatars(cached.issues.map(issue => issue.assignee), cx);
    }
    this.watchIssues(context, cx);
    this.issueSearch.focus();
  }

  bind(context, project, cx) {
    setShared(context.key, project);
    context.project = project;
    context.issues = [];
    context.issuesLoaded = false;
    this.showIssues(context, cx);
    cx.notify();
  }

  openUrl(url, cx, dismiss = false) {
    if (!url?.startsWith("https://")) return;
    const overlay = dismiss ? props().overlay : null;
    cx.spawn(async () => {
      try {
        const result = await exec("xdg-open", [url]);
        if (result.code !== 0) throw new Error("Browser launch failed");
        if (overlay) closeOverlay(overlay);
      } catch {
        notify({ title: "Could not open link", level: "error" });
      }
    });
  }

  issueRow(t, row, groupKey, progress, showStatus) {
    const { issue, depth, reference } = row;
    const { id, identifier, title, state, pullRequests } = issue;
    const compact = this.compact === true && !reference;
    const links = reference ? [] : pullRequests;
    const labels = reference ? [] : issue.labels?.nodes ?? [];
    const assignee = reference ? null : issue.assignee;
    const date = reference ? "" : issueDate(issue.updatedAt);
    const hasPullRequests = links.length > 0;
    const openIssue = (_e, cx) => this.openUrl(issue.url, cx, true);
    const rowId = reference ? `parent-${groupKey}-${id}` : `issue-${id}`;
    const text = h_flex().w_full().min_w(0).items_center().gap(7)
      .when(depth > 0, el => el.child(h_flex().w(Math.min(depth, 4) * 13).flex_none().items_center().justify_end()
        .child(div().w(9).h(11).border_l_1().border_b_1().border_color(t.input))))
      .child(priorityIcon(t, issue.priority))
      .child(div().w(compact ? 57 : 68).flex_none().truncate().text_size(12).text_color(t.muted).child(identifier))
      .child(statusIcon(t, state))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(reference ? t.muted : t.foreground).child(title));
    const link = Button.new(rowId).tab_stop(true).flex_1().min_w(0).min_h(38).px(8).py(4)
      .when(hasPullRequests, button => button.hover(style => style.bg(t.hover)))
      .focus(style => style.bg(t.selected))
      .accessibility_label(`${identifier}, ${title}, ${state.name}, open in Linear`).cursor_pointer()
      .child(text).on_click(openIssue);
    const line = (compact ? v_flex() : h_flex().items_center()).w_full().min_w(0)
      .when(!hasPullRequests, item => item.cursor_pointer().hover(style => style.bg(t.hover)))
      .child(link);
    if (!showStatus && !hasPullRequests && !progress && !labels.length && !assignee && !date) return line;

    const metadata = h_flex().flex_none().min_w(0).items_center().flex_wrap().gap(5)
      .when(!hasPullRequests, cell => cell.on_click(openIssue));
    if (showStatus) metadata.child(div().max_w(95).flex_none().truncate().text_size(11).text_color(t.muted).child(state.name));
    if (progress) {
      const { completed, total } = progress;
      metadata.child(h_flex().h(21).gap(4).px(5).items_center().flex_none().border_1().border_color(t.border)
        .tooltip(`${completed} of ${total} project sub-issues completed`)
        .child(svg("mods/workspace-chrome/check.svg").size(11).flex_none().text_color(t.accent))
        .child(div().text_size(11).text_color(t.muted).child(`${completed}/${total}`)));
    }
    const labelLimit = compact || hasPullRequests ? 1 : 2;
    metadata.children(labels.slice(0, labelLimit).map(label => labelChip(t, label)));
    if (labels.length > labelLimit) {
      metadata.child(div().flex_none().text_size(11).text_color(t.muted)
        .tooltip(labels.slice(labelLimit).map(label => label.name).join(", ")).child(`+${labels.length - labelLimit}`));
    }
    for (const [index, pr] of links.entries()) {
      const open = (_e, cx) => this.openUrl(pr.url, cx, true);
      const badge = toolbarButton(t, `pr-${id}-${index}`, `Open pull request ${pr.label}`, open);
      metadata.child(badge.h(23).flex_none().max_w_full().px(6).bg(t.surface)
        .border_1().border_color(t.border).text_color(t.foreground).tooltip(pr.url)
        .child(h_flex().min_w(0).items_center().gap(5)
          .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none().text_color(t.accent))
          .child(div().min_w(0).truncate().child(pr.label))));
    }
    if (assignee) metadata.child(assigneeBadge(t, assignee, this.avatarPaths[assignee.id]));
    if (date) metadata.child(div().flex_none().text_size(11).text_color(t.dim)
      .tooltip(`Updated ${issue.updatedAt.slice(0, 10)}`).child(date));
    if (compact) {
      const inset = 113 + Math.min(depth, 4) * 13;
      return line.child(metadata.w_full().justify_start().pl(inset).pr(8).pb(5));
    }
    return line.child(metadata.justify_end().max_w("50%").pr(8).min_h(38).py(4));
  }

  renderIssues(t, context, grouping, gutter, { query, matches, byId, progress }) {
    if (!matches.length) {
      if (context.error && !context.issues.length) return div();
      let message = query ? "No matching issues." : "No issues in this project.";
      if (!context.issuesLoaded || (context.loading && !context.issues.length)) message = "Loading issues…";
      return div().w_full().max_w(CONTENT_WIDTH).mx_auto().px(gutter).py(22).text_color(t.muted)
        .child(message);
    }
    const showStatus = grouping === "sprint";
    const foldKey = showStatus || query ? null : `linear.folds.${this.account.organization.id}.${context.project.id}`;
    const folds = foldKey ? shared(foldKey) ?? {} : {};
    const sections = issueGroups(context.issues, grouping, query ? matches : null).map(group => {
      const state = group.issues[0].state;
      const defaultCollapsed = state.type === "completed";
      const collapsed = Boolean(foldKey) && (folds[state.id] ?? defaultCollapsed);
      const marker = showStatus
        ? svg("mods/workspace-chrome/clock.svg").size(14).flex_none().text_color(group.order === 0 ? t.accent : t.dim)
        : statusIcon(t, state);
      const heading = h_flex().min_w(0).w_full().items_center().gap(8)
        .when(Boolean(foldKey), row => row.child(svg(`mods/workspace-chrome/chevron-${collapsed ? "right" : "down"}.svg`)
          .size(12).flex_none().text_color(t.muted)))
        .child(marker)
        .child(div().min_w(0).truncate().font_medium().text_size(13).text_color(t.foreground).child(group.title))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(String(group.issues.length)));
      const section = v_flex().min_w(0).flex_none();
      if (foldKey) {
        const label = `${collapsed ? "Expand" : "Collapse"} ${group.title}`;
        const toggle = () => {
          const current = shared(foldKey) ?? {};
          setShared(foldKey, { ...current, [state.id]: !(current[state.id] ?? defaultCollapsed) });
        };
        section.child(toolbarButton(t, `status-group-${state.id}`, label, toggle).w_full().h(30).px(10)
          .bg(t.popover).justify_start().child(heading));
      } else {
        section.child(heading.h(30).flex_none().px(10).bg(t.popover));
      }
      if (!collapsed) {
        const rows = outlineIssues(group.issues, byId, !query);
        section.children(rows.map(row => this.issueRow(t, row, group.key, progress.get(row.issue.id), showStatus)));
      }
      return section;
    });
    return v_flex().flex_1().min_h(0).min_w(0).overflow_y_scrollbar().track_scroll(this.issueScroll)
      .child(div().h(1).flex_none()) // The scroll handle reveals the first child to return to the top.
      .child(v_flex().flex_none().w_full().max_w(CONTENT_WIDTH).mx_auto().px(gutter).py(12).gap(6).children(sections));
  }

  renderPicker(t, context, gutter) {
    const filter = this.search.value().trim().toLowerCase();
    const projects = context.projects.filter(project => project.name.toLowerCase().includes(filter));
    const picker = v_flex().flex_1().min_h(0).w_full().max_w(CONTENT_WIDTH).mx_auto().gap(12).px(gutter).py(16)
      .child(div().font_semibold().child("Choose a Linear project for this space"))
      .child(searchField(t, this.search, "Filter projects").flex_none());
    if (!projects.length) picker.child(div().text_color(t.muted).child(context.loading ? "Loading projects…" : "No matching projects."));
    return picker.child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().gap(4)
      .children(projects.map(project => toolbarButton(t, project.id, project.name, (_e, cx) => this.bind(context, project, cx))
        .h(40).px(12).justify_start().bg(t.popover).text_color(t.foreground).text_size(14)
        .child(div().truncate().child(project.name)))));
  }

  issueFilters(t, context) {
    const groupKey = `linear.group.${this.account.organization.id}.${context.project.id}`;
    const hasSprints = context.issues.some(issue => Boolean(issue.cycle));
    const grouping = hasSprints && shared(groupKey) === "sprint" ? "sprint" : "status";
    const query = this.issueSearch.value().trim();
    const matches = findIssues(context.issues, query);
    const controls = h_flex().flex_none().min_w(0).gap(10).items_center();
    if (hasSprints) {
      controls.child(h_flex().gap(2).items_center()
        .child(groupTab(t, "group-status", "Status", grouping === "status", () => setShared(groupKey, "status")))
        .child(groupTab(t, "group-sprint", "Sprint", grouping === "sprint", () => setShared(groupKey, "sprint"))));
    }
    const total = context.issues.length;
    if (query || total) {
      const label = `${total} ${total === 1 ? "issue" : "issues"}`;
      if (this.compact) controls.child(div().flex_1());
      controls.child(div().text_size(12).text_color(t.muted).child(query ? `${matches.length} of ${label}` : label));
    }
    return { grouping, query, matches, controls: hasSprints || query || total ? controls : null };
  }

  renderProject(t, context, gutter, { showProgress, filters }, cx) {
    const index = indexIssues(context.issues);
    let issuePane;
    if (filters) {
      const { grouping, query, matches } = filters;
      issuePane = v_flex().flex_1().min_h(0).min_w(0);
      if (context.error) issuePane.child(div().px(gutter).py(8).text_color(t.blocked).whitespace_normal().child(context.error));
      issuePane.child(this.renderIssues(t, context, grouping, gutter, { ...index, query, matches }));
    }
    if (!showProgress) return issuePane;
    if (!context.progressRequested) this.loadProgress(context, cx);
    const issues = context.issuesLoaded ? context.issues : null;
    const counts = issues ? index.projectProgress : null;
    const card = projectProgressCard(t, context.projectHistory, issues, counts, {
      mode: context.progressMode ?? "assignees",
      setMode: (mode, cx) => {
        context.progressMode = mode;
        cx.notify();
      },
      assigneeBadge: assignee => assigneeBadge(t, assignee, this.avatarPaths[assignee.id]),
      loading: Boolean(context.progressLoading),
      error: context.progressError,
    });
    const progress = v_flex().id("linear-project-progress-scroll").flex_1().min_h(0).min_w(0)
      .bg(t.surface).overflow_y_scrollbar().child(card);
    if (!this.wide) return progress;
    const rail = v_flex().w(310).flex_none().min_h(0).border_l_1().border_color(t.border).child(progress);
    return h_flex().flex_1().min_h(0).min_w(0).items_stretch()
      .child(issuePane).child(rail);
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(space => space.active);
    const context = this.visit(space, cx);
    const gutter = this.compact ? 12 : 18;
    const hasProject = Boolean(context?.project && !context.picking);
    const showProgress = hasProject && Boolean(context.showProgress ?? this.wide);
    const filters = hasProject && (!showProgress || this.wide) ? this.issueFilters(t, context) : null;
    const title = context?.project?.name ?? "Linear";
    const breadcrumb = space?.name;
    const heading = div().min_w(0).truncate().font_semibold().text_color(t.foreground).text_size(17).child(title);
    const titleArea = h_flex().min_w(0).gap(8).items_center();
    if (filters) titleArea.flex_initial().max_w("32%");
    else titleArea.flex_1();
    if ((!filters || !this.compact) && breadcrumb && breadcrumb.toLowerCase() !== title.toLowerCase()) {
      titleArea.child(div().max_w("36%").min_w(0).text_size(13).text_color(t.muted).truncate().tooltip(breadcrumb).child(breadcrumb))
        .child(svg("mods/workspace-chrome/chevron-right.svg").size(12).flex_none().text_color(t.muted));
    }
    if (hasProject) {
      titleArea.child(toolbarButton(t, "project", `Change Linear project, ${title}`, (_e, cx) => {
        this.loadProjects(context, cx);
        cx.notify();
      }).justify_start().max_w_full().min_w(0).px(2).tooltip("Change project")
        .child(h_flex().min_w(0).items_center().gap(6).child(heading)
          .child(svg("mods/workspace-chrome/chevron-down.svg").size(13).flex_none())));
    } else titleArea.child(heading);
    const header = h_flex().flex_none().w_full().min_w(0)
      .when(!hasProject, row => row.max_w(CONTENT_WIDTH).mx_auto())
      .h(48).px(gutter).gap(8).items_center()
      .child(svg("mods/workspace-chrome/layers.svg").size(17).flex_none().text_color(t.accent))
      .child(titleArea);
    if (filters) {
      header.child(searchField(t, this.issueSearch, "Find issues by ID or title").flex_1());
      if (!this.compact && filters.controls) header.child(filters.controls);
    }
    if (hasProject) {
      const label = showProgress ? "Hide project progress" : "Show project progress";
      header.child(toolbarButton(t, "project-progress-toggle", label, (_e, cx) => {
        context.showProgress = !showProgress;
        if (showProgress && !this.wide) this.issueSearch.focus();
        cx.notify();
      }).w(32).px(0).selected(showProgress).text_color(showProgress ? t.accent : t.muted)
        .bg(showProgress ? t.selected : t.raised).border_1().border_color(t.border).tooltip(label)
        .child(svg("mods/workspace-chrome/panel-right.svg").size(15)));
    }
    if (context) {
      const loading = context.loading;
      const refreshLabel = loading ? "Refreshing…" : "Refresh";
      const icon = loading ? svg("mods/workspace-chrome/spinner.svg").size(15).spin(900)
        : svg("frame/settings/refresh.svg").size(15);
      header.child(toolbarButton(t, "refresh", refreshLabel, (_e, cx) => {
        if (loading) return;
        if (context.picking) {
          this.loadProjects(context, cx);
          cx.notify();
        } else {
          this.loadIssues(context, cx);
          if (showProgress) this.loadProgress(context, cx);
        }
      }).w(32).px(0).bg(t.raised).border_1().border_color(t.border).tooltip(refreshLabel).child(icon));
    }
    const toolbar = v_flex().flex_none().bg(t.popover).child(header);
    if (filters) {
      toolbar.border_b_1().border_color(t.border);
      if (this.compact && filters.controls) toolbar.child(filters.controls.px(gutter).pb(4));
    }
    const zoom = Number(settings().zoom) || 1;
    const root = v_flex().id("linear-panel").track_focus(this.handle).size_full().min_h(0).min_w(0)
      .overflow_hidden().border_1().border_color(t.input).bg(t.canvas).text_color(t.foreground).text_size(13)
      .on_size_change(({ width }, cx) => {
        const logicalWidth = width / zoom;
        const compact = logicalWidth < 620;
        const wide = logicalWidth >= 980;
        if (compact === this.compact && wide === this.wide) return;
        this.compact = compact;
        this.wide = wide;
        cx.notify();
      }).child(toolbar);

    if (this.authBusy) return root.child(div().p(14).child("Checking Linear access…"));
    if (!this.account) {
      const setup = v_flex().p(14).gap(8)
        .child(div().font_semibold().child("Connect to Linear"))
        .child(div().text_color(t.muted).whitespace_normal().child(this.authError || "Use a Linear key with Read access. Ubuntu Keyring stores the key."));
      return root.child(setup.child(h_flex().gap(8)
        .child(control(t, "connect", "Enter API key", false, (_e, cx) => { this.loadAccount(cx, true); cx.notify(); }))
        .child(control(t, "retry-account", "Retry", false, (_e, cx) => { this.loadAccount(cx); cx.notify(); }))
        .child(control(t, "key-settings", "Linear key settings", false, (_e, cx) =>
          this.openUrl("https://linear.app/settings/account/security", cx)))));
    }
    if (!context) return root.child(div().p(14).child("Open a Herdr space to link a Linear project."));
    if (!context.picking) return root.child(this.renderProject(t, context, gutter, { showProgress, filters }, cx));
    if (context.project) {
      root.child(h_flex().w_full().max_w(CONTENT_WIDTH).mx_auto().px(gutter)
        .child(toolbarButton(t, "project", "Back to issues", (_e, cx) => {
          this.showIssues(context, cx, false);
          cx.notify();
        }).child("Back to issues")));
    }
    if (context.error) root.child(div().w_full().max_w(CONTENT_WIDTH).mx_auto().px(gutter).py(8)
      .text_color(t.muted).whitespace_normal().child(context.error));
    return root.child(this.renderPicker(t, context, gutter));
  }
}
