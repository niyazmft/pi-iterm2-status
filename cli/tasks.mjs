/**
 * The two things a command can end with: apply now, or hand off to the relaunch.
 *
 * Both are shared by `setup` and `uninstall`, and both do exactly one thing, so the
 * decision to use them stays in the command where the reasoning lives.
 */

import { applySetup, applyUninstall } from "./apply.mjs";
import { prefsDomain } from "./prefs.mjs";
import { nextSteps } from "./console.mjs";
import { clearPending, quitIterm, relaunchLogPath, spawnWorker, stagePending, writeLastRun } from "./relaunch.mjs";
import { bold, dim, green, yellow } from "./ui.mjs";

/**
 * Apply without any restart dance, for when iTerm2 is already closed.
 * Asking a closed app to quit would launch it first, which is why `--relaunch`
 * must not go down the staging path in this case.
 */
async function applyNow(action, options) {
	const result =
		action === "uninstall"
			? await applyUninstall({ domain: prefsDomain() })
			: await applySetup({ domain: prefsDomain(), options });
	console.log();
	console.log(green(result.changed ? "Done — preferences written and verified." : "Nothing to change."));
	if (result.backup) console.log(dim(`Backup: ${result.backup}`));
	if (result.extension && !result.extension.ok) {
		console.log();
		console.log(yellow("The Pi extension could not be installed:"));
		console.log(dim(`  ${result.extension.error}`));
		console.log(dim(`  Install it yourself with: pi install ${result.extension.source}`));
	}
	if (action === "setup") nextSteps();
	else {
		// iTerm2's own uninstaller asks about the API because other integrations may now
		// depend on it. We never ask, and never switch it off: a "no" there could break
		// Claude's integration. We only say what we did.
		console.log(
			dim(
				result.advanced
					? "This installer enabled iTerm2's Python API (--advanced) and leaves it on, since other tools may use it. Turn it off in Settings > General > Magic if nothing else needs it."
					: "The Python API setting is left as it was: other tools may rely on it.",
			),
		);
		console.log(dim("The extension itself is removed separately: pi uninstall pi-iterm2-status"));
	}

	// Record the outcome here too: `status` reads this file, and a direct apply used to
	// leave it showing whatever the last detached worker wrote — a run from days ago.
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
	return 0;
}

/** Stage, hand off to the detached worker, then quit iTerm2. */
async function relaunch(action, domain, options) {
	await stagePending({ action, domain, options });
	const pid = spawnWorker();
	console.log();
	console.log(bold("iTerm2 will close now."));
	console.log("  The changes are applied while it is closed, then it reopens by itself.");
	if (process.env.TERM_PROGRAM === "iTerm.app") console.log(dim("  This terminal session ends with it."));
	console.log(dim(`  Worker pid ${pid}. Log: ${relaunchLogPath()}`));
	console.log(dim("  Afterwards: npx pi-iterm2-status status"));
	try {
		await quitIterm();
	} catch {
		// iTerm2 refused, or macOS asked for confirmation and it was declined. Leave
		// nothing staged: a worker still waiting would apply the change later, behind
		// the user's back, the next time iTerm2 happened to quit.
		await clearPending();
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			// already gone
		}
		console.log();
		console.log(yellow("iTerm2 did not quit — nothing was changed."));
		console.log("  If a confirmation appeared, choose Quit and run this again.");
		console.log(`  Or quit iTerm2 yourself, then: ${bold("npx pi-iterm2-status setup --apply")}`);
		return 1;
	}
	return 0;
}

export { applyNow, relaunch };
