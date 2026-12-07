import { appHome, exec, panes, window } from "herdr";

const OPEN_NVIM_FILE = `(function(args)
  if vim.fn.getpid() ~= args[2] or vim.env.HC_TERMINAL_ID ~= args[1] then return 0 end
  local buffer = vim.fn.bufadd(args[3])
  assert(buffer > 0, "Cannot add file buffer")
  vim.bo[buffer].buflisted = true
  vim.api.nvim_cmd({ cmd = "buffer", args = { tostring(buffer) }, mods = { hide = true } }, {})
  if args[4] then vim.fn.cursor(args[4], args[5]) end
  return 1
end)(_A)`.replace(/\s+/g, " ");

export function neovimPanes(space) {
  if (!space || space.machine !== null || window()?.platform !== "linux") return [];
  const tabs = new Set(space.tabs.map(tab => tab.id));
  const activeTab = space.tabs.find(tab => tab.active)?.id;
  const priority = pane => pane.focused ? 0 : pane.tab === activeTab ? 1 : 2;
  return panes().filter(pane => tabs.has(pane.tab) && pane.program?.key === "nvim" && /^t[0-9a-z]+$/.test(pane.terminal))
    .sort((a, b) => priority(a) - priority(b));
}

export function neovimArgv({ path, line, column }) {
  const argv = ["nvim"];
  if (line) argv.push("-c", `call cursor(${line}, ${column})`);
  return [...argv, "--", path];
}

export async function openInNeovim(terminal, { path, line, column }) {
  let editor;
  try {
    const result = await exec("python3", [`${appHome()}/mods/square-statusline/find-nvim.py`, terminal], { timeout: 800 });
    if (result.code === 0) editor = JSON.parse(result.stdout);
  } catch { return false; }
  if (!Number.isSafeInteger(editor?.pid) || editor.pid <= 0 || typeof editor.socket !== "string" || !editor.socket) return false;

  const input = [terminal, editor.pid, path];
  if (line) input.push(line, column);
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  const args = quote(JSON.stringify(input));
  const expr = `luaeval(${quote(OPEN_NVIM_FILE)}, json_decode(${args}))`;
  const result = await exec(`/proc/${editor.pid}/exe`, ["--headless", "--server", editor.socket, "--remote-expr", expr], { timeout: 1800 });
  if (result.code === 0 && result.stdout.trim() === "1") return true;
  if (result.code === 0 && result.stdout.trim() === "0") return false;
  throw new Error("Neovim did not open the file");
}
