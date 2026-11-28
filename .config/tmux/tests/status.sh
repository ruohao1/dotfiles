#!/bin/sh

set -eu

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.." && pwd)
config_root="$repo_root/.config"
test_tmp=$(mktemp -d "${TMPDIR:-/tmp}/tmux-status-test.XXXXXX")
socket="$test_tmp/tmux.sock"
cleanup() {
  tmux -S "$socket" kill-server >/dev/null 2>&1 || true
  rm -rf "$test_tmp"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# shellcheck source=../../dotfiles/lib/tmux-audit.sh
. "$config_root/dotfiles/lib/tmux-audit.sh"
tmux -S "$socket" -f /dev/null new-session -d -s status-test 'sleep 60'
tmux -S "$socket" source-file "$config_root/tmux/conf/status.conf"
tmux_status_source_is_safe "$config_root/tmux/conf/status.conf"
tmux_status_jobs_are_exact "$socket" status-test

for option in status-left status-right window-status-format window-status-current-format 'status-format[0]'; do
  value=$(tmux -S "$socket" show-options -gv "$option")
  case "$value" in
    *'#('*) printf 'FAIL: %s launches a status command\n' "$option" >&2; exit 1 ;;
  esac
done

for job in '#(id)' '#(id) #(id)' '###(id)' '#(printf(nested))' '#(id'; do
  tmux -S "$socket" set-option -g status-left "$job"
  if tmux_status_jobs_are_exact "$socket" status-test > "$test_tmp/audit.txt" 2>&1; then
    printf 'FAIL: executable status command was accepted: %s\n' "$job" >&2
    exit 1
  fi
done
tmux -S "$socket" set-option -g status-left '##(id) ####(nested(even))'
tmux_status_jobs_are_exact "$socket" status-test
printf '%s\n' 'PASS: native status formats and command rejection'
