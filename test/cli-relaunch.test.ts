import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clearPending, readLastRun, readPending, stagePending, writeLastRun } from "../cli/relaunch.mjs";

describe("relaunch staging", () => {
	test("a staged install round-trips and clears", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-iterm2-status-test-"));
		const previous = process.env.PI_ITERM2_STATUS_HOME;
		process.env.PI_ITERM2_STATUS_HOME = dir;
		try {
			await stagePending({ action: "setup", domain: "com.example.test", options: { profileGuids: ["G1"] } });
			const staged = await readPending();
			assert.equal(staged.version, 1);
			assert.equal(staged.action, "setup");
			assert.equal(staged.domain, "com.example.test");
			assert.deepEqual(staged.options.profileGuids, ["G1"]);
			assert.equal(typeof staged.createdAt, "string");

			await clearPending();
			assert.equal(await readPending(), null);
		} finally {
			if (previous === undefined) delete process.env.PI_ITERM2_STATUS_HOME;
			else process.env.PI_ITERM2_STATUS_HOME = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the last run is reported back for status", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-iterm2-status-test-"));
		const previous = process.env.PI_ITERM2_STATUS_HOME;
		process.env.PI_ITERM2_STATUS_HOME = dir;
		try {
			assert.equal(await readLastRun(), null);
			await writeLastRun({ ok: false, action: "setup", message: "iTerm2 did not quit" });
			const run = await readLastRun();
			assert.equal(run.ok, false);
			assert.equal(run.message, "iTerm2 did not quit");
			assert.equal(typeof run.at, "string");
		} finally {
			if (previous === undefined) delete process.env.PI_ITERM2_STATUS_HOME;
			else process.env.PI_ITERM2_STATUS_HOME = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
