local ok, statusline = pcall(require, "ui.statusline")
local folder = vim.fs.dirname(debug.getinfo(1, "S").source:sub(2))
local prompt = dofile(vim.fs.joinpath(folder, "cmdline.lua"))
local timer, deadline, previous

local function restore()
  if not timer or vim.uv.now() < deadline then
    return
  end
  timer:close()
  timer = nil
  prompt(false)
  if previous ~= nil and vim.o.laststatus == 0 then
    vim.o.laststatus = previous
  end
  previous = nil
end

return function(connected, prompt_ready)
  if not ok or type(statusline.snapshot) ~= "function" then
    return ""
  end

  local status = statusline.snapshot()
  local payload = vim.json.encode({
    mode = status.mode,
    path = status.path,
    prompt_dir = prompt(connected and prompt_ready),
  })

  if connected then
    -- Let the native row recover when the app closes or focus moves away.
    deadline = vim.uv.now() + 1600
    timer = timer or assert(vim.uv.new_timer())
    timer:start(1600, 0, vim.schedule_wrap(restore))
    if vim.o.laststatus ~= 0 then
      previous = vim.o.laststatus
      vim.o.laststatus = 0
    end
  end
  return payload
end
