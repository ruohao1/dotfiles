import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, props, openOverlay, closeOverlay, run, theme } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class SquareToast extends View {
  init() {
    const { overlay, squareFrame, ...notification } = props() ?? {};
    if (!overlay || squareFrame || checking()) return;

    // Herdr 0.1.20 adds a frame to notify(). Replace it in the native toast stack.
    const body = notification.body ?? "";
    const long = body.includes("\n") || body.length + (notification.title?.length ?? 0) > 100;
    openOverlay({
      mod: "square-toast",
      kind: "toast",
      frame: "none",
      height: long ? 128 : 72,
      notification: { ...notification, squareFrame: true },
    });
    this.reframing = true;
    closeOverlay(overlay);
  }

  render() {
    if (this.reframing) return div();

    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = value => div().flex_none().child(value);
    const card = h_flex()
      .id("toast")
      .size_full()
      .px(18)
      .py(8)
      .gap(12)
      .items_center()
      .border_1()
      .border_color(t.border)
      .cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
        .id("toast-text")
        .flex_1()
        .min_w(0)
        .max_h_full()
        .overflow_y_scroll()
        .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
        .when(!login && Boolean(p.body), el => el.child(text(p.body).text_size(12).text_color(t.muted)))
        .when(Boolean(login), el => el.child(h_flex().flex_none().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
          .child(div().id("toast-login-copy").flex_none().px(6).py(3).bg(t.raised)
            .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              cx.write_to_clipboard(command);
              this.copied = true;
              cx.notify();
            })
            .child(this.copied ? "Copied" : "Copy")))),
      );

    // The translucent hover color needs a solid backdrop.
    return div().size_full().bg(t.popover).child(card);
  }
}
