import { describe, expect, test } from "bun:test";
import {
	PALETTE,
	StatusMachine,
	assistantText,
	clearSequence,
	hookPayload,
	oneLine,
	progressSequence,
	readShowTerminalProgress,
	resolveConfig,
	sanitizeValue,
	selectTransport,
	shouldEmitRing,
	statusSequence,
	summarizeTool,
	wrapForTmux,
} from "../extensions/pi-iterm2-status/core.ts";

describe("sanitizing", () => {
	test("folds control characters and semicolons", () => {
		expect(sanitizeValue("a;b\u001bc\u0007d")).toBe("a,b c d");
		expect(sanitizeValue("  spaced   out  ")).toBe("spaced out");
	});

	test("oneLine caps length with an ellipsis", () => {
		expect(oneLine("x".repeat(80), 10)).toBe(`${"x".repeat(9)}…`);
		expect(oneLine("short", 10)).toBe("short");
	});
});

describe("escape sequences", () => {
	test("statusSequence carries every field iTerm2 reads", () => {
		expect(statusSequence({ status: "working", detail: "Bash: rg foo" })).toBe(
			"\u001b]21337;status=working;indicator=#3b82f6;status-color=#3b82f6;detail=Bash: rg foo\u0007",
		);
	});

	test("detail cannot inject a second key or terminate the sequence", () => {
		expect(statusSequence({ status: "idle", detail: "a;b\u0007" })).toBe(
			"\u001b]21337;status=idle;indicator=#6b7280;status-color=#6b7280;detail=a,b\u0007",
		);
	});

	test("clearSequence empties every field", () => {
		expect(clearSequence()).toBe("\u001b]21337;status=;indicator=;status-color=;detail=\u0007");
	});

	test("progress ring starts indeterminate and clears", () => {
		expect(progressSequence("start")).toBe("\u001b]9;4;3\u0007");
		expect(progressSequence("clear")).toBe("\u001b]9;4;0\u0007");
	});

	test("tmux wrapping doubles ESC and terminates the passthrough", () => {
		const wrapped = wrapForTmux("\u001b]21337;status=idle\u0007");
		expect(wrapped.startsWith("\u001bPtmux;\u001b\u001b]21337")).toBe(true);
		expect(wrapped.endsWith("\u001b\\")).toBe(true);
		expect(statusSequence({ status: "idle", detail: "" }, { tmux: true })).toContain(
			"\u001bPtmux;",
		);
	});
});

describe("detail summaries", () => {
	test("mirror the Claude Code hook's vocabulary", () => {
		expect(summarizeTool("bash", { command: "rg -n foo src" })).toBe("Bash: rg -n foo src");
		expect(summarizeTool("read", { path: "/repo/src/app.ts" })).toBe("Read: app.ts");
		expect(summarizeTool("edit", { path: "/repo/docs/README.md" })).toBe("Edit: README.md");
		expect(summarizeTool("write", { path: "/repo/a/b.txt" })).toBe("Write: b.txt");
		expect(summarizeTool("grep", { pattern: "TODO" })).toBe("Search: TODO");
		expect(summarizeTool("web_search", { query: "iTerm2 status" })).toBe("Web: iTerm2 status");
		expect(summarizeTool("mystery", {})).toBe("Running mystery");
	});

	test("a long command is truncated, not wrapped", () => {
		const detail = summarizeTool("bash", { command: "x".repeat(200) });
		expect(detail.startsWith("Bash: ")).toBe(true);
		expect(detail.length).toBeLessThan(50);
	});
});

describe("assistantText", () => {
	test("reads a string body and text blocks alike", () => {
		expect(assistantText({ content: "plain" })).toBe("plain");
		expect(
			assistantText({
				content: [
					{ type: "thinking", thinking: "hidden" },
					{ type: "text", text: "one" },
					{ type: "text", text: "two" },
				],
			}),
		).toBe("one two");
		expect(assistantText(null)).toBe("");
		expect(assistantText({ content: 42 })).toBe("");
	});
});

describe("StatusMachine", () => {
	test("walks a full turn", () => {
		const machine = new StatusMachine();
		expect(machine.reset()).toEqual({ status: "idle", detail: "" });
		expect(machine.runStart()).toEqual({ status: "working", detail: "Thinking..." });
		expect(machine.toolStart("t1", "bash", { command: "ls" })).toEqual({
			status: "working",
			detail: "Bash: ls",
		});
		expect(machine.toolEnd("t1")).toEqual({ status: "working", detail: "Thinking..." });
		expect(machine.settled(false)).toEqual({ status: "idle", detail: "" });
	});

	test("an aborted run says so, a clean one shows the last message", () => {
		const machine = new StatusMachine();
		machine.noteAssistant("All tests pass.");
		machine.runStart();
		expect(machine.settled(true).detail).toBe("Stopped");
		machine.runStart();
		expect(machine.settled(false)).toEqual({ status: "idle", detail: "All tests pass." });
	});

	test("a dialog during a tool resumes the tool, not 'Thinking'", () => {
		const machine = new StatusMachine();
		machine.runStart();
		machine.toolStart("t1", "edit", { path: "/repo/x.ts" });
		expect(machine.promptStart("Overwrite x.ts?", "confirm")).toEqual({
			status: "waiting",
			detail: "Needs approval: Overwrite x.ts?",
		});
		expect(machine.promptEnd()).toEqual({ status: "working", detail: "Edit: x.ts" });
		expect(machine.toolEnd("t1")).toEqual({ status: "working", detail: "Thinking..." });
	});

	test("parallel tools resume the most recent one", () => {
		const machine = new StatusMachine();
		machine.runStart();
		machine.toolStart("a", "bash", { command: "sleep 1" });
		machine.toolStart("b", "read", { path: "/repo/y.ts" });
		expect(machine.toolEnd("b")).toEqual({ status: "working", detail: "Bash: sleep 1" });
		expect(machine.toolEnd("a")).toEqual({ status: "working", detail: "Thinking..." });
	});

	test("a dialog outside a run returns to idle", () => {
		const machine = new StatusMachine();
		machine.promptStart("input");
		expect(machine.promptEnd().status).toBe("idle");
	});

	test("a prompt with no title falls back to its kind", () => {
		const machine = new StatusMachine();
		expect(machine.promptStart(undefined, "select").detail).toBe("Needs approval: select");
	});
});

describe("transport selection", () => {
	const base = { enabled: true, hasTty: true, hookReady: false, hasIt2: true, override: "auto" } as const;

	test("auto prefers hook, then a tty, then the API", () => {
		expect(selectTransport({ ...base, hookReady: true })).toBe("hook");
		expect(selectTransport(base)).toBe("osc");
		expect(selectTransport({ ...base, hasTty: false })).toBe("it2");
		expect(selectTransport({ ...base, hasTty: false, hasIt2: false })).toBe("none");
	});

	test("a pinned override never silently switches layer", () => {
		expect(selectTransport({ ...base, override: "hook" })).toBe("none");
		expect(selectTransport({ ...base, hookReady: true, override: "osc" })).toBe("osc");
		expect(selectTransport({ ...base, hookReady: true, override: "it2" })).toBe("it2");
		expect(selectTransport({ ...base, hasTty: false, override: "osc" })).toBe("none");
	});

	test("disabled means nothing happens", () => {
		expect(selectTransport({ ...base, enabled: false, hookReady: true })).toBe("none");
	});
});

describe("ring ownership", () => {
	test("Pi owns the ring when its setting is on", () => {
		expect(shouldEmitRing(true)).toBe(false);
		expect(shouldEmitRing(false)).toBe(true);
		expect(shouldEmitRing(undefined)).toBe(true);
	});

	test("digs the setting out of a partial settings object", () => {
		expect(readShowTerminalProgress({ terminal: { showTerminalProgress: true } })).toBe(true);
		expect(readShowTerminalProgress({ terminal: {} })).toBeUndefined();
		expect(readShowTerminalProgress({})).toBeUndefined();
		expect(readShowTerminalProgress(null)).toBeUndefined();
	});
});

describe("configuration", () => {
	test("is on by default and only narrowed by the environment", () => {
		expect(resolveConfig({})).toEqual({ enabled: true, transport: "auto", debug: false });
		expect(resolveConfig({ PI_ITERM2_STATUS: "off" }).enabled).toBe(false);
		expect(resolveConfig({ PI_ITERM2_STATUS: "0" }).enabled).toBe(false);
		expect(resolveConfig({ PI_ITERM2_STATUS_TRANSPORT: "osc" }).transport).toBe("osc");
		expect(resolveConfig({ PI_ITERM2_STATUS_TRANSPORT: "nonsense" }).transport).toBe("auto");
		expect(resolveConfig({ PI_ITERM2_STATUS_DEBUG: "1" }).debug).toBe(true);
	});
});

describe("hook payload", () => {
	test("carries the Claude vocabulary iTerm2 expects", () => {
		const payload = JSON.parse(
			hookPayload({
				event: "PreToolUse",
				sessionId: "s1",
				cwd: "/repo",
				snapshot: { status: "working", detail: "Bash: ls" },
				toolName: "bash",
				toolInput: { command: "ls" },
			}),
		);
		expect(payload).toMatchObject({
			hook_event_name: "PreToolUse",
			session_id: "s1",
			cwd: "/repo",
			tool_name: "bash",
			tool_input: { command: "ls" },
		});
	});

	test("adds the fields each event needs", () => {
		const notification = JSON.parse(
			hookPayload({
				event: "Notification",
				sessionId: "s1",
				cwd: "/repo",
				snapshot: { status: "waiting", detail: "Needs approval: ls" },
			}),
		);
		expect(notification.notification_type).toBe("permission_request");
		expect(notification.message).toBe("Needs approval: ls");
		const stop = JSON.parse(
			hookPayload({
				event: "Stop",
				sessionId: "s1",
				cwd: "/repo",
				snapshot: { status: "idle", detail: "done" },
			}),
		);
		expect(stop.last_assistant_message).toBe("done");
	});
});

test("the palette matches iTerm2's Claude Code integration", () => {
	expect(PALETTE.idle.dot).toBe("#6b7280");
	expect(PALETTE.working.dot).toBe("#3b82f6");
	expect(PALETTE.waiting.dot).toBe("#f59e0b");
});
