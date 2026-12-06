# Changelog

## Unreleased

- Install the optional Square layout for Herdr with `dotfiles install-square` and a local checkout.
- Keep tmux input responsive by removing Git and update polling from the status bar.
- Open Fugitive status with `Space g g`. Preview a Git hunk inline with
  `Space g p`. Stage a hunk or selected lines with `Space g s`.
- Include Go and `gopls` in native and Nix setup so Neovim can jump to Go definitions on a fresh install.
- Use Tree-sitter to highlight Go files in Neovim.
- Show each untracked directory and its Git status on one row in the Neovim starter.
- Keep Neovim starter commit-graph connectors upright while secondary text
  retains its italic styling.
- Use `gd` for language-server definitions in Neovim, including Go with `gopls`.
- Preserve local Neovim plugin pins during validation. Verify bundled plugin
  revisions and sources, and report configured runtime checks as skipped when
  extra local plugins are present. WhichKey tests no longer require unrelated
  plugins to match an older lockfile.
- Restore Codex and Claude conversations when session metadata matches the
  current agent process. Use the picker when metadata is missing or stale.
  Native Linux supervisor restarts keep tmux sessions running. Use epoll for
  Ghostty on Linux to avoid the shared io_uring memory limit.
- Open `dotfiles` without arguments to choose native setup, configuration updates,
  source downloads, or recovery. Nix installations use their existing updater.
  Existing Git arguments continue to work. Full setup verifies the previewed
  commit before installing packages; configuration updates preserve local edits
  and apply only the reviewed fast-forward commit.
- Reject unsafe native recovery journals before rollback. Recheck the displayed
  recovery records before applying, and reject ambiguous native upstreams.
