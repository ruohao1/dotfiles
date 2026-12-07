import { div, PathBuilder } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { issueInProjectScope } from "./issue-outline.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const METRICS = [["Scope", "scope", "muted"], ["Started", "started", "working"], ["Completed", "completed", "done"]];

export function historySamples(project) {
  if (!project) return [];
  const { scopeHistory, inProgressScopeHistory, completedScopeHistory } = project;
  if (!Array.isArray(scopeHistory) || !Array.isArray(inProgressScopeHistory) || !Array.isArray(completedScopeHistory)) return [];
  const count = scopeHistory.length;
  if (inProgressScopeHistory.length !== count || completedScopeHistory.length !== count) return [];

  const start = Date.parse(project.startedAt ?? "");
  const end = Date.parse(project.completedAt ?? "");
  const lastPossible = Number.isFinite(end) ? Math.min(Date.now(), end) : Date.now();
  const hasDates = Number.isFinite(start) && start + WEEK * count <= lastPossible;
  const samples = [];
  for (let index = 0; index < count; index++) {
    const scope = scopeHistory[index];
    const active = inProgressScopeHistory[index];
    const completed = completedScopeHistory[index];
    if (![scope, active, completed].every(value => Number.isFinite(value) && value >= 0)) return [];
    const at = hasDates ? start + WEEK * (index + 1) : null;
    samples.push({ at, scope, started: active + completed, completed });
  }
  return samples;
}

export function progressGroups(issues, mode) {
  const groups = new Map();
  for (const issue of issues) {
    if (!issueInProjectScope(issue)) continue;
    const items = mode === "labels" ? issue.labels?.nodes ?? [] : [issue.assignee];
    for (const item of items.length ? items : [null]) {
      const key = item?.id ?? item?.name ?? null;
      const group = groups.get(key) ?? { item: item ?? null, total: 0, completed: 0 };
      group.total++;
      if (issue.state.type === "completed") group.completed++;
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

function sampleDate(sample, index, year = false) {
  if (sample.at === null) return `Week ${index + 1}`;
  const date = new Date(sample.at);
  const short = `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
  return year ? `${short}, ${date.getUTCFullYear()}` : short;
}

function historyChart(t, samples) {
  const middleTick = Math.max(1, Math.ceil(samples.reduce((max, point) =>
    Math.max(max, point.scope, point.started, point.completed), 0) / 2));
  const ceiling = middleTick * 2;
  const height = 108;
  const y = value => `${(1 - value / ceiling) * 100}%`;
  const ticks = [ceiling, middleTick, 0];
  const verticalAxis = div().relative().w(32).h(height).flex_none().children(ticks.map(tick =>
    div().absolute().top(y(tick)).right(6).mt(-7).text_size(10).line_height("14px").text_color(t.muted).child(String(tick))));
  const plot = div().relative().h(height).flex_1().min_w(0).children(ticks.map(tick =>
    div().absolute().top(y(tick)).left(0).w_full().h(1).bg(t.border)));
  const last = samples.length - 1;
  for (const [, metric, tone] of METRICS) {
    const path = PathBuilder.stroke(1.7);
    path.move_to(last ? "0%" : "49%", y(samples[0][metric]));
    if (last) {
      samples.slice(1).forEach((sample, index) => path.line_to(`${(index + 1) / last * 100}%`, y(sample[metric])));
    } else {
      path.line_to("51%", y(samples[0][metric]));
    }
    plot.child(window.paint_path(path.build(), t[tone]).absolute().top(0).left(0).size_full());
  }
  plot.child(h_flex().absolute().top(0).left(0).size_full().children(samples.map((sample, index) => {
    const label = [sampleDate(sample, index, true), ...METRICS.map(([title, key]) => `${title} ${sample[key]} points`)].join(" · ");
    return div().flex_1().h_full().flex_grow(last && (index === 0 || index === last) ? 0.5 : 1)
      .role("label").tooltip(label).accessibility_label(label);
  })));
  const differentYears = samples[0].at !== null && new Date(samples[0].at).getUTCFullYear() !== new Date(samples[last].at).getUTCFullYear();
  const dates = h_flex().pl(32).text_size(10).line_height("14px").text_color(t.muted);
  if (last) {
    dates.justify_between().child(sampleDate(samples[0], 0, differentYears)).child(sampleDate(samples[last], last, differentYears));
  } else {
    dates.justify_center().child(sampleDate(samples[0], 0));
  }
  return v_flex().min_w(0).px(10).pt(10).pb(8).gap(8).role("group")
    .accessibility_label("Weekly project history in estimate points")
    .child(h_flex().justify_between().gap(4).text_size(11).text_color(t.muted)
      .child("Weekly history").child("Estimate points"))
    .child(h_flex().min_w(0).child(verticalAxis).child(plot))
    .child(dates);
}

function issueMetrics(t, counts) {
  return h_flex().min_w(0).border_b_1().border_color(t.border).children(METRICS.map(([label, key, tone], index) =>
    v_flex().flex_1().min_w(0).px(10).py(7).gap(3)
      .when(index > 0, cell => cell.border_l_1().border_color(t.border))
      .accessibility_label(`${label}, ${counts[key]} ${counts[key] === 1 ? "issue" : "issues"}`)
      .child(h_flex().min_w(0).gap(5).items_center()
        .child(div().w(8).h(2).flex_none().bg(t[tone]))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(label)))
      .child(div().font_semibold().text_size(18).line_height("22px").truncate().child(String(counts[key])))));
}

function note(t, label) {
  return div().px(10).py(8).text_size(12).line_height("17px").text_color(t.muted).whitespace_normal().child(label);
}

function issueBreakdown(t, issues, { mode, setMode, assigneeBadge }) {
  const byLabel = mode === "labels";
  const panel = v_flex().min_w(0).border_t_1().border_color(t.border);
  const groups = progressGroups(issues, mode);
  if (!groups.length) return panel.child(note(t, "No issues in scope."));
  panel.child(h_flex().h(30).min_w(0).border_b_1().border_color(t.border).role("group")
    .accessibility_label("Group issue progress")
    .children([["assignees", "Assignees"], ["labels", "Labels"]].map(([key, label]) => {
      const selected = key === mode;
      return Button.new(`linear-progress-${key}`).tab_stop(true).selected(selected).flex_1().min_w(0).h_full()
        .px(8).text_size(12).border_b_2().border_color(selected ? t.accent : "#00000000")
        .bg(selected ? t.selected : t.surface).text_color(selected ? t.foreground : t.muted)
        .hover(style => style.bg(t.hover)).focus(style => style.bg(t.selected))
        .cursor_pointer().accessibility_label(`Show progress by ${label.toLowerCase()}`)
        .child(label).on_click((_event, cx) => setMode(key, cx));
    })));
  return panel.child(v_flex().min_w(0).px(10).py(5).children(groups.map(({ item, completed, total }) => {
    const label = byLabel ? item?.name ?? "No label"
      : item ? item.displayName?.trim() || item.name?.trim() || "Unknown assignee" : "Unassigned";
    const color = /^#[0-9a-f]{6}$/i.test(item?.color) ? item.color : t.muted;
    const marker = byLabel ? h_flex().w(18).flex_none().items_center().justify_center().child(div().size(8).bg(color))
      : item ? assigneeBadge(item)
        : div().size(18).flex_none().flex().items_center().justify_center().border_1().border_color(t.border)
          .text_color(t.muted).child("–");
    return h_flex().min_w(0).h(26).items_center().gap(7)
      .accessibility_label(`${label}, ${completed} of ${total} issues completed`)
      .child(marker)
      .child(div().flex_1().min_w(0).text_size(12).truncate().tooltip(label).child(label))
      .child(div().w("24%").max_w(112).h(4).flex_none().overflow_hidden().bg(t.input)
        .when(completed > 0, track => track.child(div().h_full().w(`${completed / total * 100}%`).bg(t.done))))
      .child(div().w(51).flex_none().text_right().text_size(11).text_color(t.muted).child(`${completed}/${total}`));
  })));
}

export function projectProgressCard(t, project, issues, counts, options) {
  const panel = v_flex().id("linear-project-progress").w_full().min_w(0).flex_none()
    .bg(t.surface).border_1().border_color(t.border)
    .child(h_flex().min_w(0).justify_between().items_center().px(10).py(7).bg(t.raised).border_b_1().border_color(t.border)
      .child(div().role("heading").font_semibold().text_size(13).child("Progress"))
      .when(Boolean(counts), header => header.child(div().text_size(11).text_color(t.muted).child("Current issues"))));
  if (counts) panel.child(issueMetrics(t, counts));
  const samples = historySamples(project);
  if (samples.length) panel.child(historyChart(t, samples));
  if (options.error) panel.child(note(t, options.error).text_color(t.blocked));
  if (!samples.length && !options.error) {
    panel.child(note(t, options.loading ? "Loading project history…" : project ? "No weekly history yet." : "Project history unavailable."));
  }
  if (issues) panel.child(issueBreakdown(t, issues, options));
  return panel;
}
