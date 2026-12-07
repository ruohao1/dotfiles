local namespace = vim.api.nvim_create_namespace("herdr-square-cmdline")
local supported = { [":"] = true, ["/"] = true, ["?"] = true }
local directory, enabled, attached, pending, line

local function write_prompt(parts)
  local file = directory .. "/prompt.json"
  local temporary = file .. ".new"
  local ok, written = pcall(vim.fn.writefile, { vim.json.encode(parts or vim.NIL) }, temporary)
  return ok and written == 0 and vim.uv.fs_rename(temporary, file)
end

local function detach()
  if not attached then
    return
  end
  attached, line = false, nil
  vim.ui_detach(namespace)
  if not write_prompt(nil) then
    vim.uv.fs_unlink(directory .. "/prompt.json")
  end
end

local function publish()
  if pending then
    return
  end
  pending = true
  vim.schedule(function()
    pending = false
    if not attached then
      return
    end

    local parts
    if line then
      local before = line.prefix .. line.text:sub(1, line.cursor)
      local after = line.text:sub(line.cursor + 1)
      if line.special then
        after = line.special .. (line.shift and after or vim.fn.strcharpart(after, 1))
      end
      parts = { before, after }
    end
    if not write_prompt(parts) then
      enabled = false
      detach()
    end
  end)
end

local function on_event(event, chunks, cursor, prefix, _, indent, level)
  if event == "cmdline_show" then
    if not supported[prefix] or indent ~= 0 or level ~= 1 then
      vim.schedule(detach)
      return true
    end
    local parts = {}
    for index, chunk in ipairs(chunks) do
      parts[index] = chunk[2]
    end
    line = { prefix = prefix, text = table.concat(parts), cursor = cursor }
  elseif event == "cmdline_pos" and line then
    line.cursor = chunks
  elseif event == "cmdline_special_char" and line then
    line.special, line.shift = chunks, cursor
  elseif event == "cmdline_hide" then
    line = nil
    vim.schedule(function()
      if vim.fn.getcmdtype() == "" then
        detach()
      end
    end)
  elseif event == "cmdline_block_show" then
    vim.schedule(detach)
    return true
  else
    return false
  end
  publish()
  return true
end

vim.api.nvim_create_autocmd("CmdlineEnter", {
  callback = function(event)
    if enabled and supported[event.match] and vim.v.event.cmdlevel == 1 then
      if not attached then
        attached = pcall(vim.ui_attach, namespace, { ext_cmdline = true }, on_event)
        if attached then
          -- Attaching during CmdlineEnter clears the terminal grid.
          vim.schedule(vim.cmd.redraw)
        end
      end
    else
      detach()
    end
  end,
})

return function(connected)
  if not directory then
    directory = vim.uv.fs_mkdtemp(vim.fn.tempname() .. "-herdr-XXXXXX")
    if directory and not write_prompt(nil) then
      directory = nil
    end
  end
  enabled = connected and directory ~= nil
  if not enabled then
    detach()
  end
  return directory
end
