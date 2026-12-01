import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildBplist } from "../cli/bplist.mjs";

/**
 * Every CLI command is run for real against a throwaway preferences domain.
 *
 * This exists because splitting `main.mjs` into `cli/commands/` once left a command
 * calling a function it never imported: `setup --apply` crashed with `printProfiles is
 * not defined`, and it shipped, because the smoke test only ran commands against an
 * already-installed domain that returned early. Type checking cannot see it — the CLI
 * is plain JavaScript.
 *
 * macOS only: the CLI drives `defaults`. On other platforms there is nothing to test,
 * and the suite says so rather than passing silently.
 */

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "cli", "main.mjs");
const hasDefaults = process.platform === "darwin" && spawnSync("which", ["defaults"]).status === 0;

function fixturePrefs() {
	return {
		ToolbeltTools: ["Jobs"],
		"New Bookmarks": [{ Name: "Default", Guid: "GUID-A", Triggers: [] }],
	};
}

describe("cli commands", { skip: hasDefaults ? false : "needs macOS `defaults`" }, () => {
	const domain = `com.example.piiterm2test${process.pid}`;
	const home = mkdtempSync(join(tmpdir(), "pi-cli-commands-"));
	const plist = join(home, "fixture.plist");

	const env = {
		...process.env,
		PI_ITERM2_PREFS_DOMAIN: domain,
		PI_ITERM2_STATUS_HOME: home,
		// Do not let a developer's own iTerm2 session be touched by `verify`.
		ITERM_SESSION_ID: "",
		TMUX: "",
		TMUX_PANE: "",
		PI_ITERM2_STATUS_PI_SETTINGS: join(home, "pi-settings.json"),
	};

	const runRaw = (...args: string[]) => {
		const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
		const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
		// A crash is never a legitimate exit code; a non-zero exit may be a real verdict.
		assert.ok(!/is not defined|Cannot read|undefined is not/.test(output), `${args.join(" ")} threw:\n${output}`);
		return { status: result.status, output };
	};

	const run = (...args: string[]) => {
		const { status, output } = runRaw(...args);
		assert.equal(status, 0, `${args.join(" ")} exited ${status}:\n${output}`);
		return output;
	};

	try {
		writeFileSync(join(home, "pi-settings.json"), '{"packages":[]}\n');
		writeFileSync(plist, buildBplist(fixturePrefs()));
		execFileSync("defaults", ["import", domain, plist]);
	} catch {
		/* the first test reports the failure */
	}

	test("setup --apply reaches the non-guided path", () => {
		const output = run("setup", "--apply");
		assert.ok(output.includes("Profiles"), "the non-guided path prints the profile list");
		assert.ok(output.includes("Pi workgroup"));
	});

	test("setup --apply records the run, so status is not stale", () => {
		const lastRun = JSON.parse(readFileSync(join(home, "last-run.json"), "utf8"));
		assert.equal(lastRun.ok, true);
		assert.equal(lastRun.action, "setup");
		const ageMinutes = (Date.now() - Date.parse(lastRun.at)) / 60000;
		assert.ok(ageMinutes >= 0 && ageMinutes < 5, `last-run.json is ${ageMinutes} minutes old`);
	});

	test("status reports the install it just made", () => {
		assert.ok(run("status").includes("Pi workgroup"));
	});

	test("verify reports failures as a non-zero exit, not a crash", () => {
		// The fixture has no Pi extension installed, so a check genuinely fails: exit 1
		// is the verdict, and the repair advice must be printed with it.
		const { status, output } = runRaw("verify");
		assert.equal(status, 1);
		assert.ok(output.includes("Installed"));
		assert.ok(output.includes("Repair with"));
	});

	test("profiles lists them", () => {
		assert.ok(run("profiles").includes("Default"));
	});

	test("setup --json is machine readable", () => {
		const payload = JSON.parse(run("setup", "--json"));
		assert.ok(Array.isArray(payload.steps));
	});

	test("uninstall --apply reverses it, and verify notices", () => {
		run("uninstall", "--apply");
		const { status, output } = runRaw("verify");
		assert.equal(status, 1, "the pieces are gone again");
		assert.ok(output.includes("FAIL"), "and verify says so rather than crashing");
	});

	test("cleanup", () => {
		spawnSync("defaults", ["delete", domain]);
		rmSync(home, { recursive: true, force: true });
	});
});
