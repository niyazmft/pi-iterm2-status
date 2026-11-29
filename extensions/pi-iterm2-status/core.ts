/**
 * Pure logic for pi-iterm2-status.
 *
 * Nothing in this file touches the filesystem, the process, timers or the terminal,
 * so every decision it makes is unit-testable without iTerm2 (test/core.test.ts).
 */

import { basename } from "node:path";

export type AgentStatus = "idle" | "working" | "waiting" | "error" | "done";

export interface Snapshot {
	status: AgentStatus;
	detail: string;
}

/**
 * Dot and subtitle colours per state, taken from iTerm2's own palette.
 *
 * These are measured, not chosen: `strings iTerm.app/Contents/MacOS/iTerm2` yields
 * #ff9500 amber for working, #5f87ff blue for waiting, #00d75f green for done,
 * #ff3b30 red for error and #888888 grey for idle, and `it2 handle-agent-hook`
 * reproduces them exactly. Matching means a Pi row and a Claude row are
 * indistinguishable, and that the escape-sequence layers agree with the hook layer.
 */
export const PALETTE: Record<AgentStatus, { dot: string; text: string }> = {
	idle: { dot: "#888888", text: "#888888" },
	working: { dot: "#ff9500", text: "#ff9500" },
	waiting: { dot: "#5f87ff", text: "#5f87ff" },
	error: { dot: "#ff3b30", text: "#ff3b30" },
	done: { dot: "#00d75f", text: "#00d75f" },
};

const ESC = "\x1b";
const BEL = "\x07";
const DETAIL_LIMIT = 40;

/**
 * Control characters and `;` both corrupt an OSC payload — a `;` starts the next
 * key=value pair, and a stray BEL/ESC terminates the sequence early. Tool input is
 * attacker-adjacent (the model writes it), so fold them away rather than escape.
 */
export function sanitizeValue(value: string): string {
	return value
		.replace(/[\u0000-\u001f\u007f]/g, " ")
		.replaceAll(";", ",")
		.replace(/\s+/g, " ")
		.trim();
}

/** Single-line, length-capped copy for a tab subtitle. */
export function oneLine(value: string, limit = 60): string {
	const line = sanitizeValue(value);
	if (line.length <= limit) return line;
	return `${line.slice(0, limit - 1).trimEnd()}…`;
}

/** tmux drops OSC payloads unless they are wrapped, with every ESC doubled. */
export function wrapForTmux(sequence: string): string {
	return `${ESC}Ptmux;${sequence.replaceAll(ESC, `${ESC}${ESC}`)}${ESC}\\`;
}

/** OSC 21337 — the documented control sequence for session status. */
export function statusSequence(snapshot: Snapshot, options: { tmux?: boolean } = {}): string {
	const { dot, text } = PALETTE[snapshot.status];
	const payload = [
		`status=${snapshot.status}`,
		`indicator=${dot}`,
		`status-color=${text}`,
		`detail=${sanitizeValue(snapshot.detail)}`,
	].join(";");
	const sequence = `${ESC}]21337;${payload}${BEL}`;
	return options.tmux ? wrapForTmux(sequence) : sequence;
}

/** Empties every status field so a stale indicator cannot outlive the session. */
export function clearSequence(options: { tmux?: boolean } = {}): string {
	const sequence = `${ESC}]21337;status=;indicator=;status-color=;detail=${BEL}`;
	return options.tmux ? wrapForTmux(sequence) : sequence;
}

/** OSC 9;4 — the tab progress ring. State 3 is indeterminate, 0 removes it. */
export function progressSequence(kind: "start" | "clear", options: { tmux?: boolean } = {}): string {
	const sequence = kind === "start" ? `${ESC}]9;4;3${BEL}` : `${ESC}]9;4;0${BEL}`;
	return options.tmux ? wrapForTmux(sequence) : sequence;
}

function field(input: unknown, key: string): string {
	if (typeof input !== "object" || input === null) return "";
	const value = (input as Record<string, unknown>)[key];
	return typeof value === "string" ? value : "";
}

/**
 * One-line description of a running tool, shaped like the Claude Code hook's own
 * summaries so Pi and Claude rows read the same in the Session Status tool.
 */
export function summarizeTool(toolName: string, input?: unknown): string {
	const path = field(input, "path");
	switch (toolName.toLowerCase()) {
		case "bash":
		case "powershell":
			return `Bash: ${oneLine(field(input, "command"), DETAIL_LIMIT)}`;
		case "read":
			return `Read: ${oneLine(basename(path), DETAIL_LIMIT)}`;
		case "write":
			return `Write: ${oneLine(basename(path), DETAIL_LIMIT)}`;
		case "edit":
		case "multiedit":
			return `Edit: ${oneLine(basename(path), DETAIL_LIMIT)}`;
		case "grep":
			return `Search: ${oneLine(field(input, "pattern"), DETAIL_LIMIT)}`;
		case "find":
		case "ls":
			return `List: ${oneLine(path, DETAIL_LIMIT)}`;
		case "web_search":
			return `Web: ${oneLine(field(input, "query"), DETAIL_LIMIT)}`;
		case "web_fetch":
			return `Fetch: ${oneLine(field(input, "url"), DETAIL_LIMIT)}`;
		default:
			return `Running ${toolName}`;
	}
}

/** Last assistant text, used as the idle detail — what Claude's row shows too. */
export function assistantText(message: unknown): string {
	if (typeof message !== "object" || message === null) return "";
	const content = (message as Record<string, unknown>).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (typeof block !== "object" || block === null) continue;
		const candidate = block as Record<string, unknown>;
		if (candidate.type === "text" && typeof candidate.text === "string") parts.push(candidate.text);
	}
	return parts.join(" ");
}

/**
 * Pi's execution state as iTerm2 should display it. Mirrors Pi's own lifecycle:
 * `agent_settled` is the only final idle signal — `agent_end` may still retry,
 * compact or continue with queued messages.
 */
export class StatusMachine {
	private runActive = false;
	private readonly activeTools = new Map<string, string>();
	private lastAssistant = "";
	private current: Snapshot = { status: "idle", detail: "" };

	get snapshot(): Snapshot {
		return this.current;
	}

	reset(): Snapshot {
		this.runActive = false;
		this.activeTools.clear();
		return this.set("idle", this.idleDetail());
	}

	runStart(): Snapshot {
		this.runActive = true;
		return this.set("working", "Thinking...");
	}

	toolStart(toolCallId: string, toolName: string, input?: unknown): Snapshot {
		const detail = summarizeTool(toolName, input);
		this.activeTools.set(toolCallId, detail);
		return this.set("working", detail);
	}

	toolEnd(toolCallId: string): Snapshot {
		this.activeTools.delete(toolCallId);
		return this.resume();
	}

	promptStart(label?: string, kind?: string): Snapshot {
		const target = oneLine(label?.trim() || kind || "input", DETAIL_LIMIT);
		return this.set("waiting", `Needs approval: ${target}`);
	}

	promptEnd(): Snapshot {
		return this.resume();
	}

	noteAssistant(text: string): void {
		this.lastAssistant = text;
	}

	/**
	 * A tool failed. iTerm2 has a real red `error` state, reached by the
	 * `StopFailure` hook event, so a failure no longer hides inside `working`
	 * until the turn happens to end.
	 */
	toolFailed(toolCallId: string, toolName: string): Snapshot {
		this.activeTools.delete(toolCallId);
		return this.set("error", `Failed: ${oneLine(toolName, DETAIL_LIMIT)}`);
	}

	/** A finished turn is `done` (green), not `idle` (grey): iTerm2 distinguishes them. */
	settled(aborted: boolean): Snapshot {
		this.runActive = false;
		this.activeTools.clear();
		return this.set(aborted ? "error" : "done", aborted ? "Stopped" : this.idleDetail());
	}

	private idleDetail(): string {
		return oneLine(this.lastAssistant, 60);
	}

	/** Where to go back to when a tool finishes or a dialog closes. */
	private resume(): Snapshot {
		const running = [...this.activeTools.values()].pop();
		if (running) return this.set("working", running);
		return this.runActive ? this.set("working", "Thinking...") : this.set("idle", this.idleDetail());
	}

	private set(status: AgentStatus, detail: string): Snapshot {
		this.current = { status, detail };
		return this.current;
	}
}

export type TransportName = "hook" | "osc" | "it2" | "none";
export type TransportOverride = "auto" | "osc" | "it2" | "hook";

export interface TransportChoice {
	enabled: boolean;
	/** A real TTY in TUI mode — the only place an escape sequence reaches iTerm2. */
	hasTty: boolean;
	hookReady: boolean;
	hasIt2: boolean;
	override: TransportOverride;
}

/**
 * Layer order: iTerm2's own hook engine (richest), then a raw escape sequence
 * (zero setup), then the Python API. A pinned override returns "none" rather than
 * silently switching layers, so debugging a layer is predictable.
 */
export function selectTransport(choice: TransportChoice): TransportName {
	if (!choice.enabled) return "none";
	if (choice.override === "hook") return choice.hookReady ? "hook" : "none";
	if (choice.override === "osc") return choice.hasTty ? "osc" : "none";
	if (choice.override === "it2") return choice.hasIt2 ? "it2" : "none";
	if (choice.hookReady) return "hook";
	if (choice.hasTty) return "osc";
	if (choice.hasIt2) return "it2";
	return "none";
}

/** Pi owns the ring when its own setting is on; two writers flicker. */
export function shouldEmitRing(showTerminalProgress: boolean | undefined): boolean {
	return showTerminalProgress !== true;
}

export function readShowTerminalProgress(settings: unknown): boolean | undefined {
	if (typeof settings !== "object" || settings === null) return undefined;
	const terminal = (settings as Record<string, unknown>).terminal;
	if (typeof terminal !== "object" || terminal === null) return undefined;
	const value = (terminal as Record<string, unknown>).showTerminalProgress;
	return typeof value === "boolean" ? value : undefined;
}

export interface Config {
	enabled: boolean;
	transport: TransportOverride;
	debug: boolean;
}

/** Zero-config: the environment only ever narrows behaviour for debugging. */
export function resolveConfig(env: NodeJS.ProcessEnv): Config {
	const off = (env.PI_ITERM2_STATUS ?? "").toLowerCase();
	const raw = (env.PI_ITERM2_STATUS_TRANSPORT ?? "auto").toLowerCase();
	const transport: TransportOverride =
		raw === "osc" || raw === "it2" || raw === "hook" ? raw : "auto";
	return {
		enabled: !["0", "off", "false", "no"].includes(off),
		transport,
		debug: env.PI_ITERM2_STATUS_DEBUG === "1",
	};
}

/** Hook event names iTerm2's `handle-agent-hook` understands (Claude vocabulary). */
export type HookEvent =
	| "SessionStart"
	| "SessionEnd"
	| "UserPromptSubmit"
	| "PreToolUse"
	| "PostToolUse"
	| "Notification"
	| "StopFailure"
	| "Stop";

export interface HookPayloadInput {
	event: HookEvent;
	sessionId: string;
	cwd: string;
	snapshot: Snapshot;
	toolName?: string;
	toolInput?: unknown;
}

/**
 * Claude-shaped payload for `it2 handle-agent-hook`. The exact schema iTerm2
 * accepts is undocumented (see plan.md); the probe in transports.ts is what
 * decides whether this layer may be used at all.
 */
export function hookPayload(input: HookPayloadInput): string {
	const payload: Record<string, unknown> = {
		hook_event_name: input.event,
		session_id: input.sessionId,
		cwd: input.cwd,
	};
	if (input.toolName) payload.tool_name = input.toolName;
	if (input.toolInput !== undefined) payload.tool_input = input.toolInput;
	// Notification carries the reason in `message`; iTerm2's PermissionRequest event
	// reaches the same waiting state but drops the text (measured, docs/setup.md §12).
	if (input.event === "Notification") {
		payload.notification_type = "permission_request";
		payload.message = input.snapshot.detail;
	}
	if (input.event === "Stop") payload.last_assistant_message = input.snapshot.detail;
	return JSON.stringify(payload);
}
