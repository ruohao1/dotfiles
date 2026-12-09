import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, focused, panes, props, run, theme } from "herdr";

export default class ClosePane extends View {
  init(_props, cx) {
    this.pane = focused()?.pane;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  finish(confirmed) {
    const pane = this.pane;
    closeOverlay(props().overlay);
    if (confirmed && pane && panes().some((candidate) => candidate.pane === pane)) {
      run("pane.close", { pane });
    }
  }

  render() {
    const t = theme();
    const actions = h_flex().justify_end().gap(8);
    actions.child(h_flex().id("cancel").h(32).px(12).items_center()
      .bg(t.raised).cursor_pointer().child("Cancel (n)").on_click(() => this.finish(false)));
    if (this.pane) {
      actions.child(h_flex().id("confirm").h(32).px(12).items_center()
        .bg(t.solid).text_color(t.solid_foreground).cursor_pointer().child("Close pane (y)")
        .on_click(() => this.finish(true)));
    }

    return v_flex().id("close-pane").track_focus(this.handle).size_full().p(16).gap(8)
      .bg(t.popover).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_key_down(({ key, keystroke }, cx) => {
        const confirmed = key === "enter" || keystroke === "y";
        if (!confirmed && key !== "escape" && keystroke !== "n") return;
        cx.stop_propagation();
        this.finish(confirmed);
      })
      .child(div().text_size(15).font_semibold().child(this.pane ? "Close this pane?" : "No pane is focused"))
      .child(div().flex_1().text_color(t.muted).child(this.pane ? "Closing the pane ends its terminal, if it has one." : "Focus a pane first."))
      .child(actions);
  }
}
