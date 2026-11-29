# plan.md — hand-off and roadmap

Written 2026-11-28. This file is the hand-off: **what exists, what was verified,
what is deliberately unfinished, and what cannot be done at all.** Read it before
changing behaviour; several decisions look arbitrary until you know the history.

---

## 1. Where the work stands

**v0.1.0 is functionally complete and verified on real hardware.** Everything in
this list was run on the authoring machine (macOS, iTerm2 3.7.9, Pi 1.6.0,
Node 26.13.1):

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | 0 errors (strict, `noUncheckedIndexedAccess`, `noUnusedLocals`) |
| Unit tests | `npm test` | 100 pass / 0 fail (39 extension, 61 installer) |
| Live verification | `npm run verify` | all checks pass, on the **`hook`** layer, against a real iTerm2 session |

The live run observed this exact sequence from iTerm2's own
`it2 session get-status`:

```
session_start          status=idle     detail=null
agent_start            status=working  detail=null                    dot=#ff9500
tool_execution_start   status=working  detail=null
ui_prompt_start        status=waiting  detail="Needs approval: Allow rm -rf?"   dot=#5f87ff
ui_prompt_end          status=working  detail=null
tool_execution_end     status=working  detail=null
agent_settled          status=done     detail="All checks pass."      dot=#00d75f
session_shutdown       status=idle     detail=null
```

### First day

1. `npm install && npm run typecheck && npm test` — should be green.
2. Inside iTerm2 with the Python API enabled: `npm run verify`.
3. **Published** as `pi-iterm2-status@0.1.0` on npm (`latest`), from
   github.com/niyazmft/pi-iterm2-status. The first publish went through npm's
   new-package review, which reserved the name with a `0.0.0-stage` placeholder
   before `0.1.0` appeared; that placeholder is still listed and can be deprecated.
4. The repo has an `origin` remote and CI runs on GitHub via `npm ci`.

### Environment facts worth knowing

- `it2` is **not on `$PATH`** on a normal Mac. The real binary lives at
  `/Applications/iTerm.app/Contents/Resources/utilities/it2`; the extension
  resolves `$IT2_PATH` → `$PATH` → the app bundle (also iTerm-Beta).
- `it2 --session` accepts both `w0t1p0:<UUID>` (the `$ITERM_SESSION_ID` form) and
  the bare UUID.
- iTerm2 sets `ITERM_SESSION_ID` and `TERM_SESSION_ID`; the hook engine resolves
  the calling session from the **environment**, not from the payload's
  `session_id` (passing a bogus `session_id` still worked in testing).
- `it2 --help` has **no workgroup, trigger, toolbelt or preferences command**
  (see §6). `profile` is list/show/set/apply only.
- The legacy hand-rolled extension the owner used before this repo
  (`~/.pi/agent/extensions/iterm2-status.ts`) was **deleted** so the two cannot
  fight over the same status field. Do not recreate it in a global extensions
  directory while this package is installed.

---

## 2. Architecture

```
extensions/pi-iterm2-status/
  core.ts        pure: status machine, OSC builders, detail summaries,
                 transport selection, config, hook payload builder
  transports.ts  impure: spawn runner, 3 transports, probe, it2 discovery
  index.ts       Pi event wiring, coalescing/debounce, degradation, commands
```

`core.ts` has no I/O by design — that is why the state machine, escaping and
selection rules are all unit-testable without iTerm2. Keep it that way: new
behaviour that touches the process belongs in `transports.ts`.

### Event → hook-event mapping

| Pi event | Machine call | Hook event sent |
|---|---|---|
| `session_start` | `reset()` | `SessionStart` |
| `before_agent_start`, `agent_start` | `runStart()` | `UserPromptSubmit` |
| `tool_execution_start` | `toolStart(id, name, args)` | `PreToolUse` |
| `tool_execution_end` | `toolEnd(id)` | `PostToolUse` |
| `ui_prompt_start` | `promptStart(title, kind)` | `Notification` |
| `ui_prompt_end` | `promptEnd()` | `PostToolUse` |
| `tool_call` (interactive names) | `promptStart(name)` | `Notification` |
| `message_end` (assistant) | `noteAssistant(text)` | — (no write) |
| `agent_settled` | `settled(aborted)` | `Stop` |
| `session_shutdown` | — | `SessionEnd` |

### Write path

`emit()` → ring update (if we own it) → dedupe on `status+detail+event` →
60 ms debounce (coalesces bursts, e.g. parallel tool calls) → `pump()`.

`pump()` is serialized: one in-flight write at a time, latest snapshot wins, and
anything that arrived mid-write is re-pumped. A rejected/failed write calls
`degrade()`, which disables the layer for the session and rebuilds the transport
so the next snapshot goes out on the next layer. **Never make `pump()` await
inside a Pi event handler** — it is deliberately fire-and-forget so streaming and
tool execution are never blocked.

---

## 3. Empirical findings: `it2 handle-agent-hook`

The payload schema is **undocumented**. Everything below was measured on iTerm2
3.7.9 by piping JSON to `it2 handle-agent-hook` and reading
`it2 session get-status`. This table is the single most valuable artefact in this
repo — it is what the probe is protecting and what Phase 1 builds on.

| stdin payload | resulting `status` | `detail` | `dot_color` | notes |
|---|---|---|---|---|
| `{"hook_event_name":"SessionStart"}` | `idle` | — | `#00d75f` | green |
| `{"hook_event_name":"UserPromptSubmit"}` | `working` | — | `#ff9500` | sets `turn_open: true` |
| `{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls -la"},"tool_use_id":"t1"}` | `working` | — (null) | `#ff9500` | tool detail is **not** surfaced for ordinary tool runs |
| `{"hook_event_name":"Notification","notification_type":"permission_request","message":"Needs approval: Allow rm -rf?"}` | `waiting` | the `message`, verbatim | `#5f87ff` | the only event that shows a tool-ish detail |
| `{"hook_event_name":"PostToolUse","tool_name":"Bash",…}` | `working` | — | `#ff9500` | |
| `{"hook_event_name":"Stop","last_assistant_message":"All checks pass."}` | `done` | the message | `#00d75f` | final state is **`done`**, not `idle` |
| `{"hook_event_name":"SubagentStart","agent_id":"a1"}` | unchanged | unchanged | — | accepted but inert without a `background_tasks`-style field |
| `{"hook_event_name":"SubagentStop","agent_id":"a1"}` | unchanged | unchanged | — | |
| `{"hook_event_name":"SessionEnd","reason":"exit"}` | `idle` | cleared | `#00d75f` | **not a clear** — the dot stays |

Consequences already baked into the code:

- The `hook` layer cannot represent "nothing" — on exit it leaves `idle`. The
  `osc`/`it2` layers do clear. `Transport.clear()` therefore returns a boolean,
  and `test/live-verify.ts` accepts `null` **or** `idle` after shutdown.
- iTerm2 owns the palette on this layer (`#ff9500` working, `#5f87ff` waiting,
  `#00d75f` done/idle). Our own palette (`#3b82f6`/`#f59e0b`/`#6b7280`) applies
  only to the `osc`/`it2` layers. Do not try to unify them: on the hook layer the
  app's defaults are what Claude Code rows show, which is the point.
- `detail` is null for tool events on this layer. Showing `Bash: …` there would
  require the app to accept a field it currently ignores.

How the layer was confirmed to exist at all: the shipped `cc-status` binary is now
a 35-line Swift shim that `execv`s `it2 handle-agent-hook` (see its own comment,
"every decision the hook makes is in it2core"), and iTerm2's Claude Code
onboarding writes hooks that invoke it. The `hook` layer is therefore the same
code path iTerm2 uses for Claude — not a private API guess.

---

## 4. Known deviations and small TODOs

Recorded rather than fixed, so the next developer can judge them:

1. **Palette divergence between layers** (§3). Intentional; document it, don't
   "fix" it.
2. **No `error` state.** A failed tool leaves the tab on `working` until the run
   settles. `tool_execution_end` carries `isError`; wiring it to a red dot needs a
   decision about the hook layer (which has `error` in its vocabulary — see the
   `error` literal in the `it2` binary).
3. **`UserPromptSubmit` sends no `prompt` field.** `before_agent_start` has
   `event.prompt`; adding it may or may not change iTerm2's rendering. Probe-verify
   before shipping.
4. **Sub-agents / background tasks are not wired.** iTerm2's Codex support counts
   `SubagentStart`/`SubagentStop`, and the `it2` binary contains
   `background_tasks`, `background_tasks_delta`, `background_task_count`. Pi's
   `pi-subagents` extension runs detached children; a Pi session with running
   children should stay `working`. This is Phase 1 work.
5. **The probe costs ~600 ms once per session** (three `it2` calls), and
   `session_start` awaits it so the probe cannot race the first status write. If
   that latency is ever felt, cache the outcome per iTerm2 version.
6. **`hookPayload` sets `notification_type: "permission_request"` for every
   `Notification`.** Only permission requests were measured.
7. **`live-verify.ts` cannot exercise the `osc` layer** when run from a shell —
   there is no TTY, so `canWriteTty()` is false and the transport resolves to
   `hook`/`it2`. The `osc` bytes are covered exactly by `test/core.test.ts`.
8. **`package.json` has no `repository`, `homepage`, `bugs`, or `pi` version
   pin.** Fill them in before publishing.

---

## 5. Phases

### Phase 1 — harden the hook layer (highest value, smallest risk)

- Extend §3's table into a checked-in fixture set under `test/fixtures/hooks/`,
  and add a test that replays each payload through a **fake** `it2` and asserts the
  event mapping (keeps CI iTerm2-free).
- Add the `error` state (`tool_execution_end.isError` → red, and decide what the
  hook layer should receive).
- Wire `pi-subagents`/background work to `background_tasks` so a Pi turn with live
  children is not reported `done` mid-flight.
- Add `prompt` to `UserPromptSubmit` and measure the effect.
- Cache probe results per `it2 --version` so startup cost is paid once, not per
  session.

### Phase 2 — one-command setup for the rest of the iTerm2 UI

The status itself needs no setup; the **sidebar toggle and the Workgroup still
require GUI clicks**, which is the remaining friction compared to Claude Code.
A `/pi-iterm2-status setup` command can write, after the user quits iTerm2:

| Pref | Shape | Purpose |
|---|---|---|
| `ToolbeltTools` | array; currently `(Jobs)` on the authoring machine | add `Session Status` (note: `Jobs` is a legacy name) |
| `Workgroups` | `NSData` holding JSON; `builtin.claudeCode` is a 3-session skeleton | add a `Pi` preset: `Chat` (root, empty command), `Diff` (`git difftool -y -x vimdiff \(gitBase)`), `Code Review` (`pi "Review the current git diff…"`) |
| profile `Triggers` | array; `matchType 113`/`114`, `eventParams.jobName` | `jobName=pi` so the workgroup auto-enters on `pi` start and exits when the leader stops (`leaderOnly = 1`) |

Hard requirements and risks:

- **iTerm2 must be quit.** It keeps a decoded in-memory copy of `Workgroups` and
  writes preferences on change; a live write will be clobbered or ignored.
- `Workgroups` is an **opaque, validated blob** — a malformed value logs
  `Failed to decode workgroups` and iTerm2 falls back to none. Always back up the
  plist (`cp ~/Library/Preferences/com.googlecode.iterm2.plist …`) and re-encode
  the JSON as `NSData` exactly the way it was read (`plistlib` in Python).
- Preferences keys are **undocumented** and can change between iTerm2 releases.
  Guard on the iTerm2 version, verify the decoded blob round-trips, and ship an
  `uninstall` that reverses every key it touched.
- Do **not** touch `EnableAPIServer` silently: enabling the Python API needs a
  macOS consent prompt. Offer it, then hand the click to the user.

Reference values collected from iTerm2 3.7.9 on the authoring machine are in
`~/Library/Preferences/com.googlecode.iterm2.plist` (do not commit that file).

### Phase 3 — upstream: the only truly seamless option

A third party cannot add a `builtin.*` preset, an `iTerm2 > Install …` menu item,
an onboarding window, the "Claude Code is running — Try It Now" banner, or
`iTerm2 > Uninstall …`. Those are app-side and keyed on `builtin.claudeCode`.

What *is* reachable: iTerm2 upstream already accepts new agents. PR #759
("cc-status: support Codex CLI hooks") was **closed after being squashed into
master as `8622e64dd`** by the maintainer, and `it2 handle-agent-hook --agent
claude|codex` ships today. A `--agent pi` value (Pi hook vocabulary → same status
engine) plus an `Install Pi Integration` menu step modeled on Claude's is a
realistic, precedent-backed contribution. Draft the PR against §3's table; keep
it hook-only and small, exactly as the maintainer asked of the Codex author.

### Phase 4 — polish

- Workgroup status merge (`Merge workgroup statuses` exists in the tool) and a
  sensible Cockpit grouping story for multi-pane Pi workgroups.
- `Window > Notify on Status Change` guidance; nothing to implement, document it.
- tmux/ssh: verify the wrapped sequences and `--tmux-pane` targeting end to end.
- Optional: adopt `(b)`-style `9;4` ownership decisions per terminal, if iTerm2's
  ring ever gains a richer protocol.

### Phase 5 — release

- `npm login`, then `npm publish --access public`. The name `pi-iterm2-status` was
  free at authoring time; `pi-iterm2` is taken by a different (tab-color) package.
- Add `repository`, `homepage`, `bugs`; consider `publishConfig.provenance` and a
  release workflow; add badges once CI is green on GitHub.
- Keep `CHANGELOG.md` current — the file already follows Keep a Changelog.

---

## 6. Negative space — do not spend time here

- **`it2` cannot create workgroups, triggers, toolbelt entries, or preferences.**
  Verified against `it2 --help` (subcommands: `alias app auth clear config-*
  handle-agent-hook load ls monitor new newtab notify profile run send session
  set-status split tab vsplit window`). `profile` is `list/show/set/apply` only.
- **No `builtin.*` registration surface** for third parties.
- **No onboarding, banner, or uninstall menu item** for third parties.
- **The Claude integration's repair flow is app-side**: iTerm2 notices when Claude
  drops the `cc-status` hook from `~/.claude/settings.json` and offers to
  reinstall. Pi has no such hook file to watch, so an equivalent needs Phase 3.
- **Do not add a host-side daemon or socket.** OSC and `it2` cover every case; a
  daemon would need its own lifecycle, security story and uninstall path.

---

## 7. Verification matrix

| Behaviour | Covered by |
|---|---|
| Escape sequence bytes, tmux wrapping, injection-safe detail | `test/core.test.ts` |
| State machine (parallel tools, dialogs mid-tool, abort, idle detail) | `test/core.test.ts` |
| Layer precedence, pinned overrides, ring ownership rules | `test/core.test.ts` |
| `it2` argument construction, stdin payloads, failure reporting | `test/transports.test.ts` |
| Probe: change vs no-op vs failure | `test/transports.test.ts` |
| Real iTerm2 acceptance of the whole chain | `npm run verify` (manual, inside iTerm2) |
| The `osc` layer against a real iTerm2 | manual: `/pi-iterm2-status test` in a TUI session |

CI (`.github/workflows/ci.yml`) runs install → typecheck → unit tests on Ubuntu.
It cannot run `npm run verify`; keep that manual.

---

## 8. Open questions for the owner

1. **npm scope/naming**: publish as `pi-iterm2-status` unscoped (assumed), or under
   a scope?
2. **GitHub remote**: the repo has no remote yet; README says
   `pi install git:github.com/<you>/pi-iterm2-status`, which needs the real URL.
3. **Palette**: keep the two-layer visual difference (§3), or force `osc`-only
   everywhere by default for one consistent look at the cost of Claude parity?
4. **Phase 2 appetite**: is writing iTerm2's undocumented preference blob
   acceptable, given "quit iTerm2 once" and a possible break on an iTerm2 upgrade?
   If not, Phase 2 becomes documentation-only.
5. **Phase 3 appetite**: is an upstream PR (with review latency) in scope, or is
   this a personal package that ships as-is?
6. **`error` state**: should a failed tool show red immediately, or wait for the
   run to settle?

---

## 9. Glossary

- **Session Status** — iTerm2's per-session state surfaced as a tab subtitle, a
  dot, and rows in the Session Status tool and the Cockpit.
- **Workgroup** — an iTerm2 feature that builds several related sessions (Chat,
  Diff, Code Review) from one; Claude Code ships a preset, Pi does not.
- **Hook layer** — `it2 handle-agent-hook`, the engine behind the Claude Code
  integration. Undocumented payload; probed at runtime.
- **Probe** — one payload sent at `session_start`; the layer is used only if the
  observable status changed.
- **Ring** — the tab progress indicator, `OSC 9;4`; exactly one writer at a time.
