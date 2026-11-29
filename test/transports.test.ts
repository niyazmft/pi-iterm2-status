import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	createHookTransport,
	createIt2Transport,
	createOscTransport,
	createRing,
	describeTarget,
	probeHook,
	resolveIt2,
	targetArgs,
	type RunOptions,
	type RunResult,
	type Runner,
} from "../extensions/pi-iterm2-status/transports.ts";

interface Call {
	file: string;
	args: string[];
	options: RunOptions;
}

/** Records every call and replays a scripted result. */
function fakeRunner(results: Partial<RunResult>[] = []): Runner & { calls: Call[] } {
	const calls: Call[] = [];
	let index = 0;
	return {
		calls,
		async run(file, args, options = {}) {
			calls.push({ file, args, options });
			const scripted = results[index++] ?? {};
			return { ok: true, code: 0, stdout: "", stderr: "", ...scripted };
		},
	};
}

describe("osc transport", () => {
	test("writes the status sequence and clears with an empty one", () => {
		const chunks: string[] = [];
		const transport = createOscTransport((chunk) => chunks.push(chunk), false);
		assert.equal(transport.name, "osc");
		assert.equal(transport.send({ status: "waiting", detail: "Needs approval: ls" }, "Notification"), true);
		transport.clear();
		assert.ok(chunks[0]!.includes("status=waiting;indicator=#5f87ff"));
		assert.equal(chunks[1]!, "\u001b]21337;status=;indicator=;status-color=;detail=\u0007");
	});
});

describe("it2 transport", () => {
	test("passes the palette, the detail and the session target", async () => {
		const runner = fakeRunner();
		const transport = createIt2Transport(runner, "/path/it2", ["--session", "w0t1p0:UUID"]);
		assert.equal(await transport.send({ status: "working", detail: "Bash: ls" }, "PreToolUse"), true);
		assert.deepEqual(runner.calls[0]?.args, [
			"session",
			"set-status",
			"--status",
			"working",
			"--dot-color",
			"#ff9500",
			"--text-color",
			"#ff9500",
			"--detail",
			"Bash: ls",
			"--session",
			"w0t1p0:UUID",
		]);
	});

	test("reports failure so the caller can degrade", async () => {
		const runner = fakeRunner([{ ok: false, code: 1, stderr: "no api" }]);
		const transport = createIt2Transport(runner, "/path/it2", []);
		assert.equal(await transport.send({ status: "idle", detail: "" }, "Stop"), false);
	});

	test("clear sends empty fields", async () => {
		const runner = fakeRunner();
		const transport = createIt2Transport(runner, "/path/it2", []);
		await transport.clear();
		assert.deepEqual(runner.calls[0]?.args, [
			"session",
			"set-status",
			"--status",
			"",
			"--dot-color",
			"--text-color",
			"--detail",
		]);
	});
});

describe("hook transport", () => {
	test("pipes the built payload into handle-agent-hook on stdin", async () => {
		const runner = fakeRunner();
		const transport = createHookTransport(runner, "/path/it2", (snapshot, event) =>
			JSON.stringify({ event, detail: snapshot.detail }),
		);
		assert.equal(await transport.send({ status: "working", detail: "Bash: ls" }, "PreToolUse"), true);
		assert.deepEqual(runner.calls[0]?.args, ["handle-agent-hook"]);
		assert.equal(runner.calls[0]?.options.stdin, '{"event":"PreToolUse","detail":"Bash: ls"}');
	});

	test("clear reports SessionEnd", async () => {
		const runner = fakeRunner();
		const transport = createHookTransport(runner, "/path/it2", (_snapshot, event) => event);
		await transport.clear();
		assert.equal(runner.calls[0]?.options.stdin, "SessionEnd");
	});
});

describe("probe", () => {
	const payload = '{"hook_event_name":"UserPromptSubmit"}';

	test("is ready only when the status actually changed", async () => {
		const runner = fakeRunner([
			{ stdout: '{"status":"idle"}' },
			{ stdout: "" },
			{ stdout: '{"status":"working"}' },
		]);
		assert.deepEqual(await probeHook(runner, "/path/it2", { getStatusArgs: ["--session", "s"], payload }), {
			ready: true,
			reason: "handle-agent-hook changed the session status",
		});
		assert.equal(runner.calls[1]?.options.stdin, payload);
	});

	test("a silent no-op disables the layer", async () => {
		const runner = fakeRunner([
			{ stdout: '{"status":"idle"}' },
			{ stdout: "" },
			{ stdout: '{"status":"idle"}' },
		]);
		const result = await probeHook(runner, "/path/it2", { getStatusArgs: [], payload });
		assert.equal(result.ready, false);
		assert.ok(result.reason.includes("did not change"));
	});

	test("a failing binary or an unreachable API disables the layer", async () => {
		const failingHook = fakeRunner([{ stdout: "{}" }, { ok: false, code: 1, stderr: "unknown subcommand" }]);
		assert.equal((await probeHook(failingHook, "/path/it2", { getStatusArgs: [], payload })).ready, false);

		const noApi = fakeRunner([{ ok: false, code: 1, stderr: "python api disabled" }]);
		const result = await probeHook(noApi, "/path/it2", { getStatusArgs: [], payload });
		assert.equal(result.ready, false);
		assert.ok(result.reason.includes("get-status failed"));
	});
});

describe("ring", () => {
	test("writes only on transitions, and stop is idempotent", () => {
		const chunks: string[] = [];
		const ring = createRing((chunk) => chunks.push(chunk), false);
		ring.update(true);
		ring.update(true);
		ring.update(false);
		ring.update(false);
		ring.stop();
		assert.deepEqual(chunks, ["\u001b]9;4;3\u0007", "\u001b]9;4;0\u0007"]);
	});

	test("stop clears a running ring", () => {
		const chunks: string[] = [];
		const ring = createRing((chunk) => chunks.push(chunk), false);
		ring.update(true);
		ring.stop();
		assert.equal(chunks.at(-1), "\u001b]9;4;0\u0007");
	});
});

describe("environment plumbing", () => {
	test("an explicit it2 path wins over $PATH", () => {
		assert.equal(resolveIt2({ IT2_PATH: process.execPath, PATH: "" }), process.execPath);
		assert.equal(resolveIt2({ IT2_CLI: process.execPath, PATH: "" }), process.execPath);
	});

	test("targets the tmux pane, else the session, else the active one", () => {
		assert.deepEqual(targetArgs({ TMUX: "/tmp/tmux,1,0", TMUX_PANE: "%3" }), [
			"--tmux",
			"/tmp/tmux,1,0",
			"--tmux-pane",
			"%3",
			"--quiet-if-unresolved",
		]);
		assert.deepEqual(targetArgs({ ITERM_SESSION_ID: "w0t1p0:UUID" }), ["--session", "w0t1p0:UUID"]);
		assert.deepEqual(targetArgs({}), []);
		assert.deepEqual(targetArgs({ TMUX: "/tmp/tmux,1,0" }), []);
	});

	test("describes the target for the doctor command", () => {
		assert.equal(describeTarget({ TMUX: "t", TMUX_PANE: "%3" }), "tmux pane %3");
		assert.equal(describeTarget({ ITERM_SESSION_ID: "w0t1p0:UUID" }), "w0t1p0:UUID");
		assert.equal(describeTarget({}), "active session");
	});
});
