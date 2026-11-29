/**
 * The guided path, shared by `setup` and `uninstall`: summary, one yes/no, the
 * profile picker for a fresh install, then hand off to either apply or relaunch.
 */

import { isPiTrigger } from "../plan.mjs";
import { planInstall } from "../plan.mjs";
import { prefsDomain, supportDir } from "../prefs.mjs";
import { isItermRunning } from "../relaunch.mjs";
import { profileChoices, summarize, WILL_NOT_TOUCH } from "../summary.mjs";
import { applyNow, relaunch } from "../tasks.mjs";
import { bold, confirm, dim, green, interactive, multiSelect, note, yellow } from "../ui.mjs";

/** The guided path: summary, one yes/no, a picker, then apply. */
export async function guided(command, prefs, list, plan, options) {
	const action = command === "uninstall" ? "uninstall" : "setup";
	console.log(`${bold(action === "setup" ? "Install the iTerm2 integration for Pi" : "Remove the iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();

	const summary = summarize(plan);
	for (const line of summary.lines) console.log(line);
	console.log();
	console.log(dim(WILL_NOT_TOUCH));
	console.log(dim(`A backup of your preferences is written first, under ${supportDir()}/backups`));
	console.log();

	if (!(await confirm("Continue?"))) {
		console.log(dim("Nothing was changed."));
		return 0;
	}

	let chosen = options;
	if (action === "setup") {
		const triggersStep = plan.steps.find((step) => step.id === "triggers");
		if (triggersStep?.changed && options.profileGuids === null) {
			console.log();
			const picked = await multiSelect({
				title: "Auto-enter the Pi workgroup in these profiles:",
				items: profileChoices(list, isPiTrigger).map((choice) => ({
					label: choice.label,
					note: choice.note,
				})),
				hint: "space toggles · a all · enter accepts · q skips this step",
				allChecked: true,
			});
			// null means "skip": install no triggers at all, rather than guessing.
			const guids = picked === null ? [] : picked.map((index) => list[index].guid);
			chosen = { ...options, profileGuids: guids };
			const replanned = planInstall(prefs, chosen);
			const triggers = replanned.steps.find((step) => step.id === "triggers");
			console.log(dim(`  ${triggers ? triggers.details.join("; ") : "no triggers"}`));
			plan = replanned;
		}
	}

	if (!plan.steps.some((step) => step.changed)) {
		console.log(green("Nothing left to change."));
		return 0;
	}

	if (await isItermRunning()) {
		console.log();
		const close = await confirm(
			action === "setup"
				? "iTerm2 is running. Close it now, apply the change, and reopen it?"
				: "iTerm2 is running. Close it now, apply the change, and reopen it?",
		);
		if (close) return relaunch(action, prefsDomain(), action === "setup" ? chosen : undefined);
		console.log();
		note([
			"Applying while iTerm2 runs.",
			action === "setup"
				? "The workgroup will not appear until iTerm2 restarts, and the triggers may be lost"
				: "iTerm2 may restore what is being removed when it next saves preferences",
			"the next time iTerm2 saves preferences. Re-run with --relaunch to avoid that.",
		]);
	}

	return applyNow(action, action === "setup" ? chosen : undefined);
}

