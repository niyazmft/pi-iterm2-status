/**
 * `verify` — prove on this machine that the chain works.
 *
 * Two halves:
 *   - static: is everything installed where it should be (pure, always runs);
 *   - live:   can a status actually reach iTerm2 from this process.
 *
 * The live half only makes sense from inside an iTerm2 session with the Python API
 * on, so it reports "skipped" with a reason rather than failing. A failure means
 * something is genuinely wrong; a skip means this process cannot see the answer and
 * points at `/pi-iterm2-status` inside Pi, which probes from the place that can.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

import { WORKGROUP_NAME, decodeWorkgroups, isPiTrigger, profiles } from "./plan.mjs";

const run = promisify(execFile);

const BUNDLED_IT2 = "/Applications/iTerm.app/Contents/Resources/utilities/it2";
const BUNDLED_IT2_BETA = "/Applications/iTerm-Beta.app/Contents/Resources/utilities/it2";

/**
 * `it2` is usually not on `$PATH`; the copy inside iTerm2.app behaves the same.
 * Deliberately duplicated from `transports.ts` rather than imported: the CLI is
 * plain JS so it runs on Node 20, where importing TypeScript would need a loader.
 */
export function resolveIt2(env = process.env) {
	const explicit = env.IT2_PATH ?? env.IT2_CLI;
	if (explicit && existsSync(explicit)) return explicit;
	for (const dir of (env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, "it2");
		if (existsSync(candidate)) return candidate;
	}
	for (const candidate of [BUNDLED_IT2, BUNDLED_IT2_BETA]) if (existsSync(candidate)) return candidate;
	return null;
}

/** Which session to address; without one, iTerm2 falls back to the active session. */
export function targetArgs(env = process.env) {
	if (env.TMUX && env.TMUX_PANE) return ["--tmux", env.TMUX, "--tmux-pane", env.TMUX_PANE, "--quiet-if-unresolved"];
	const sessionId = env.ITERM_SESSION_ID?.trim();
	return sessionId ? ["--session", sessionId] : [];
}

/**
 * Everything that can be decided without talking to iTerm2.
 *
 * @param {{
 *   prefs: any,
 *   packages: string[],
 *   extension: { name: string, source: string },
 *   isExtensionInstalled: (packages: string[], info: any) => boolean,
 *   it2Path: string | null,
 *   workgroupId?: string,
 * }} input
 */
export function staticChecks({ prefs, packages, extension, isExtensionInstalled, it2Path, workgroupId = "pi-iterm2-status" }) {
	/** @type {Array<{ id: string, label: string, ok: boolean, detail: string, info?: boolean }>} */
	const checks = [];

	const installed = isExtensionInstalled(packages, extension);
	checks.push({
		id: "extension",
		label: "Pi extension",
		ok: installed,
		detail: installed ? extension.source : `missing from Pi's packages — pi install ${extension.source}`,
	});

	const toolbelt = Array.isArray(prefs.ToolbeltTools) && prefs.ToolbeltTools.map(String).includes("Session Status");
	checks.push({
		id: "toolbelt",
		label: "Session Status tool",
		ok: toolbelt,
		detail: toolbelt ? "enabled in the toolbelt" : 'ToolbeltTools does not include it — run setup',
	});

	const decoded = decodeWorkgroups(prefs);
	const workgroup = decoded.list.find((w) => w?.uniqueIdentifier === workgroupId);
	checks.push({
		id: "workgroup",
		label: "Pi workgroup",
		ok: Boolean(workgroup) && !decoded.error,
		detail: decoded.error
			? `cannot read the workgroups setting: ${decoded.error}`
			: workgroup
				? `"${workgroup.name ?? WORKGROUP_NAME}" with ${Array.isArray(workgroup.sessions) ? workgroup.sessions.length : 0} panes`
				: "not in iTerm2's workgroups — run setup",
	});

	const withTriggers = profiles(prefs).filter((p) => p.triggers.some(isPiTrigger));
	const triggerCount = withTriggers.reduce((total, p) => total + p.triggers.filter(isPiTrigger).length, 0);
	checks.push({
		id: "triggers",
		label: "Auto-enter triggers",
		ok: withTriggers.length > 0,
		detail:
			withTriggers.length > 0
				? `${triggerCount} on ${withTriggers.map((p) => p.name).join(", ")}`
				: "no profile has jobName=pi — run setup",
	});

	checks.push({
		id: "it2",
		label: "it2 tool",
		ok: Boolean(it2Path),
		detail: it2Path ?? "not found ($IT2_PATH, $PATH, or inside iTerm2.app) — needed for the live check",
	});

	const apiOn = prefs.EnableAPIServer === 1 || prefs.EnableAPIServer === true;
	checks.push({
		id: "python-api",
		label: "Python API",
		ok: true,
		info: !apiOn,
		detail: apiOn
			? "enabled — iTerm2 reports status itself"
			: "disabled — status is written with escape sequences instead (works, different palette)",
	});

	return checks;
}

/** iTerm2 prints JSON; be forgiving about anything else. */
export function parseStatus(text) {
	try {
		const value = JSON.parse(String(text).trim());
		return value && typeof value === "object" ? value : null;
	} catch {
		return null;
	}
}

/**
 * Ask iTerm2 to report a session's status, set a sentinel, read it back, restore.
 *
 * `run` is injectable so the whole probe is testable without an iTerm2.
 *
 * @param {{
 *   it2Path: string,
 *   target: string[],
 *   run?: (file: string, args: string[]) => Promise<{ ok: boolean, stdout: string, stderr: string }>,
 * }} input
 */
export async function probeLive({ it2Path, target, run: runner = defaultRunner }) {
	const SENTINEL = "pi-iterm2-status verify";

	const before = await runner(it2Path, ["session", "get-status", ...target]);
	if (!before.ok) {
		return { status: "unavailable", reason: firstLine(before.stderr) || "it2 session get-status failed" };
	}
	const previous = parseStatus(before.stdout);

	const set = await runner(it2Path, [
		"session",
		"set-status",
		"--status",
		"waiting",
		"--dot-color",
		"#f59e0b",
		"--text-color",
		"#f59e0b",
		"--detail",
		SENTINEL,
		...target,
	]);
	if (!set.ok) return { status: "failed", reason: firstLine(set.stderr) || "it2 session set-status failed" };

	const after = await runner(it2Path, ["session", "get-status", ...target]);
	await restore(runner, it2Path, target, previous);

	if (!after.ok) return { status: "failed", reason: "get-status failed after setting the status" };
	const observed = parseStatus(after.stdout);
	const detail = typeof observed?.detail === "string" ? observed.detail : "";
	return detail.includes(SENTINEL)
		? { status: "passed", reason: `iTerm2 reported the sentinel detail back (status=${observed?.status ?? "?"})` }
		: { status: "failed", reason: `iTerm2 did not report the sentinel back (detail=${detail || "empty"})` };
}

async function restore(runner, it2Path, target, previous) {
	const status = typeof previous?.status === "string" ? previous.status : "";
	await runner(it2Path, [
		"session",
		"set-status",
		"--status",
		status,
		"--dot-color",
		typeof previous?.dot_color === "string" ? previous.dot_color : "",
		"--text-color",
		typeof previous?.text_color === "string" ? previous.text_color : "",
		"--detail",
		typeof previous?.detail === "string" ? previous.detail : "",
		...target,
	]);
}

async function defaultRunner(file, args) {
	try {
		const { stdout, stderr } = await run(file, args, { timeout: 15000 });
		return { ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
	} catch (error) {
		return {
			ok: false,
			stdout: String(error.stdout ?? ""),
			stderr: String(error.stderr ?? error.message ?? error),
		};
	}
}

function firstLine(text) {
	return String(text ?? "")
		.split("\n")[0]
		.trim()
		.slice(0, 120);
}
