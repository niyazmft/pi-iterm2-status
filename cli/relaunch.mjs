/**
 * The restart dance.
 *
 * iTerm2 reads workgroups once, at launch, and rewrites a profile's whole entry
 * (triggers included) from memory whenever it saves preferences. So a change made
 * from outside while it runs is invisible now and destroyed later — both observed
 * on a real machine, see docs/setup.md §6.
 *
 * Therefore: stage the work, quit iTerm2, apply while it is closed, reopen it.
 * Because this installer usually runs *inside* iTerm2, it cannot do that itself —
 * quitting ends the process. It hands the last step to a detached worker that
 * outlives the terminal, waits for iTerm2 to disappear, applies, and reopens it.
 */

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { supportDir } from "./prefs.mjs";

const run = promisify(execFile);

export const ITERM_BUNDLE_ID = "com.googlecode.iterm2";
export const PROBE_INTERVAL_MS = 400;

export function pendingPath() {
	return join(supportDir(), "pending.json");
}

export function lastRunPath() {
	return join(supportDir(), "last-run.json");
}

export function relaunchLogPath() {
	return join(supportDir(), "relaunch.log");
}

/** Append a line to the worker's log; the worker has no terminal to print to. */
export async function logTo(text) {
	await mkdir(supportDir(), { recursive: true });
	await appendFile(relaunchLogPath(), `[${new Date().toISOString()}] ${text}\n`);
}

/**
 * @returns {Promise<boolean>}
 *
 * AppleScript is the reliable test: `pgrep -x iTerm2` silently fails on macOS
 * (verified — it exits 1 while iTerm2 is running), which would have let the worker
 * apply changes while iTerm2 was still up. `running` does not launch the app.
 */
export async function isItermRunning() {
	try {
		const { stdout } = await run("osascript", ["-e", `application id "${ITERM_BUNDLE_ID}" is running`]);
		return stdout.trim() === "true";
	} catch {
		// Automation permission denied, or no AppleScript: fall back to the process table.
		try {
			await run("pgrep", ["-f", "/iTerm.app/Contents/MacOS/iTerm2"]);
			return true;
		} catch {
			return false;
		}
	}
}

/** Wait for iTerm2 to be gone. Returns false on timeout (nothing was applied). */
export async function waitForItermExit(timeoutMs = 120000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!(await isItermRunning())) return true;
		await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
	}
	return !(await isItermRunning());
}

export async function quitIterm() {
	await run("osascript", ["-e", `tell application id "${ITERM_BUNDLE_ID}" to quit`]);
}

export async function openIterm() {
	await run("open", ["-b", ITERM_BUNDLE_ID]);
}

/** @param {{ action: "setup" | "uninstall", domain: string, options?: any }} spec */
export async function stagePending(spec) {
	await mkdir(supportDir(), { recursive: true });
	const body = JSON.stringify({ version: 1, createdAt: new Date().toISOString(), ...spec }, null, 2);
	await writeFile(pendingPath(), `${body}\n`, { mode: 0o600 });
}

/** @returns {Promise<any | null>} */
export async function readPending() {
	try {
		return JSON.parse(await readFile(pendingPath(), "utf8"));
	} catch {
		return null;
	}
}

export async function clearPending() {
	await rm(pendingPath(), { force: true });
}

/** Record the outcome so `status` can report it after the restart. */
export async function writeLastRun(entry) {
	await mkdir(supportDir(), { recursive: true });
	await writeFile(
		lastRunPath(),
		`${JSON.stringify({ at: new Date().toISOString(), ...entry }, null, 2)}\n`,
		{ mode: 0o600 },
	);
}

/** @returns {Promise<any | null>} */
export async function readLastRun() {
	try {
		return JSON.parse(await readFile(lastRunPath(), "utf8"));
	} catch {
		return null;
	}
}

/**
 * Start the worker in its own session so it survives iTerm2 quitting.
 * Returns its pid for the message we print.
 */
export function spawnWorker() {
	const here = dirname(fileURLToPath(import.meta.url));
	const child = spawn(process.execPath, [join(here, "apply-pending.mjs")], {
		detached: true,
		stdio: "ignore",
		env: process.env,
	});
	child.unref();
	return child.pid;
}
