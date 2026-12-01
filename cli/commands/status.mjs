/**
 * `status` — what is installed right now. Reads preferences, never writes.
 */

import { isInstalled, profiles } from "../plan.mjs";
import { matchedEntry, packageInfo, readPackages } from "../pi.mjs";
import { prefsDomain, readPrefs } from "../prefs.mjs";
import { readLastRun, readPending, relaunchLogPath } from "../relaunch.mjs";
import { WORKGROUP_NAME } from "../plan.mjs";
import { bold, dim, green, red, yellow } from "../ui.mjs";

export async function run() {
	const prefs = await readPrefs();
	const state = isInstalled(prefs);
	const line = (label, ok, detail) =>
		console.log(`  ${label.padEnd(22)} ${ok ? green("installed") : red("missing")}  ${dim(detail)}`);

	console.log(`${bold("iTerm2 integration for Pi")}   ${dim(`domain ${prefsDomain()}`)}`);
	console.log();
	console.log(bold("State"));
	line("Session Status tool", state.toolbelt, state.toolbelt ? "" : "ToolbeltTools lacks it");
	line("Pi workgroup", state.workgroup, state.workgroupError ?? WORKGROUP_NAME);
	const triggers = state.profilesWithTriggers;
	console.log(
		`  ${"Auto-enter triggers".padEnd(22)} ${triggers.length > 0 ? green("installed") : dim("off")}  ${dim(
			triggers.length > 0 ? triggers.join(", ") : "optional — enable with setup --profiles all",
		)}`,
	);

	const info = packageInfo();
	const recorded = matchedEntry(await readPackages(), info);
	line("Pi extension", recorded !== null, recorded ?? `not in Pi's packages — pi install ${info.source}`);
	const apiOn = prefs.EnableAPIServer === 1 || prefs.EnableAPIServer === true;
	console.log(
		`  ${"Python API".padEnd(22)} ${apiOn ? green("enabled") : dim("not enabled")}  ${dim(apiOn ? "iTerm2 can report status itself" : "status falls back to escape sequences")}`,
	);

	const pending = await readPending();
	const lastRun = await readLastRun();
	if (pending) {
		console.log();
		console.log(yellow("A staged install has not been applied yet."));
		console.log(dim(`  ${pending.action} staged ${pending.createdAt}; waiting for iTerm2 to quit.`));
		console.log(dim(`  Log: ${relaunchLogPath()}`));
	}
	if (lastRun) {
		console.log();
		console.log(bold("Last run"));
		console.log(`  ${lastRun.ok ? green("ok") : red("failed")}  ${lastRun.action ?? "setup"}  ${dim(lastRun.at ?? "")}`);
		if (lastRun.message) console.log(`  ${dim(lastRun.message)}`);
		if (lastRun.backup) console.log(`  ${dim(`backup: ${lastRun.backup}`)}`);
	}

	console.log();
	if (state.complete) console.log(green("Complete."));
	else {
		console.log(yellow("Incomplete — repair with: npx pi-iterm2-status setup --relaunch"));
		console.log(dim("  --relaunch matters: setup on its own writes while iTerm2 runs, and iTerm2"));
		console.log(dim("  discards trigger changes the next time it saves preferences."));
	}
	return 0;
}
