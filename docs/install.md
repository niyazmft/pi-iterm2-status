# Installing without an npm account

Nothing here needs an npm account. Publishing only matters if you want other
people to install it with one command; see the last section.

## What you need

| Thing | Why | Check |
|---|---|---|
| macOS | iTerm2 is macOS-only | — |
| iTerm2 3.7 or newer | workgroups, session status, the `it2` tool | iTerm2 → About iTerm2 |
| Node 20+ | Pi runs on Node | `node --version` |
| Pi CLI | runs the extension | `pi --version` |
| The `pi-iterm2-status` folder | the extension itself | anywhere outside `/tmp` |

Optional: iTerm2's **Python API** (Settings → General → Magic → Enable Python
API). It makes status rows identical to Claude's — same wording, same colours, and
"still working" while background tasks run. Without it the extension writes escape
sequences itself and uses its own palette. Everything works either way.

## Install from this folder (recommended while unpublished)

```bash
# 1. put the folder somewhere permanent (not /tmp)
mv /Volumes/external-hd/workspace/pi-iterm2-status ~/code/pi-iterm2-status
cd ~/code/pi-iterm2-status

# 2. optional: only needed to run the tests or typecheck
npm install

# 3. register the extension with Pi
pi install ./

# 4. restart Pi (or run /reload inside it)
```

**Check it is loaded:** inside Pi, run `/pi-iterm2-status`. You should see the
detected layer, the `it2` path, the target session and iTerm2's live status JSON.

Then configure iTerm2 — the part that adds the workgroup, the sidebar tool and the
auto-enter triggers:

```bash
node cli/main.mjs setup
```

It reads your preferences, shows exactly what it will change, asks one yes/no,
asks which profiles should auto-enter the workgroup, and then offers to close
iTerm2 so the change is applied while it is shut (this matters: iTerm2 only reads
workgroups at launch, and rewrites a profile's triggers from memory whenever it
saves preferences).

**Check it worked:**

```bash
node cli/main.mjs status      # extension, sidebar tool, workgroup, triggers, API
```

and in iTerm2 look at **Shell → Workgroups → Pi**, and run `pi` in a profile you
picked — the workgroup should open and close with it.

Optional, for the Claude-identical rows:

```bash
node cli/main.mjs setup --advanced
```

This enables the Python API; macOS asks you to confirm on iTerm2's next launch.

## Install from a git remote (also no npm account)

```bash
# once the repo is pushed somewhere
pi install git:github.com/<you>/pi-iterm2-status
```

Then run the same `node cli/main.mjs setup` from the installed package directory,
or from your checkout.

## Removing it

```bash
node cli/main.mjs uninstall          # guided; use --apply to skip the questions
pi uninstall <the source you installed>
```

`uninstall` reverses only what the installer added: the Pi workgroup, the
`jobName=pi` triggers on the profiles you picked, and the Session Status tool
*only* if this installer enabled it. It never touches iTerm2's own Claude Code
integration, and it leaves your Python API setting alone.

## Publishing to npm later

1. Create an account at npmjs.com and run `npm login`.
2. Add `repository` and `homepage` to `package.json`.
3. `npm publish` from the repo.
4. Others then install with `pi install npm:pi-iterm2-status` and
   `npx pi-iterm2-status setup`.

Note: `pi install ./` stores a *relative* path in `~/.pi/agent/settings.json`. If
you move the folder afterwards, run `pi uninstall <old path>` and install again.

## If something goes wrong

- **`Pi extension: missing` in `status`** — `pi install` did not take; re-run it
  and check `~/.pi/agent/settings.json` lists the package.
- **Pi appears in the workgroup menu only after a restart** — expected. That is
  why the installer offers to close and reopen iTerm2.
- **Triggers stop firing** — they are lost if written while iTerm2 runs. Re-run
  `setup --relaunch`.
- **Status rows do not appear at all** — check the sidebar is shown: ⌘⇧B, then
  View → Toolbelt → Session Status.
- **Preference backups** are kept in
  `~/Library/Application Support/pi-iterm2-status/backups/`; each install prints
  the path it wrote.
