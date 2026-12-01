# Installing

`pi-iterm2-status` is published on npm, so the normal route is two commands.
A checkout route exists for working on the code or for a machine that cannot reach
npm.

## What you need

| Thing | Why | Check |
|---|---|---|
| macOS | iTerm2 is macOS-only | — |
| iTerm2 3.7 or newer | workgroups, session status, the `it2` tool | iTerm2 → About iTerm2 |
| Node 20+ | Pi runs on Node | `node --version` |
| Pi CLI | runs the extension | `pi --version` |
| npm | to fetch the package | `npm --version` |

Optional: iTerm2's **Python API** (Settings → General → Magic → Enable Python
API). It makes status rows identical to Claude's — same wording, same colours, and
"still working" while background tasks run. Without it the extension writes escape
sequences itself and uses its own palette. Everything works either way.

## Install from npm

```bash
pi install npm:pi-iterm2-status     # register the extension with Pi
# restart Pi, or run /reload inside it
npx pi-iterm2-status setup          # configure iTerm2
```

## Install from a checkout

```bash
cd /path/to/pi-iterm2-status
npm install          # optional: only needed for tests and typecheck
pi install ./        # register the extension with Pi
# restart Pi, or run /reload inside it
node cli/main.mjs setup
```

Throughout the rest of this file, `pi-iterm2-status …` means `npx pi-iterm2-status …`
for the npm install, or `node cli/main.mjs …` from a checkout. Both are the same
installer.

**Check the extension is loaded:** inside Pi, run `/pi-iterm2-status`. You should
see the detected layer, the `it2` path, the target session and iTerm2's live status
JSON.

## Configure iTerm2

```bash
pi-iterm2-status setup
```

It reads your preferences, shows exactly what it will change, asks one yes/no, offers
the auto-enter profile picker (**nothing checked** — see below), and finally offers to
close iTerm2 so the change is applied while it is shut.

Auto-enter is opt-in on purpose: entering the workgroup starts the Review pane's own
`pi`, so a layout that opens by itself would spawn an agent nobody asked for. Leave
the picker empty and the workgroup simply waits under **Shell → Workgroups → Pi**.

That last part is not ceremony: iTerm2 reads workgroups only when it starts, and
rewrites a profile's triggers from memory whenever it saves preferences. Changes
written while it runs are invisible until a restart and silently discarded
afterwards.

Non-interactive, for scripts:

```bash
pi-iterm2-status setup --yes        # accept every default
pi-iterm2-status setup --relaunch   # apply, closing iTerm2 if needed
pi-iterm2-status setup --apply      # write now, without closing iTerm2 (triggers may be lost)
```

Add `--advanced` to also enable the Python API, `--profiles all` to opt into
auto-enter everywhere (`--profiles 1,2` for a subset, `--profiles none` to turn it
back off), or `--review-command 'pi /review'` to change what the Review pane runs.

## Check it worked

```bash
pi-iterm2-status status    # extension, sidebar tool, workgroup, triggers, Python API
pi-iterm2-status verify    # asserts it works, not just that it is configured
```

`verify` does a real round trip when it is run from a session inside iTerm2: it asks
for the session status, writes a sentinel, reads it back, then restores what was
there. From a plain shell it reports what it skipped and why.

In iTerm2: **Shell → Workgroups → Pi** should list the workgroup. If you ticked
profiles in the picker (or passed `--profiles all`), running `pi` in one of them
also enters it and leaves it automatically.

## Removing it

```bash
pi-iterm2-status uninstall        # guided; add --apply to skip the questions
pi uninstall npm:pi-iterm2-status
```

`uninstall` reverses only what the installer added: the Pi workgroup, the
`jobName=pi` triggers on the profiles you picked, and the Session Status tool *only*
if this installer enabled it. It never touches iTerm2's own Claude Code integration,
and it leaves your Python API setting alone.

## Publishing a new release

Publishing needs a one-time password (2FA) or an automation token; a non-interactive
run fails with `EOTP` and prints a URL that only a terminal can use.

```bash
npm version patch          # or edit package.json
npm publish                # approve the browser prompt
npm view pi-iterm2-status dist-tags.latest
```

New versions are briefly **staged** before they appear: an immediate re-run reports
`E409 — Cannot publish over previously staged version`, which means your publish was
accepted and is in review, not rejected. The registry catches up within a minute or
two. Check with:

```bash
curl -s https://registry.npmjs.org/pi-iterm2-status | grep -o '"latest":"[^"]*"'
```

Then `pi update npm:pi-iterm2-status` on any machine that has it installed.

Note: `pi install ./` records a *relative* path in `~/.pi/agent/settings.json`. If you
move the folder afterwards, uninstall and install again.

## If something goes wrong

- **`Pi extension: missing` in `status`** — `pi install` did not take. Re-run it and
  check `~/.pi/agent/settings.json` lists the package.
- **Pi appears in the workgroup menu only after a restart** — expected; that is why
  the installer offers to close and reopen iTerm2.
- **Triggers stop firing** — they are lost if written while iTerm2 runs. Re-run
  `setup --relaunch`.
- **No status rows at all** — check the sidebar is shown: ⌘⇧B, then
  View → Toolbelt → Session Status.
- **Preference backups** are kept in
  `~/Library/Application Support/pi-iterm2-status/backups/`; each install prints the
  path it wrote.
