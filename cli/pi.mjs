/**
 * What Pi knows about this package, and how to install it.
 *
 * Pi records installed extensions in `~/.pi/agent/settings.json` under `packages`,
 * as source strings: `npm:pi-subagents`, `git:github.com:user/repo`, a local path.
 * That is the only reliable place to detect "is this installed" — the extension
 * being *loaded* in a running session says nothing about whether it survives a
 * restart.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

/** Overridable so a test can point at a scratch settings file. */
export function settingsPath() {
	return process.env.PI_ITERM2_STATUS_PI_SETTINGS || join(homedir(), ".pi/agent/settings.json");
}

/**
 * Where this package lives, and what source string Pi should be given for it.
 *
 * Inside `node_modules` it came from npm, so the source is the registry name.
 * Otherwise it is a checkout, and the source is its path.
 */
export function packageInfo() {
	const file = resolve(join(here, "..", "package.json"));
	const pkg = JSON.parse(readFileSync(file, "utf8"));
	const dir = dirname(file);
	const fromRegistry = dir.includes(`${sep}node_modules${sep}`);
	return {
		name: String(pkg.name ?? "pi-iterm2-status"),
		version: String(pkg.version ?? "0.0.0"),
		dir,
		source: fromRegistry ? `npm:${pkg.name}` : dir,
		fromRegistry,
	};
}

/** The `packages` array from Pi's settings, or [] when there is none. */
export async function readPackages() {
	try {
		const raw = JSON.parse(await readFile(settingsPath(), "utf8"));
		return Array.isArray(raw.packages) ? raw.packages.map(String) : [];
	} catch {
		return [];
	}
}

/**
 * Is this package installed for Pi — by source string, by registry name, or by
 * path (a checkout installed as `pi install ./`)?
 */
export function isInstalled(packages, info) {
	return matchedEntry(packages, info) !== null;
}

/**
 * The entry Pi actually recorded, or null.
 *
 * Worth returning the entry rather than a boolean: a checkout reports its own path
 * as the source, so `isInstalled` alone would make `status` claim the extension is
 * installed from the checkout even when Pi recorded `npm:pi-iterm2-status`.
 */
export function matchedEntry(packages, info) {
	for (const entry of packages) {
		const value = String(entry).trim();
		if (value === info.source) return value;
		if (value === `npm:${info.name}`) return value;
		// Tolerate an `@version` suffix and a trailing slash on a path.
		if (value.split("@")[0] === `npm:${info.name}`) return value;
		if (value.replace(/\/+$/, "") === info.dir) return value;
		if (value.includes(info.name)) return value;
	}
	return null;
}

/**
 * Run `pi install <source>`.
 *
 * `--approve` only for a checkout: it is Pi's acknowledgement that the local
 * project's files are trusted, which is exactly what a local path means. Without
 * it Pi can stop and wait for an answer, and this CLI has nowhere to show one.
 */
export async function installExtension(info) {
	const args = ["install", info.source];
	if (!info.fromRegistry) args.push("--approve");
	const { stdout, stderr } = await run("pi", args, { timeout: 180000 });
	return { source: info.source, stdout: String(stdout ?? "").trim(), stderr: String(stderr ?? "").trim() };
}
