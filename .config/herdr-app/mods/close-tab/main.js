import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, run, spaces, theme } from "herdr";

export default class CloseTab extends View {
  init(_props, cx) {
    const options = props() ?? {};
    this.overlay = options.overlay;
    this.tab = options.id ?? spaces().find(space => space.active)?.tabs.find(tab => tab.active)?.id;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  finish(confirmed, closesSpace = false) {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(this.overlay);
    if (confirmed && spaces().some(space => space.tabs.some(tab => tab.id === this.tab))) {
      run("tab.close", { id: this.tab, confirmed: closesSpace });
    }
  }

  render() {
    const t = theme();
    const space = spaces().find(space => space.tabs.some(tab => tab.id === this.tab));
    const tab = space?.tabs.find(tab => tab.id === this.tab);
    const name = tab?.named ? `“${tab.name}”` : `tab ${tab?.index}`;
    const closesSpace = space?.tabs.length === 1;

    return v_flex().id("close-tab").track_focus(this.handle).w_full().h(148).p(16).gap(8)
      .bg(t.popover).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_key_down((event, cx) => {
        if (event.key !== "enter" && event.key !== "escape") return;
        cx.stop_propagation();
        if (event.key === "escape") this.finish(false);
        else if (tab && !event.is_held) this.finish(true, closesSpace);
      })
      .child(div().text_size(15).font_semibold().truncate().child(tab ? `Close ${name}?` : "No tab to close"))
      .child(div().flex_1().text_color(t.muted).child(!tab ? "The selected tab is unavailable."
        : closesSpace ? `This also closes the space “${space.name}” and ends its terminals.` : "This ends the terminals in the tab."))
      .child(h_flex().justify_end().gap(8)
        .child(h_flex().id("cancel-tab-close").h(32).px(12).items_center().bg(t.raised).cursor_pointer()
          .on_click(() => this.finish(false)).child("Cancel"))
        .when(Boolean(tab), row => row.child(h_flex().id("confirm-tab-close").h(32).px(12).items_center()
          .bg(t.solid).text_color(t.solid_foreground).cursor_pointer()
          .on_click(() => this.finish(true, closesSpace)).child("Close tab"))));
  }
}
