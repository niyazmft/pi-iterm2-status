/**
 * Read and write an iTerm2 preferences domain, losslessly.
 *
 * Transport is `defaults export` / `defaults import` of a **binary** plist,
 * because that is the only pair of operations that preserves iTerm2's real
 * preferences (see `bplist.mjs` for what the text formats destroy). `defaults`
 * is also the right channel: it goes through `cfprefsd`, so other processes
 * reading the domain see the change.
 *
 * Every write is backed up first and verified afterwards. A write that does not
 * read back identically is rolled back from the backup and reported as an error
 * rather than left half-applied.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { buildBplist, parseBplist } from "./bplist.mjs";
import { deepEqual, firstDifference } from "./equal.mjs";

const run = promisify(execFile);

export const DEFAULT_DOMAIN = "com.googlecode.iterm2";

/** The domain to operate on. Overridable so tests never touch real preferences. */
export function prefsDomain() {
	const override = process.env.PI_ITERM2_PREFS_DOMAIN?.trim();
	return override || DEFAULT_DOMAIN;
}

/** Where the plist lives on disk. Only used for reporting and last-resort backups. */
export function prefsFilePath(domain = prefsDomain()) {
	return join(homedir(), "Library", "Preferences", `${domain}.plist`);
}

/** Installer-owned state: backups and the record file. */
export function supportDir() {
	const override = process.env.PI_ITERM2_STATUS_HOME?.trim();
	return override || join(homedir(), "Library", "Application Support", "pi-iterm2-status");
}

async function withTempFile(run) {
	const dir = await mkdtemp(join(tmpdir(), "pi-iterm2-status-"));
	try {
		return await run(join(dir, "prefs.plist"));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/**
 * Export the domain as raw binary plist bytes.
 * @returns {Promise<Uint8Array>}
 */
export async function readPrefsBytes(domain = prefsDomain()) {
	return withTempFile(async (file) => {
		try {
			await run("defaults", ["export", domain, file]);
		} catch (error) {
			const stderr = String(error.stderr ?? error.message ?? "");
			if (/does not exist/i.test(stderr)) {
				throw new Error(`preferences domain ${domain} does not exist (is iTerm2 installed?)`);
			}
			throw new Error(`defaults export ${domain} failed: ${stderr.trim()}`);
		}
		return new Uint8Array(await readFile(file));
	});
}

/** Export and parse the domain. */
export async function readPrefs(domain = prefsDomain()) {
	return parseBplist(await readPrefsBytes(domain));
}

/** Save the current domain bytes to the backup directory; returns the path. */
export async function backupPrefs(bytes, domain = prefsDomain()) {
	const dir = join(supportDir(), "backups");
	await mkdir(dir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const path = join(dir, `${stamp}-${domain}.plist`);
	await writeFile(path, bytes);
	// Keep a copy of the on-disk file too: it is what a manual recovery uses.
	const onDisk = prefsFilePath(domain);
	if (existsSync(onDisk)) {
		await copyFile(onDisk, join(dir, `${stamp}-${domain}-ondisk.plist`)).catch(() => {});
	}
	return path;
}

/**
 * Import a whole preference domain.
 *
 * @returns {Promise<{ backup: string | null, verified: true }>}
 */
export async function writePrefs(value, { domain = prefsDomain(), backup = true } = {}) {
	const before = await readPrefsBytes(domain);
	const existing = parseBplist(before);

	if (deepEqual(existing, value)) return { backup: null, verified: true };

	const backupPath = backup ? await backupPrefs(before, domain) : null;
	const bytes = buildBplist(value);

	await withTempFile(async (file) => {
		await writeFile(file, bytes);
		await run("defaults", ["import", domain, file]);
	});

	const after = parseBplist(await readPrefsBytes(domain));
	if (!deepEqual(after, value)) {
		const difference = firstDifference(value, after);
		if (backupPath) await restorePrefs(backupPath, domain).catch(() => {});
		throw new Error(
			`preferences did not read back as written (first difference: ${difference ?? "unknown"}); ` +
				(backupPath ? `rolled back from ${backupPath}` : "no backup was available"),
		);
	}

	return { backup: backupPath, verified: true };
}

/** Restore a domain from a backup file. */
export async function restorePrefs(path, domain = prefsDomain()) {
	await run("defaults", ["import", domain, path]);
}

/**
 * Are the values we care about still in the domain?
 *
 * iTerm2 keeps preferences in memory and rewrites them on its own schedule, so a
 * write made while it is running can be discarded without notice. This is the
 * check that catches that.
 *
 * @param {(current: any) => boolean} predicate
 */
export async function durabilityCheck(predicate, domain = prefsDomain()) {
	const current = await readPrefs(domain);
	return { durable: predicate(current), current };
}

/** Installer's own record of what it changed. Absent means "not installed by us". */
export function recordPath() {
	return join(supportDir(), "record.json");
}

/** @returns {Promise<any | null>} */
export async function readRecord() {
	try {
		const text = await readFile(recordPath(), "utf8");
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export async function writeRecord(record) {
	await mkdir(supportDir(), { recursive: true });
	await writeFile(recordPath(), `${JSON.stringify(record, null, 2)}\n`);
}

export async function deleteRecord() {
	await rm(recordPath(), { force: true });
}
