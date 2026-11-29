/**
 * Output shared by the CLI commands.
 *
 * Formatting only: no decisions, no filesystem, no process control. `main.mjs`
 * decides, the command modules act, and everything a person reads is assembled here
 * so the wording stays consistent between `setup`, `uninstall`, `status` and `verify`.
 */

import { WORKGROUP_NAME } from "./plan.mjs";
import { bold, dim, green, red, yellow } from "./ui.mjs";

function printProfiles(list) {
	for (const profile of list) {
		const ours = profile.triggers.filter(
			(t) => t?.action === "iTermEnterWorkgroupTrigger" || t?.action === "iTermExitWorkgroupTrigger",
		);
		const pi = ours.some((t) => t?.eventParams?.jobName === "pi");
		const claude = ours.some((t) => t?.eventParams?.jobName === "claude");
		console.log(`  ${String(profile.index + 1).padStart(2)}. ${profile.name.padEnd(24)} ${pi ? green("pi") : dim("pi")} ${claude ? green("claude") : dim("claude")}`);
	}
}

/** @param {{ steps: Array<{ title: string, changed: boolean, blocked?: string, details: string[] }> }} plan */
function printPlan(plan) {
	for (const [i, step] of plan.steps.entries()) {
		const mark = step.blocked ? red("BLOCKED") : step.changed ? yellow("change") : green("ok");
		console.log(`  ${String(i + 1).padStart(2)}. ${step.title.padEnd(22)} ${mark}`);
		for (const detail of step.details) console.log(`      ${dim(detail)}`);
	}
}

function nextSteps() {
	console.log();
	console.log(bold("Next"));
	console.log("  • Press ⌘⇧B (or View > Toolbelt > Show Toolbelt, then Session Status).");
	console.log(`  • Enter the workgroup with Shell > Workgroups > ${WORKGROUP_NAME}.`);
	console.log(dim("  • Run `pi` in a profile you picked: the workgroup opens and closes with it."));
}

export { nextSteps, printPlan, printProfiles };
