vim.opt.runtimepath:prepend(vim.fn.stdpath("config"))
local script = vim.fs.joinpath(vim.fs.dirname(arg[0]), "nvim.lua")
assert(vim.uv.fs_stat(script), "missing Neovim statusline connection")
local read_status = dofile(script)

vim.bo.swapfile = false
vim.api.nvim_buf_set_name(0, vim.fs.joinpath(vim.fn.tempname(), "statusline-check.md"))
vim.o.laststatus = 3

local status = vim.json.decode(read_status(false))
assert(type(status.mode) == "string" and vim.fs.basename(status.path) == "statusline-check.md")
assert(type(status.prompt_dir) == "string", "Neovim must offer a prompt channel before capture")
local file = vim.fs.joinpath(status.prompt_dir, "prompt.json")
assert(table.concat(vim.fn.readfile(file)) == "null", "inactive prompt must publish an empty state")
assert(vim.o.laststatus == 3, "reading state must keep the native row visible")

read_status(true)
assert(vim.o.laststatus == 0, "confirmed Herdr row must hide the native row")
assert(vim.wait(2500, function() return vim.o.laststatus == 3 end, 20),
  "native row must return if Herdr stops renewing the connection")
print("Neovim status read, handoff, and recovery passed")

vim.cmd.enew()
local init = ([[
  vim.o.cmdheight = 0
  vim.api.nvim_buf_set_lines(0, 0, -1, false, {"buffer visible"})
  dofile(%q)(true)
  vim.api.nvim_create_autocmd("CmdlineEnter", {
    pattern = ":",
    callback = function()
      vim.defer_fn(function()
        vim.cmd(vim.fn.screenstring(1, 1) == "b" and "qall!" or "cquit! 42")
      end, 50)
    end,
  })
]]):format(vim.fs.joinpath(vim.fs.dirname(script), "cmdline.lua"))
local job = vim.fn.jobstart({ vim.v.progpath, "-u", "NONE", "-i", "NONE", "-n", "-c", "lua " .. init }, { term = true })
assert(job > 0, "could not start the Neovim TUI")
assert(vim.wait(2000, function()
  return vim.api.nvim_buf_get_lines(0, 0, 1, false)[1] == "buffer visible"
end, 10), "the editor buffer must render before pressing :")
vim.api.nvim_chan_send(job, ":")
local code = vim.fn.jobwait({ job }, 2000)[1]
assert(code ~= 42, "the editor buffer disappeared after pressing :")
assert(code == 0, "Neovim TUI exited with status " .. code)
print("Command-line handoff kept the Neovim buffer visible")

local main = vim.fs.joinpath(vim.fs.dirname(script), "main.js")
local source = table.concat(vim.fn.readfile(main), "\n")
local expression = assert(source:match("const readEditor = `(.-)`")):gsub("%s+", " ")
local terminal = "t42"
local args = { terminal, vim.fn.getpid(), script, 0, 0 }
vim.env.HC_TERMINAL_ID = terminal
_G.herdr_square_editor = read_status
vim.g.clipboard = "osc52"
assert(vim.fn["provider#clipboard#Executable"]() == "OSC 52")

vim.env.DISPLAY = nil
vim.fn.luaeval(expression, args)
assert(vim.g.clipboard == "osc52", "Square needs an X11 display to select xclip")

local tools = vim.fn.tempname()
vim.fn.mkdir(tools)
local xclip = vim.fs.joinpath(tools, "xclip")
vim.fn.writefile({ "#!/bin/sh", '[ "$*" = "-o -selection clipboard" ] || exit 1', "printf '%s' herdr-clipboard-fixture" }, xclip)
assert(vim.uv.fs_chmod(xclip, 448))
vim.env.PATH = tools .. ":" .. vim.env.PATH
vim.env.DISPLAY = ":0"
vim.fn.luaeval(expression, args)
assert(vim.g.clipboard == "xclip", "Square must select the native X11 clipboard")
vim.cmd.enew()
vim.o.clipboard = "unnamedplus"
vim.cmd.normal({ args = { "p" }, bang = true })
assert(vim.api.nvim_get_current_line() == "herdr-clipboard-fixture", "p must paste through xclip")
print("Square uses the X11 clipboard for Neovim paste")
