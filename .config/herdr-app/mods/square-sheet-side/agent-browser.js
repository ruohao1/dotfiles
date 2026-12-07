import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, exec, focused, hc, panes, terminalRows, terminals } from "herdr";
import { groupedBySpace } from "./agents.js";

export const statuses = {
  blocked: { label: "Needs you", icon: "frame/settings/bell.svg" },
  done: { label: "Done", icon: "mods/workspace-chrome/circle-check.svg" },
  idle: { label: "Idle", icon: "mods/workspace-chrome/clock.svg" },
  working: { label: "Working", icon: "mods/workspace-chrome/spinner.svg" },
};
const priority = new Map(Object.keys(statuses).map((status, index) => [status, index]));
export const TERMINAL_TAIL_ROWS = 64;
export const TERMINAL_PREVIEW_PADDING = 8;

function issueKeyFromBranch(branch) {
  return branch?.split("/").at(-1)?.match(/^([a-z][a-z0-9]*-\d+)(?=$|[-_])/i)?.[1].toUpperCase();
}

export function agentRows(parent) {
  const live = terminals().filter(terminal => terminal.state === "live");
  const helpers = new Map();
  for (const terminal of live) {
    if (terminal.parent) helpers.set(terminal.parent, (helpers.get(terminal.parent) ?? 0) + 1);
  }
  const current = focused()?.terminal;
  const bySpace = !parent && groupedBySpace();
  const entries = parent ? live.filter(terminal => terminal.parent === parent.id) : [...agents()];
  const paneByTerminal = new Map(panes().filter(pane => pane.terminal).map(pane => [pane.terminal, pane]));
  if (!parent && !bySpace) {
    entries.sort((a, b) => (priority.get(a.status) ?? priority.size) - (priority.get(b.status) ?? priority.size));
  }

  const groups = new Map([["pinned", { label: "Pinned", entries: [] }]]);
  for (const agent of entries) {
    const state = priority.has(agent.status) ? agent.status : "other";
    const id = parent ? null : agent.pinned ? "pinned" : bySpace ? `space:${agent.space}` : state;
    if (!groups.has(id)) {
      const machine = agent.address.includes("/") ? agent.address.split("/")[0] : null;
      const label = bySpace ? [agent.space_name || "Other spaces", machine].filter(Boolean).join(" · ")
        : statuses[state]?.label ?? "Other";
      groups.set(id, { label, entries: [] });
    }
    groups.get(id).entries.push(agent);
  }

  return [...groups].flatMap(([id, { label, entries }]) => {
    const group = id ? { id, label, count: entries.length } : null;
    return entries.map(agent => {
      const pane = paneByTerminal.get(agent.address);
      const manual = agent.pane_name || pane?.name;
      const issue = issueKeyFromBranch(pane?.branch);
      const title = agent.title?.trim();
      const program = agent.program?.name;
      const name = manual || issue || title || program || agent.name || agent.address;
      const task = !manual && issue && title !== name && title !== program && title !== agent.address ? title : null;
      const space = agent.space_name ?? parent?.name;
      const context = task || (bySpace && !agent.pinned ? agent.tab_name : space);
      const count = helpers.get(agent.address) ?? 0;
      return {
        id: agent.address, name, current: agent.address === current, status: agent.status, group,
        context: context !== name ? context : null, directory: count > 0,
        command: parent ? "terminal.peek" : "agent.focus", args: { terminal: agent.address },
        details: [statuses[agent.status]?.label, space, agent.tab_name, program,
          count ? `${count} ${count === 1 ? "helper" : "helpers"}` : null].filter(Boolean),
      };
    });
  });
}

export function searchPattern(query, flags = "iu") {
  return query ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags) : null;
}

export function matchingLabel(t, text, pattern) {
  const matches = pattern && Array.from(text.matchAll(pattern));
  if (!matches?.length) return div().min_w(0).truncate().child(text);

  const label = h_flex().min_w(0).overflow_hidden();
  let start = 0;
  for (const match of matches) {
    if (match.index > start) label.child(div().flex_none().whitespace_nowrap().child(text.slice(start, match.index)));
    label.child(div().flex_none().whitespace_nowrap().bg(t.accent).text_color(t.accent_foreground).child(match[0]));
    start = match.index + match[0].length;
  }
  return label.child(div().min_w(0).truncate().child(text.slice(start)));
}

export function terminalTail(address) {
  const total = terminalRows(address, 0, 0)?.total;
  if (total == null) return null;
  const count = Math.min(total, TERMINAL_TAIL_ROWS);
  if (!count) return "";
  return terminalRows(address, total - count, count)?.rows
    .map(row => row.cells.map(cell => cell.text || " ").join("").trimEnd()).join("\n").trimEnd() ?? null;
}

export async function terminalScreen(address) {
  try {
    // A history read can send scroll input to a full-screen application.
    const result = await hc(["read", address, "--lines", "0", "--json"]);
    const text = result.code === 0 && JSON.parse(result.stdout)?.text;
    return typeof text === "string" ? text.trimEnd().split(/\r?\n/).slice(-TERMINAL_TAIL_ROWS).join("\n") : null;
  } catch { return null; }
}

export async function readTerminalFrame(address, t, { cols, rows }) {
  try {
    const palette = Array.from({ length: 16 }, (_, index) => t[`ansi${index}`]);
    const result = await exec("python3", [`${appHome()}/mods/square-sheet-side/terminal-frame.py`,
      address, JSON.stringify(palette), String(cols), String(rows)], { timeout: 2700 });
    if (result.code !== 0) {
      const stage = /^(viewport|capture|render): ([A-Za-z]+Error)$/m.exec(result.stderr ?? "");
      const labels = {
        viewport: "Invalid preview size",
        capture: "Herdr Core terminal capture failed",
        render: "Terminal rendering failed",
      };
      return { error: stage ? `${labels[stage[1]]} (${stage[2]})` : "Terminal preview helper failed" };
    }
    const frame = JSON.parse(result.stdout);
    if (frame?.cols !== cols || frame.rows?.length !== rows || !frame.styles) {
      return { error: "The terminal preview helper returned an invalid grid" };
    }
    return { frame: { ...frame, source: result.stdout } };
  } catch {
    return { error: "The terminal preview helper did not return a frame" };
  }
}

function color(rgb, fallback) {
  return Number.isInteger(rgb) && rgb >= 0 && rgb <= 0xffffff
    ? `#${rgb.toString(16).padStart(6, "0")}` : fallback;
}

function terminalMetrics(preferences) {
  const fontSize = preferences.font_size || 13;
  return {
    fontSize,
    cell: fontSize * 0.6 * (preferences.terminal_cell_width || 1),
    line: fontSize * 1.4 * (preferences.terminal_line_height || 1),
  };
}

export function terminalViewport(size, preferences) {
  const { cell, line } = terminalMetrics(preferences);
  return { cols: Math.max(12, Math.floor(size.width / cell)), rows: Math.max(2, Math.floor(size.height / line)) };
}

export function terminalPicture(t, { rows, styles }, preferences) {
  const { fontSize, cell, line } = terminalMetrics(preferences);
  return v_flex().bg(t.background).p(TERMINAL_PREVIEW_PADDING).absolute().inset_0().overflow_hidden()
    .text_size(fontSize).line_height(line / fontSize).font_weight(preferences.font_weight || 500)
    .children(rows.map(row => h_flex().h(line).flex_none().items_stretch().children(row.map(([text, count, attr]) => {
      const style = styles[attr] ?? {};
      const fg = color(style.foreground, t.foreground);
      const bg = color(style.background, t.background);
      return div().w(count * cell).flex_none().whitespace_nowrap()
        .text_color(style.reverse ? bg : fg).bg(style.reverse ? fg : bg)
        .when(style.bold === true, el => el.font_weight(preferences.font_weight_bold || 700))
        .when(style.italic === true, el => el.italic())
        .when(style.underline === true || style.undercurl === true, el => el.underline())
        .when(style.strikethrough === true, el => el.line_through())
        .child(text);
    }))));
}
