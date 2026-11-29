import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NEGATIVE_TTL_MS, probeKey, readProbeCache, writeProbeCache } from "../extensions/pi-iterm2-status/probe-cache.ts";

/**
 * The probe costs about 0.7s of subprocesses, which used to run on every Pi start.
 * These tests pin the cache rules: a positive lasts until the it2 binary changes, a
 * negative expires, so enabling the Python API is picked up without an iTerm2 update.
 */

function withTempDir(run: (cachePath: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "pi-probe-cache-"));
	try {
		run(join(dir, "probe.json"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("probe cache", () => {
	test("a missing or unreadable cache means probe again", () => {
		withTempDir((cachePath) => {
			assert.equal(readProbeCache(cachePath, "/it2"), null);
			writeFileSync(cachePath, "{not json");
			assert.equal(readProbeCache(cachePath, "/it2"), null);
		});
	});

	test("a positive verdict is reused", () => {
		withTempDir((cachePath) => {
			writeProbeCache(cachePath, "/it2", true, "changed the session status");
			assert.deepEqual(readProbeCache(cachePath, "/it2"), { ready: true, reason: "changed the session status" });
		});
	});

	test("a positive verdict never expires on its own", () => {
		withTempDir((cachePath) => {
			const now = Date.now();
			writeProbeCache(cachePath, "/it2", true, "ok", now);
			assert.notEqual(readProbeCache(cachePath, "/it2", now + 365 * 24 * 60 * 60 * 1000), null);
		});
	});

	test("a negative verdict expires, so enabling the Python API is picked up", () => {
		withTempDir((cachePath) => {
			const now = Date.now();
			writeProbeCache(cachePath, "/it2", false, "python api disabled", now);
			assert.equal(readProbeCache(cachePath, "/it2", now + 60_000)?.ready, false, "still fresh");
			assert.equal(readProbeCache(cachePath, "/it2", now + NEGATIVE_TTL_MS + 1), null, "expired");
		});
	});

	test("a different it2 binary invalidates the verdict", () => {
		withTempDir((cachePath) => {
			const it2 = join(cachePath, "..", "it2");
			writeFileSync(it2, "#!/bin/sh\nexit 0\n");
			writeProbeCache(cachePath, it2, true, "ok");
			assert.notEqual(readProbeCache(cachePath, it2), null, "same binary, reused");

			// A new build of iTerm2 replaces the binary: different size and mtime.
			writeFileSync(it2, "#!/bin/sh\nexit 0\n# new build\n");
			assert.equal(readProbeCache(cachePath, it2), null, "changed binary, probe again");
		});
	});

	test("the key names a missing binary by its path alone", () => {
		assert.equal(probeKey("/nonexistent/it2"), "/nonexistent/it2");
	});
});
