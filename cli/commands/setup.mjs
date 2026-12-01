/**
 * `setup` — plan the install, then either guided questions or an explicit flag.
 */

import { planInstall, profiles } from "../plan.mjs";
import { matchedEntry, packageInfo, readPackages } from "../pi.mjs";
import { prefsDomain, readPrefs } from "../prefs.mjs";
import { isItermRunning } from "../relaunch.mjs";
import { printPlan, printProfiles } from "../console.mjs";
import { applyNow, relaunch } from "../tasks.mjs";
import { bold, dim, green, interactive, red, yellow } from "../ui.mjs";
import { guided } from "./guided.mjs";

/**
 * Resolve `--profiles` into a list of GUIDs.
 *
 * No flag means **no auto-enter** — the default for every install. `--profiles all`
 * opts in for every profile; `--profiles none` is how an existing install turns it
 * back off.
 * @param {any[]} list
 * @param {string | boolean | undefined} spec
 */
function selectProfiles(list, spec) {
	if (spec === "all") return null;
	if (spec === undefined || spec === true || spec === "none" || spec === "") return [];
	const wanted = String(spec)
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	/** @type {string[]} */
	const guids = [];
	for (const token of wanted) {
		const byIndex = list.find((p) => String(p.index + 1) === token);
		const byGuid = list.find((p) => p.guid === token);
		const byName = list.find((p) => p.name.toLowerCase() === token.toLowerCase());
		const hit = byIndex ?? byGuid ?? byName;
		if (!hit) throw new Error(`no profile matches "${token}" (see: pi-iterm2-status profiles)`);
		if (!guids.includes(hit.guid)) guids.push(hit.guid);
	}
	return guids;
}

export async function run(flags) {
	const prefs = await readPrefs();
	const list = profiles(prefs);
	const profileGuids = selectProfiles(list, flags.profiles);
	const reviewCommand = typeof flags.reviewCommand === "string" ? flags.reviewCommand : undefined;

	const info = packageInfo();
	const extensionInstalled = matchedEntry(await readPackages(), info) !== null;
	const options = {
		profileGuids,
		// Only the guided path asks; `--profiles` given means the answer is already known.
		chooseProfiles: flags.profiles === undefined,
		reviewCommand,
		extensionInstalled,
		extensionSource: info.source,
		advanced: Boolean(flags.advanced),
	};

	const plan = planInstall(prefs, options);
	const blocked = plan.steps.find((step) => step.blocked);

	if (flags.json) {
		console.log(JSON.stringify({ domain: prefsDomain(), steps: plan.steps }, null, 2));
		return 0;
	}

	if (blocked) {
		console.error(red(`Refusing to write: ${blocked.blocked}`));
		console.error(dim("Nothing was changed."));
		return 1;
	}

	if (plan.steps.every((step) => !step.changed)) {
		console.log(green("Already installed — nothing to change."));
		return 0;
	}

	const guidedRun = interactive && !flags.apply && !flags.relaunch && !flags.yes;
	if (guidedRun) return guided("setup", prefs, list, plan, options);

	// Non-interactive: show the plan, then act only when told to.
	console.log(`${bold("iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();
	console.log(bold("Profiles"));
	printProfiles(list);
	console.log();
	console.log(bold("Plan"));
	printPlan(plan);
	console.log();

	if (flags.relaunch || flags.yes) {
		if (!(await isItermRunning())) {
			console.log(green("iTerm2 is not running, so nothing can overwrite this."));
			console.log(dim("Applying directly; iTerm2 will read it the next time it starts."));
			return applyNow("setup", options);
		}
		return relaunch("setup", prefsDomain(), options);
	}

	if (!flags.apply) {
		console.log(dim("Dry run: nothing was written."));
		console.log(`Install with: ${bold("npx pi-iterm2-status setup --relaunch")}`);
		return 0;
	}

	if (await isItermRunning()) {
		console.log(yellow("iTerm2 is running."));
		console.log("  The workgroup will not appear until it restarts, and the triggers written into");
		console.log(`  your profiles are likely to be discarded. ${bold("--relaunch")} avoids both.`);
		console.log();
	}
	return applyNow("setup", options);
}
