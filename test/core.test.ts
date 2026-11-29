import assert from "node:assert/strict";
import { describe, test } from "node:test";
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
		assert.equal(sanitizeValue("a;b\u001bc\u0007d"), "a,b c d");
		assert.equal(sanitizeValue("  spaced   out  "), "spaced out");
	});

	test("oneLine caps length with an ellipsis", () => {
		assert.equal(oneLine("x".repeat(80), 10), `${"x".repeat(9)}…`);
		assert.equal(oneLine("short", 10), "short");
	});
});

describe("escape sequences", () => {
	test("statusSequence carries every field iTerm2 reads", () => {
		assert.equal(statusSequence({ status: "working", detail: "Bash: rg foo" }), "\u001b]21337;status=working;indicator=#ff9500;status-color=#ff9500;detail=Bash: rg foo\u0007",);
	});

	test("detail cannot inject a second key or terminate the sequence", () => {
		assert.equal(statusSequence({ status: "idle", detail: "a;b\u0007" }), "\u001b]21337;status=idle;indicator=#888888;status-color=#888888;detail=a,b\u0007",);
	});

	test("clearSequence empties every field", () => {
		assert.equal(clearSequence(), "\u001b]21337;status=;indicator=;status-color=;detail=\u0007");
	});

	test("progress ring starts indeterminate and clears", () => {
		assert.equal(progressSequence("start"), "\u001b]9;4;3\u0007");
		assert.equal(progressSequence("clear"), "\u001b]9;4;0\u0007");
	});

	test("tmux wrapping doubles ESC and terminates the passthrough", () => {
		const wrapped = wrapForTmux("\u001b]21337;status=idle\u0007");
		assert.equal(wrapped.startsWith("\u001bPtmux;\u001b\u001b]21337"), true);
		assert.equal(wrapped.endsWith("\u001b\\"), true);
		assert.ok(statusSequence({ status: "idle", detail: "" }, { tmux: true }).includes("\u001bPtmux;",));
	});
});

describe("detail summaries", () => {
	test("mirror the Claude Code hook's vocabulary", () => {
		assert.equal(summarizeTool("bash", { command: "rg -n foo src" }), "Bash: rg -n foo src");
		assert.equal(summarizeTool("read", { path: "/repo/src/app.ts" }), "Read: app.ts");
		assert.equal(summarizeTool("edit", { path: "/repo/docs/README.md" }), "Edit: README.md");
		assert.equal(summarizeTool("write", { path: "/repo/a/b.txt" }), "Write: b.txt");
		assert.equal(summarizeTool("grep", { pattern: "TODO" }), "Search: TODO");
		assert.equal(summarizeTool("web_search", { query: "iTerm2 status" }), "Web: iTerm2 status");
		assert.equal(summarizeTool("mystery", {}), "Running mystery");
	});

	test("a long command is truncated, not wrapped", () => {
		const detail = summarizeTool("bash", { command: "x".repeat(200) });
		assert.equal(detail.startsWith("Bash: "), true);
		assert.ok(detail.length < 50);
	});
});

describe("assistantText", () => {
	test("reads a string body and text blocks alike", () => {
		assert.equal(assistantText({ content: "plain" }), "plain");
		assert.equal(assistantText({
				content: [
					{ type: "thinking", thinking: "hidden" },
					{ type: "text", text: "one" },
					{ type: "text", text: "two" },
				],
			}), "one two");
		assert.equal(assistantText(null), "");
		assert.equal(assistantText({ content: 42 }), "");
	});
});

describe("failed tools", () => {
	test("a failed tool becomes the error state, naming the tool", () => {
		const machine = new StatusMachine();
		machine.runStart();
		machine.toolStart("t1", "bash", { command: "false" });
		assert.deepEqual(machine.toolFailed("t1", "bash"), { status: "error", detail: "Failed: bash" });
	});

	test("the failure does not linger: the next tool resumes working", () => {
		const machine = new StatusMachine();
		machine.runStart();
		machine.toolStart("t1", "bash", { command: "false" });
		machine.toolFailed("t1", "bash");
		machine.toolStart("t2", "read", { path: "/tmp/x" });
		assert.equal(machine.snapshot.status, "working");
	});

	test("renders red, so a failure cannot be mistaken for progress", () => {
		const sequence = statusSequence({ status: "error", detail: "Failed: bash" });
		assert.ok(sequence.includes("status=error;indicator=#ff3b30;status-color=#ff3b30"));
	});

	test("a finished turn is done and green, distinct from an idle session", () => {
		assert.ok(statusSequence({ status: "done", detail: "" }).includes("status=done;indicator=#00d75f"));
		assert.ok(statusSequence({ status: "idle", detail: "" }).includes("status=idle;indicator=#888888"));
	});
});

describe("StatusMachine", () => {
	test("walks a full turn", () => {
		const machine = new StatusMachine();
		assert.deepEqual(machine.reset(), { status: "idle", detail: "" });
		assert.deepEqual(machine.runStart(), { status: "working", detail: "Thinking..." });
		assert.deepEqual(machine.toolStart("t1", "bash", { command: "ls" }), {
			status: "working",
			detail: "Bash: ls",
		});
		assert.deepEqual(machine.toolEnd("t1"), { status: "working", detail: "Thinking..." });
		assert.deepEqual(machine.settled(false), { status: "done", detail: "" });
	});

	test("an aborted run says so, a clean one shows the last message", () => {
		const machine = new StatusMachine();
		machine.noteAssistant("All tests pass.");
		machine.runStart();
		assert.deepEqual(machine.settled(true), { status: "error", detail: "Stopped" });
		machine.runStart();
		assert.deepEqual(machine.settled(false), { status: "done", detail: "All tests pass." });
	});

	test("a dialog during a tool resumes the tool, not 'Thinking'", () => {
		const machine = new StatusMachine();
		machine.runStart();
		machine.toolStart("t1", "edit", { path: "/repo/x.ts" });
		assert.deepEqual(machine.promptStart("Overwrite x.ts?", "confirm"), {
			status: "waiting",
			detail: "Needs approval: Overwrite x.ts?",
		});
		assert.deepEqual(machine.promptEnd(), { status: "working", detail: "Edit: x.ts" });
		assert.deepEqual(machine.toolEnd("t1"), { status: "working", detail: "Thinking..." });
	});

	test("parallel tools resume the most recent one", () => {
		const machine = new StatusMachine();
		machine.runStart();
		machine.toolStart("a", "bash", { command: "sleep 1" });
		machine.toolStart("b", "read", { path: "/repo/y.ts" });
		assert.deepEqual(machine.toolEnd("b"), { status: "working", detail: "Bash: sleep 1" });
		assert.deepEqual(machine.toolEnd("a"), { status: "working", detail: "Thinking..." });
	});

	test("a dialog outside a run returns to idle", () => {
		const machine = new StatusMachine();
		machine.promptStart("input");
		assert.equal(machine.promptEnd().status, "idle");
	});

	test("a prompt with no title falls back to its kind", () => {
		const machine = new StatusMachine();
		assert.equal(machine.promptStart(undefined, "select").detail, "Needs approval: select");
	});
});

describe("transport selection", () => {
	const base = { enabled: true, hasTty: true, hookReady: false, hasIt2: true, override: "auto" } as const;

	test("auto prefers hook, then a tty, then the API", () => {
		assert.equal(selectTransport({ ...base, hookReady: true }), "hook");
		assert.equal(selectTransport(base), "osc");
		assert.equal(selectTransport({ ...base, hasTty: false }), "it2");
		assert.equal(selectTransport({ ...base, hasTty: false, hasIt2: false }), "none");
	});

	test("a pinned override never silently switches layer", () => {
		assert.equal(selectTransport({ ...base, override: "hook" }), "none");
		assert.equal(selectTransport({ ...base, hookReady: true, override: "osc" }), "osc");
		assert.equal(selectTransport({ ...base, hookReady: true, override: "it2" }), "it2");
		assert.equal(selectTransport({ ...base, hasTty: false, override: "osc" }), "none");
	});

	test("disabled means nothing happens", () => {
		assert.equal(selectTransport({ ...base, enabled: false, hookReady: true }), "none");
	});
});

describe("ring ownership", () => {
	test("Pi owns the ring when its setting is on", () => {
		assert.equal(shouldEmitRing(true), false);
		assert.equal(shouldEmitRing(false), true);
		assert.equal(shouldEmitRing(undefined), true);
	});

	test("digs the setting out of a partial settings object", () => {
		assert.equal(readShowTerminalProgress({ terminal: { showTerminalProgress: true } }), true);
		assert.equal(readShowTerminalProgress({ terminal: {} }), undefined);
		assert.equal(readShowTerminalProgress({}), undefined);
		assert.equal(readShowTerminalProgress(null), undefined);
	});
});

describe("configuration", () => {
	test("is on by default and only narrowed by the environment", () => {
		assert.deepEqual(resolveConfig({}), { enabled: true, transport: "auto", debug: false });
		assert.equal(resolveConfig({ PI_ITERM2_STATUS: "off" }).enabled, false);
		assert.equal(resolveConfig({ PI_ITERM2_STATUS: "0" }).enabled, false);
		assert.equal(resolveConfig({ PI_ITERM2_STATUS_TRANSPORT: "osc" }).transport, "osc");
		assert.equal(resolveConfig({ PI_ITERM2_STATUS_TRANSPORT: "nonsense" }).transport, "auto");
		assert.equal(resolveConfig({ PI_ITERM2_STATUS_DEBUG: "1" }).debug, true);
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
		assert.partialDeepStrictEqual(payload, {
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
		assert.equal(notification.notification_type, "permission_request");
		assert.equal(notification.message, "Needs approval: ls");
		const stop = JSON.parse(
			hookPayload({
				event: "Stop",
				sessionId: "s1",
				cwd: "/repo",
				snapshot: { status: "idle", detail: "done" },
			}),
		);
		assert.equal(stop.last_assistant_message, "done");
	});
});

test("the palette matches iTerm2's Claude Code integration", () => {
	// Measured from iTerm2's own binary and reproduced by `it2 handle-agent-hook`.
	assert.equal(PALETTE.working.dot, "#ff9500");
	assert.equal(PALETTE.waiting.dot, "#5f87ff");
	assert.equal(PALETTE.error.dot, "#ff3b30");
	assert.equal(PALETTE.done.dot, "#00d75f");
	assert.equal(PALETTE.idle.dot, "#888888");
});
