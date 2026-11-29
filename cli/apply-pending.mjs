#!/usr/bin/env node
/**
 * Detached worker: applies a staged install once iTerm2 has quit, then reopens it.
 *
 * Started by `setup --relaunch`, which then asks iTerm2 to quit — killing its own
 * terminal. It runs in its own session so it survives that, and it always leaves
 * either a finished install or an untouched domain plus a log line explaining why.
 *
 * Nothing here prompts: there is no terminal to prompt on. The outcome is written
 * to last-run.json (shown by `status`) and relaunch.log.
 *
 * Test hooks: PI_ITERM2_STATUS_SKIP_WAIT=1 skips waiting for iTerm2,
 * PI_ITERM2_STATUS_NO_REOPEN=1 skips reopening it, PI_ITERM2_STATUS_WAIT_MS
 * changes the timeout.
 */

import { applySetup, applyUninstall } from "./apply.mjs";
import {
	clearPending,
	isItermRunning,
	logTo,
	openIterm,
	readPending,
	waitForItermExit,
	writeLastRun,
} from "./relaunch.mjs";

const skipWait = process.env.PI_ITERM2_STATUS_SKIP_WAIT === "1";
const noReopen = process.env.PI_ITERM2_STATUS_NO_REOPEN === "1";
const waitMs = Number(process.env.PI_ITERM2_STATUS_WAIT_MS ?? 120000);

async function main() {
	const staged = await readPending();
	if (!staged) {
		await logTo("no staged install; nothing to do");
		return 0;
	}

	const action = staged.action === "uninstall" ? "uninstall" : "setup";
	await logTo(`staged ${action} for ${staged.domain} (worker pid ${process.pid})`);

	const wasRunning = await isItermRunning();
	if (!wasRunning) await logTo("iTerm2 was not running; applying immediately and not reopening it");

	if (!skipWait && wasRunning) {
		const stopped = await waitForItermExit(waitMs);
		if (!stopped) {
			await logTo("iTerm2 did not quit within the timeout; nothing was changed");
			await writeLastRun({
				ok: false,
				action,
				message: "iTerm2 did not quit, so nothing was changed. Run setup again when you are ready.",
			});
			await clearPending();
			return 1;
		}
		// iTerm2 writes preferences on the way out; give that write a moment to land.
		await new Promise((resolve) => setTimeout(resolve, 800));
	}

	try {
		const result =
			action === "uninstall"
				? await applyUninstall({ domain: staged.domain, log: logTo })
				: await applySetup({ domain: staged.domain, options: staged.options ?? {}, log: logTo });

		await writeLastRun({
			ok: true,
			action,
			changed: result.changed,
			backup: result.backup ?? null,
			message: result.changed
				? action === "uninstall"
					? "Removed."
					: "Installed."
				: "Nothing to change.",
		});
		await clearPending();
		await logTo(`done (changed=${result.changed})`);
		if (!noReopen && wasRunning) {
			await openIterm().catch((error) => logTo(`could not reopen iTerm2: ${error.message}`));
		}
		return 0;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		await logTo(`failed: ${message}`);
		await writeLastRun({ ok: false, action, message });
		await clearPending();
		// Reopen anyway: leaving the user with no terminal would be worse.
		if (!noReopen && wasRunning) {
			await openIterm().catch((reopenError) => logTo(`could not reopen iTerm2: ${reopenError.message}`));
		}
		return 1;
	}
}

process.exitCode = await main();
