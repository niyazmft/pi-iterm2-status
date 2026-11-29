/**
 * Finding iTerm2's `it2` tool, and deciding which session to speak to.
 *
 * Shared by the extension (TypeScript, loaded by Pi) and the CLI (plain JS, run by
 * `npx` on Node 20). It lives in plain JS so both can load it without a TypeScript
 * loader, and in one place so the two cannot drift: a hardcoded bundle path or an
 * environment variable changing in one copy but not the other would produce a
 * failure that only appears on somebody else's machine.
 *
 * JSDoc types are what the TypeScript side sees, so keep them accurate.
 */

import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

const BUNDLED_IT2 = "/Applications/iTerm.app/Contents/Resources/utilities/it2";
const BUNDLED_IT2_BETA = "/Applications/iTerm-Beta.app/Contents/Resources/utilities/it2";

/**
 * `it2` is usually not on `$PATH`; the copy inside iTerm2.app works the same.
 * Order: explicit override, then `$PATH`, then the app bundle.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function resolveIt2(env = process.env) {
	const explicit = env.IT2_PATH ?? env.IT2_CLI;
	if (explicit && existsSync(explicit)) return explicit;
	for (const dir of (env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, "it2");
		if (existsSync(candidate)) return candidate;
	}
	for (const candidate of [BUNDLED_IT2, BUNDLED_IT2_BETA]) if (existsSync(candidate)) return candidate;
	return null;
}

/**
 * Which session to address. A workgroup puts several panes in one window, so
 * "the active session" is wrong the moment the user clicks another pane.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
export function targetArgs(env = process.env) {
	if (env.TMUX && env.TMUX_PANE) {
		return ["--tmux", env.TMUX, "--tmux-pane", env.TMUX_PANE, "--quiet-if-unresolved"];
	}
	const sessionId = env.ITERM_SESSION_ID?.trim();
	return sessionId ? ["--session", sessionId] : [];
}

/**
 * Human description of `targetArgs`, for the doctor output and for errors.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function describeTarget(env = process.env) {
	return env.TMUX && env.TMUX_PANE
		? `tmux pane ${env.TMUX_PANE}`
		: env.ITERM_SESSION_ID?.trim() || "active session";
}
