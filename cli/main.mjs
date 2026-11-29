#!/usr/bin/env node
/**
 * `pi-iterm2-status` — installer CLI for the Pi iTerm2 integration.
 *
 * This file only parses arguments and dispatches; each command lives in
 * `cli/commands/`. Three ways to run it:
 *   - plain `setup`           guided: summary, one yes/no, profile picker, then apply
 *   - `setup --relaunch`      non-interactive: apply, closing iTerm2 if needed
 *   - `setup --apply`         write now, without closing iTerm2 (may lose triggers)
 * Nothing is written without either a "yes" or an explicit flag.
 *
 * Ordering matters more than it looks: iTerm2 reads workgroups only at launch and
 * rewrites a profile's triggers from memory whenever it saves preferences, so
 * changes must be applied while it is closed. See docs/setup.md §6.
 */

import { run as setup } from "./commands/setup.mjs";
import { run as uninstall } from "./commands/uninstall.mjs";
import { run as status } from "./commands/status.mjs";
import { run as verify } from "./commands/verify.mjs";
import { run as profiles } from "./commands/profiles.mjs";
import { supportDir } from "./prefs.mjs";
import { bold, dim, red } from "./ui.mjs";

const USAGE = `${bold("pi-iterm2-status")} — iTerm2 integration for the Pi coding agent

${bold("Usage")}
  npx pi-iterm2-status setup [options]      guided install
  npx pi-iterm2-status uninstall [options]  reverse it
  npx pi-iterm2-status status               what is currently installed
  npx pi-iterm2-status verify               check the whole chain, live where possible
  npx pi-iterm2-status profiles             list profiles and their trigger state

${bold("Options")}
  --relaunch               apply without asking, closing iTerm2 if needed (recommended)
  --apply                  write now, without closing iTerm2 (triggers may be lost)
  --yes                    accept every default, ask nothing
  --profiles all|none|1,2  profiles for the auto-enter triggers (default: all)
  --review-command CMD     command the Review pane runs
  --json                   machine-readable output
  --advanced               also enable iTerm2's Python API, so it owns the status wording
                           and palette (macOS asks you to confirm; needs a restart)
  -h, --help               this text

${bold("Why iTerm2 may need to close")}
  iTerm2 reads workgroups only when it starts, and rewrites a profile's triggers
  from memory whenever it saves preferences. Changes made while it runs are
  invisible until a restart, and profile triggers are silently undone. The
  installer therefore applies them while iTerm2 is closed.

${bold("Notes")}
  Preferences are read with \`defaults export\` and written with \`defaults import\`
  as binary plists, so no value is lost. A backup is written before every change:
  ${dim(supportDir())}/backups`;

/** @param {string[]} argv */
function parseArgs(argv) {
	/** @type {{ command: string, flags: Record<string, string | boolean> }} */
	const out = { command: "setup", flags: {} };
	const rest = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") out.flags.help = true;
		else if (arg === "--apply") out.flags.apply = true;
		else if (arg === "--relaunch") out.flags.relaunch = true;
		else if (arg === "--yes" || arg === "-y") out.flags.yes = true;
		else if (arg === "--json") out.flags.json = true;
		else if (arg === "--advanced") out.flags.advanced = true;
		else if (arg.startsWith("--profiles=")) out.flags.profiles = arg.slice("--profiles=".length);
		else if (arg === "--profiles") out.flags.profiles = argv[++i] ?? "";
		else if (arg.startsWith("--review-command=")) out.flags.reviewCommand = arg.slice("--review-command=".length);
		else if (arg === "--review-command") out.flags.reviewCommand = argv[++i] ?? "";
		else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
		else rest.push(arg);
	}
	if (rest.length > 0) out.command = rest[0];
	return out;
}

const COMMANDS = { setup, uninstall, status, verify, profiles };

async function main() {
	let parsed;
	try {
		parsed = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(red(String(error instanceof Error ? error.message : error)));
		console.error(USAGE);
		return 2;
	}

	if (parsed.flags.help) {
		console.log(USAGE);
		return 0;
	}

	const command = COMMANDS[parsed.command];
	if (!command) {
		console.error(red(`unknown command "${parsed.command}"`));
		console.error(USAGE);
		return 2;
	}

	try {
		return await command(parsed.flags);
	} catch (error) {
		console.error(red(`error: ${error instanceof Error ? error.message : String(error)}`));
		return 1;
	}
}

process.exitCode = await main();
