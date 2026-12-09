import { exec, run, spaces } from "herdr";
import { neovimArgv, neovimPanes, openInNeovim } from "./neovim.js";

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || !link.path || source.machine) return "pass";

  let mime;
  try {
    mime = await exec("file", ["-bL", "--mime", "--", link.path], { timeout: 1000 });
  } catch { return "pass"; }
  const [type, charset] = mime.stdout.trim().split("; charset=", 2);
  if (mime.code !== 0 || !charset || (charset === "binary" && !type.endsWith("/x-empty"))) return "pass";

  const line = Number.isSafeInteger(link.line) && link.line > 0 ? link.line : 0;
  const column = Number.isSafeInteger(link.column) && link.column > 0 ? link.column : 1;
  const target = { path: link.path, line, column };
  const available = spaces();
  const space = available.find(space => space.id === source.space && space.machine === null)
    ?? available.find(space => space.active && space.machine === null);
  for (const pane of neovimPanes(space)) {
    if (await openInNeovim(pane.terminal, target)) {
      run("pane.focus", { pane: pane.pane });
      return "handled";
    }
  }

  const options = { argv: neovimArgv(target) };
  if (source.cwd) options.folder = source.cwd;
  if (space) run("tab.new", { space: space.id, ...options });
  else run("space.new", { machine: "", ...options });
  return "handled";
}
