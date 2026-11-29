/**
 * Remembering whether iTerm2's agent-hook layer works.
 *
 * Probing it costs about 0.7s of `it2` subprocesses, and it ran on every single Pi
 * start — which is exactly the startup delay users noticed after installing. The
 * answer cannot change unless the `it2` binary itself changes (that is what an iTerm2
 * update does), so the result is cached against the binary's identity.
 *
 * A *positive* result is trusted until the binary changes. A *negative* one expires
 * after an hour: the Python API can be switched on in iTerm2 without touching the
 * binary, and a stale "no" would otherwise keep the better layer off forever.
 */

import { readFileSync, statSync, writeFileSync } from "node:fs";

export const NEGATIVE_TTL_MS = 60 * 60 * 1000;

/** Identity of the `it2` binary: path, size and mtime. */
export function probeKey(it2Path: string): string {
	try {
		const stat = statSync(it2Path);
		return `${it2Path}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
	} catch {
		return it2Path;
	}
}

interface CacheEntry {
	key?: string;
	ready?: boolean;
	reason?: string;
	at?: number;
}

/**
 * The cached verdict, or null when it must be probed again.
 *
 * @param {string} cachePath
 * @param {string} it2Path
 * @param {number} [now]
 */
export function readProbeCache(cachePath: string, it2Path: string, now = Date.now()): { ready: boolean; reason: string } | null {
	let entry: CacheEntry;
	try {
		entry = JSON.parse(readFileSync(cachePath, "utf8")) as CacheEntry;
	} catch {
		return null;
	}
	if (entry.key !== probeKey(it2Path)) return null;
	const ready = entry.ready === true;
	const age = now - (typeof entry.at === "number" ? entry.at : 0);
	if (!ready && age > NEGATIVE_TTL_MS) return null;
	return { ready, reason: entry.reason ?? (ready ? "cached" : "cached failure") };
}

/** @param {string} cachePath */
export function writeProbeCache(cachePath: string, it2Path: string, ready: boolean, reason: string, now = Date.now()): void {
	const entry: CacheEntry = { key: probeKey(it2Path), ready, reason, at: now };
	try {
		writeFileSync(cachePath, `${JSON.stringify(entry, null, 2)}\n`);
	} catch {
		/* a cache that cannot be written is not an error worth surfacing */
	}
}
