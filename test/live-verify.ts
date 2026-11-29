/**
 * Live verification against a real iTerm2 session.
 *
 *   npm run verify          (or: node test/live-verify.ts)
 *
 * Loads the extension with a fake ExtensionAPI, drives Pi's lifecycle events and
 * asserts what iTerm2 actually reports after each one (`it2 session get-status`).
 * It temporarily flips THIS tab's status and clears it at the end.
 *
 * Needs a real iTerm2 session: run it from inside iTerm2 with the Python API
 * enabled. Outside iTerm2 it exits 0 without touching anything. Because it runs
 * from a shell, it exercises the `it2` layer; the `osc` layer is covered
 * byte-exactly by test/core.test.ts and by hand with `/pi-iterm2-status test`.
 */

import { execFileSync } from "node:child_process";
import piIterm2Status from "../extensions/pi-iterm2-status/index.ts";

const IT2 = process.env.IT2_PATH ?? "/Applications/iTerm.app/Contents/Resources/utilities/it2";
const SESSION = process.env.ITERM_SESSION_ID ?? "";
const insideIterm2 =
	Boolean(process.env.ITERM_SESSION_ID) || (process.env.TERM_PROGRAM ?? "").includes("iTerm");

if (!insideIterm2 || !SESSION) {
	console.log("live-verify: not inside iTerm2 (no ITERM_SESSION_ID) — nothing to verify. exit 0.");
	process.exit(0);
}

interface LiveStatus {
	status: string | null;
	detail: string | null;
	dot_color: string | null;
	text_color: string | null;
	turn_open: boolean | null;
}

function live(): LiveStatus {
	return JSON.parse(
		execFileSync(IT2, ["session", "get-status", "--session", SESSION], { encoding: "utf8" }),
	) as LiveStatus;
}

type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;
const handlers = new Map<string, Handler[]>();
const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();

const pi = {
	on(event: string, handler: Handler) {
		const list = handlers.get(event) ?? [];
		list.push(handler);
		handlers.set(event, list);
	},
	registerCommand(name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) {
		commands.set(name, options);
	},
	getSettings() {
		return { terminal: { showTerminalProgress: false } };
	},
	async exec(command: string, args: string[], options: { timeout?: number } = {}) {
		try {
			const stdout = execFileSync(command, args, {
				encoding: "utf8",
				timeout: options.timeout ?? 5000,
			});
			return { stdout, stderr: "", code: 0, killed: false, truncated: false };
		} catch (error) {
			const failure = error as { stdout?: string; stderr?: string; status?: number; message?: string };
			return {
				stdout: failure.stdout ?? "",
				stderr: failure.stderr ?? failure.message ?? "",
				code: typeof failure.status === "number" ? failure.status : 1,
				killed: false,
				truncated: false,
			};
		}
	},
};

piIterm2Status(pi as never);

const notifications: string[] = [];
const ctx = { mode: "tui", ui: { notify: (message: string) => notifications.push(message) } };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function fire(event: string, payload: Record<string, unknown> = {}): Promise<void> {
	for (const handler of handlers.get(event) ?? []) {
		await handler({ type: event, ...payload }, ctx);
	}
}

let failures = 0;
let layer = "unknown";

interface Expectation {
	status: (string | null)[] | null;
	detailIncludes?: string;
}

/** Layer-agnostic: iTerm2's hook layer uses its own vocabulary (idle/done) and colors. */
function check(label: string, expected: Expectation): void {
	const status = live();
	const statusOk = expected.status === null || expected.status.includes(status.status);
	const detailOk =
		expected.detailIncludes === undefined || (status.detail ?? "").includes(expected.detailIncludes);
	const ok = statusOk && detailOk;
	console.log(
		`${ok ? "PASS" : "FAIL"} ${label} → status=${JSON.stringify(status.status)} ` +
			`detail=${JSON.stringify(status.detail)} dot=${status.dot_color} turn_open=${status.turn_open}`,
	);
	if (!ok) failures += 1;
}

await fire("session_start", { reason: "startup" });
await sleep(600);
check("session_start", { status: ["idle"] });

await commands.get("pi-iterm2-status")?.handler("", ctx);
const doctor = notifications.at(-1) ?? "";
layer = /transport: (\w+)/.exec(doctor)?.[1] ?? "unknown";
console.log(`layer under test: ${layer}`);

await fire("before_agent_start", { messageType: "user", prompt: "hi" });
await fire("agent_start");
await sleep(300);
check("agent_start", { status: ["working"] });

const tool = { toolCallId: "live-1", toolName: "bash", args: { command: "ls -la" } };
await fire("tool_execution_start", tool);
await sleep(300);
check("tool_execution_start", { status: ["working"] });

await fire("ui_prompt_start", { reason: "ui_prompt", kind: "confirm", title: "Allow rm -rf?" });
await sleep(300);
check("ui_prompt_start", { status: ["waiting"], detailIncludes: "Allow rm -rf?" });

await fire("ui_prompt_end", { reason: "ui_prompt", kind: "confirm" });
await sleep(300);
check("ui_prompt_end resumes the tool", { status: ["working"] });

await fire("tool_execution_end", { ...tool, isError: false });
await sleep(300);
check("tool_execution_end", { status: ["working"] });

await fire("message_end", {
	message: { role: "assistant", content: [{ type: "text", text: "All checks pass." }] },
});
await fire("agent_settled", { aborted: false });
await sleep(400);
check("agent_settled shows the last line", { status: ["idle", "done"], detailIncludes: "All checks pass." });

// A failed tool must surface as iTerm2's own red error state, not hide inside working.
const failing = { toolCallId: "live-2", toolName: "bash", args: { command: "false" } };
await fire("before_agent_start", { messageType: "user", prompt: "run it" });
await fire("agent_start");
await fire("tool_execution_start", failing);
await sleep(250);
await fire("tool_execution_end", { ...failing, isError: true });
await sleep(400);
check("tool_execution_end with isError", { status: ["error"] });

await fire("tool_execution_start", { toolCallId: "live-3", toolName: "bash", args: { command: "true" } });
await fire("tool_execution_end", { toolCallId: "live-3", toolName: "bash", args: { command: "true" }, isError: false });
await sleep(300);
check("the next tool returns it to working", { status: ["working"] });

await fire("agent_settled", { aborted: false });
await sleep(300);

await commands.get("pi-iterm2-status")?.handler("", ctx);
console.log(`--- /pi-iterm2-status ---\n${(notifications.at(-1) ?? "").split("\n").join("\n")}`);

await fire("session_shutdown", { reason: "quit" });
await sleep(400);
check("session_shutdown clears or idles", { status: [null, "idle"] });

console.log(
	failures === 0
		? `\nlive-verify: all checks passed on the ${layer} layer.`
		: `\nlive-verify: ${failures} check(s) failed on the ${layer} layer.`,
);
process.exit(failures === 0 ? 0 : 1);
