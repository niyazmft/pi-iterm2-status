/**
 * I/O for pi-iterm2-status: the three status layers plus the probe that decides
 * whether the undocumented hook layer may be used. Everything here takes its
 * side effects as parameters, so tests drive it with fakes (test/transports.test.ts).
 */

import { spawn } from "node:child_process";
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
/**
 * Prove the hook layer works by watching the status actually change.
 *
 * Three `it2` calls is not laziness: the payload carries a detail only for
 * `Notification` and `Stop`, so a cheaper "write a sentinel and read it back" probe
 * would have to use a different event than the one Pi sends at prompt time. Comparing
 * the status before and after proves the engine acted on *this* payload without
 * changing which event is exercised. The cost is hidden by `probe-cache.ts`, which
 * makes it a once-per-iTerm2-build expense rather than a per-session one.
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

/**
 * `it2` discovery and session targeting live in `shared/it2.mjs`, because the CLI
 * needs the same answers and the two must not drift. Re-exported here so the
 * extension's own imports stay put.
 */
export { describeTarget, resolveIt2, targetArgs } from "../../shared/it2.mjs";
