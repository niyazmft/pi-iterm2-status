# Onboarding design — `pi-iterm2-status setup`

Status: **prefs layer, install and uninstall implemented and verified; the
guided flow is designed, not built.** Six decisions were made with the owner;
this file is the contract for the installer work. What exists today is
`cli/bplist.mjs`, `cli/equal.mjs`, `cli/prefs.mjs`, `cli/plan.mjs` and
`cli/main.mjs` — `setup`, `uninstall`, `status`, `profiles`, each writing only
with `--apply` — covered by `test/cli.test.ts`. Implemented: the guided flow
(`cli/ui.mjs`, `cli/summary.mjs`), `--relaunch` (§6), install and uninstall, the
Pi-extension install step (`cli/pi.mjs`) and `--advanced` (the Python API).
Published as `pi-iterm2-status`. Every piece of this design is implemented,
including `verify`.

Verified end to end, both on a throwaway domain seeded from real preferences and
on the authoring machine's real preferences:

- install then uninstall returns a domain to a state indistinguishable from the
  original, key for key, including the absence of profile keys the installer added;
- applied while iTerm2 was closed, the triggers **survive a full launch-and-quit
  cycle** (4 pi + 4 claude triggers still present after iTerm2 quit) — the same
  cycle that silently erased them when they were written while it ran;
- `--relaunch` was exercised for real, in both directions: iTerm2 quit, the worker
  applied while it was closed, and iTerm2 reopened with the change in place;
- the guided flow was driven through a real pseudo-terminal: summary, one yes/no,
  the profile picker (space toggles, enter accepts, `q` skips), the re-plan from
  the selection, the "close iTerm2 now?" confirm, and the detached hand-off.

---

## 1. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Where does setup run? | A **standalone CLI** run by the user: `npx pi-iterm2-status setup`. npm is the distribution channel; nothing to install beyond Node. |
| 2 | Scope | **Full parity** with iTerm2's Claude Code installer: toolbelt, Session Status tool, Workgroup, auto-enter triggers, uninstall — with one deliberate default change: auto-enter is **off unless asked for** (§4). |
| 3 | Python API | **(c) + (b).** Default path never enables it and never restarts iTerm2. `--advanced` opts into enabling it and pinning the `hook` transport, staged across a relaunch. |
| 4 | Workgroup shape | **Straight mirror**: Chat (root) / Diff (peer) / Review (peer). Diff is copied from iTerm2's own generic definition. Review is a plain `pi` session. |
| 5 | First-run nudge | **None.** No TUI notice, no macOS notification. Onboarding starts when the user runs `setup` or reads the README. |
| 6 | Trigger profiles | **Interactive multi-select, none checked by default.** Opt-in, and declarative: profiles you do not pick have their Pi pair removed, so re-running `setup --profiles none` turns auto-enter off. |

Tooling: **zero runtime dependencies.** Everything goes through macOS's own
`plutil`, `defaults` and `osascript`.

---

## 2. Verified facts (read off this machine's iTerm2 3.7.9)

Read from `~/Library/Preferences/com.googlecode.iterm2.plist` with the Claude
Code integration installed. These are the exact shapes we must produce.

**Workgroups** — top-level key `Workgroups`, a **`<data>` blob** whose bytes are
UTF-8 JSON:

```json
[{
  "uniqueIdentifier": "builtin.claudeCode",
  "name": "Claude Code",
  "sessions": [
    { "uniqueIdentifier": "builtin.claudeCode.main", "kind": {"kind": "root"},
      "mode": "regular", "displayName": "Chat", "command": "",
      "perFileCommand": "", "urlString": "",
      "toolbarItems": [{"kind":"modeSwitcher"},{"kind":"gitStatus"},
                       {"kind":"autoRequestReviewWhenIdle"}] },

    { "uniqueIdentifier": "builtin.claudeCode.diff", "kind": {"kind": "peer"},
      "parentID": "builtin.claudeCode.main",
      "mode": "diff", "displayName": "Diff",
      "command": "git difftool -y -x vimdiff \\(gitBase)",
      "perFileCommand": "git difftool -y -x vimdiff \\(gitBase) -- \\(file)",
      "urlString": "",
      "toolbarItems": [{"kind":"modeSwitcher"},{"kind":"changedFileSelector"},
                       {"kind":"gitBaseSelector"},{"kind":"navigation", ...}] },

    { "uniqueIdentifier": "builtin.claudeCode.review", "kind": {"kind": "peer"},
      "parentID": "builtin.claudeCode.main",
      "mode": "codeReview", "displayName": "Code Review",
      "command": "claude \\(codeReviewModelFlag) \\(codeReviewPrompt) --append-system-prompt-file '\\(codeReviewSystemPromptFile)' --settings '\\(codeReviewSettingsFile)'",
      "toolbarItems": [{"kind":"modeSwitcher"},{"kind":"reload", ...},
                       {"kind":"codeReviewModelSelector"},
                       {"kind":"autoSendClippingsWhenIdle"}] }
  ]
}]
```

**Triggers** — per-profile, inside `New Bookmarks[]."Triggers"`:

```
{ action = iTermEnterWorkgroupTrigger; matchType = 113;
  parameter = "builtin.claudeCode";            # the workgroup id
  eventParams = { jobName = claude; };
  contentregex = ""; regex = ""; partial = 0; disabled = 0; }

{ action = iTermExitWorkgroupTrigger; matchType = 114;
  parameter = "";
  eventParams = { jobName = claude; leaderOnly = 1; };
  contentregex = ""; regex = ""; partial = 0; disabled = 0; }
```

**Other keys:** `ToolbeltTools = ( Jobs, "Session Status" )` — an array of
enabled toolbelt tools. `EnableAPIServer = 1` is the Python API flag.
Profiles live in `New Bookmarks`; the default profile's `Guid` is
`Default Bookmark Guid`.

**What does not port:** `mode: "codeReview"` is hardwired to Claude's CLI — its
command interpolates `\(codeReviewModelFlag)`, `\(codeReviewSystemPromptFile)`,
`\(codeReviewSettingsFile)`, and its toolbar kinds are Claude-only. Pi gets
`mode: "regular"` for the review peer. `mode: "diff"` **is** generic and is
copied verbatim.

---

## 2b. Parity with iTerm2's Claude Code installer

iTerm2 documents its own integration at
[iterm2.com/claude-code-integration.html](https://iterm2.com/claude-code-integration.html).
Each of its steps has an equivalent here, and the differences are deliberate:

| iTerm2's step for Claude | Ours for Pi | Note |
|---|---|---|
| Enable the Python API (required) | `--advanced`, optional | status works without it |
| Install the hook into `~/.claude/settings.json` | nothing to install | the extension *is* the hook, in-process |
| Show the toolbelt, enable Session Status | same pref key, same tool | identical |
| Add the Claude Code Workgroup | add `pi-iterm2-status` | Review is a plain `pi` session, not `codeReview` mode |
| Auto-Enter triggers on chosen profiles | same `matchType 113/114` pair, **opt-in** | keyed on `jobName = pi`; off by default, because entering the workgroup starts the Review pane's own `pi` |
| One-time "want to try it?" banner | none | deliberate: nothing here can make iTerm2 offer it |
| Repair a broken install (Claude rewrites its settings and drops the hook) | `verify` reports missing pieces | nothing rewrites our settings; a lost workgroup or trigger shows up as `FAIL`, and `setup` reinstalls it |
| Uninstall removes hook, workgroup, triggers; asks about the Python API | `uninstall` removes workgroup and triggers, never the API flag | other tools may depend on it, so it is left exactly as found |

Two things are genuinely missing, and both are iTerm2's to provide: the one-time
banner (iTerm2 decides when to offer its own integration, and it only knows about
`claude`), and `codeReview` mode, which is wired to Claude's CLI flags.

## 3. What `setup` does, in order

In a terminal, `setup` is **guided**: it lists every change, asks one yes/no, offers
the auto-enter profile picker (nothing checked), and only then writes. With no TTY
(scripts, CI, `pi` itself) it never prompts: it prints the plan and writes only if
`--relaunch`, `--yes` or `--apply` was passed. The logic lives in
`cli/summary.mjs` (pure, tested) and `cli/ui.mjs` (raw-mode keys, degrades to the
safe default).

Summary-first, like iTerm2: every change is listed up front with an explicit
`[y/N]` before anything is written.

```
$ npx pi-iterm2-status setup

  This will change:
    1. install the Pi extension          pi install npm:pi-iterm2-status
    2. enable the Session Status tool     ToolbeltTools += "Session Status"
    3. add a "Pi" workgroup               Chat / Diff / Review
    4. add enter/exit triggers            profiles you pick (jobName = pi)
    5. write the installer's own record   ~/.pi/agent/pi-iterm2-status.json

  It will not touch: the Claude Code integration, your other profiles,
  your shell config, or anything outside iTerm2's preferences.
  A backup of the preferences file is written before the first change.

  Continue? [y/N]
```

Then, one numbered step at a time:

1. **Preflight** — macOS, iTerm2 installed, `pi` on `PATH`, preferences readable.
   Abort with a specific reason rather than half-installing.
2. **Extension** — detect whether the package is installed by reading Pi's own
   record of it (`~/.pi/agent/settings.json` → `packages`, which holds source
   strings such as `npm:pi-subagents` or a path). If missing, run
   `pi install <source>`, where the source is `npm:<name>` when this package lives
   under `node_modules` and its own directory path for a checkout.
   **Exit code 0 is not treated as success**: Pi's settings are re-read and the
   package must actually be listed, otherwise the step reports failure and prints
   the command to run by hand.
3. **Toolbelt** — add `"Session Status"` to `ToolbeltTools` if absent. Showing
   the toolbelt *itself* is a per-window state that only takes effect after
   iTerm2 re-reads preferences, so this step ends with `⌘⇧B` as the one manual
   action, printed plainly.
4. **Workgroup** — append the Pi workgroup (§4) to `Workgroups`. Never modifies
   or removes `builtin.claudeCode`.
5. **Triggers** — interactive profile multi-select (§5); write the trigger pair
   for `jobName = pi` into each chosen profile.
6. **Record + verify** — write the record, re-read prefs and assert every intended
   change is present, then finish through the relaunch path (§6).

`--advanced` adds a step: set `EnableAPIServer = 1`, which is what lets iTerm2 own
the status wording, palette and background-task counts instead of us writing escape
sequences. It takes effect on iTerm2's next launch (macOS asks the user to confirm
the API), so it should go through `--relaunch`; the extension's own probe then
picks the `hook` layer on the next Pi session and silently falls back to `osc` if
the API is not actually listening. The choice is recorded in the record file.

---

## 4. The Pi workgroup we write

```json
[{
  "uniqueIdentifier": "pi-iterm2-status",
  "name": "Pi",
  "sessions": [
    { "uniqueIdentifier": "pi-iterm2-status.main", "kind": {"kind":"root"},
      "mode": "regular", "displayName": "Chat", "command": "",
      "perFileCommand": "", "urlString": "",
      "toolbarItems": [{"kind":"modeSwitcher"},{"kind":"gitStatus"}] },

    { "uniqueIdentifier": "pi-iterm2-status.diff", "kind": {"kind":"peer"},
      "parentID": "pi-iterm2-status.main",
      "mode": "diff", "displayName": "Diff",
      "command": "git difftool -y -x vimdiff \\(gitBase)",
      "perFileCommand": "git difftool -y -x vimdiff \\(gitBase) -- \\(file)",
      "urlString": "",
      "toolbarItems": [{"kind":"modeSwitcher"},{"kind":"changedFileSelector"},
                       {"kind":"gitBaseSelector"}] },

    { "uniqueIdentifier": "pi-iterm2-status.review", "kind": {"kind":"peer"},
      "parentID": "pi-iterm2-status.main",
      "mode": "regular", "displayName": "Review",
      "command": "pi \"review the uncommitted changes\"",
      "perFileCommand": "", "urlString": "",
      "toolbarItems": [{"kind":"modeSwitcher"},{"kind":"reload"}] }
  ]
}]
```

Deliberate differences from Claude's, and why:

- **No `autoRequestReviewWhenIdle`, no `codeReviewModelSelector`,
  no `autoSendClippingsWhenIdle`.** All drive Claude-only machinery. Shipping
  them on a Pi workgroup would render dead controls.
- **`navigation` toolbar item dropped from Diff.** It carries serialized
  keybinding blobs (`0xf703-0x340000-0x7c-0x1`) that are version- and
  config-specific; `changedFileSelector` + `gitBaseSelector` are the parts that
  make the pane useful.
- **Review is `regular`**, not `codeReview`. Overridable at install time:
  `--review-command '<cmd>'`, or by running whichever Pi review command the user
  prefers.
- **Auto-enter is opt-in.** Claude's installer writes the trigger pair for you; we
  write none unless the user picks profiles (picker, or `--profiles all`). The
  reason is not tidiness: a workgroup that opens itself also starts the Review
  pane's `pi`, which reviews the working tree and spends tokens with nobody having
  asked. A layout that appears by itself must not start an agent.
- **`gitStatus` kept on Chat** — generic, and it is what makes the diff pane
  legible.

Entering it: `Shell > Workgroups > Pi`, or automatically via §5 when enabled.

---

## 5. Triggers

**Off by default.** Nothing opens the workgroup behind your back, because entering
it starts the Review pane's `pi`. The guided picker offers the profiles with none
checked; `--profiles all` opts in for every profile, `--profiles 1,2` for a subset.

```
  Auto-enter the Pi workgroup in these profiles? (none by default)

    [ ] Default
    [ ] Hotkey Window

  space toggles · a all · enter accepts · q skips this step
```

Written per chosen profile: `matchType 113` (`parameter = "pi-iterm2-status"`,
`jobName = pi`) and `matchType 114` (`leaderOnly = 1`, empty `parameter`).

**Idempotency and removal:** before writing, remove every existing trigger whose
`action` is `iTermEnterWorkgroupTrigger`/`iTermExitWorkgroupTrigger` **and**
whose `eventParams.jobName` is `pi`; then append the fresh pair. The plan is
declarative: a profile that is *not* chosen has its Pi pair removed. So re-running
`setup --profiles none` is how auto-enter is turned off, and repeated runs always
leave exactly one pair per chosen profile. Triggers for `jobName = claude` are
never matched by that filter and are structurally untouchable.

---

## 6. Restarts: what was measured, and what the installer does

**The original plan said the default path needs no restart. That was wrong for
everything except status, and the experiment that proved it is worth recording.**

Measured on a real machine (iTerm2 3.7.9), by writing to the live domain and then
observing it:

| Observation | Meaning |
|---|---|
| After the write, `Pi` did **not** appear under Shell > Workgroups | iTerm2 reads workgroups **once, at launch** |
| Minutes later iTerm2 saved preferences on its own (it added `NoSyncKeyCode0MitigationDisabled_Global`) and `New Bookmarks` came back **byte-identical to the pristine baseline** | the per-profile triggers were **discarded** — iTerm2 saved the profile entries it held in memory, which never had them |
| `Workgroups` survived that same save | iTerm2 only rewrites keys it has changed; a silent save does not always touch ours, but nothing guarantees the order |

So: **workgroups need a restart to be seen; triggers are not durable at all while
iTerm2 runs.** Status itself is unaffected — `OSC 21337` needs no restart and no
API.

### The implemented flow

`setup --relaunch` (recommended, and what the dry run points at):

1. plan and print exactly as usual, then stage the work to `pending.json`;
2. spawn a **detached worker** (`apply-pending.mjs`) in its own session, so it
   survives what happens next;
3. ask iTerm2 to quit via AppleScript — which ends the terminal the installer was
   running in, and the user's Pi session with it;
4. the worker waits for iTerm2 to be gone, waits 800 ms for its final preferences
   write to land, applies, records what it added, and reopens iTerm2;
5. `status` then reports the outcome from `last-run.json`, and the worker's log is
   at `relaunch.log`.

Failure behaves: if iTerm2 does not quit within the timeout, **nothing is
written** — the worker logs that, records `ok: false`, clears the staged work, and
does not reopen (iTerm2 is still there). On any error it reopens iTerm2 anyway,
because leaving the user with no terminal would be worse.

`--apply` still exists for people who would rather quit iTerm2 themselves. It
warns when iTerm2 is running, naming the two consequences above.

### Detection

`pgrep -x iTerm2` **silently fails on macOS** — it exits 1 while iTerm2 runs, so a
worker built on it would apply changes with iTerm2 still up. The check is
therefore `osascript -e 'application id "com.googlecode.iterm2" is running'`,
which does not launch the app, with a `pgrep -f` fallback for the case where
Automation permission is denied.

### Why not a "durability check" instead

The earlier design re-read preferences after writing and reported a mismatch.
That can only detect the damage after it has happened; the triggers are already
gone by then, and the workgroup is still invisible. Applying while iTerm2 is
closed is the only ordering that is correct rather than merely observed.

### Verified outcomes (real machine)

| Scenario | Result |
|---|---|
| write while iTerm2 runs, then it saves prefs | triggers gone, workgroup invisible until restart — the failure above |
| write while iTerm2 is closed, then launch and quit it | **triggers survive** (4 pi, 4 claude), workgroup present |
| `setup --relaunch` and `uninstall --relaunch` with iTerm2 running | iTerm2 quit, worker applied while closed, iTerm2 reopened with the change |
| `--relaunch` when iTerm2 is already closed | applies directly; never launches iTerm2 just to quit it |
| guided run, iTerm2 closed | asks the summary question and the picker, then applies; never shows a close prompt |
| guided run, iTerm2 running, "close it now?" = yes | stages, quits iTerm2, worker applies, iTerm2 reopens |
| guided run, picker left partly ticked | only the ticked profiles get triggers |
| iTerm2 refuses to quit | worker writes nothing, records `ok: false`, clears the staged work |

## 7. Changes to the extension itself

Almost none, deliberately.

- **New: a record file**, `<supportDir>/record.json` (default
  `~/Library/Application Support/pi-iterm2-status/record.json`), written only by
  `setup`:
  ```json
  { "version": 1, "installedAt": "2026-11-29T…Z",
    "workgroupId": "pi-iterm2-status",
    "toolbeltAdded": ["Session Status"],
    "triggers": [{ "profileGuid": "GUID-A", "profileName": "Default",
                   "createdKey": true }],
    "advanced": false,
    "extension": { "ok": true, "source": "/path/to/checkout" },
    "backup": "…/backups/2026-11-29T…-com.googlecode.iterm2.plist" }
  ```
  `toolbeltAdded` and `createdKey` exist so uninstall can reverse *exactly* what
  was added: the Session Status tool stays if something else had enabled it, and
  a profile that had no `Triggers` key does not keep an empty one afterwards.
  A later `--advanced` build can add `"transport": "hook"` here for the extension
  to read, with `PI_ITERM2_STATUS_TRANSPORT` still winning as an escape hatch.
  The file is optional; its absence means `auto` and limits uninstall to the safe
  subset described in §9.
- **Unchanged:** the state machine, the three transports, the probe, the doctor
  command and the progress-ring ownership rule.

---

## 8. Preferences I/O (the mechanism)

**This section was rewritten after testing: the original plan (`plutil` → `defaults
import`) is impossible on real preferences.**

What was tried, on this machine's iTerm2 3.7.9 domain (28 KB, 137 keys):

| Path | Result |
|---|---|
| `plutil -convert xml1` / `-json`, whole file | **Fails.** `Invalid object in plist for property list format`: the Hotkey Window profile stores `HotKey Characters` as a NUL byte, which XML and JSON cannot represent. Any user with a hotkey-window profile hits this. |
| `defaults read <domain>` (old-style text) | **Lossy.** `<data>` blobs print **truncated** (`bytes = 0x5b7b2275 … 69`), and the NUL prints as `""`. Neither is safe to write back. |
| `defaults export` / `defaults import` (binary plist) | **Lossless.** Verified by round-tripping the whole domain: NUL, `uint64` sentinels, data blobs and microsecond timestamps all survive, and Python's `plistlib` reports the result equal to the original. This is also the cfprefsd-mediated channel, so other processes see the change. |

Consequence: the CLI parses and emits **binary plists itself** (`cli/bplist.mjs`,
~380 lines, no dependencies). Two details that only showed up in testing:

- **Dates round-trip as `{ $date: secondsSince2001 }`**, not `Date`. A JS `Date`
  holds milliseconds; iTerm2's `SULastCheckTime` carries microseconds, and a
  `Date` round-trip silently rounded 996017µs to 996000µs — rewriting a value
  this tool does not own.
- **8-byte integers are signed** two's complement. `Screen`/`Space` hold
  `0xffffffffffffffff`, which is `-1` to CoreFoundation; reading it unsigned and
  writing it back is byte-identical either way, so the sign convention is chosen
  to match CF rather than Python's display.

The write path, in order:

```
defaults export <domain> -> /tmp/x.plist   (binary)
parseBplist -> mutate in JS -> buildBplist -> /tmp/y.plist
defaults import <domain> /tmp/y.plist
read back, compare structurally; on mismatch restore the backup and throw
```

Rules:

- **Backup first**, always: `<supportDir>/backups/<ts>-<domain>.plist`, plus a
  copy of the on-disk plist for manual recovery. Path printed and returned.
- **Verify after, roll back on mismatch.** A write that does not read back
  identically is restored from the backup rather than left half-applied.
- **Never partially apply.** Unreadable `Workgroups` blocks the whole write.
- **No file writes to the plist.** Only `defaults import`, so cfprefsd stays the
  single writer and iTerm2 is not racing us on the file itself.
- **Idempotent by construction.** `planInstall` run on its own output reports no
  changes, and `writePrefs` skips the import entirely when the tree already
  matches — verified on a throwaway domain: byte-identical export, no write.
- **Isolation for tests.** `PI_ITERM2_PREFS_DOMAIN` and `PI_ITERM2_STATUS_HOME`
  redirect both the domain and the backup directory, so a full `--apply` can be
  exercised against `com.example.pitest` seeded from real preferences.

---

## 9. Uninstall — full parity with iTerm2's

`npx pi-iterm2-status uninstall` reverses exactly what the record file says was
done, and nothing else. It plans first and writes only with `--apply`, matching
`setup`.

- remove the `pi-iterm2-status` workgroup by `uniqueIdentifier`;
- remove `pi`-job enter/exit triggers from the recorded profile GUIDs, and delete
  the `Triggers` key when the installer created it;
- remove `"Session Status"` from `ToolbeltTools` **only if the record says this
  installer added it** — on the authoring machine iTerm2's own Claude integration
  had already enabled it, so uninstall correctly leaves it alone;
- without a record file, remove only our workgroup and our triggers, and never
  the toolbelt tool, because there is no proof we added it;
- leave `EnableAPIServer` alone unless `--advanced` set it, and even then ask:
  other tools (including iTerm2's own Claude integration) may depend on it;
- delete the record file; keep the backup and print its path.

Verified: install → uninstall on a domain seeded from real preferences returns it
to its original state exactly, and a second uninstall changes nothing.

The extension itself is removed with `pi uninstall pi-iterm2-status`, printed as
the last line, not done silently.

---

## 10. Companion commands

| Command | Does |
|---|---|
| `npx pi-iterm2-status setup` | guided install, default path |
| `npx pi-iterm2-status setup --advanced` | adds Python API + `hook` transport, staged |
| `npx pi-iterm2-status setup --relaunch` | quit iTerm2, apply while closed, reopen (recommended) |
| `npx pi-iterm2-status setup --yes` | non-interactive; picks all defaults, skips the picker |
| `npx pi-iterm2-status status` | every step as `done` / `missing` / `stale`, plus the live transport |
| `npx pi-iterm2-status verify` | checks every piece, and does a real status round trip when run inside iTerm2 |
| `npx pi-iterm2-status uninstall [--dry-run]` | reverse |

`status` is the "did it stick" tool: it reads prefs fresh each time and never
writes.

---

## 10b. The agent hook interface, measured

`it2 handle-agent-hook` is what iTerm2's own Claude integration calls, so its
behaviour is the specification. Probed live, one payload per event, reading back
`it2 session get-status` after each:

| `hook_event_name` | Resulting status | Dot | Detail from the payload |
|---|---|---|---|
| `PreToolUse`, `PostToolUse` | `working` | `#ff9500` amber | ignored |
| `Notification` | `waiting` | `#5f87ff` blue | **`message` is shown** |
| `PermissionRequest` | `waiting` | `#5f87ff` blue | **ignored** |
| `StopFailure` | `error` | `#ff3b30` red | ignored |
| `Stop` | `done` | `#00d75f` green | `last_assistant_message` is shown |
| `SessionStart`, `SessionEnd` | `idle` | — | — |

Two decisions follow directly from this table:

- **Approvals use `Notification`, not `PermissionRequest`.** Both reach `waiting`,
  but only `Notification` carries the text, and `Needs approval: <what>` is the whole
  point of that row.
- **A failed tool uses `StopFailure`.** It is the only event that produces the red
  `error` state; the cost is that iTerm2 drops the detail, so the hook layer shows
  the colour without the reason, while this package's own layers show
  `Failed: <tool>`.

The five colours are the ones baked into the app binary
(`strings iTerm.app/Contents/MacOS/iTerm2`): amber `#ff9500`, blue `#5f87ff`, green
`#00d75f`, red `#ff3b30`, grey `#888888`. `cli/verify.mjs`'s live probe relies on the
same mechanism: write a sentinel detail, read it back, restore.

## 11. Known risks

| Risk | Mitigation |
|---|---|
| iTerm2 clobbers externally-written prefs | **confirmed** for per-profile triggers. Fixed by applying only while iTerm2 is closed (`--relaunch`), not by detecting it afterwards |
| The hand-written bplist writer is wrong somewhere | 33 CLI tests including a real-domain round trip; verified against `PlistBuddy`, `plutil -lint` and Python `plistlib` on the actual 28 KB file; post-write read-back comparison |
| Unreadable `Workgroups` blob | block the write, never overwrite |
| Workgroup JSON schema drifts between iTerm2 versions | validate only the fields we need; drop unknown toolbar kinds; if iTerm2 drops the entry after a relaunch, `status` says `stale` with the version it was written against |
| `changedFileSelector` / `gitBaseSelector` absent in older iTerm2 | degrade the Diff pane to `modeSwitcher` + `reload` |
| Review pane quoting across shells | single command string, `pi "review the uncommitted changes"`, overridable with `--review-command` |
| Disturbing the Claude integration | hard rule: no write ever targets `builtin.claudeCode`; verified by a pre/post diff assertion (only `Workgroups` and `New Bookmarks` changed, Claude's entries intact) |
| `npx` needs network on first run | documented; `npm i -g` alternative |
| Prefs domain has a byHost variant on some setups | detect: if `defaults -currentHost read` has the keys, write there instead |
