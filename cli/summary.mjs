/**
 * Pure presentation of a plan — what a person reads before saying yes.
 *
 * No I/O, so the wording and the classification (changing / already in place /
 * blocked) are unit-testable without a terminal.
 */

export const WILL_NOT_TOUCH =
	"It will not touch iTerm2's Claude Code integration, your other profiles, your shell " +
	"configuration, or anything outside iTerm2's preferences.";

/**
 * @param {{ steps: Array<{ id: string, title: string, changed: boolean, details: string[], blocked?: string }> }} plan
 */
export function summarize(plan) {
	/** @type {Array<{ id: string, title: string, detail: string, kind: "change" | "blocked" }>} */
	const changes = [];
	/** @type {Array<{ id: string, title: string, detail: string }>} */
	const unchanged = [];

	for (const step of plan.steps) {
		const detail = step.details.join("; ");
		if (step.blocked) changes.push({ id: step.id, title: step.title, detail, kind: "blocked" });
		else if (step.changed) changes.push({ id: step.id, title: step.title, detail, kind: "change" });
		else unchanged.push({ id: step.id, title: step.title, detail });
	}

	/** @type {string[]} */
	const lines = [];
	if (changes.length > 0) {
		lines.push("This will change:");
		changes.forEach((change, index) => {
			lines.push(`  ${index + 1}. ${change.title.padEnd(22)} ${change.detail}`);
		});
	}
	if (unchanged.length > 0) {
		if (lines.length > 0) lines.push("");
		lines.push("Already in place:");
		for (const entry of unchanged) lines.push(`  • ${entry.title} — ${entry.detail}`);
	}

	return { changes, unchanged, lines, hasChanges: changes.length > 0 };
}

/**
 * Which profiles the picker should offer, and how each row is annotated.
 *
 * @param {Array<{ index: number, name: string, guid: string, triggers: any[] }>} list
 * @param {(trigger: any) => boolean} isPiTrigger
 */
export function profileChoices(list, isPiTrigger) {
	return list.map((profile) => {
		const installed = profile.triggers.filter(isPiTrigger).length > 0;
		return {
			guid: profile.guid,
			label: profile.name,
			note: installed ? "already has pi triggers" : "",
		};
	});
}
