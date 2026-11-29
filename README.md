# pi-iterm2-status

[![npm](https://img.shields.io/npm/v/pi-iterm2-status)](https://www.npmjs.com/package/pi-iterm2-status)
[![ci](https://github.com/niyazmft/pi-iterm2-status/actions/workflows/ci.yml/badge.svg)](https://github.com/niyazmft/pi-iterm2-status/actions/workflows/ci.yml)

![The Pi workgroup in iTerm2: Chat, Diff and Review one click apart](https://raw.githubusercontent.com/niyazmft/pi-iterm2-status/main/docs/preview.png)

Native **iTerm2 Session Status**, tab subtitle, tab dot and progress ring for the
[Pi coding agent](https://github.com/badlogic/pi-mono). Status needs no
configuration at all; the workgroup, the sidebar tool and the auto-enter triggers
are one guided `setup` away.

Pi sessions show up in iTerm2's Session Status tool and the Cockpit exactly like
Claude Code sessions do: a colored dot, a state word (`working`, `waiting`,
`idle`/`done`), and a detail line naming the tool or the approval request.

```
View > Toolbelt > Session Status

  ● pi  working  Bash: rg -n "set-status"
  ● pi  waiting  Needs approval: Overwrite src/app.ts?
  ● pi  idle     All checks pass.
```

## Install

```bash
pi install npm:pi-iterm2-status
```

Then reload the session (`/reload`) or restart Pi. Also installable from git or a
checkout:

```bash
pi install git:github.com/niyazmft/pi-iterm2-status
pi --no-extensions -e /path/to/pi-iterm2-status     # try without installing
```

### Setup (workgroup, toolbelt, triggers)

```bash
npx pi-iterm2-status setup
```

It reads your preferences, prints exactly what it will change, asks one yes/no,
asks which profiles should auto-enter the workgroup, and finally offers to close
iTerm2 so the change is applied while it is shut — which is the only ordering that
sticks, because iTerm2 reads workgroups once at launch and rewrites a profile's
triggers from memory whenever it saves. It backs up your preferences before the
first change and installs this package into Pi if it is missing.

Non-interactive, in scripts:

| Command | Does |
|---|---|
| `npx pi-iterm2-status setup --yes` | accept every default, ask nothing |
| `npx pi-iterm2-status setup --relaunch` | apply, closing iTerm2 if needed |
| `npx pi-iterm2-status setup --apply` | write now, without closing iTerm2 (triggers may be lost) |
| `npx pi-iterm2-status setup --advanced` | also enable iTerm2's Python API, so iTerm2 owns the status wording and palette |
| `npx pi-iterm2-status uninstall` | reverse exactly what was added |
| `npx pi-iterm2-status status` | what is installed right now |
| `npx pi-iterm2-status verify` | whether it actually works |

None of this needs the Python API; without it the extension writes escape
sequences itself. Design notes, measurements and the reasoning: `docs/setup.md`.

Enable the sidebar once, if you have not already:
**View > Toolbelt > Show Toolbelt**, then **View > Toolbelt → Session Status**.

Full steps — a checkout install, removal, and what to do when something is wrong —
are in [docs/install.md](docs/install.md).

## Requirements

| Layer | Needs |
|---|---|
| `hook` (best) | iTerm2 3.7+, Python API enabled (`Settings > General > Magic > Enable Python API`) |
| `osc` (fallback) | iTerm2 only — no API, no `it2`, no subprocess |
| `it2` (last resort) | Python API enabled |

The extension itself needs no configuration file and no setup: it picks the best
layer it can verify and degrades silently. The installer keeps one small record of
what it changed, so `uninstall` can reverse exactly that and nothing else.

## How it works

`OSC 21337` and `it2` are the documented ways to set a session's status; a third
exists for AI agents: `it2 handle-agent-hook`, the engine behind iTerm2's own
Claude Code integration. This package tries them in order of fidelity and keeps
the first one that proves it works:

| # | Layer | What iTerm2 does | Cost |
|---|---|---|---|
| 1 | `hook` | iTerm2's own state machine: turn-open flag, background-task counts, Claude-style detail, its own palette | one short-lived `it2` process per state change |
| 2 | `osc` | writes `OSC 21337` straight to the session's TTY | no process, no API, ~microseconds |
| 3 | `it2` | `it2 session set-status` | one process per state change |

**The hook layer is probed, never assumed.** Its payload schema is undocumented
(see `plan.md`), so at `session_start` the extension sends one payload and checks
whether the session status actually changed. "The binary exited 0" is not
evidence — only an observable change is. A silent no-op disables the layer for
the session and the next layer takes over; a failed call mid-session degrades the
same way instead of retrying on every event.

On the hook layer iTerm2 owns presentation. On the `osc`/`it2` layers this package
does — using the same five colours, measured out of iTerm2's own binary
(`strings iTerm.app/Contents/MacOS/iTerm2`) and confirmed against what
`it2 handle-agent-hook` produces, so a Pi row cannot be told from a Claude row:

| State | Dot | Meaning |
|---|---|---|
| `working` | `#ff9500` amber | running a tool or thinking |
| `waiting` | `#5f87ff` blue | a dialog needs your answer |
| `done` | `#00d75f` green | the turn finished |
| `error` | `#ff3b30` red | a tool failed |
| `idle` | `#888888` grey | session open, nothing run yet |
| exit | cleared | |

### Detail lines

Shaped like Claude's hook summaries, so Pi and Claude rows read the same:
`Bash: <command>`, `Read: <file>`, `Edit: <file>`, `Write: <file>`,
`Search: <pattern>`, `Web: <query>`, `Fetch: <url>`, `Running <tool>`. A pending
dialog shows `Needs approval: <title>`, and when a turn settles the detail becomes
the last line of the assistant's reply.

### The progress ring

`OSC 9;4` drives the tab's progress ring, and Pi can write it too
(`terminal.showTerminalProgress`, off by default). Exactly one writer owns it:
the extension emits the ring itself while Pi's setting is off, and leaves it
alone — re-checked on every `session_start` and `/reload` — as soon as Pi's
setting is on.

## Commands

| Command | Does |
|---|---|
| `/pi-iterm2-status` | Doctor output: detected layer, why the hook layer is off, `it2` path, target session, ring owner, last state, and iTerm2's live status JSON |
| `/pi-iterm2-status test` | Cycles `working → waiting → error → done` through the live layer, so you can watch the tab change |

The CLI commands are in [Setup](#setup-workgroup-toolbelt-triggers) above.

## Checking an install

```bash
npx pi-iterm2-status status   # what is installed: extension, workgroup, triggers, API
npx pi-iterm2-status verify   # asserts it works, not just that it is configured
```

`verify` walks every piece and, when it is run from inside an iTerm2 session with
the Python API on, does a real round trip: it asks iTerm2 for the session status,
writes a sentinel, reads it back, then restores what was there. From anywhere else
it says what it skipped and why instead of pretending to have checked.

## Environment variables

Debugging only — the extension is zero-config:

| Variable | Effect |
|---|---|
| `PI_ITERM2_STATUS=off` | Disable entirely |
| `PI_ITERM2_STATUS_TRANSPORT=osc\|hook\|it2` | Pin one layer. A pinned layer that is unavailable means "do nothing" rather than a silent switch |
| `PI_ITERM2_STATUS_DEBUG=1` | Append decisions to `~/.pi/agent/pi-iterm2-status.log` |

## Lifecycle mapping

| Pi event | Status | Detail |
|---|---|---|
| `session_start` | idle | last assistant line, if any |
| `before_agent_start`, `agent_start` | working | `Thinking...` |
| `tool_execution_start` | working | `Bash: …`, `Edit: …`, `Search: …` |
| `ui_prompt_start` (any `ctx.ui` dialog) | waiting | `Needs approval: <title>` |
| `tool_call` on interactive tool names | waiting | `Needs approval: <tool>` |
| `tool_execution_end` with `isError` | **error** | `Failed: <tool>` |
| `tool_execution_end`, `ui_prompt_end` | back to the running tool, else `Thinking...` | |
| `agent_settled` | `done` (green), or `error` when aborted | last assistant line, or `Stopped` |
| `session_shutdown` | cleared (or `idle` on the hook layer) | |

`agent_settled` is the only final idle signal: `agent_end` may still retry,
compact, or continue with queued messages, so it is not used.

## Caveats

- **iTerm2 only**, and escape-sequence writes need TUI mode on a real TTY. In
  `rpc`, `print` and `json` modes the extension falls back to `it2` or does
  nothing.
- **tmux**: when `$TMUX` and `$TMUX_PANE` are set, sequences are wrapped for
  passthrough and `it2` is aimed at that pane; the pane's session is targeted, not
  whichever session iTerm2 considers active.
- **The hook layer can change upstream.** It is undocumented; the probe is what
  keeps that safe. If a future iTerm2 changes the payload, the layer disables
  itself and `osc` takes over.
- **A workgroup needs no changes**: each pane reports its own session, so a
  multi-pane Pi workgroup shows one row per pane.
- **The workgroup and triggers need `setup`**, and iTerm2 must be restarted for
  them to appear; status alone needs neither.
- **A failed tool shows red `error`** on the hook layer via iTerm2's `StopFailure`
  event, and on this package's own layers with a `Failed: <tool>` detail. iTerm2
  drops the detail on that event, so the hook layer shows the colour only.

## Verification

```bash
npm install
npm run typecheck     # strict tsc, no emit
npm test              # 110 unit tests on node:test, no iTerm2 needed
npm run verify        # live: drives real events, asserts it2 get-status
```

`npm run verify` is the development harness in `test/live-verify.ts`; the shipped
equivalent is `npx pi-iterm2-status verify`.

Development needs **Node 22.18+** — `node --test` runs the TypeScript tests
directly via built-in type stripping, so there is no build step and no test
framework dependency.

`npm run verify` must run inside iTerm2; it temporarily flips the tab's status and
clears it at the end. From a plain shell it exercises the `hook` or `it2` layer —
the `osc` layer is covered byte-exactly by the unit tests.

## Layout

```
extensions/pi-iterm2-status/
  core.ts         pure logic: state machine, escape sequences, detail, config
  transports.ts   the three layers, the probe, it2 discovery, session targeting
  index.ts        Pi event wiring, coalescing, commands
cli/
  main.mjs        setup / uninstall / status / verify / profiles
  plan.mjs        pure installer planning: workgroup, triggers, toolbelt, Python API
  summary.mjs     pure presentation: what changes, what is already in place
  ui.mjs          raw-mode prompts and the profile picker, degrades without a TTY
  apply.mjs       apply and reverse, shared by the CLI and the worker below
  relaunch.mjs    quit/wait/reopen helpers and the staged-install record
  apply-pending.mjs  detached worker that applies while iTerm2 is closed
  prefs.mjs       defaults export/import, backup, verify, rollback
  bplist.mjs      binary plist reader/writer (lossless prefs I/O)
  pi.mjs          Pi's package record, and installing this package into it
  verify.mjs      static checks plus a live status round trip
  equal.mjs       structural equality for plist values
shared/
  it2.mjs         it2 discovery and session targeting, shared by both sides
test/
  cli-plist.test.ts   binary plist and structural equality
  cli-plan.test.ts    planning, triggers, workgroup, uninstall
  cli-verify.test.ts  static checks and the live probe
  cli-relaunch.test.ts staging, last-run reporting
  cli-it2.test.ts     it2 discovery and session targeting
  cli-ui.test.ts      prompt and picker decisions
  cli-fixture.ts      shared preferences fixture (not a suite)
  core.test.ts        pure-logic tests
  transports.test.ts  layer tests with a fake runner
  live-verify.ts      development harness against real iTerm2
docs/setup.md     installer design, empirical findings, decisions
docs/install.md   install and removal steps, with and without npm
docs/preview.png  gallery preview
plan.md           roadmap, empirical findings, and what cannot be done
CHANGELOG.md
```

## Related work

- [`dreveman/pi-iterm2`](https://github.com/dreveman/pi-iterm2) — colors tabs,
  sets a title icon and publishes `\(user.pi_status)`; it does not use Session
  Status, so there is no sidebar row or dot. Complementary, and safe to run
  alongside this package.
- iTerm2's built-in Claude Code integration and `cc-status` — the reference
  implementation this package mirrors.
- `treyreynolds/iterm2-status` — the same idea for Codex CLI.

## License

MIT
