/**
 * pi-iterm2-status — native iTerm2 Session Status, tab subtitle and progress ring
 * for the Pi coding agent, with zero configuration.
 *
 * Pi's execution state is published through the first available layer:
 *
 *   1. hook   `it2 handle-agent-hook` — iTerm2's own hook engine (probed first)
 *   2. osc    OSC 21337 written to the session's TTY — no setup, no subprocess
 *   3. it2    `it2 session set-status` — the Python API
 *
 * Every write is either a single escape sequence or an asynchronous child process,
 * so streaming and tool execution never block. Updates are coalesced, deduplicated
 * and ordered: a late "working" can never overwrite a newer "idle".
 */

import { appendFileSync } from "node:fs";
import { readProbeCache, writeProbeCache } from "./probe-cache.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	StatusMachine,
	assistantText,
	hookPayload,
	readShowTerminalProgress,
	resolveConfig,
	selectTransport,
	shouldEmitRing,
	type Config,
	type HookEvent,
	type Snapshot,
} from "./core.ts";
import {
	createHookTransport,
	createIt2Transport,
	createOscTransport,
	createRing,
	createRunner,
	describeTarget,
	probeHook,
	resolveIt2,
	targetArgs,
	type Runner,
	type Transport,
} from "./transports.ts";

const DEBOUNCE_MS = 60;
const INTERACTIVE_TOOL = /^(ask|confirm|approve|request|prompt|question|elicit)/i;
const LOG_PATH = join(homedir(), ".pi", "agent", "pi-iterm2-status.log");
const PROBE_CACHE_PATH = join(homedir(), ".pi", "agent", "pi-iterm2-status.probe.json");

interface ProbeState {
	probed: boolean;
	ready: boolean;
	reason: string;
}

export default function piIterm2Status(pi: ExtensionAPI): void {
	const config: Config = resolveConfig(process.env);
	if (!config.enabled) return;

	const inIterm2 =
		Boolean(process.env.ITERM_SESSION_ID) || (process.env.TERM_PROGRAM ?? "").includes("iTerm");
	if (!inIterm2) return;

	const it2Path = resolveIt2(process.env);
	const target = targetArgs(process.env);
	const tmux = Boolean(process.env.TMUX && process.env.TMUX_PANE);
	const runner: Runner = createRunner();
	const machine = new StatusMachine();

	let mode = "tui";
	let hook: ProbeState = { probed: false, ready: false, reason: "not probed yet" };
	let transport: Transport | null = null;
	let ringEnabled = true;
	let lastSnapshot: Snapshot | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let inFlight = false;
	let pending: { snapshot: Snapshot; event: HookEvent } | null = null;
	let appliedKey = "";

	function debug(message: string): void {
		if (!config.debug) return;
		try {
			appendFileSync(LOG_PATH, `${new Date().toISOString()} ${message}\n`);
		} catch {
			/* logging must never break the host */
		}
	}

	/** Escape sequences are only meaningful in TUI mode on a real TTY. */
	function canWriteTty(): boolean {
		return mode === "tui" && Boolean(process.stdout.isTTY);
	}

	function write(chunk: string): void {
		if (!canWriteTty()) return;
		process.stdout.write(chunk);
	}

	const ring = createRing(write, tmux);

	function buildTransport(): Transport | null {
		const name = selectTransport({
			enabled: true,
			hasTty: canWriteTty(),
			hookReady: hook.ready,
			hasIt2: Boolean(it2Path),
			override: config.transport,
		});
		if (name === "hook" && it2Path) {
			return createHookTransport(runner, it2Path, (snapshot, event) =>
				hookPayload({
					event,
					sessionId: process.env.ITERM_SESSION_ID ?? "",
					cwd: process.cwd(),
					snapshot,
				}),
			);
		}
		if (name === "osc") return createOscTransport(write, tmux);
		if (name === "it2" && it2Path) return createIt2Transport(runner, it2Path, target);
		return null;
	}

	/** A failed layer is dropped for the session instead of retried on every event. */
	function degrade(reason: string): void {
		hook = { probed: true, ready: false, reason };
		debug(`degrading: ${reason}`);
		transport = buildTransport();
	}

	function pump(): void {
		if (inFlight || !pending) return;
		const { snapshot, event } = pending;
		pending = null;
		const active = transport;
		if (!active) return;
		if (active.name === "osc") {
			active.send(snapshot, event);
			return;
		}
		inFlight = true;
		void Promise.resolve(active.send(snapshot, event))
			.then((ok) => {
				inFlight = false;
				if (!ok) {
					degrade(`${active.name} transport returned a failure`);
					transport?.send(snapshot, event);
				}
				if (pending) pump();
			})
			.catch(() => {
				inFlight = false;
				degrade(`${active.name} transport threw`);
				if (pending) pump();
			});
	}

	function emit(snapshot: Snapshot, event: HookEvent): void {
		lastSnapshot = snapshot;
		const key = `${snapshot.status}\u0000${snapshot.detail}\u0000${event}`;
		if (ringEnabled) ring.update(snapshot.status === "working");
		if (key === appliedKey) return;
		appliedKey = key;
		pending = { snapshot, event };
		if (inFlight || timer) return;
		timer = setTimeout(() => {
			timer = null;
			pump();
		}, DEBOUNCE_MS);
		timer.unref?.();
	}

	async function runProbe(): Promise<void> {
		if (hook.probed || config.transport === "osc" || !it2Path) return;
		const result = await probeHook(runner, it2Path, {
			getStatusArgs: target,
			payload: hookPayload({
				event: "UserPromptSubmit",
				sessionId: process.env.ITERM_SESSION_ID ?? "",
				cwd: process.cwd(),
				snapshot: { status: "working", detail: "pi-iterm2-status probe" },
			}),
		});
		hook = { probed: true, ready: result.ready, reason: result.reason };
		writeProbeCache(PROBE_CACHE_PATH, it2Path, result.ready, result.reason);
		debug(`probe: ${result.reason}`);
	}

	function syncFromContext(ctx: { mode: string }): void {
		mode = ctx.mode;
	}

	/* ------------------------------------------------------------ lifecycles */

	pi.on("session_start", async (_event, ctx) => {
		syncFromContext(ctx);
		debug(`session_start: mode=${mode} tty=${Boolean(process.stdout.isTTY)} inIterm2=${inIterm2}`);
		ringEnabled = shouldEmitRing(
			typeof pi.getSettings === "function" ? readShowTerminalProgress(pi.getSettings()) : undefined,
		);
		// The verdict is cached against the it2 binary, so this usually costs nothing.
		// When it is not cached, probing first is deliberate: it writes through the hook
		// layer, and a probe landing after the first idle would leave the tab on
		// "working".
		const cached = it2Path ? readProbeCache(PROBE_CACHE_PATH, it2Path) : null;
		if (cached) {
			hook = { probed: true, ready: cached.ready, reason: `cached: ${cached.reason}` };
			debug(`probe skipped: ${cached.reason}`);
		} else {
			await runProbe();
		}
		transport = buildTransport();
		emit(machine.reset(), "SessionStart");
	});

	pi.on("before_agent_start", async (_event, ctx) => {
		syncFromContext(ctx);
		emit(machine.runStart(), "UserPromptSubmit");
	});

	pi.on("agent_start", async (_event, ctx) => {
		syncFromContext(ctx);
		emit(machine.runStart(), "UserPromptSubmit");
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		syncFromContext(ctx);
		emit(machine.toolStart(event.toolCallId, event.toolName, event.args), "PreToolUse");
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		syncFromContext(ctx);
		// A failed tool gets iTerm2's own red error state via StopFailure; the next
		// event returns the session to working.
		emit(
			event.isError ? machine.toolFailed(event.toolCallId, event.toolName) : machine.toolEnd(event.toolCallId),
			event.isError ? "StopFailure" : "PostToolUse",
		);
	});

	pi.on("ui_prompt_start", async (event, ctx) => {
		syncFromContext(ctx);
		emit(machine.promptStart(event.title, event.kind), "Notification");
	});

	pi.on("ui_prompt_end", async (_event, ctx) => {
		syncFromContext(ctx);
		emit(machine.promptEnd(), "PostToolUse");
	});

	pi.on("tool_call", async (event, ctx) => {
		if (!INTERACTIVE_TOOL.test(event.toolName)) return;
		syncFromContext(ctx);
		emit(machine.promptStart(event.toolName), "Notification");
	});

	/** Keeps the last assistant line for the idle detail — no status write. */
	pi.on("message_end", async (event, ctx) => {
		syncFromContext(ctx);
		if (event.message.role !== "assistant") return;
		machine.noteAssistant(assistantText(event.message));
	});

	pi.on("agent_settled", async (event, ctx) => {
		syncFromContext(ctx);
		emit(machine.settled(event.aborted), "Stop");
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		syncFromContext(ctx);
		ring.stop();
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		const active = transport;
		if (!active) return;
		try {
			await Promise.resolve(active.clear());
		} catch {
			/* a cosmetic update must never fail shutdown */
		}
	});

	/* --------------------------------------------------------------- command */

	pi.registerCommand("pi-iterm2-status", {
		description: "Show or test the iTerm2 session-status bridge",
		handler: async (args, ctx) => {
			syncFromContext(ctx);
			if (args.trim() === "test") {
				if (!transport) {
					ctx.ui.notify("No iTerm2 status layer is available in this session.", "warning");
					return;
				}
				ctx.ui.notify("Cycling working → waiting → error → done through the live layer…", "info");
				emit({ status: "working", detail: "Running demo" }, "PreToolUse");
				await new Promise((resolve) => setTimeout(resolve, 900));
				emit({ status: "waiting", detail: "Needs approval: demo" }, "Notification");
				await new Promise((resolve) => setTimeout(resolve, 900));
				emit({ status: "error", detail: "Failed: demo" }, "StopFailure");
				await new Promise((resolve) => setTimeout(resolve, 900));
				emit({ status: "done", detail: "Demo finished." }, "Stop");
				return;
			}

			const lines = [
				`iTerm2: ${inIterm2 ? "yes" : "no"}`,
				`mode: ${mode}${canWriteTty() ? " (tty)" : " (no tty)"}`,
				`it2: ${it2Path ?? "not found"}`,
				`target: ${describeTarget(process.env)}`,
				`transport: ${transport?.name ?? "none"}`,
				`hook layer: ${hook.ready ? "ready" : "off"} — ${hook.reason}`,
				`progress ring: ${ringEnabled ? "ours" : "left to Pi (terminal.showTerminalProgress)"}`,
				`last state: ${lastSnapshot ? `${lastSnapshot.status} / ${lastSnapshot.detail || "—"}` : "none yet"}`,
			];
			if (it2Path) {
				const status = await pi.exec(it2Path, ["session", "get-status", ...target], {
					timeout: 5000,
				});
				const output = status.stdout.trim();
				lines.push(
					status.code === 0 && output
						? `live status: ${output}`
						: `live status: unavailable (exit ${status.code}) ${status.stderr.trim()}`,
				);
			}
			ctx.ui.notify(lines.join("\n"), transport ? "info" : "warning");
		},
	});
}
