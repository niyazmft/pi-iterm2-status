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
 * @param {{ profileGuids?: string[] | null, reviewCommand?: string, workgroup?: boolean }} [options]
 *   `profileGuids: null` means every profile; `workgroup: false` skips the workgroup step.
 * @returns {{ next: any, steps: Array<{ id: string, title: string, changed: boolean, details: string[], blocked?: string }> }}
 */
export function planInstall(prefs, options = {}) {
	const { profileGuids = null, reviewCommand = DEFAULT_REVIEW_COMMAND, workgroup = true } = options;
	const next = clone(prefs);
	/** @type {any[]} */
	const steps = [];

	// 1. toolbelt tool
	{
		const current = Array.isArray(next.ToolbeltTools) ? next.ToolbeltTools.map(String) : [];
		const has = current.includes("Session Status");
		if (!has) next.ToolbeltTools = [...current, "Session Status"];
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
			else list.push(wanted);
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

	// 3. triggers
	{
		const bookmarks = next["New Bookmarks"];
		const all = profiles(prefs);
		const selected = profileGuids === null ? all : all.filter((p) => profileGuids.includes(p.guid));
		const details = [];
		let changed = false;

		for (const profile of selected) {
			const bookmark = Array.isArray(bookmarks) ? bookmarks[profile.index] : undefined;
			if (!bookmark) continue;
			const existing = Array.isArray(bookmark.Triggers) ? bookmark.Triggers : [];
			const merged = mergeTriggers(existing);
			const ours = existing.filter(isPiTrigger).length;
			const isSame = deepEqual(merged, existing);
			if (!isSame) {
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

		if (selected.length === 0) details.push("no profiles selected");
		steps.push({ id: "triggers", title: "Auto-enter triggers", changed, details });
	}

	return { next, steps };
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
		complete: toolbelt && hasWorkgroup && withTriggers.length > 0,
	};
}
