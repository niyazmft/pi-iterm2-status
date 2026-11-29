import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildBplist, parseBplist } from "../cli/bplist.mjs";
import { deepEqual, firstDifference } from "../cli/equal.mjs";
import {
	ENTER_ACTION,
	EXIT_ACTION,
	JOB_NAME,
	WORKGROUP_ID,
	decodeWorkgroups,
	encodeWorkgroups,
	isInstalled,
	isPiTrigger,
	mergeTriggers,
	piTriggerPair,
	piWorkgroup,
	mergeTriggerRecord,
	planInstall,
	planUninstall,
	profiles,
} from "../cli/plan.mjs";
import { clearPending, readLastRun, readPending, stagePending, writeLastRun } from "../cli/relaunch.mjs";
import { isInstalled as isExtensionInstalled, matchedEntry } from "../cli/pi.mjs";
import { profileChoices, summarize } from "../cli/summary.mjs";
import { parseStatus, probeLive, staticChecks } from "../cli/verify.mjs";

describe("bplist", () => {
	test("round-trips every type iTerm2 stores", () => {
		const original = {
			String: "hello",
			Unicode: "héllo — 世界 🎉",
			Nul: "\x00",
			Int: 42,
			NegativeInt64: -7,
			Int64Sentinel: -1,
			Real: 0.3591529428958893,
			True: true,
			False: false,
			Data: new Uint8Array([0x5b, 0x7b, 0x22, 0x00, 0xff]),
			When: { $date: 785000000.996017 },
			List: [1, "two", [3]],
			Nested: { a: { b: [{ c: "d" }] } },
			Empty: {},
			EmptyList: [],
		};
		const bytes = buildBplist(original);
		assert.equal(deepEqual(parseBplist(bytes), original), true);
	});

	test("a NUL byte survives, which is why this is not XML", () => {
		const bytes = buildBplist({ "HotKey Characters": "\x00" });
		assert.equal((parseBplist(bytes) as any)["HotKey Characters"], "\x00");
	});

	test("long strings use the extended length form", () => {
		const long = "x".repeat(70000);
		assert.equal((parseBplist(buildBplist({ long })) as any).long, long);
	});

	test("dates keep sub-millisecond precision", () => {
		const when = { $date: 785000000.996017 };
		assert.equal((parseBplist(buildBplist({ when })) as any).when.$date, when.$date);
	});

	test("rejects a file that is not a binary plist", () => {
		assert.throws(() => parseBplist(new TextEncoder().encode("<?xml version=")), /too short|header/);
	});

	test("deduplicates repeated strings but preserves structure", () => {
		const value = { a: "same", b: "same", c: ["same", "same"] };
		assert.equal(deepEqual(parseBplist(buildBplist(value)), value), true);
		assert.ok(buildBplist(value).length < buildBplist({ a: "same", b: "other", c: ["x", "y"] }).length);
	});
});

describe("deepEqual", () => {
	test("ignores key order", () => {
		assert.equal(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
	});

	test("distinguishes values, lengths and types", () => {
		assert.equal(deepEqual([1, 2], [1, 2, 3]), false);
		assert.equal(deepEqual({ a: new Uint8Array([1]) }, { a: new Uint8Array([2]) }), false);
		assert.equal(deepEqual({ a: 1 }, { a: true }), false);
	});

	test("reports the first difference as a path", () => {
		assert.equal(firstDifference({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }) as string | null, "a.b.c");
		assert.equal(firstDifference({ a: 1 }, { a: 1 }), null);
	});
});

describe("workgroup definition", () => {
	const group: any = piWorkgroup();

	test("is the mirror shape: chat root, diff and review peers", () => {
		assert.equal(group.uniqueIdentifier, WORKGROUP_ID);
		assert.deepEqual(group.sessions.map((s: any) => s.displayName), ["Chat", "Diff", "Review"]);
		assert.equal((group.sessions[0] as any).kind.kind, "root");
		assert.deepEqual(group.sessions.slice(1).map((s: any) => s.kind.kind), ["peer", "peer"]);
		assert.deepEqual(group.sessions.slice(1).map((s: any) => s.parentID), [
			`${WORKGROUP_ID}.main`,
			`${WORKGROUP_ID}.main`,
		]);
	});

	test("copies iTerm2's generic diff mode verbatim", () => {
		const diff: any = group.sessions[1];
		assert.equal(diff.mode, "diff");
		assert.equal(diff.command, "git difftool -y -x vimdiff \\(gitBase)");
		assert.equal(diff.perFileCommand, "git difftool -y -x vimdiff \\(gitBase) -- \\(file)");
	});

	test("review is a plain session, not Claude's codeReview mode", () => {
		const review: any = group.sessions[2];
		assert.equal(review.mode, "regular");
		assert.equal(review.command, 'pi "review the uncommitted changes"');
		assert.ok(!review.toolbarItems.map((t: any) => t.kind).includes("codeReviewModelSelector"));
	});

	test("carries no Claude-only toolbar items", () => {
		const kinds = group.sessions.flatMap((s: any) => s.toolbarItems.map((t: any) => t.kind));
		assert.ok(!kinds.includes("autoRequestReviewWhenIdle"));
		assert.ok(!kinds.includes("autoSendClippingsWhenIdle"));
		assert.ok(!kinds.includes("navigation"));
	});

	test("honours a custom review command", () => {
		assert.equal((piWorkgroup({ reviewCommand: "pi /review" }).sessions[2] as any).command, "pi /review");
	});
});

describe("triggers", () => {
	test("the pair matches iTerm2's own encoding", () => {
		const [enter, exit] = piTriggerPair();
		assert.partialDeepStrictEqual(enter, {
			action: ENTER_ACTION,
			matchType: 113,
			parameter: WORKGROUP_ID,
			eventParams: { jobName: JOB_NAME },
			disabled: 0,
		});
		assert.partialDeepStrictEqual(exit, {
			action: EXIT_ACTION,
			matchType: 114,
			parameter: "",
			eventParams: { jobName: JOB_NAME, leaderOnly: 1 },
		});
	});

	test("recognises only pi workgroup triggers", () => {
		const claude = { action: ENTER_ACTION, eventParams: { jobName: "claude" } };
		const other = { action: "BellTrigger", eventParams: { jobName: JOB_NAME } };
		assert.equal(isPiTrigger(piTriggerPair()[0]), true);
		assert.equal(isPiTrigger(claude), false);
		assert.equal(isPiTrigger(other), false);
		assert.equal(isPiTrigger(null), false);
		assert.equal(isPiTrigger("nonsense"), false);
	});

	test("installs in place of an existing pair, never duplicating", () => {
		const claude = [{ action: ENTER_ACTION, eventParams: { jobName: "claude" } }];
		const once = mergeTriggers(claude);
		const twice = mergeTriggers(once);
		assert.equal(once.length, 3);
		assert.equal(twice.length, 3);
		assert.equal(deepEqual(once, twice), true);
		assert.deepEqual(once[0], claude[0]);
	});

	test("appends when none exist", () => {
		assert.equal(mergeTriggers([]).length, 2);
	});
});

describe("workgroup blob", () => {
	test("round-trips through the data blob", () => {
		const list = [piWorkgroup()];
		const decoded = decodeWorkgroups({ Workgroups: encodeWorkgroups(list) });
		assert.equal(decoded.error, null);
		assert.equal(deepEqual(decoded.list, list), true);
	});

	test("treats a missing key as empty", () => {
		assert.deepEqual(decodeWorkgroups({}), { list: [], error: null });
	});

	test("reports malformed content instead of clobbering it", () => {
		assert.equal(decodeWorkgroups({ Workgroups: new Uint8Array() }).error, null);
		assert.ok(decodeWorkgroups({ Workgroups: new TextEncoder().encode("nope") }).error?.includes("not valid JSON"));
		assert.ok(decodeWorkgroups({ Workgroups: new TextEncoder().encode('{"a":1}') }).error?.includes("not an array"));
		assert.ok(decodeWorkgroups({ Workgroups: "string" }).error?.includes("expected data"));
	});
});

function fixture() {
	return {
		ToolbeltTools: ["Jobs"],
		Workgroups: encodeWorkgroups([
			{ uniqueIdentifier: "builtin.claudeCode", name: "Claude Code", sessions: [] },
		]),
		"New Bookmarks": [
			{
				Name: "Default",
				Guid: "GUID-A",
				Triggers: [{ action: ENTER_ACTION, eventParams: { jobName: "claude" } }],
			},
			{ Name: "Hotkey Window", Guid: "GUID-B", Triggers: [] },
			{ Guid: "GUID-C" },
		],
	};
}

describe("profiles", () => {
	test("names every profile, even unnamed ones, and keeps iTerm2 order", () => {
		const list = profiles(fixture());
		assert.deepEqual(list.map((p: any) => p.name), ["Default", "Hotkey Window", "Profile 3"]);
		assert.deepEqual(list.map((p: any) => p.index), [0, 1, 2]);
	});

	test("survives a prefs tree without profiles", () => {
		assert.deepEqual(profiles({}), []);
	});
});

describe("planInstall", () => {
	test("on a fresh domain it changes all three things", () => {
		const prefs = { "New Bookmarks": [{ Name: "Default", Guid: "G1" }] };
		const { next, steps } = planInstall(prefs);
		assert.equal(steps.every((s: any) => s.changed), true);
		assert.deepEqual(next.ToolbeltTools, ["Session Status"]);
		assert.deepEqual(decodeWorkgroups(next).list.map((w: any) => w.uniqueIdentifier), [WORKGROUP_ID]);
		assert.equal(next["New Bookmarks"][0].Triggers.length, 2);
	});

	test("keeps existing toolbelt tools and other workgroups", () => {
		const { next } = planInstall(fixture());
		assert.deepEqual(next.ToolbeltTools, ["Jobs", "Session Status"]);
		assert.deepEqual(decodeWorkgroups(next).list.map((w: any) => w.uniqueIdentifier), [
			"builtin.claudeCode",
			WORKGROUP_ID,
		]);
	});

	test("is stable: replanning its own output changes nothing", () => {
		const first = planInstall(fixture());
		const second = planInstall(first.next);
		assert.equal(second.steps.every((s: any) => !s.changed), true);
		assert.equal(deepEqual(first.next, second.next), true);
	});

	test("does not mutate its input", () => {
		const prefs = fixture();
		const before = structuredClone(prefs);
		planInstall(prefs);
		assert.equal(deepEqual(prefs, before), true);
	});

	test("limits triggers to the selected profiles", () => {
		const { next, steps } = planInstall(fixture(), { profileGuids: ["GUID-B"] });
		assert.equal(next["New Bookmarks"][0].Triggers.length, 1);
		assert.equal(next["New Bookmarks"][1].Triggers.length, 2);
		assert.deepEqual(steps.find((s: any) => s.id === "triggers")?.details, ["Hotkey Window: add enter + exit triggers (jobName=pi)"]);
	});

	test("writes nothing when no profile is selected", () => {
		const { next } = planInstall(fixture(), { profileGuids: [] });
		assert.deepEqual(next["New Bookmarks"][1].Triggers, []);
	});

	test("blocks instead of overwriting unreadable workgroups", () => {
		const prefs = { ...fixture(), Workgroups: new TextEncoder().encode("{broken") };
		const { next, steps } = planInstall(prefs);
		const workgroup = steps.find((s: any) => s.id === "workgroup");
		assert.ok(workgroup?.blocked);
		assert.equal(deepEqual(next.Workgroups, prefs.Workgroups), true);
	});

	test("can skip the workgroup entirely", () => {
		const { steps } = planInstall(fixture(), { workgroup: false });
		assert.equal(steps.find((s: any) => s.id === "workgroup")?.changed, false);
	});
});

describe("isInstalled", () => {
	test("reports nothing installed on an empty tree", () => {
		const state = isInstalled({});
		assert.partialDeepStrictEqual(state, { toolbelt: false, workgroup: false, complete: false });
		assert.deepEqual(state.profilesWithTriggers, []);
	});

	test("reports a complete install", () => {
		const { next } = planInstall(fixture());
		assert.equal(isInstalled(next).complete, true);
		assert.deepEqual(isInstalled(next).profilesWithTriggers, ["Default", "Hotkey Window", "Profile 3"]);
	});
});

describe("planUninstall", () => {
	test("reverses a recorded install completely", () => {
		const before = fixture();
		const install = planInstall(before);
		const record = { workgroupId: WORKGROUP_ID, ...install.record };

		// The record is what the CLI persists; the round trip must restore the original.
		const uninstall = planUninstall(install.next, record);
		assert.deepEqual(uninstall.next, before);
		assert.equal(uninstall.steps.some((step: any ) => step.changed), true);
	});

	test("leaves the Session Status tool when it was already enabled", () => {
		const prefs = fixture();
		prefs.ToolbeltTools = ["Jobs", "Session Status"];
		const install = planInstall(prefs);
		assert.deepEqual(install.record.toolbeltAdded, []);

		const uninstall = planUninstall(install.next, { workgroupId: WORKGROUP_ID, ...install.record });
		assert.deepEqual(uninstall.next.ToolbeltTools, ["Jobs", "Session Status"]);
		assert.equal(uninstall.steps.find((s: any) => s.id === "toolbelt").changed, false);
	});

	test("removes only our toolbelt addition, never a pre-existing tool", () => {
		const prefs = fixture();
		const install = planInstall(prefs);
		const uninstall = planUninstall(install.next, { workgroupId: WORKGROUP_ID, ...install.record });
		assert.deepEqual(uninstall.next.ToolbeltTools, ["Jobs"]);
	});

	test("without a record, removes our workgroup and pi triggers but keeps the tool", () => {
		const install = planInstall(fixture());
		const uninstall = planUninstall(install.next, null);
		const workgroups = decodeWorkgroups(uninstall.next).list.map((w: any) => w.uniqueIdentifier);
		assert.deepEqual(workgroups, ["builtin.claudeCode"]);
		assert.deepEqual(uninstall.next.ToolbeltTools, ["Jobs", "Session Status"]);
		const piTriggers = uninstall.next["New Bookmarks"].flatMap((p: any) =>
			(p.Triggers ?? []).filter(isPiTrigger),
		);
		assert.deepEqual(piTriggers, []);
	});

	test("never touches Claude's workgroup or triggers", () => {
		const install = planInstall(fixture());
		const uninstall = planUninstall(install.next, { workgroupId: WORKGROUP_ID, ...install.record });
		const workgroups = decodeWorkgroups(uninstall.next).list;
		assert.equal(workgroups.some((w: any) => w.uniqueIdentifier === "builtin.claudeCode"), true);
		const claude = uninstall.next["New Bookmarks"].flatMap((p: any) =>
			(p.Triggers ?? []).filter((t: any) => t.eventParams?.jobName === "claude"),
		);
		assert.equal(claude.length, 1);
	});

	test("is idempotent: a second uninstall changes nothing", () => {
		const install = planInstall(fixture());
		const record = { workgroupId: WORKGROUP_ID, ...install.record };
		const once = planUninstall(install.next, record);
		const twice = planUninstall(once.next, record);
		assert.equal(twice.steps.every((step: any) => !step.changed), true);
	});

	test("blocks instead of overwriting unreadable workgroups", () => {
		const prefs = { ...fixture(), Workgroups: new TextEncoder().encode("{broken") };
		const plan = planUninstall(prefs, null);
		assert.equal(Boolean(plan.steps.find((s: any) => s.id === "workgroup")?.blocked), true);
	});
});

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

describe("summary", () => {
	const plan = {
		steps: [
			{ id: "toolbelt", title: "Session Status tool", changed: false, details: ["already enabled in the toolbelt"] },
			{ id: "workgroup", title: "Pi workgroup", changed: true, details: ['append workgroup "Pi": Chat / Diff / Review'] },
			{ id: "triggers", title: "Auto-enter triggers", changed: true, details: ["Default: add enter + exit triggers"] },
		],
	};

	test("separates what changes from what is already in place", () => {
		const summary = summarize(plan);
		assert.deepEqual(
			summary.changes.map((c: any) => c.id),
			["workgroup", "triggers"],
		);
		assert.deepEqual(
			summary.unchanged.map((c: any) => c.id),
			["toolbelt"],
		);
		assert.equal(summary.hasChanges, true);
	});

	test("numbers the changes in plan order, in the same order a person reads", () => {
		const text = summarize(plan).lines.join("\n");
		assert.ok(text.includes("This will change:"));
		assert.ok(text.indexOf("1. Pi workgroup") < text.indexOf("2. Auto-enter triggers"));
		assert.ok(text.includes("Already in place:"));
		assert.ok(text.indexOf("This will change:") < text.indexOf("Already in place:"));
	});

	test("says nothing about changes when there are none", () => {
		const summary = summarize({ steps: [{ id: "a", title: "A", changed: false, details: [] }] });
		assert.equal(summary.hasChanges, false);
		assert.ok(!summary.lines.join("\n").includes("This will change:"));
	});

	test("marks a blocked step as blocking, not as a change", () => {
		const summary = summarize({
			steps: [{ id: "workgroup", title: "Pi workgroup", changed: false, details: ["cannot read"], blocked: "bad json" }],
		});
		assert.equal(summary.changes[0]!.kind, "blocked");
		assert.equal(summary.hasChanges, true);
	});

	test("profile rows say which profiles already carry our triggers", () => {
		const list = [
			{ index: 0, name: "Default", guid: "G1", triggers: [{ action: "iTermEnterWorkgroupTrigger", eventParams: { jobName: "pi" } }] },
			{ index: 1, name: "Work", guid: "G2", triggers: [] },
		];
		const choices = profileChoices(list, isPiTrigger);
		assert.deepEqual(
			choices.map((c: any) => c.label),
			["Default", "Work"],
		);
		assert.equal(choices[0]!.note, "already has pi triggers");
		assert.equal(choices[1]!.note, "");
	});
});

describe("extension detection", () => {
	const info = { name: "pi-iterm2-status", dir: "/repo/pi-iterm2-status", source: "/repo/pi-iterm2-status", fromRegistry: false };

	test("matches the source string it would install", () => {
		assert.equal(isExtensionInstalled(["/repo/pi-iterm2-status"], info), true);
	});

	test("tolerates a trailing slash on a path", () => {
		assert.equal(isExtensionInstalled(["/repo/pi-iterm2-status/"], info), true);
	});

	test("matches the registry form, with or without a version", () => {
		assert.equal(isExtensionInstalled(["npm:pi-iterm2-status"], info), true);
		assert.equal(isExtensionInstalled(["npm:pi-iterm2-status@1.2.3"], info), true);
	});

	test("does not match unrelated packages, even with a similar name", () => {
		assert.equal(isExtensionInstalled([], info), false);
		assert.equal(isExtensionInstalled(["npm:pi-subagents", "git:github.com:x/y"], info), false);
	});

	test("reports the entry Pi recorded, so a checkout does not claim itself", () => {
		assert.equal(matchedEntry(["npm:pi-iterm2-status"], info), "npm:pi-iterm2-status");
		assert.equal(matchedEntry(["/repo/pi-iterm2-status/"], info), "/repo/pi-iterm2-status/");
		assert.equal(matchedEntry([], info), null);
	});
});

describe("plan steps for the extension and the Python API", () => {
	const base = () => ({ "New Bookmarks": [{ Name: "Default", Guid: "G1" }] });

	test("offers to install a missing extension", () => {
		const plan = planInstall(base(), { extensionInstalled: false, extensionSource: "/repo" });
		const step = plan.steps.find((s: any) => s.id === "extension")!;
		assert.equal(step.changed, true);
		assert.ok(step.details[0]!.includes("/repo"));
		assert.equal(plan.steps[0]!.id, "extension", "the extension step comes first");
	});

	test("says nothing to do when the extension is already installed", () => {
		const plan = planInstall(base(), { extensionInstalled: true, extensionSource: "/repo" });
		assert.equal(plan.steps.find((s: any) => s.id === "extension")!.changed, false);
	});

	test("omits the extension step when the caller did not look it up", () => {
		const plan = planInstall(base());
		assert.equal(plan.steps.some((s: any) => s.id === "extension"), false);
	});

	test("--advanced enables the Python API and says a restart is needed", () => {
		const plan = planInstall(base(), { advanced: true });
		const step = plan.steps.find((s: any) => s.id === "python-api")!;
		assert.equal(step.changed, true);
		assert.ok(step.details[0]!.includes("restart"));
		assert.equal(plan.next.EnableAPIServer, 1);
	});

	test("--advanced leaves an already enabled Python API alone", () => {
		const prefs = { ...base(), EnableAPIServer: 1 };
		const plan = planInstall(prefs, { advanced: true });
		assert.equal(plan.steps.find((s: any) => s.id === "python-api")!.changed, false);
		assert.equal(plan.next.EnableAPIServer, 1, "left as it was");
	});

	test("the Python API step does not appear without --advanced", () => {
		assert.equal(planInstall(base()).steps.some((s: any) => s.id === "python-api"), false);
	});
});

describe("uninstall edge cases found in real use", () => {
	test("an empty recorded trigger list still cleans up every profile", () => {
		const install = planInstall(fixture());
		// The bug: a later no-op setup run overwrote the record, losing the guids.
		const record = { workgroupId: WORKGROUP_ID, toolbeltAdded: [], triggers: [] };
		const uninstall = planUninstall(install.next, record);
		const remaining = uninstall.next["New Bookmarks"].flatMap((p: any) => (p.Triggers ?? []).filter(isPiTrigger));
		assert.deepEqual(remaining, [], "triggers must not be left behind");
	});
});

describe("mergeTriggerRecord", () => {
	test("keeps entries an earlier run recorded", () => {
		const merged = mergeTriggerRecord([{ profileGuid: "G1", profileName: "Default" }], []);
		assert.deepEqual(merged, [{ profileGuid: "G1", profileName: "Default" }]);
	});

	test("updates a profile this run touched, and adds new ones", () => {
		const merged = mergeTriggerRecord(
			[{ profileGuid: "G1", profileName: "Default", createdKey: false }],
			[{ profileGuid: "G2", profileName: "Work", createdKey: true }],
		);
		assert.deepEqual(
			merged.map((m: any) => m.profileGuid),
			["G1", "G2"],
		);
	});

	test("survives a missing record", () => {
		assert.deepEqual(mergeTriggerRecord(undefined, [{ profileGuid: "G1" }]), [{ profileGuid: "G1" }]);
	});
});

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
		assert.equal(byId(checks, "triggers").detail.includes("Default"), true);
	});

	test("reports a missing extension, workgroup and triggers", () => {
		const checks = run({ "New Bookmarks": [] }, { packages: [] });
		assert.equal(byId(checks, "extension").ok, false);
		assert.equal(byId(checks, "workgroup").ok, false);
		assert.equal(byId(checks, "triggers").ok, false);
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
