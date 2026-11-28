/**
 * I/O for pi-iterm2-status: the three status layers plus the probe that decides
 * whether the undocumented hook layer may be used. Everything here takes its
 * side effects as parameters, so tests drive it with fakes (test/transports.test.ts).
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
	PALETTE,
	clearSequence,
	oneLine,
	progressSequence,
	statusSequence,
	type HookEvent,
	type Snapshot,
	type TransportName,
} from "./core.ts";

export interface RunResult {
	ok: boolean;
	code: number | null;
	stdout: string;
	stderr: string;
}

export interface RunOptions {
	stdin?: string;
	timeoutMs?: number;
}

export interface Runner {
	run(file: string, args: string[], options?: RunOptions): Promise<RunResult>;
}

const DEFAULT_TIMEOUT_MS = 4000;

/** Spawns a child with piped stdio and always resolves inside the timeout. */
export function createRunner(): Runner {
	return {
		run(file, args, options = {}) {
			return new Promise<RunResult>((resolve) => {
				let child: ReturnType<typeof spawn>;
				try {
					child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
				} catch (error) {
					resolve({ ok: false, code: null, stdout: "", stderr: String(error) });
					return;
				}
				let stdout = "";
				let stderr = "";
				let settled = false;
				const finish = (result: RunResult): void => {
					if (settled) return;
					settled = true;
					resolve(result);
				};
				const timer = setTimeout(() => {
					try {
						child.kill("SIGKILL");
					} catch {
						/* already gone */
					}
					finish({ ok: false, code: null, stdout, stderr: `${stderr} (timeout)` });
				}, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
				timer.unref?.();
				child.stdout?.on("data", (chunk: unknown) => {
					stdout += String(chunk);
				});
				child.stderr?.on("data", (chunk: unknown) => {
					stderr += String(chunk);
				});
				child.on("error", (error: Error) => {
					clearTimeout(timer);
					finish({ ok: false, code: null, stdout, stderr: String(error) });
				});
				child.on("close", (code: number | null) => {
					clearTimeout(timer);
					finish({ ok: code === 0, code, stdout, stderr });
				});
				// A closed stdin must never crash the host: the hook may exit before reading.
				child.stdin?.on("error", () => {});
				child.stdin?.end(options.stdin ?? "");
			});
		},
	};
}

export interface Transport {
	readonly name: TransportName;
	send(snapshot: Snapshot, event: HookEvent): boolean | Promise<boolean>;
	clear(): boolean | Promise<boolean>;
}

/** Layer 2: raw OSC 21337 straight to the session's TTY. No API, no subprocess. */
export function createOscTransport(write: (chunk: string) => void, tmux: boolean): Transport {
	return {
		name: "osc",
		send(snapshot) {
			write(statusSequence(snapshot, { tmux }));
			return true;
		},
		clear() {
			write(clearSequence({ tmux }));
			return true;
		},
	};
}

/** Layer 3: `it2 session set-status` over the Python API. */
export function createIt2Transport(runner: Runner, it2Path: string, targetArgs: string[]): Transport {
	return {
		name: "it2",
		async send(snapshot) {
			const { dot, text } = PALETTE[snapshot.status];
			const result = await runner.run(it2Path, [
				"session",
				"set-status",
				"--status",
				snapshot.status,
				"--dot-color",
				dot,
				"--text-color",
				text,
				"--detail",
				snapshot.detail,
				...targetArgs,
			]);
			return result.ok;
		},
		async clear() {
			const result = await runner.run(it2Path, [
				"session",
				"set-status",
				"--status",
				"",
				"--dot-color",
				"--text-color",
				"--detail",
				...targetArgs,
			]);
			return result.ok;
		},
	};
}

/**
 * Layer 1: hand a Claude-shaped payload to iTerm2's own hook engine, which owns
 * turn accounting, background-task counts and detail heuristics.
 */
export function createHookTransport(
	runner: Runner,
	it2Path: string,
	buildPayload: (snapshot: Snapshot, event: HookEvent) => string,
): Transport {
	return {
		name: "hook",
		async send(snapshot, event) {
			const result = await runner.run(it2Path, ["handle-agent-hook"], {
				stdin: buildPayload(snapshot, event),
				timeoutMs: 3000,
			});
			return result.ok;
		},
		async clear() {
			const result = await runner.run(it2Path, ["handle-agent-hook"], {
				stdin: buildPayload({ status: "idle", detail: "" }, "SessionEnd"),
				timeoutMs: 3000,
			});
			return result.ok;
		},
	};
}

/**
 * The tab progress ring. Independent of the status layer: iTerm2 reads the ring
 * from OSC 9;4 whoever wrote it, so exactly one writer is allowed at a time.
 */
export function createRing(write: (chunk: string) => void, tmux: boolean) {
	let running = false;
	return {
		update(shouldRun: boolean): void {
			if (shouldRun === running) return;
			running = shouldRun;
			write(progressSequence(shouldRun ? "start" : "clear", { tmux }));
		},
		stop(): void {
			if (!running) return;
			running = false;
			write(progressSequence("clear", { tmux }));
		},
	};
}

export interface ProbeResult {
	ready: boolean;
	reason: string;
}

/**
 * Sends one hook payload and checks whether iTerm2's status actually changed.
 * The hook schema is undocumented, so "the binary exited 0" is not evidence —
 * only an observable change is. A silent no-op disables the layer for the session.
 */
export async function probeHook(
	runner: Runner,
	it2Path: string,
	input: { getStatusArgs: string[]; payload: string },
): Promise<ProbeResult> {
	const before = await runner.run(it2Path, ["session", "get-status", ...input.getStatusArgs]);
	if (!before.ok) {
		return { ready: false, reason: `get-status failed: ${oneLine(before.stderr, 80)}` };
	}
	const hook = await runner.run(it2Path, ["handle-agent-hook"], {
		stdin: input.payload,
		timeoutMs: 3000,
	});
	if (!hook.ok) {
		return { ready: false, reason: `handle-agent-hook failed: ${oneLine(hook.stderr, 80)}` };
	}
	const after = await runner.run(it2Path, ["session", "get-status", ...input.getStatusArgs]);
	if (!after.ok) return { ready: false, reason: "get-status failed after the probe" };
	if (before.stdout.trim() === after.stdout.trim()) {
		return {
			ready: false,
			reason: "handle-agent-hook accepted the payload but the session status did not change",
		};
	}
	return { ready: true, reason: "handle-agent-hook changed the session status" };
}

const BUNDLED_IT2 = "/Applications/iTerm.app/Contents/Resources/utilities/it2";
const BUNDLED_IT2_BETA = "/Applications/iTerm-Beta.app/Contents/Resources/utilities/it2";

/** `it2` is usually not on $PATH; the copy inside iTerm2.app works the same. */
export function resolveIt2(env: NodeJS.ProcessEnv): string | null {
	const explicit = env.IT2_PATH ?? env.IT2_CLI;
	if (explicit && existsSync(explicit)) return explicit;
	for (const dir of (env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, "it2");
		if (existsSync(candidate)) return candidate;
	}
	for (const candidate of [BUNDLED_IT2, BUNDLED_IT2_BETA]) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/**
 * Which session to address. A workgroup puts several panes in one window, so
 * "the active session" is wrong the moment the user clicks another pane.
 */
export function targetArgs(env: NodeJS.ProcessEnv): string[] {
	const tmux = env.TMUX;
	const tmuxPane = env.TMUX_PANE;
	if (tmux && tmuxPane) {
		return ["--tmux", tmux, "--tmux-pane", tmuxPane, "--quiet-if-unresolved"];
	}
	const sessionId = env.ITERM_SESSION_ID?.trim();
	return sessionId ? ["--session", sessionId] : [];
}

export function describeTarget(env: NodeJS.ProcessEnv): string {
	return env.TMUX && env.TMUX_PANE
		? `tmux pane ${env.TMUX_PANE}`
		: env.ITERM_SESSION_ID?.trim() || "active session";
}
