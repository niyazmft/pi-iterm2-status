import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describeTarget, resolveIt2, targetArgs } from "../shared/it2.mjs";

/**
 * `shared/it2.mjs` is the single source of truth for both the extension and the CLI,
 * so these tests guard behaviour that used to be duplicated in two files and could
 * silently drift apart.
 */

function withFakeIt2(run: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "pi-it2-"));
	try {
		const bin = join(dir, "bin");
		mkdirSync(bin);
		const it2 = join(bin, "it2");
		writeFileSync(it2, "#!/bin/sh\nexit 0\n");
		chmodSync(it2, 0o755);
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("it2 discovery", () => {
	test("an explicit override wins", () => {
		withFakeIt2((dir) => {
			const explicit = join(dir, "bin", "it2");
			assert.equal(resolveIt2({ IT2_PATH: explicit, PATH: "" }), explicit);
		});
	});

	test("falls back to $PATH when the override does not exist", () => {
		withFakeIt2((dir) => {
			const onPath = join(dir, "bin", "it2");
			assert.equal(resolveIt2({ IT2_PATH: join(dir, "nope"), PATH: join(dir, "bin") }), onPath);
		});
	});

	test("ignores an empty $PATH entry instead of resolving against the cwd", () => {
		withFakeIt2((dir) => {
			const onPath = join(dir, "bin", "it2");
			// A leading separator produces an empty component, which must not become "".
			assert.equal(resolveIt2({ PATH: `:${join(dir, "bin")}` }), onPath);
		});
	});
});

describe("session targeting", () => {
	test("a tmux pane wins over the iTerm2 session id", () => {
		assert.deepEqual(targetArgs({ TMUX: "/tmp/tmux-501/default,123,0", TMUX_PANE: "%3", ITERM_SESSION_ID: "w0t0p0:ABC" }), [
			"--tmux",
			"/tmp/tmux-501/default,123,0",
			"--tmux-pane",
			"%3",
			"--quiet-if-unresolved",
		]);
	});

	test("otherwise the session id is addressed explicitly", () => {
		assert.deepEqual(targetArgs({ ITERM_SESSION_ID: "w0t0p0:ABC" }), ["--session", "w0t0p0:ABC"]);
	});

	test("with neither, nothing is passed and iTerm2 uses the active session", () => {
		assert.deepEqual(targetArgs({}), []);
	});

	test("a tmux session without a pane falls back to the session id", () => {
		assert.deepEqual(targetArgs({ TMUX: "/tmp/tmux", ITERM_SESSION_ID: "w0t0p0:ABC" }), ["--session", "w0t0p0:ABC"]);
	});

	test("describes the target for the doctor command", () => {
		assert.equal(describeTarget({ TMUX: "/tmp/tmux", TMUX_PANE: "%3" }), "tmux pane %3");
		assert.equal(describeTarget({ ITERM_SESSION_ID: "w0t0p0:ABC" }), "w0t0p0:ABC");
		assert.equal(describeTarget({}), "active session");
	});
});
