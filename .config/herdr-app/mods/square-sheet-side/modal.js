import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { icon } from "./menus.js";

export function modalButton(t, id, glyph, label, action) {
  return h_flex().id(id).size(28).flex_none().items_center().justify_center()
    .text_color(t.muted).hover(el => el.bg(t.hover).text_color(t.foreground))
    .cursor_pointer().accessibility_label(label).tooltip(label).on_click(action)
    .child(icon(glyph, 14));
}

export function modalFrame(t, { focus, title, headerAction, onDismiss }) {
  return v_flex().track_focus(focus).size_full().min_h(0).min_w(0)
    .border_1().border_color(t.input).bg(t.background)
    .on_mouse_down_out((event, cx) => {
      if (event.button !== "left") return;
      cx.stop_propagation();
      onDismiss(cx);
    })
    .child(h_flex().h(36).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_color(t.accent).child(title))
      .when(Boolean(headerAction), el => el.child(headerAction))
      .child(modalButton(t, "browse-close", "x", "Close", (_e, cx) => onDismiss(cx))));
}
