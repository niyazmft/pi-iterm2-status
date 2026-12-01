# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.6] — 2026-12-01

### Fixed

- **A direct apply no longer leaves `status` showing a stale "Last run".** Only the
  detached worker (`--relaunch`) wrote `last-run.json`; `setup --apply`,
  `uninstall --apply` and the "iTerm2 is not running" path wrote preferences and
  returned, so the file kept whatever an older run had left — on this machine, an
  install from two days earlier. `status` now records the run it performed.

## [0.1.5] — 2026-12-01

### Changed

- **Auto-enter is now opt-in.** `setup` writes no trigger pair unless profiles are
  chosen (`--profiles all`, `--profiles 1,2`, or the guided picker, which now starts
  with nothing checked). The trigger pair itself is unchanged; what changed is that
  installing the package no longer rearranges the window or starts a second agent on
  its own. Reason: entering the workgroup starts the Review pane's `pi`, which runs a
  real review of the working tree — tokens and session history spent with nobody
  having asked. A layout that appears by itself must not start an agent.
- **Triggers are now declarative.** Profiles that are *not* chosen have their Pi
  trigger pair removed, so `setup --profiles none` turns auto-enter off in one
  command. Before, `--profiles none` was a no-op and turning it off took an uninstall
  followed by a reinstall. Claude's triggers are matched by a different `jobName` and
  are never touched.

### Fixed

- `status` and `verify` no longer report missing auto-enter triggers as an failure;
  they name them as optional and say how to enable them.

## [0.1.4] — 2026-11-29

### Fixed

- **`setup --apply` / `--yes` / `--relaunch` crashed** with `printProfiles is not
  defined`. Splitting `main.mjs` into `cli/commands/` in 0.1.3 dropped an import from the
  non-guided path, and the smoke test missed it because it ran against an already
  installed domain that returned before reaching the call. The guided flow was never
  affected. A new macOS-only test now runs every command against a throwaway
  preferences domain, which is what would have caught it.
- **Pi no longer waits for the transport probe on every start.** Verifying that
  iTerm2's hook layer works costs three `it2` subprocesses — about 0.7s, measured at
  roughly 0.21s per call — and it ran on every session start, which is the delay
  people noticed after installing. The verdict is now cached against the `it2`
  binary's identity (path, size, mtime), so it is paid once per iTerm2 build: a new
  iTerm2 replaces the binary and triggers a fresh probe. A *negative* verdict expires
  after an hour, because the Python API can be enabled without changing the binary and
  a stale "no" would keep the better layer off indefinitely.

### Changed

- `status` and `verify` now name the repair command, `setup --relaunch`, instead of a
  bare "run setup" — advice that would have written while iTerm2 runs, where iTerm2 then
  discards it.
- README now says what the design follows: iTerm2's own
  [Claude Code integration](https://iterm2.com/claude-code-integration.html). A parity
  table in `docs/setup.md` maps each of its installer steps to ours and names the two
  differences that are not ours to close — the one-time "want to try it?" banner, and
  `codeReview` mode.
- `uninstall` now says it leaves the Python API setting untouched, since other tools
  may depend on it — the same courtesy iTerm2's own uninstaller extends.

## [0.1.3] — 2026-11-29

### Fixed

- `status` and `verify` showed the path the command was run from as the installed
  extension, so a checkout claimed itself even when Pi had recorded
  `npm:pi-iterm2-status`. They now report the entry Pi actually recorded.

### Added

- **Parity with iTerm2's own palette and states**, measured rather than guessed:
  `working` amber `#ff9500`, `waiting` blue `#5f87ff`, `done` green `#00d75f`,
  `error` red `#ff3b30`, `idle` grey `#888888`. The escape-sequence layers used to
  paint working blue and waiting amber — the opposite of iTerm2 — so a Pi row looked
  different from a Claude row whenever the hook layer was unavailable.
- **A red `error` state for failed tools.** Pi reports `isError` on
  `tool_execution_end`; that now maps to iTerm2's `StopFailure` event (the only way
  to reach the red state) and to `Failed: <tool>` on this package's own layers,
  instead of hiding inside `working` until the turn ended. An aborted turn also
  reports `error`/`Stopped`.
- **`done` is distinct from `idle`**: a finished turn is green `done`, a session
  with nothing run is grey `idle`, matching what iTerm2 does for Claude.

### Changed

- README cut from 274 lines to a one-screen overview: what it does, the feature list,
  the guided setup, install, the command table, and links to `docs/` for the rest. The
  preview image is no longer embedded (it still ships as the package gallery image),
  and iTerm2 is now linked beside Pi in the opening line.
- `docs/install.md` leads with the npm route and keeps the checkout route for
  development or offline machines; `CONTRIBUTING.md` records the process the ruleset
  enforces (branch, PR, green `test`, squash-merge) and the release steps.
- Housekeeping pass over the installer, no behaviour change: `it2` discovery and
  session targeting moved into `shared/it2.mjs` so the extension and the CLI cannot
  drift; `main.mjs` is now just argument parsing and dispatch, with one file per
  command and the shared actions in `cli/tasks.mjs`; the interactive layer's
  decisions are pure and unit-tested (space/a/arrows/enter/q, plus the yes-no keys)
  instead of being reachable only through a real terminal; the 682-line test file was
  split by area; and a dead function encoding the abandoned "write, then check
  whether iTerm2 kept it" approach was deleted.

## [0.1.2] — 2026-11-29

### Added

- A gallery preview image (`pi.image`), so the Pi package listing shows the workgroup
  toolbar — Chat / Diff / Review — instead of text only.

## [0.1.1] — 2026-11-29

### Added

- **`npx pi-iterm2-status verify`** — one command that checks the whole chain
  rather than assuming it: extension installed for Pi, Session Status tool,
  workgroup with its panes, triggers per profile, `it2` present, Python API state,
  and then a real status round trip when run from a session inside iTerm2 (asks for
  the status, writes a sentinel, reads it back, restores the previous value).
  Outside iTerm2 it reports exactly what it skipped and why, and points at
  `/pi-iterm2-status` inside Pi.

## [Unreleased]

### Added

- **The extension installs itself.** Setup reads Pi's own record of installed
  packages (`~/.pi/agent/settings.json` → `packages`) and, if this package is
  missing, runs `pi install` with the right source — the registry name when it came
  from npm, the checkout path otherwise. A zero exit code is not accepted as
  success: Pi's settings are re-read and the package must be listed. `status` now
  reports the extension and the Python API alongside the iTerm2 settings.
- **`--advanced`**: enables iTerm2's `EnableAPIServer` so iTerm2 owns the status
  wording, palette and background-task counts instead of the extension writing
  escape sequences. Takes effect on iTerm2's next launch (macOS asks for
  confirmation); the extension's probe then selects the `hook` layer and falls
  back to `osc` if the API is not listening. Recorded in the record file.

- **Guided install.** In a terminal, `setup` / `uninstall` now show a summary of
  every change, ask a single yes/no, offer a checkbox list of profiles for the
  auto-enter triggers (`space`, `a`, `enter`, `q` to skip), re-plan from what was
  ticked, and finally ask whether to close iTerm2 so the change is applied while it
  is shut. Without a TTY nothing prompts: the plan is printed and `--relaunch`,
  `--yes` or `--apply` is required. Verified by driving the flow through a real
  pseudo-terminal, including the relaunch branch.
- `--yes` accepts every default.

- **`--relaunch`**: the reliable way to install. Stages the work, starts a detached
  worker, asks iTerm2 to quit, applies while it is closed, then reopens it.
  Measured first: iTerm2 reads workgroups only at launch, and rewrites a profile's
  triggers from memory whenever it saves preferences, so anything written while it
  runs is invisible until a restart and silently destroyed afterwards. The worker
  refuses to apply if iTerm2 does not quit, always reopens it on failure, and
  records the outcome for `status` to report. Verified on a real machine in both
  directions: the triggers then survive a full iTerm2 launch-and-quit cycle, which
  erases them when they are written while it runs.
- `uninstall --relaunch`, `status` now reports a staged install and the last run.
- `--relaunch` when iTerm2 is already closed applies directly: asking a closed app
  to quit would launch it first.

### Changed

- **Toolchain: Node only, Bun removed.** Tests run on `node:test` with
  `node:assert/strict` (168 assertions rewritten), `bun.lock` replaced by
  `package-lock.json`, `@types/bun` dropped, and CI switched from `setup-bun` to
  `setup-node`. `node --test` runs the TypeScript tests directly via built-in type
  stripping, so there is no build step and no test-framework dependency.
  Requires Node 22.18+ for development (the published extension still runs on
  Node 20).

### Added

- **Installer CLI** (`npx pi-iterm2-status setup|status|profiles`), the first half
  of iTerm2-parity onboarding. Plans every change first and prints the diff;
  writes only with `--apply`. Companion commands `status` and `profiles` read
  preferences and never write. See `docs/setup.md`.
- **Lossless preferences I/O with no dependencies** (`cli/bplist.mjs`): a binary
  plist reader/writer, because both zero-dependency text paths destroy real
  iTerm2 preferences — `plutil` refuses the file outright (a profile stores
  `HotKey Characters` as a NUL byte) and `defaults read` truncates `<data>` blobs
  and drops control characters. Verified by round-tripping a live 28 KB domain.
- **Workgroup install**: a `Pi` workgroup mirroring Claude's Chat / Diff /
  Review, with the generic `git difftool` diff pane copied verbatim and Review as
  a plain `pi` session (Claude's `codeReview` mode is hardwired to Claude's CLI).
- **Auto-enter triggers**: the `matchType 113/114` enter/exit pair with
  `jobName = pi`, installed per profile in place of any existing pair, so
  repeated installs never stack duplicates.
- **Uninstall** (`npx pi-iterm2-status uninstall [--apply]`) reverses exactly what
  was added, using a small record of the install: our workgroup, our `jobName=pi`
  triggers, and the Session Status tool *only* if this installer enabled it.
  Without a record it removes only the workgroup and triggers, since it cannot
  prove it added anything else. Verified to return a real preferences domain to
  its exact prior state.
- Writes are backed up, then read back and compared; a mismatch is rolled back
  from the backup instead of left half-applied. `PI_ITERM2_PREFS_DOMAIN` and
  `PI_ITERM2_STATUS_HOME` redirect the domain and backup directory so a full
  apply can be tested against a throwaway domain.
- 72 tests, up from 39.

## [0.1.0] — 2026-11-28

### Added

- Native iTerm2 **Session Status** for Pi: state word, dot color, subtitle color
  and a detail line, matching iTerm2's Claude Code integration palette
  (`working #3b82f6`, `waiting #f59e0b`, `idle #6b7280`).
- Three status layers, selected automatically: `it2 handle-agent-hook` (probed at
  startup), the documented `OSC 21337` control sequence, and
  `it2 session set-status`. A failing layer is dropped for the session rather
  than retried on every event.
- Tab **progress ring** via `OSC 9;4`, emitted only when Pi's own
  `terminal.showTerminalProgress` is off, so exactly one writer owns it.
- Detail summaries shaped like Claude's hooks (`Bash:`, `Read:`, `Edit:`,
  `Search:`, `Web:`, `Fetch:`) plus the last assistant line as the idle detail.
- Zero configuration. `PI_ITERM2_STATUS`, `PI_ITERM2_STATUS_TRANSPORT` and
  `PI_ITERM2_STATUS_DEBUG` exist only to narrow behaviour while debugging.
- `/pi-iterm2-status` (doctor output) and `/pi-iterm2-status test` (cycle the
  three states through the live layer).
- 39 unit tests, a live verification harness, and a CI workflow.
