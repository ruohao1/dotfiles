"""Exercise the shared status bar with private tmux servers and clients."""
import fcntl
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import tempfile
import termios
import time
import unittest

SOURCE = Path(__file__).resolve().parents[2]
TMUX_AUDIT = SOURCE / '.config/dotfiles/lib/tmux-audit.sh'


@unittest.skipUnless(shutil.which('tmux'), 'tmux is required for attached status rendering')
class UpdateTmuxTests(unittest.TestCase):
    def setUp(self):
        parent = Path(os.environ.get('DOTFILES_UPDATE_TMUX_TEST_ROOT', '/tmp/dotfiles-update-tmux-tests'))
        parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.temporary = tempfile.TemporaryDirectory(prefix='t-', dir=parent)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.home = self.root / 'h'
        self.home.mkdir(mode=0o700)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        summary = self.home / '.config/dotfiles/git-summary'
        summary.parent.mkdir(parents=True)
        self.calls = self.home / 'helper-calls'
        self.calls.touch()
        for helper in (summary, self.bin / 'dotfiles-update'):
            helper.write_text('#!/bin/sh\nprintf "%s\\n" "$0" >> "$HOME/helper-calls"\n')
            helper.chmod(0o755)
        self.env = {'HOME': str(self.home), 'PATH': str(self.bin) + ':' + os.environ.get('PATH', os.defpath),
                    'TERM': 'xterm-256color', 'LANG': 'C.UTF-8', 'SHELL': '/bin/sh'}
        self.tmux = shutil.which('tmux')
        self.socket = self.root / 's'
        self.client = None
        self.master = None
        self.output = bytearray()
        self.clients = []
        self.command('-f', '/dev/null', 'new-session', '-d', '-s', 'updates', '-c', str(self.home), '/bin/sh')
        self.addCleanup(self.stop)
        self.command('source-file', str(SOURCE / '.config/tmux/conf/status.conf'))
        self.command('set-option', '-g', 'status-interval', '1')

    def command(self, *args):
        result = subprocess.run([self.tmux, '-S', str(self.socket), *args], env=self.env,
                                cwd=self.home, text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def attach(self, width=120):
        pid, master = pty.fork()
        if pid == 0:
            os.execve(self.tmux, [self.tmux, '-S', str(self.socket), 'attach-session', '-t', 'updates'], self.env)
        self.client, self.master = pid, master
        self.clients.append((pid, master))
        self.resize(width)
        self.wait(lambda: self.command('list-clients', '-F', '#{client_name}'))
        self.client_name = self.command('list-clients', '-F', '#{client_name}').splitlines()[0]

    def resize(self, width):
        fcntl.ioctl(self.master, termios.TIOCSWINSZ, struct.pack('HHHH', 24, width, 0, 0))
        os.kill(self.client, signal.SIGWINCH)
        self.drain()

    def drain(self):
        if self.master is None:
            return
        while select.select([self.master], [], [], 0)[0]:
            try:
                self.output.extend(os.read(self.master, 65536))
            except OSError:
                break

    def wait(self, predicate, timeout=5):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.drain()
            value = predicate()
            if value:
                return value
            time.sleep(0.03)
        self.fail('private tmux status did not reach the expected state')

    def render(self, side='right'):
        self.drain()
        return self.command('display-message', '-p', '-c', self.client_name, '#{T:status-' + side + '}')

    def windows(self):
        return self.command('display-message', '-p', '-c', self.client_name,
                            '#{W:#{T:window-status-format},#{T:window-status-current-format}}')

    @staticmethod
    def visible(value):
        return re.sub(r'#\[[^\]]*\]', '', value).replace('##', '#')

    def stop(self):
        for pid, master in self.clients:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)
            os.close(master)
        self.clients = []
        self.client = self.master = None
        subprocess.run([self.tmux, '-S', str(self.socket), 'kill-server'], env=self.env,
                       cwd=self.home, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)

    def test_attached_status_renders_at_each_width_without_starting_helpers(self):
        self.attach()
        self.wait(lambda: b'SHELL' in self.output)
        for width in (120, 100, 80, 60):
            with self.subTest(width=width):
                self.resize(width)
                self.wait(lambda: self.command('display-message', '-p', '-c', self.client_name,
                                               '#{client_width}') == str(width))
                self.assertIn('SHELL' if width >= 80 else ' S ', self.render('left'))
                self.assertNotRegex(self.render(), r'UPD|update v')
        self.assertEqual(self.calls.read_text(), '')

    @unittest.skipUnless(shutil.which('nvim'), 'Neovim is required for the editor cue fixture')
    def test_existing_editor_and_keytable_cues_remain_visible(self):
        pane = self.command('new-window', '-d', '-P', '-F', '#{pane_id}', '-t', 'updates:',
                            shutil.which('nvim'), '--headless', '-u', 'NONE', '-i', 'NONE', '+sleep 300', '+qa!')
        self.command('select-window', '-t', pane)
        self.wait(lambda: self.command('display-message', '-p', '-t', pane, '#{pane_current_command}')
                  in ('nvim', 'nvim-wrapped'))
        for name, value in [('active', '1'), ('mode', 'INSERT'), ('path', 'src/main.lua'), ('modified', '1'),
                            ('errors', '2'), ('warnings', '1'), ('line', '42'), ('column', '7')]:
            self.command('set-option', '-p', '-t', pane, '@dotfiles_nvim_' + name, value)
        self.attach()
        self.wait(lambda: b'INSERT' in self.output)
        self.assertIn('INSERT', self.render('left'))
        right = self.render()
        for cue in ['src/main.lua', '[+]', 'E2', 'W1', '42:7']:
            self.assertIn(cue, right)
        self.assertLess(right.index('src/main.lua'), right.index('[+]'))
        self.assertLess(right.index('[+]'), right.index('E2'))
        self.assertIn('#[fg=#e0af68,bg=#2A2F41][+]', right)
        for value in ('0', '', 'true', '01', '1#[fg=red]'):
            self.command('set-option', '-p', '-t', pane, '@dotfiles_nvim_modified', value)
            self.assertNotIn('[+]', self.render())
        self.command('set-option', '-p', '-t', pane, '@dotfiles_nvim_modified', '1')
        self.resize(60)
        self.wait(lambda: self.command('display-message', '-p', '-c', self.client_name, '#{client_width}') == '60')
        self.assertIn('[+]', self.render())
        self.assertIn('42:7', self.render())
        self.resize(120)
        self.wait(lambda: self.command('display-message', '-p', '-c', self.client_name, '#{client_width}') == '120')
        self.command('copy-mode', '-t', pane)
        self.assertIn('COPY', self.render('left'))
        self.command('send-keys', '-t', pane, '-X', 'cancel')
        self.command('bind-key', '-T', 'resize', 'Escape', 'switch-client', '-T', 'root')
        self.command('switch-client', '-c', self.client_name, '-T', 'resize')
        self.assertIn('RESIZE', self.render('left'))
        self.command('switch-client', '-c', self.client_name, '-T', 'prefix')
        self.assertIn('PREFIX', self.render('left'))

    def test_window_state_colors_keep_tab_width_and_name_position(self):
        self.command('set-option', '-gw', 'monitor-activity', 'off')
        self.command('rename-window', '-t', 'updates:0', 'console')
        self.command('split-window', '-d', '-t', 'updates:0', '/bin/sh')
        self.command('new-window', '-d', '-t', 'updates:1', '-n', 'other', '/bin/sh')
        self.attach()
        self.assertIn('#[fg=#a9b1d6,bg=#2A2F41,bold] 0 console', self.windows())
        self.assertIn('#[fg=#787c99,bg=#1A1B26] 1 other', self.windows())
        plain = self.visible(self.windows())
        self.assertEqual(plain, ' 0 console  1 other ')
        self.command('resize-pane', '-Z', '-t', 'updates:0')
        self.assertEqual(self.visible(self.windows()), plain)
        self.assertIn('#[fg=#1A1B26,bg=#7aa2f7,bold] 0 console', self.windows())
        self.command('select-window', '-t', 'updates:1')
        self.assertEqual(self.visible(self.windows()), plain)
        self.assertIn('#[fg=#787c99,bg=#1A1B26] 0 console', self.windows())
        self.assertIn('#[fg=#a9b1d6,bg=#2A2F41,bold] 1 other', self.windows())
        self.assertNotIn('bg=#7aa2f7', self.windows())
        self.command('split-window', '-d', '-t', 'updates:1', '/bin/sh')
        self.command('resize-pane', '-Z', '-t', 'updates:1')
        self.assertEqual(self.windows().count('bg=#7aa2f7'), 1)
        self.assertIn('#[fg=#1A1B26,bg=#7aa2f7,bold] 1 other', self.windows())
        self.assertIn('#[fg=#787c99,bg=#1A1B26] 0 console', self.windows())
        self.command('select-window', '-t', 'updates:0')
        self.assertEqual(self.windows().count('bg=#7aa2f7'), 1)
        self.assertIn('#[fg=#1A1B26,bg=#7aa2f7,bold] 0 console', self.windows())
        self.assertIn('#[fg=#787c99,bg=#1A1B26] 1 other', self.windows())
        self.assertEqual(self.visible(self.windows()), plain)
        self.command('select-window', '-t', 'updates:1')
        self.command('resize-pane', '-Z', '-t', 'updates:1')
        self.command('resize-pane', '-Z', '-t', 'updates:0')
        self.assertIn('#[fg=#787c99,bg=#1A1B26] 0 console', self.windows())
        self.assertEqual(self.visible(self.windows()), plain)
        self.command('rename-window', '-t', 'updates:0', 'a-very-long-window-name')
        self.command('resize-pane', '-Z', '-t', 'updates:0')
        self.resize(60)
        self.wait(lambda: self.command('display-message', '-p', '-c', self.client_name, '#{client_width}') == '60')
        self.assertIn(' 0 a-ver ', self.visible(self.windows()))
        self.assertNotIn('a-very-long-window-name', self.visible(self.windows()))
        self.command('move-window', '-s', 'updates:0', '-t', 'updates:12')
        self.assertIn(' 12 a-ver ', self.visible(self.windows()))
        self.assertNotIn('[12]', self.visible(self.windows()))
        for selected in ('updates:1', 'updates:12'):
            self.command('select-window', '-t', selected)
            zoomed = self.visible(self.windows())
            self.assertEqual(self.windows().count('bg=#7aa2f7'), int(selected == 'updates:12'))
            self.command('resize-pane', '-Z', '-t', 'updates:12')
            self.assertEqual(zoomed, self.visible(self.windows()))
            self.assertNotIn('bg=#7aa2f7', self.windows())
            self.command('resize-pane', '-Z', '-t', 'updates:12')

    def test_inactive_output_and_bell_markers_clear_when_selected(self):
        pane = self.command('new-window', '-d', '-P', '-F', '#{pane_id}', '-t', 'updates:1',
                            '-n', 'alerts', '/bin/sh')
        self.attach()
        self.command('send-keys', '-t', pane, "printf 'output\\n'", 'Enter')
        self.wait(lambda: self.command('display-message', '-p', '-t', pane, '#{window_activity_flag}') == '1')
        self.assertIn('#[fg=#7dcfff,bg=#1A1B26]•', self.windows())
        self.assertIn('alerts•', self.visible(self.windows()))
        self.command('send-keys', '-t', pane, "printf '\\007'", 'Enter')
        self.wait(lambda: self.command('display-message', '-p', '-t', pane, '#{window_bell_flag}') == '1')
        self.assertIn('#[fg=#f7768e,bg=#1A1B26]!', self.windows())
        self.assertIn('alerts•!', self.visible(self.windows()))
        self.command('split-window', '-d', '-t', pane, '/bin/sh')
        self.command('resize-pane', '-Z', '-t', pane)
        self.assertIn('#[fg=#787c99,bg=#1A1B26] 1 alerts', self.windows())
        self.assertIn('#[fg=#7dcfff,bg=#1A1B26]•', self.windows())
        self.assertIn('#[fg=#f7768e,bg=#1A1B26]!', self.windows())
        self.assertNotIn('bg=#7aa2f7', self.windows())
        self.assertIn('alerts•!', self.visible(self.windows()))
        self.command('resize-pane', '-Z', '-t', pane)
        self.assertIn('#[fg=#7dcfff,bg=#1A1B26]•', self.windows())
        self.assertIn('#[fg=#f7768e,bg=#1A1B26]!', self.windows())
        self.command('select-window', '-t', pane)
        self.assertNotIn('•', self.visible(self.windows()))
        self.assertNotIn('!', self.visible(self.windows()))

    def test_project_uses_session_start_directory_and_quotes_format_characters(self):
        project = self.root / 'r#(touch X)'
        project.mkdir()
        self.command('new-session', '-d', '-s', 'project', '-c', str(project).replace('#', '##'), '/bin/sh')
        self.assertEqual(self.command('display-message', '-p', '-t', 'project:', '#{session_path}'), str(project))
        self.attach()
        self.command('switch-client', '-c', self.client_name, '-t', 'project')
        self.assertIn('r#(touch X)', self.visible(self.render('left')))
        self.command('send-keys', '-t', 'project:', 'cd /', 'Enter')
        self.wait(lambda: self.command('display-message', '-p', '-t', 'project:', '#{pane_current_path}') == '/')
        self.assertIn('r#(touch X)', self.visible(self.render('left')))
        self.assertFalse((project / 'X').exists(), 'project label executed a tmux job')
        self.resize(60)
        self.wait(lambda: self.command('display-message', '-p', '-c', self.client_name, '#{client_width}') == '60')
        left = self.visible(self.render('left'))
        self.assertIn(' S ', left)
        self.assertNotIn('r#(touch X)', left)
        self.assertNotRegex(self.visible(self.render()), r'\d\d:\d\d')

    def test_narrow_clock_is_hidden_for_shell_and_remote_commands(self):
        original = self.command('show-options', '-gv', 'status-right')
        self.command('set-option', '-g', 'status-right',
                     original.replace('pane_current_command', '@status_test_command'))
        self.attach()
        for command in ('sh', 'ssh', 'mosh-client'):
            with self.subTest(command=command):
                self.command('set-option', '-g', '@status_test_command', command)
                for width, visible in ((79, False), (80, True)):
                    self.resize(width)
                    self.wait(lambda: self.command('display-message', '-p', '-c', self.client_name,
                                                    '#{client_width}') == str(width))
                    self.assertEqual(bool(re.search(r'\d\d:\d\d', self.visible(self.render()))), visible)

    def test_two_clients_and_detached_session_do_not_poll(self):
        self.attach()
        self.attach()
        self.wait(lambda: self.command('display-message', '-p', '#{session_attached}') == '2')
        time.sleep(1.2)  # Allow a full status interval with both clients attached.
        self.assertEqual(self.calls.read_text(), '')
        self.command('detach-client', '-s', 'updates')
        self.wait(lambda: self.command('display-message', '-p', '#{session_attached}') == '0')
        time.sleep(1.2)
        self.assertEqual(self.calls.read_text(), '')

    def audit_status_jobs(self):
        harness = self.root / 'audit.sh'
        harness.write_text('set -u\n'
                           '. "$1"\n'
                           'tmux_audit_init "$HOME/.config/tmux"\n'
                           'tmux_status_jobs_are_exact "$2" updates\n')
        return subprocess.run(['/bin/sh', str(harness), str(TMUX_AUDIT), str(self.socket)], env=self.env,
                              cwd=self.home, text=True, capture_output=True, timeout=10)

    def audit_source(self, source):
        harness = self.root / 'source-audit.sh'
        harness.write_text('set -u\n'
                           '. "$1"\n'
                           'tmux_audit_init "$HOME/.config/tmux"\n'
                           'tmux_status_source_is_safe "$2"\n')
        candidate = self.root / 'status.conf'
        candidate.write_text(source)
        return subprocess.run(['/bin/sh', str(harness), str(TMUX_AUDIT), str(candidate)], env=self.env,
                              cwd=self.home, text=True, capture_output=True, timeout=10)

    def test_source_audit_requires_quoted_project_and_exact_modified_predicate(self):
        original = (SOURCE / '.config/tmux/conf/status.conf').read_text()
        mutations = [None,
                     ('#{b;qh:session_path}', '#{b:session_path}'),
                     ('#{b;qh:session_path}', '#{session_path}'),
                     ('#{==:#{@dotfiles_nvim_modified},1}', '#{@dotfiles_nvim_modified}'),
                     ('#{==:#{@dotfiles_nvim_modified},1}', '#{==:#{@dotfiles_nvim_modified},true}')]
        for mutation in mutations:
            with self.subTest(mutation=mutation):
                source = original if mutation is None else original.replace(*mutation, 1)
                result = self.audit_source(source)
                self.assertEqual(result.returncode == 0, mutation is None, result.stdout + result.stderr)

    def test_source_audit_distinguishes_comments_and_literal_text_from_jobs(self):
        source = (SOURCE / '.config/tmux/conf/status.conf').read_text()
        source = '# Example job: #(true)\n' + source.replace('set -g status on\n',
                                                              'set -g status on # Example: #(true)\n')
        prefix = "set -g status-left '"
        for text, allowed in [('##(true) ####(true)', True), ('#(true)', False),
                              ('###(true)', False), ('#####(true)', False),
                              ('label # inside quotes #(true)', False)]:
            with self.subTest(text=text):
                result = self.audit_source(source.replace(prefix, prefix + text + ' ', 1))
                self.assertEqual(result.returncode == 0, allowed, result.stdout + result.stderr)

    def test_checker_distinguishes_literal_text_from_executable_status_jobs(self):
        original = self.command('show-options', '-gv', 'status-right')
        jobs = ('#(command -v dotfiles-update >/dev/null 2>&1 && exec dotfiles-update status --tmux 2>/dev/null)',
                '#($HOME/.config/dotfiles/git-summary --tmux-pane #{pane_id} --profile wide)')
        for job in jobs:
            with self.subTest(job=job):
                self.command('set-option', '-g', 'status-right', original + ' #' + job)
                result = self.audit_status_jobs()
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.command('set-option', '-g', 'status-right', original + ' ' + job)
                self.assertNotEqual(self.audit_status_jobs().returncode, 0)
        self.command('set-option', '-g', 'status-right', original)
        self.assertEqual(self.audit_status_jobs().returncode, 0)

    def test_checker_audits_global_values_without_expanding_jobs(self):
        original = next(line for line in (SOURCE / '.config/tmux/conf/status.conf').read_text().splitlines()
                        if line.startswith("set -g status-left '")).split("'", 1)[1][:-1]
        marker = self.root / 'must-not-exist'
        self.command('set-option', '-g', '@unsafe', '#(touch ' + str(marker) + ')')
        self.command('set-option', '-g', 'status-left', original + ' #{E:@unsafe} #(touch ' + str(marker) + ')')
        self.command('set-option', '-t', 'updates', 'status-left', original)
        self.assertNotEqual(self.audit_status_jobs().returncode, 0, 'safe local override hid altered global status')
        self.assertFalse(marker.exists(), 'auditing expanded or executed the stored format')
        self.command('set-option', '-g', 'status-left', original)
        self.assertEqual(self.audit_status_jobs().returncode, 0)

    def test_initially_detached_session_does_not_start_helpers(self):
        self.assertEqual(self.command('display-message', '-p', '#{session_attached}'), '0')
        self.command('display-message', '-p', '#{T:status-left} #{T:status-right}')
        time.sleep(0.15)
        self.assertEqual(self.calls.read_text(), '')


if __name__ == '__main__':
    unittest.main(verbosity=2)
