/**
 * Pure planning for the installer: given a preferences tree, decide exactly what
 * would change, and produce the new tree.
 *
 * No I/O lives here, so `--dry-run` and the real install share one code path and
 * a test can assert the diff without an iTerm2 in sight. Shapes mirror iTerm2's
 * own Claude Code integration as read from a live 3.7.9 profile list; the
 * divergences are documented in `docs/setup.md` §4.
 */

import { deepEqual } from "./equal.mjs";

export const WORKGROUP_ID = "pi-iterm2-status";
export const WORKGROUP_NAME = "Pi";
export const ENTER_ACTION = "iTermEnterWorkgroupTrigger";
export const EXIT_ACTION = "iTermExitWorkgroupTrigger";
export const MATCH_ENTER = 113;
export const MATCH_EXIT = 114;
export const JOB_NAME = "pi";
export const DEFAULT_REVIEW_COMMAND = 'pi "review the uncommitted changes"';

/** iTerm2 substitutes `\(gitBase)` at run time; the backslash is part of the value. */
const GIT_BASE = "\\(gitBase)";
const GIT_FILE = "\\(file)";

/** The workgroup to install. Mirrors Claude's three panes, minus Claude-only parts. */
export function piWorkgroup({ reviewCommand = DEFAULT_REVIEW_COMMAND } = {}) {
	const id = WORKGROUP_ID;
	return {
		uniqueIdentifier: id,
		name: WORKGROUP_NAME,
		sessions: [
			{
				uniqueIdentifier: `${id}.main`,
				kind: { kind: "root" },
				mode: "regular",
				displayName: "Chat",
				command: "",
				perFileCommand: "",
				urlString: "",
				toolbarItems: [{ kind: "modeSwitcher" }, { kind: "gitStatus" }],
			},
			{
				uniqueIdentifier: `${id}.diff`,
				kind: { kind: "peer" },
				parentID: `${id}.main`,
				mode: "diff",
				displayName: "Diff",
				command: `git difftool -y -x vimdiff ${GIT_BASE}`,
				perFileCommand: `git difftool -y -x vimdiff ${GIT_BASE} -- ${GIT_FILE}`,
				urlString: "",
				toolbarItems: [
					{ kind: "modeSwitcher" },
					{ kind: "changedFileSelector" },
					{ kind: "gitBaseSelector" },
				],
			},
			{
				uniqueIdentifier: `${id}.review`,
				kind: { kind: "peer" },
				parentID: `${id}.main`,
				mode: "regular",
				displayName: "Review",
				command: reviewCommand,
				perFileCommand: "",
				urlString: "",
				toolbarItems: [{ kind: "modeSwitcher" }, { kind: "reload" }],
			},
		],
	};
}

/** The enter/exit trigger pair, exactly as iTerm2 writes them for Claude. */
export function piTriggerPair() {
	return [
		{
			action: ENTER_ACTION,
			matchType: MATCH_ENTER,
			parameter: WORKGROUP_ID,
			eventParams: { jobName: JOB_NAME },
			contentregex: "",
			regex: "",
			partial: 0,
			disabled: 0,
		},
		{
			action: EXIT_ACTION,
			matchType: MATCH_EXIT,
			parameter: "",
			eventParams: { jobName: JOB_NAME, leaderOnly: 1 },
			contentregex: "",
			regex: "",
			partial: 0,
			disabled: 0,
		},
	];
}

/** A trigger belongs to us if it is a workgroup trigger filtered on the pi job. */
export function isPiTrigger(trigger) {
	if (!trigger || typeof trigger !== "object") return false;
	const action = trigger.action;
	if (action !== ENTER_ACTION && action !== EXIT_ACTION) return false;
	return trigger.eventParams?.jobName === JOB_NAME;
}

/** Decode the `Workgroups` data blob (UTF-8 JSON bytes). */
export function decodeWorkgroups(prefs) {
	const raw = prefs.Workgroups;
	if (raw === undefined) return { list: [], error: null };
	if (!(raw instanceof Uint8Array)) {
		return { list: [], error: `Workgroups is ${typeof raw}, expected data` };
	}
	if (raw.length === 0) return { list: [], error: null };
	try {
		const parsed = JSON.parse(new TextDecoder("utf-8").decode(raw));
		if (!Array.isArray(parsed)) return { list: [], error: "Workgroups is not an array" };
		return { list: parsed, error: null };
	} catch (error) {
		return { list: [], error: `Workgroups is not valid JSON: ${String(error)}` };
	}
}

/** Encode a workgroup list back into the data blob iTerm2 expects. */
export function encodeWorkgroups(list) {
	return new TextEncoder().encode(JSON.stringify(list));
}

/** Profiles, in iTerm2's order, with a display name that is never empty. */
export function profiles(prefs) {
	const bookmarks = prefs["New Bookmarks"];
	if (!Array.isArray(bookmarks)) return [];
	return bookmarks.map((profile, index) => ({
		index,
		name: String(profile?.Name ?? "").trim() || `Profile ${index + 1}`,
		guid: String(profile?.Guid ?? ""),
		triggers: Array.isArray(profile?.Triggers) ? profile.Triggers : [],
	}));
}

/**
 * Install our pair, replacing any existing pair in place.
 * Returns a new array; idempotent, and never duplicates.
 */
export function mergeTriggers(existing, pair = piTriggerPair()) {
	const kept = [];
	let placed = false;
	for (const trigger of existing) {
		if (isPiTrigger(trigger)) {
			if (!placed) {
				kept.push(...pair);
				placed = true;
			}
			continue;
		}
		kept.push(trigger);
	}
	if (!placed) kept.push(...pair);
	return kept;
}

const clone = (value) => structuredClone(value);

/**
 * Compute the full install plan.
 *
 * @param {any} prefs parsed preferences
 * @param {{
 *   profileGuids?: string[] | null,
 *   reviewCommand?: string,
 *   workgroup?: boolean,
 *   extensionInstalled?: boolean,
 *   extensionSource?: string,
 *   advanced?: boolean,
 * }} [options]
 *   `profileGuids` defaults to `[]`, i.e. no auto-enter triggers; `null` means every
 *   profile, which is what `--profiles all` passes. `workgroup: false` skips the
 *   workgroup step; `extensionInstalled` adds the external `pi install` step;
 *   `advanced` adds the Python API step and sets the flag.
 * @returns {{
 *   next: any,
 *   steps: Array<{ id: string, title: string, changed: boolean, details: string[], blocked?: string }>,
 *   record: { toolbeltAdded: string[], workgroupAdded: boolean, triggers: Array<{ profileGuid: string, profileName: string, createdKey: boolean }> },
 * }}
 */
export function planInstall(prefs, options = {}) {
	// Auto-enter is opt-in: with no selection nothing starts the workgroup, so no
	// second `pi` can be spawned just by opening a terminal.
	const { profileGuids = [], reviewCommand = DEFAULT_REVIEW_COMMAND, workgroup = true } = options;
	const next = clone(prefs);
	/** @type {any[]} */
	const steps = [];
	/** What was added, so `uninstall` can reverse exactly this and nothing else. */
	const record = {
		toolbeltAdded: /** @type {string[]} */ ([]),
		workgroupAdded: false,
		triggers: /** @type {Array<{ profileGuid: string, profileName: string, createdKey: boolean }>} */ ([]),
	};

	// 0. the Pi extension itself — an action outside preferences, so it mutates nothing
	if (options.extensionInstalled !== undefined) {
		const installed = options.extensionInstalled === true;
		steps.push({
			id: "extension",
			title: "Pi extension",
			changed: !installed,
			details: [
				installed
					? "already installed for Pi"
					: `install ${options.extensionSource ?? "this package"} with \`pi install\``,
			],
		});
	}

	// 0b. the Python API, only on the advanced path: it is what lets iTerm2 own
	// the status wording and palette instead of us writing escape sequences.
	if (options.advanced) {
		const alreadyOn = prefs.EnableAPIServer === 1 || prefs.EnableAPIServer === true;
		if (!alreadyOn) next.EnableAPIServer = 1;
		steps.push({
			id: "python-api",
			title: "Python API",
			changed: !alreadyOn,
			details: [
				alreadyOn
					? "already enabled"
					: "enable it so iTerm2 reports status itself (macOS asks you to confirm; needs a restart)",
			],
		});
	}

	// 1. toolbelt tool
	{
		const current = Array.isArray(next.ToolbeltTools) ? next.ToolbeltTools.map(String) : [];
		const has = current.includes("Session Status");
		if (!has) {
			next.ToolbeltTools = [...current, "Session Status"];
			record.toolbeltAdded.push("Session Status");
		}
		steps.push({
			id: "toolbelt",
			title: "Session Status tool",
			changed: !has,
			details: has
				? ["already enabled in the toolbelt"]
				: [`ToolbeltTools += "Session Status" (now: ${[...current, "Session Status"].join(", ")})`],
		});
	}

	// 2. workgroup
	{
		const decoded = decodeWorkgroups(prefs);
		const wanted = piWorkgroup({ reviewCommand });
		if (!workgroup) {
			steps.push({ id: "workgroup", title: "Pi workgroup", changed: false, details: ["skipped"] });
		} else if (decoded.error) {
			steps.push({
				id: "workgroup",
				title: "Pi workgroup",
				changed: false,
				details: [`cannot read existing workgroups: ${decoded.error}`],
				blocked: decoded.error,
			});
		} else {
			const existingIndex = decoded.list.findIndex((w) => w?.uniqueIdentifier === WORKGROUP_ID);
			const same = existingIndex >= 0 && deepEqual(decoded.list[existingIndex], wanted);
			const list = [...decoded.list];
			if (existingIndex >= 0) list[existingIndex] = wanted;
			else {
				list.push(wanted);
				record.workgroupAdded = true;
			}
			next.Workgroups = encodeWorkgroups(list);
			steps.push({
				id: "workgroup",
				title: "Pi workgroup",
				changed: !same,
				details: [
					same
						? `"${WORKGROUP_NAME}" already present (chat / diff / review)`
						: existingIndex >= 0
							? `replace workgroup "${WORKGROUP_NAME}" with the current definition`
							: `append workgroup "${WORKGROUP_NAME}": Chat / Diff / Review`,
				],
			});
		}
	}

	// 3. triggers — declarative: chosen profiles carry the pair, every other profile
	// ends up without one. That makes `--profiles none` the way to turn auto-enter
	// off, and makes a re-run converge instead of accumulating.
	{
		const bookmarks = next["New Bookmarks"];
		const all = profiles(prefs);
		const wanted = profileGuids === null ? null : new Set(profileGuids);
		const details = [];
		let changed = false;
		let chosen = 0;

		for (const profile of all) {
			const bookmark = Array.isArray(bookmarks) ? bookmarks[profile.index] : undefined;
			if (!bookmark) continue;
			const existing = Array.isArray(bookmark.Triggers) ? bookmark.Triggers : [];
			const ours = existing.filter(isPiTrigger).length;

			if (wanted !== null && !wanted.has(profile.guid)) {
				// Not chosen: auto-enter must not fire here. Write only when there is
				// something to remove, so an untouched profile stays byte-identical.
				if (ours === 0) continue;
				bookmark.Triggers = existing.filter((trigger) => !isPiTrigger(trigger));
				changed = true;
				details.push(`${profile.name}: remove ${ours} pi trigger${ours === 1 ? "" : "s"} (not selected)`);
				continue;
			}

			chosen += 1;
			const merged = mergeTriggers(existing);
			const isSame = deepEqual(merged, existing);
			if (!isSame) {
				record.triggers.push({
					profileGuid: profile.guid,
					profileName: profile.name,
					// Recorded before the key is created, or it would always be false.
					createdKey: !Object.hasOwn(bookmark, "Triggers"),
				});
				bookmark.Triggers = merged;
				changed = true;
			}
			details.push(
				isSame
					? `${profile.name}: already installed`
					: ours > 0
						? `${profile.name}: replace existing pi trigger pair`
						: `${profile.name}: add enter + exit triggers (jobName=pi)`,
			);
		}

		if (chosen === 0) details.unshift("none selected — Pi opens this workgroup only when you ask (Shell > Workgroups > Pi)");
		steps.push({ id: "triggers", title: "Auto-enter triggers", changed, details });
	}

	return { next, steps, record };
}

/**
 * Compute the reversal.
 *
 * `record` is what `planInstall` reported. With it, only what we added is
 * removed. Without it (a user who deleted the record, or installed by hand) the
 * safe subset is removed: our workgroup and our triggers, while anything shared
 * with another tool — the Session Status tool, the Python API flag — is left
 * alone, because we cannot prove we added it.
 */
export function planUninstall(prefs, record) {
	const next = clone(prefs);
	/** @type {any[]} */
	const steps = [];
	const workgroupId = record?.workgroupId ?? WORKGROUP_ID;

	// 1. workgroup
	{
		const decoded = decodeWorkgroups(prefs);
		if (decoded.error) {
			steps.push({
				id: "workgroup",
				title: "Pi workgroup",
				changed: false,
				details: [`cannot read existing workgroups: ${decoded.error}`],
				blocked: decoded.error,
			});
		} else {
			const kept = decoded.list.filter((w) => w?.uniqueIdentifier !== workgroupId);
			const changed = kept.length !== decoded.list.length;
			if (changed) next.Workgroups = encodeWorkgroups(kept);
			steps.push({
				id: "workgroup",
				title: "Pi workgroup",
				changed,
				details: [changed ? `remove workgroup "${WORKGROUP_NAME}"` : "not present"],
			});
		}
	}

	// 2. triggers
	{
		// An empty list means the record lost the detail (a later no-op run used to
		// overwrite it), so fall back to scanning every profile rather than reporting
		// "nothing to clean up" while triggers are still installed.
		const recorded =
			Array.isArray(record?.triggers) && record.triggers.length > 0
				? record.triggers.map((t) => t.profileGuid).filter(Boolean)
				: null;
		const all = profiles(prefs);
		/** @type {Array<{ index: number, name: string, guid: string }>} */
		const targets =
			recorded === null
				? all
						.filter((p) => p.triggers.some(isPiTrigger))
						.map((p) => ({ index: p.index, name: p.name, guid: p.guid }))
				: all
						.filter((p) => recorded.includes(p.guid))
						.map((p) => ({ index: p.index, name: p.name, guid: p.guid }));

		const details = [];
		let changed = false;
		const bookmarks = next["New Bookmarks"];
		for (const target of targets) {
			const bookmark = Array.isArray(bookmarks) ? bookmarks[target.index] : undefined;
			if (!bookmark) continue;
			const existing = Array.isArray(bookmark.Triggers) ? bookmark.Triggers : [];
			const kept = existing.filter((t) => !isPiTrigger(t));
			const removed = existing.length - kept.length;
			if (removed > 0) {
				const entry = Array.isArray(record?.triggers)
					? record.triggers.find((t) => t.profileGuid === target.guid)
					: undefined;
				if (kept.length === 0 && entry?.createdKey) delete bookmark.Triggers;
				else bookmark.Triggers = kept;
				changed = true;
				details.push(`${target.name}: remove ${removed} pi trigger${removed === 1 ? "" : "s"}`);
			} else {
				details.push(`${target.name}: no pi triggers`);
			}
		}
		if (targets.length === 0) details.push("no profiles to clean up");
		steps.push({ id: "triggers", title: "Auto-enter triggers", changed, details });
	}

	// 3. toolbelt tool — only if we can prove we added it
	{
		const added = Array.isArray(record?.toolbeltAdded) ? record.toolbeltAdded : [];
		const current = Array.isArray(next.ToolbeltTools) ? next.ToolbeltTools.map(String) : [];
		if (added.includes("Session Status") && current.includes("Session Status")) {
			next.ToolbeltTools = current.filter((tool) => tool !== "Session Status");
			steps.push({
				id: "toolbelt",
				title: "Session Status tool",
				changed: true,
				details: ["remove \"Session Status\" from ToolbeltTools (this installer added it)"],
			});
		} else {
			steps.push({
				id: "toolbelt",
				title: "Session Status tool",
				changed: false,
				details: ["left enabled: it was already there before this installer ran"],
			});
		}
	}

	return { next, steps };
}

/**
 * Keep what an earlier run recorded, and update only the profiles this run touched.
 * Without this, re-running setup when everything is already in place would overwrite
 * the record with an empty trigger list, and uninstall would then leave the triggers
 * behind.
 *
 * @param {Array<{ profileGuid: string, profileName?: string, createdKey?: boolean }> | undefined} previous
 * @param {Array<{ profileGuid: string, profileName?: string, createdKey?: boolean }> | undefined} added
 * @returns {Array<{ profileGuid: string, profileName?: string, createdKey?: boolean }>}
 */
export function mergeTriggerRecord(previous, added) {
	/** @type {Map<string, any>} */
	const byGuid = new Map();
	for (const entry of previous ?? []) if (entry?.profileGuid) byGuid.set(entry.profileGuid, entry);
	for (const entry of added ?? []) if (entry?.profileGuid) byGuid.set(entry.profileGuid, entry);
	return [...byGuid.values()];
}

/** Does the preferences tree already contain a complete install? */
export function isInstalled(prefs) {
	const toolbelt = Array.isArray(prefs.ToolbeltTools) && prefs.ToolbeltTools.map(String).includes("Session Status");
	const decoded = decodeWorkgroups(prefs);
	const hasWorkgroup = decoded.list.some((w) => w?.uniqueIdentifier === WORKGROUP_ID);
	const withTriggers = profiles(prefs).filter((p) => p.triggers.some(isPiTrigger));
	return {
		toolbelt,
		workgroup: hasWorkgroup,
		workgroupError: decoded.error,
		profilesWithTriggers: withTriggers.map((p) => p.name),
		// Auto-enter is optional, so an install without it is still complete.
		complete: toolbelt && hasWorkgroup,
	};
}
