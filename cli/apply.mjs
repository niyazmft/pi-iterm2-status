/**
 * Apply and reverse an install.
 *
 * Shared by `main.mjs` (interactive use) and `apply-pending.mjs` (the detached
 * worker that runs after iTerm2 has quit), so the two can never disagree about
 * what an install means or what gets recorded.
 */

import { deleteRecord, readPrefs, readRecord, writePrefs, writeRecord } from "./prefs.mjs";
import { WORKGROUP_ID, planInstall, planUninstall } from "./plan.mjs";

/**
 * @param {{ domain: string, options?: any, log?: (line: string) => void }} input
 */
export async function applySetup({ domain, options = {}, log = () => {} }) {
	const prefs = await readPrefs(domain);
	const plan = planInstall(prefs, options);
	const blocked = plan.steps.find((step) => step.blocked);
	if (blocked) throw new Error(`refusing to write: ${blocked.blocked}`);

	for (const step of plan.steps) log(`${step.title}: ${step.changed ? "change" : "ok"} — ${step.details.join("; ")}`);

	if (plan.steps.every((step) => !step.changed)) return { changed: false, backup: null, steps: plan.steps };

	const result = await writePrefs(plan.next, { domain });

	// Merge with any earlier record so re-running setup never forgets an addition
	// that an earlier run made.
	const previous = (await readRecord()) ?? {};
	await writeRecord({
		version: 1,
		installedAt: new Date().toISOString(),
		workgroupId: WORKGROUP_ID,
		toolbeltAdded: [...new Set([...(previous.toolbeltAdded ?? []), ...plan.record.toolbeltAdded])],
		triggers: plan.record.triggers,
		backup: result.backup ?? previous.backup ?? null,
	});
	log(`wrote ${domain}; backup ${result.backup ?? "(none needed)"}`);

	return { changed: true, backup: result.backup, steps: plan.steps };
}

/**
 * @param {{ domain: string, log?: (line: string) => void }} input
 */
export async function applyUninstall({ domain, log = () => {} }) {
	const prefs = await readPrefs(domain);
	const record = await readRecord();
	const plan = planUninstall(prefs, record);
	const blocked = plan.steps.find((step) => step.blocked);
	if (blocked) throw new Error(`refusing to write: ${blocked.blocked}`);

	for (const step of plan.steps) log(`${step.title}: ${step.changed ? "change" : "ok"} — ${step.details.join("; ")}`);

	if (plan.steps.every((step) => !step.changed)) {
		await deleteRecord();
		return { changed: false, backup: null, steps: plan.steps };
	}

	const result = await writePrefs(plan.next, { domain });
	await deleteRecord();
	log(`wrote ${domain}; backup ${result.backup ?? "(none needed)"}`);

	return { changed: true, backup: result.backup, steps: plan.steps };
}
