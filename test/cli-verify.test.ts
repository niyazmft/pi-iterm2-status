import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { planInstall } from "../cli/plan.mjs";
import { matchedEntry } from "../cli/pi.mjs";
import { parseStatus, probeLive, staticChecks } from "../cli/verify.mjs";
import { fixture } from "./cli-fixture.ts";

describe("verify: static checks", () => {
	const info = { name: "pi-iterm2-status", source: "npm:pi-iterm2-status" };
	const goodPrefs = () => {
		const { next } = planInstall(fixture());
		return next;
	};
	const run = (prefs: any, overrides: any = {}) =>
		staticChecks({
			prefs,
			packages: ["npm:pi-iterm2-status"],
			extension: info,
			matchExtension: matchedEntry,
			it2Path: "/Applications/iTerm.app/Contents/Resources/utilities/it2",
			...overrides,
		});
	const byId = (checks: any[], id: string) => checks.find((c) => c.id === id)!;

	test("all green on a complete install", () => {
		const checks = run(goodPrefs());
		assert.deepEqual(
			checks.filter((c) => !c.ok).map((c) => c.id),
			[],
			"nothing should fail",
		);
		assert.equal(byId(checks, "workgroup").detail.includes("3 panes"), true);
		const triggers = byId(checks, "triggers");
		assert.equal(triggers.ok, true, "auto-enter is optional, so its absence is not a failure");
		assert.equal(triggers.info, true);
		assert.ok(triggers.detail.includes("--profiles all"));
	});

	test("names the profiles when auto-enter is enabled", () => {
		const { next } = planInstall(fixture(), { profileGuids: null });
		const triggers = byId(run(next), "triggers");
		assert.equal(triggers.ok, true);
		assert.equal(triggers.info, undefined);
		assert.ok(triggers.detail.includes("Default"));
	});

	test("reports a missing extension and workgroup", () => {
		const checks = run({ "New Bookmarks": [] }, { packages: [] });
		assert.equal(byId(checks, "extension").ok, false);
		assert.equal(byId(checks, "workgroup").ok, false);
		assert.ok(byId(checks, "extension").detail.includes("pi install"));
	});

	test("a disabled Python API is a note, not a failure", () => {
		const prefs = { ...goodPrefs(), EnableAPIServer: 0 };
		const api = byId(run(prefs), "python-api");
		assert.equal(api.ok, true);
		assert.equal(api.info, true);
	});

	test("a missing it2 fails, because the live check cannot happen", () => {
		const checks = run(goodPrefs(), { it2Path: null });
		assert.equal(byId(checks, "it2").ok, false);
	});

	test("unreadable workgroups are reported as a failure, not silently skipped", () => {
		const checks = run({ ...goodPrefs(), Workgroups: new TextEncoder().encode("{bad") });
		assert.equal(byId(checks, "workgroup").ok, false);
		assert.ok(byId(checks, "workgroup").detail.includes("cannot read"));
	});
});

describe("verify: live probe", () => {
	const STATUS = JSON.stringify({ status: "idle", detail: "", dot_color: "#6b7280", text_color: "#6b7280" });
	const SENTINEL = JSON.stringify({ status: "waiting", detail: "pi-iterm2-status verify", dot_color: "#f59e0b" });

	const fakeRunner = (script: Array<[boolean, string, string]>) => {
		const calls: string[][] = [];
		const run = async (_file: string, args: string[]) => {
			calls.push(args);
			const [ok, stdout, stderr] = script.shift() ?? [true, "", ""];
			return { ok, stdout, stderr };
		};
		return { run, calls };
	};

	test("passes when iTerm2 reports the sentinel back, and restores what was there", async () => {
		const { run, calls } = fakeRunner([
			[true, STATUS, ""], // get-status before
			[true, "", ""], // set-status sentinel
			[true, SENTINEL, ""], // get-status after
			[true, "", ""], // restore
		]);
		const result = await probeLive({ it2Path: "/it2", target: ["--session", "S1"], run });
		assert.equal(result.status, "passed");
		assert.equal(calls.length, 4, "must restore the previous status");
		assert.deepEqual(calls[1]!.slice(0, 3), ["session", "set-status", "--status"]);
		assert.ok(calls[1]!.includes("pi-iterm2-status verify"));
		assert.equal(calls[3]![calls[3]!.indexOf("--status") + 1], "idle", "restored to the previous status");
	});

	test("is unavailable, not failed, when iTerm2 will not answer", async () => {
		const { run } = fakeRunner([[false, "", "Error: not connected to iTerm2"]]);
		const result = await probeLive({ it2Path: "/it2", target: ["--session", "S1"], run });
		assert.equal(result.status, "unavailable");
		assert.ok(result.reason.includes("not connected"));
	});

	test("fails when the status does not come back", async () => {
		const { run } = fakeRunner([
			[true, STATUS, ""],
			[true, "", ""],
			[true, JSON.stringify({ status: "idle", detail: "" }), ""],
			[true, "", ""],
		]);
		const result = await probeLive({ it2Path: "/it2", target: ["--session", "S1"], run });
		assert.equal(result.status, "failed");
		assert.ok(result.reason.includes("did not report"));
	});

	test("parses real get-status output and tolerates junk", () => {
		assert.equal(parseStatus('{"status":"working"}')!.status, "working");
		assert.equal(parseStatus("not json"), null);
		assert.equal(parseStatus(""), null);
	});
});
