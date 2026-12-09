import { View, div, svg, image, PathBuilder } from "gpui-kit";
import { Button, h_flex, v_flex, Progress, ProgressTrack, ProgressIndicator, Scrollbar, ScrollHandle } from "gpui-base";
import { appHome, exec, home, spaces, panes, checking, run, openOverlay, props, theme, window as appWindow, shared, layout, settings } from "herdr";

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 28;
const USAGE_GAUGE_SIZE = 28;

// Herdr confines JavaScript imports to each mod. The space list uses the same SVGs.
const PROJECT_ICONS = new Map([["Shield", "shield"], ["Automation", "automation"]]);
const PROJECT_EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;

function linearProjectMark(space, size) {
  const org = shared("linear.organizationId");
  if (typeof org !== "string" || !org) return null;
  const { icon, color } = shared(`linear.project.${org}.${space}`) ?? {};
  if (typeof icon !== "string" || typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  const asset = PROJECT_ICONS.get(icon);
  if (asset) return svg(`mods/square-sheet-side/project-icons/${asset}.svg`).size(size).flex_none().text_color(color);
  if (PROJECT_EMOJI.test(icon)) return h_flex().size(size).flex_none().items_center().justify_center()
    .text_size(size - 2).bg(color).child(icon);
  return null;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

function usageArc(percent) {
  const radius = 39;
  const r = `${radius}%`;
  const top = `${50 - radius}%`;
  const path = PathBuilder.stroke(2).move_to("50%", top);
  if (percent === 100) {
    // A circular arc needs distinct start and end points.
    return path.arc_to(r, r, 0, false, true, "50%", `${50 + radius}%`)
      .arc_to(r, r, 0, false, true, "50%", top).close().build();
  }
  const angle = percent * Math.PI / 50;
  return path.arc_to(r, r, 0, percent > 50, true,
    `${50 + radius * Math.sin(angle)}%`, `${50 - radius * Math.cos(angle)}%`).build();
}

function usageGauge({ label, remaining }, t, openDetails) {
  const detail = `Codex ${label === "5h" ? "5-hour" : "weekly"} usage details · ${remaining}% left`;
  const paint = (percent, color) => window.paint_path(usageArc(percent), color)
    .absolute().top(0).left(0).size_full();
  return Button.new(`codex-usage-${label.toLowerCase()}`).size(USAGE_GAUGE_SIZE).flex().flex_none().items_center().justify_center()
    .tooltip(`${remaining}% left`).accessibility_label(detail).cursor_pointer()
    .hover(s => s.bg(t.hover)).focus(s => s.bg(t.selected))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(openDetails)
    .child(div().relative().size(18).flex_none()
      .child(paint(100, t.dim))
      .when(remaining > 0, el => el.child(paint(remaining, t.accent))));
}

function usagePopup(usage, t, radius) {
  return v_flex().size_full().p(12).gap(8).bg(t.surface).border_1().border_color(t.border)
    .rounded(radius).text_sm().text_color(t.foreground)
    .child(div().font_semibold().child("Codex usage"))
    .children(usage.map(({ label, remaining, resetsAt }) => {
      const limit = label === "5h" ? "5-hour limit" : "Weekly limit";
      const reset = resetsAt ? new Date(resetsAt * 1000).toLocaleString(undefined, {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
      }) : null;
      return v_flex().border_t_1().border_color(t.border).pt(7).gap(3)
        .child(h_flex().justify_between().gap(8)
          .child(div().font_medium().child(limit))
          .child(div().child(`${remaining}% left`)))
        .child(Progress.new(`usage-progress-${label.toLowerCase()}`).w_full().flex_none()
          .value(remaining).accessibility_label(`${limit} remaining`)
          .child(ProgressTrack.new().w_full().h(4).bg(t.dim).rounded_full().overflow_hidden()
            .child(ProgressIndicator.new().h_full().w(`${remaining}%`).bg(t.accent))))
        .child(h_flex().justify_between().gap(8).text_color(t.muted)
          .child(div().min_w(0).truncate().child(reset ? `Resets ${reset}` : "Reset time unavailable"))
          .child(div().flex_none().child(`${100 - remaining}% used`)));
    }));
}

export default class Tabs extends View {
  init(_props, cx) {
    this.usageDetails = props()?.usageDetails;
    if (this.usageDetails) return;
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.codexUsage = [];
    if (checking()) return;
    this.refreshCodexUsage(cx);
    cx.timer.every(120_000, cx => {
      if (appWindow()?.visible) this.refreshCodexUsage(cx);
    });
  }

  refreshCodexUsage(cx) {
    cx.spawn(async cx => {
      let usage = [];
      try {
        const result = await exec("python3", [`${appHome()}/mods/square-sheet-tabs/codex-limits.py`], { cwd: home(), timeout: 8000 });
        if (result.code === 0) usage = JSON.parse(result.stdout);
      } catch {}
      this.codexUsage = usage;
      cx.notify();
    });
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  render(cx) {
    const t = theme();
    if (this.usageDetails) return usagePopup(this.usageDetails, t, cx.theme().radius.md);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), w = appWindow();
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? (root.traffic_lights[0] + 64) / settings().zoom
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const spaceLabelWidth = space ? 130 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - 28 - spaceLabelWidth < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabBarRoom = rowWidth - left - right - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);
    const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes").length * 32;
    const usageWidth = this.codexUsage.length * USAGE_GAUGE_SIZE;
    const showUsage = usageWidth > 0 && tabBarRoom >= spaceLabelWidth + usageWidth + 110 + iconWidths;
    const barRoom = showUsage ? tabBarRoom - usageWidth : tabBarRoom;
    const indicatorWidth = barRoom >= 145 ? Math.min(spaceLabelWidth, barRoom - 90) : 0;
    const tabRoom = barRoom - indicatorWidth;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const openDetails = () => openOverlay({
      mod: "square-sheet-tabs", kind: "popup", frame: "none", width: 258,
      height: 48 + 67 * this.codexUsage.length, props: { usageDetails: this.codexUsage },
    });
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, raised = false, size = raised ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .when(raised, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "square-menu", kind: "popup", frame: "none", width: 200, props: { squareFrame: true, tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => {
            cx.stop_propagation();
            openOverlay({ mod: "close-tab", modal: true, frame: "none", props: { id: c.id } });
          }).child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .child(tab);
    };
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center()
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .when(indicatorWidth > 0, el => el.child(h_flex().max_w(indicatorWidth).h(TAB_HEIGHT)
        .self_end().flex_none().items_center().pr(6)
        .child(Button.new("active-space").flex().flex_initial().min_w(0).h(27).px(7).gap(6).items_center()
          .rounded(0).border_1().border_color(t.input).bg(t.raised).text_size(12.5).text_color(t.foreground)
          .accessibility_label(`Open Spaces · ${space.name}`).cursor_pointer()
          .hover(s => s.bg(t.hover).border_color(t.dim)).focus(s => s.border_color(t.accent))
          .on_mouse_down("left", stop).on_click(() => run("mod.open", { name: "square-sheet-side" }))
          .child(linearProjectMark(space.id, 14) ?? svg("mods/workspace-chrome/folder.svg").size(14).flex_none().text_color(t.accent))
          .child(div().min_w(0).truncate().child(space.name)))))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map(item)))
        .when(shown.length > 0, el => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(0).left(0).right(0).h(9))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "square-new-menu", kind: "popup", frame: "none", width: 250, height: 512 }))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(showUsage, el => el.children(this.codexUsage.map(usage => usageGauge(usage, t, openDetails))))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
