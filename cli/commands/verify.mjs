/**
 * `verify` — assert the chain works, with a live round trip when possible.
 */

import { matchedEntry, packageInfo, readPackages } from "../pi.mjs";
import { prefsDomain, readPrefs } from "../prefs.mjs";
import { probeLive, staticChecks } from "../verify.mjs";
import { resolveIt2, targetArgs } from "../../shared/it2.mjs";
import { bold, dim, green, red, yellow } from "../ui.mjs";

export async function run(flags) {
	const prefs = await readPrefs();
	const info = packageInfo();
	const it2Path = resolveIt2(process.env);
	const checks = staticChecks({
		prefs,
		packages: await readPackages(),
		extension: info,
		matchExtension: matchedEntry,
		it2Path,
	});

	console.log(`${bold("Verifying the iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();
	console.log(bold("Installed"));
	for (const check of checks) {
		const mark = check.ok ? (check.info ? yellow("note") : green("ok")) : red("FAIL");
		console.log(`  ${check.label.padEnd(22)} ${mark.padEnd(6)} ${dim(check.detail)}`);
	}

	const target = targetArgs(process.env);
	const canProbe = Boolean(it2Path) && target.length > 0;
	console.log();
	console.log(bold("Live"));
	let live = { status: "skipped", reason: "no iTerm2 session to address from here" };
	if (!it2Path) {
		live = { status: "skipped", reason: "it2 not found, so no status can be read or written from here" };
	} else if (target.length === 0) {
		live = {
			status: "skipped",
			reason: "not running inside iTerm2 ($ITERM_SESSION_ID unset); run `pi` in iTerm2 and use /pi-iterm2-status",
		};
	} else {
		live = await probeLive({ it2Path, target });
	}
	const liveMark = live.status === "passed" ? green("ok") : live.status === "skipped" ? yellow("skipped") : red("FAIL");
	console.log(`  ${"status round trip".padEnd(22)} ${liveMark.padEnd(6)} ${dim(live.reason)}`);

	if (flags.json) {
		console.log();
		console.log(JSON.stringify({ domain: prefsDomain(), checks, live, canProbe }, null, 2));
	}

	const failed = checks.filter((c) => !c.ok).length + (live.status === "failed" ? 1 : 0);
	console.log();
	if (failed === 0) {
		console.log(green(live.status === "passed" ? "All checks passed." : "No problems found (see what was skipped above)."));
	} else {
		console.log(red(`${failed} check${failed === 1 ? "" : "s"} failed.`));
		if (checks.some((check) => !check.ok)) {
			console.log(`Repair with: ${bold("npx pi-iterm2-status setup --relaunch")}`);
			console.log(dim("  Reinstalling is safe and idempotent; --relaunch applies the change while"));
			console.log(dim("  iTerm2 is closed, which is the only ordering that sticks."));
		}
	}
	if (live.status === "skipped") {
		console.log(dim("For a live check: run `pi` inside iTerm2 and use /pi-iterm2-status there."));
	}
	return failed === 0 ? 0 : 1;
}
