/**
 * Apply and reverse an install.
 *
 * Shared by `main.mjs` (interactive use) and `apply-pending.mjs` (the detached
 * worker that runs after iTerm2 has quit), so the two can never disagree about
 * what an install means or what gets recorded.
 */

import { deleteRecord, readPrefs, readRecord, writePrefs, writeRecord } from "./prefs.mjs";
import { installExtension, isInstalled as isExtensionInstalled, packageInfo, readPackages } from "./pi.mjs";
import { WORKGROUP_ID, mergeTriggerRecord, planInstall, planUninstall } from "./plan.mjs";

/**
 * @param {{
 *   domain: string,
 *   options?: any,
 *   log?: (line: string) => void,
 * }} input
 */
export async function applySetup({ domain, options = {}, log = () => {} }) {
	const prefs = await readPrefs(domain);
	const plan = planInstall(prefs, options);
	const blocked = plan.steps.find((step) => step.blocked);
	if (blocked) throw new Error(`refusing to write: ${blocked.blocked}`);

	for (const step of plan.steps) {
		if (step.changed) log(`${step.title}: ${step.details.join("; ")}`);
	}

	// The extension is a side effect outside preferences, and it comes first: if it
	// cannot be installed, the rest is still worth having, but the failure has to be
	// visible rather than silent.
	/** @type {{ ok: boolean, source: string, error?: string } | null} */
	let extension = null;
	const extensionStep = plan.steps.find((step) => step.id === "extension");
	if (extensionStep?.changed) {
		const info = packageInfo();
		try {
			await installExtension(info);
			// Exit code 0 is not evidence: Pi could have written nothing. Re-read its
			// settings and require the package to actually be listed.
			const installed = isExtensionInstalled(await readPackages(), info);
			extension = installed
				? { ok: true, source: info.source }
				: { ok: false, source: info.source, error: `pi install ran, but ${info.name} is not in Pi's packages` };
			log(installed ? `installed the Pi extension from ${info.source}` : extension.error);
		} catch (error) {
			extension = { ok: false, source: info.source, error: error instanceof Error ? error.message : String(error) };
			log(`could not install the Pi extension: ${extension.error}`);
		}
	}

	const preferencesChange = plan.steps.some((step) => step.changed && step.id !== "extension");
	const previous = (await readRecord()) ?? {};
	const nextRecord = {
		version: 1,
		installedAt: new Date().toISOString(),
		workgroupId: WORKGROUP_ID,
		// Merge, so re-running setup never forgets an addition an earlier run made.
		toolbeltAdded: [...new Set([...(previous.toolbeltAdded ?? []), ...plan.record.toolbeltAdded])],
		triggers: mergeTriggerRecord(previous.triggers, plan.record.triggers),
		advanced: Boolean(options.advanced) || Boolean(previous.advanced),
		extension: extension ?? previous.extension ?? null,
		backup: previous.backup ?? null,
	};

	if (!preferencesChange) {
		if (extension) await writeRecord(nextRecord);
		return { changed: Boolean(extension?.ok), backup: null, steps: plan.steps, extension };
	}

	const result = await writePrefs(plan.next, { domain });
	await writeRecord({ ...nextRecord, backup: result.backup ?? previous.backup ?? null });
	log(`wrote ${domain}; backup ${result.backup ?? "(none needed)"}`);

	return { changed: true, backup: result.backup, steps: plan.steps, extension };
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

	return { changed: true, backup: result.backup, steps: plan.steps, advanced: record?.advanced === true };
}
