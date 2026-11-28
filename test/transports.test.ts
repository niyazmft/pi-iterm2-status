import { describe, expect, test } from "bun:test";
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
		expect(transport.name).toBe("osc");
		expect(transport.send({ status: "waiting", detail: "Needs approval: ls" }, "Notification")).toBe(
			true,
		);
		transport.clear();
		expect(chunks[0]).toContain("status=waiting;indicator=#f59e0b");
		expect(chunks[1]).toBe("\u001b]21337;status=;indicator=;status-color=;detail=\u0007");
	});
});

describe("it2 transport", () => {
	test("passes the palette, the detail and the session target", async () => {
		const runner = fakeRunner();
		const transport = createIt2Transport(runner, "/path/it2", ["--session", "w0t1p0:UUID"]);
		expect(await transport.send({ status: "working", detail: "Bash: ls" }, "PreToolUse")).toBe(true);
		expect(runner.calls[0]?.args).toEqual([
			"session",
			"set-status",
			"--status",
			"working",
			"--dot-color",
			"#3b82f6",
			"--text-color",
			"#3b82f6",
			"--detail",
			"Bash: ls",
			"--session",
			"w0t1p0:UUID",
		]);
	});

	test("reports failure so the caller can degrade", async () => {
		const runner = fakeRunner([{ ok: false, code: 1, stderr: "no api" }]);
		const transport = createIt2Transport(runner, "/path/it2", []);
		expect(await transport.send({ status: "idle", detail: "" }, "Stop")).toBe(false);
	});

	test("clear sends empty fields", async () => {
		const runner = fakeRunner();
		const transport = createIt2Transport(runner, "/path/it2", []);
		await transport.clear();
		expect(runner.calls[0]?.args).toEqual([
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
		expect(await transport.send({ status: "working", detail: "Bash: ls" }, "PreToolUse")).toBe(true);
		expect(runner.calls[0]?.args).toEqual(["handle-agent-hook"]);
		expect(runner.calls[0]?.options.stdin).toBe('{"event":"PreToolUse","detail":"Bash: ls"}');
	});

	test("clear reports SessionEnd", async () => {
		const runner = fakeRunner();
		const transport = createHookTransport(runner, "/path/it2", (_snapshot, event) => event);
		await transport.clear();
		expect(runner.calls[0]?.options.stdin).toBe("SessionEnd");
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
		expect(await probeHook(runner, "/path/it2", { getStatusArgs: ["--session", "s"], payload })).toEqual({
			ready: true,
			reason: "handle-agent-hook changed the session status",
		});
		expect(runner.calls[1]?.options.stdin).toBe(payload);
	});

	test("a silent no-op disables the layer", async () => {
		const runner = fakeRunner([
			{ stdout: '{"status":"idle"}' },
			{ stdout: "" },
			{ stdout: '{"status":"idle"}' },
		]);
		const result = await probeHook(runner, "/path/it2", { getStatusArgs: [], payload });
		expect(result.ready).toBe(false);
		expect(result.reason).toContain("did not change");
	});

	test("a failing binary or an unreachable API disables the layer", async () => {
		const failingHook = fakeRunner([{ stdout: "{}" }, { ok: false, code: 1, stderr: "unknown subcommand" }]);
		expect((await probeHook(failingHook, "/path/it2", { getStatusArgs: [], payload })).ready).toBe(false);

		const noApi = fakeRunner([{ ok: false, code: 1, stderr: "python api disabled" }]);
		const result = await probeHook(noApi, "/path/it2", { getStatusArgs: [], payload });
		expect(result.ready).toBe(false);
		expect(result.reason).toContain("get-status failed");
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
		expect(chunks).toEqual(["\u001b]9;4;3\u0007", "\u001b]9;4;0\u0007"]);
	});

	test("stop clears a running ring", () => {
		const chunks: string[] = [];
		const ring = createRing((chunk) => chunks.push(chunk), false);
		ring.update(true);
		ring.stop();
		expect(chunks.at(-1)).toBe("\u001b]9;4;0\u0007");
	});
});

describe("environment plumbing", () => {
	test("an explicit it2 path wins over $PATH", () => {
		expect(resolveIt2({ IT2_PATH: process.execPath, PATH: "" })).toBe(process.execPath);
		expect(resolveIt2({ IT2_CLI: process.execPath, PATH: "" })).toBe(process.execPath);
	});

	test("targets the tmux pane, else the session, else the active one", () => {
		expect(targetArgs({ TMUX: "/tmp/tmux,1,0", TMUX_PANE: "%3" })).toEqual([
			"--tmux",
			"/tmp/tmux,1,0",
			"--tmux-pane",
			"%3",
			"--quiet-if-unresolved",
		]);
		expect(targetArgs({ ITERM_SESSION_ID: "w0t1p0:UUID" })).toEqual(["--session", "w0t1p0:UUID"]);
		expect(targetArgs({})).toEqual([]);
		expect(targetArgs({ TMUX: "/tmp/tmux,1,0" })).toEqual([]);
	});

	test("describes the target for the doctor command", () => {
		expect(describeTarget({ TMUX: "t", TMUX_PANE: "%3" })).toBe("tmux pane %3");
		expect(describeTarget({ ITERM_SESSION_ID: "w0t1p0:UUID" })).toBe("w0t1p0:UUID");
		expect(describeTarget({})).toBe("active session");
	});
});
