/**
 * `uninstall` — reverse exactly what the record says was installed.
 */

import { planUninstall, profiles } from "../plan.mjs";
import { prefsDomain, readPrefs, readRecord } from "../prefs.mjs";
import { isItermRunning } from "../relaunch.mjs";
import { printPlan } from "../console.mjs";
import { applyNow, relaunch } from "../tasks.mjs";
import { bold, dim, green, interactive, red } from "../ui.mjs";
import { guided } from "./guided.mjs";

export async function run(flags) {
	const prefs = await readPrefs();
	const record = await readRecord();
	const list = profiles(prefs);
	const plan = planUninstall(prefs, record);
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
		console.log(green("Nothing to remove."));
		return 0;
	}

	const guidedRun = interactive && !flags.apply && !flags.relaunch && !flags.yes;
	if (guidedRun) return guided("uninstall", prefs, list, plan, { profileGuids: null });

	console.log(`${bold("Uninstall the iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();
	console.log(bold("Plan"));
	printPlan(plan);
	console.log();

	if (flags.relaunch || flags.yes) {
		if (!(await isItermRunning())) {
			console.log(green("iTerm2 is not running, so nothing can overwrite this."));
			return applyNow("uninstall");
		}
		return relaunch("uninstall", prefsDomain(), undefined);
	}

	if (!flags.apply) {
		console.log(dim("Dry run: nothing was written."));
		console.log(`Remove with: ${bold("npx pi-iterm2-status uninstall --relaunch")}`);
		return 0;
	}
	return applyNow("uninstall");
}
