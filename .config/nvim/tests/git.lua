local root = vim.fn.tempname()
local primary = vim.fs.joinpath(root, "primary")
local linked = vim.fs.joinpath(root, "linked")
local filename = "git test.txt"

local function git(directory, ...)
  local result = vim.system({ "git", "-C", directory, ... }, { text = true }):wait(5000)
  assert(result.code == 0, result.stderr)
  return result.stdout
end

local function press(keys)
  vim.api.nvim_feedkeys(vim.keycode(keys), "mx", false)
end

local function check_checkout(directory, first_line)
  local path = vim.fs.joinpath(directory, filename)
  local git_dir =
    assert(vim.uv.fs_realpath(vim.trim(git(directory, "rev-parse", "--absolute-git-dir"))))
  assert(vim.fn.writefile({ first_line, "edited second" }, path) == 0)
  vim.cmd.edit(vim.fn.fnameescape(path))
  vim.bo.bufhidden = "wipe"
  assert(
    vim.wait(5000, function()
      return (vim.b.gitsigns_status_dict or {}).changed == 2
    end),
    "Gitsigns did not detect both changed lines in " .. directory
  )

  press("gg<Space>gp")
  assert(
    vim.wait(5000, function()
      return #vim.api.nvim_buf_get_extmarks(0, -1, 0, -1, { type = "virt_lines" }) > 0
    end),
    "hunk preview did not show the original lines inline"
  )
  press("ggV<Space>gs")
  assert(
    vim.wait(5000, function()
      return (vim.b.gitsigns_status_dict or {}).changed == 1
    end),
    "visual staging did not leave one unstaged line"
  )
  assert(
    git(directory, "show", ":" .. filename) == first_line .. "\noriginal second\n",
    "wrong lines staged"
  )

  press("<Space>gg")
  assert(
    vim.wait(5000, function()
      return vim.bo.filetype == "fugitive"
        and vim.uv.fs_realpath(vim.fn.FugitiveGitDir()) == git_dir
        and table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), "\n"):find(filename, 1, true)
    end),
    "Fugitive status did not show the edited file in " .. directory
  )
end

vim.cmd.tabnew()
local ok, err = xpcall(function()
  assert(vim.fn.exists(":Git") == 2, "Fugitive :Git is missing")
  assert(vim.fn.maparg("<leader>gs", "n") == "", "hunk staging leaked into a scratch buffer")
  assert(vim.fn.mkdir(primary, "p") == 1)
  git(primary, "init", "-q", "--template=")
  git(primary, "config", "core.hooksPath", "/dev/null")
  assert(
    vim.fn.writefile({ "original first", "original second" }, vim.fs.joinpath(primary, filename))
      == 0
  )
  git(primary, "add", "--", filename)
  git(
    primary,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "base"
  )
  git(primary, "worktree", "add", "-q", "--detach", linked, "HEAD")

  check_checkout(primary, "primary edit")
  check_checkout(linked, "linked edit")
  assert(
    git(primary, "show", ":" .. filename) == "primary edit\noriginal second\n",
    "linked staging changed the primary index"
  )
end, debug.traceback)
vim.cmd("tabclose!")
vim.fn.delete(root, "rf")
assert(ok, err)
print("Neovim Git status, inline preview, and partial staging in ordinary and linked worktrees: ok")
