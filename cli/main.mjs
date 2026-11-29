#!/usr/bin/env node
/**
 * `pi-iterm2-status` — installer CLI for the Pi iTerm2 integration.
 *
 * Three ways to run it:
 *   - plain `setup`           guided: summary, one yes/no, profile picker, then apply
 *   - `setup --relaunch`      non-interactive: apply, closing iTerm2 if needed
 *   - `setup --apply`         write now, without closing iTerm2 (may lose triggers)
 * Nothing is written without either a "yes" or an explicit flag.
 *
 * Ordering matters more than it looks: iTerm2 reads workgroups only at launch and
 * rewrites a profile's triggers from memory whenever it saves preferences, so
 * changes must be applied while it is closed. See docs/setup.md §6.
 */

import { applySetup, applyUninstall } from "./apply.mjs";
import { prefsDomain, readPrefs, readRecord, supportDir } from "./prefs.mjs";
import { isInstalled, isPiTrigger, planInstall, planUninstall, profiles, WORKGROUP_NAME } from "./plan.mjs";
import { packageInfo, readPackages, isInstalled as isExtensionInstalled } from "./pi.mjs";
import { probeLive, resolveIt2, staticChecks, targetArgs } from "./verify.mjs";
import { profileChoices, summarize, WILL_NOT_TOUCH } from "./summary.mjs";
import { bold, confirm, dim, green, interactive, multiSelect, note, red, yellow } from "./ui.mjs";
import {
	clearPending,
	isItermRunning,
	quitIterm,
	readLastRun,
	readPending,
	relaunchLogPath,
	spawnWorker,
	stagePending,
} from "./relaunch.mjs";

const USAGE = `${bold("pi-iterm2-status")} — iTerm2 integration for the Pi coding agent

${bold("Usage")}
  npx pi-iterm2-status setup [options]      guided install
  npx pi-iterm2-status uninstall [options]  reverse it
  npx pi-iterm2-status status               what is currently installed
  npx pi-iterm2-status verify               check the whole chain, live where possible
  npx pi-iterm2-status profiles             list profiles and their trigger state

${bold("Options")}
  --relaunch               apply without asking, closing iTerm2 if needed (recommended)
  --apply                  write now, without closing iTerm2 (triggers may be lost)
  --yes                    accept every default, ask nothing
  --profiles all|none|1,2  profiles for the auto-enter triggers (default: all)
  --review-command CMD     command the Review pane runs
  --json                   machine-readable output
  --advanced               also enable iTerm2's Python API, so it owns the status wording
                           and palette (macOS asks you to confirm; needs a restart)
  -h, --help               this text

${bold("Why iTerm2 may need to close")}
  iTerm2 reads workgroups only when it starts, and rewrites a profile's triggers
  from memory whenever it saves preferences. Changes made while it runs are
  invisible until a restart, and profile triggers are silently undone. The
  installer therefore applies them while iTerm2 is closed.

${bold("Notes")}
  Preferences are read with \`defaults export\` and written with \`defaults import\`
  as binary plists, so no value is lost. A backup is written before every change:
  ${dim(supportDir())}/backups`;

/** @param {string[]} argv */
function parseArgs(argv) {
	/** @type {{ command: string, flags: Record<string, string | boolean> }} */
	const out = { command: "setup", flags: {} };
	const rest = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") out.flags.help = true;
		else if (arg === "--apply") out.flags.apply = true;
		else if (arg === "--relaunch") out.flags.relaunch = true;
		else if (arg === "--yes" || arg === "-y") out.flags.yes = true;
		else if (arg === "--json") out.flags.json = true;
		else if (arg === "--advanced") out.flags.advanced = true;
		else if (arg.startsWith("--profiles=")) out.flags.profiles = arg.slice("--profiles=".length);
		else if (arg === "--profiles") out.flags.profiles = argv[++i] ?? "";
		else if (arg.startsWith("--review-command=")) out.flags.reviewCommand = arg.slice("--review-command=".length);
		else if (arg === "--review-command") out.flags.reviewCommand = argv[++i] ?? "";
		else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
		else rest.push(arg);
	}
	if (rest.length > 0) out.command = rest[0];
	return out;
}

/**
 * Resolve `--profiles` into a list of GUIDs.
 * @param {any[]} list
 * @param {string | boolean | undefined} spec
 */
function selectProfiles(list, spec) {
	if (spec === undefined || spec === true || spec === "all") return null;
	if (spec === "none" || spec === "") return [];
	const wanted = String(spec)
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	/** @type {string[]} */
	const guids = [];
	for (const token of wanted) {
		const byIndex = list.find((p) => String(p.index + 1) === token);
		const byGuid = list.find((p) => p.guid === token);
		const byName = list.find((p) => p.name.toLowerCase() === token.toLowerCase());
		const hit = byIndex ?? byGuid ?? byName;
		if (!hit) throw new Error(`no profile matches "${token}" (see: pi-iterm2-status profiles)`);
		if (!guids.includes(hit.guid)) guids.push(hit.guid);
	}
	return guids;
}

function printProfiles(list) {
	for (const profile of list) {
		const ours = profile.triggers.filter(
			(t) => t?.action === "iTermEnterWorkgroupTrigger" || t?.action === "iTermExitWorkgroupTrigger",
		);
		const pi = ours.some((t) => t?.eventParams?.jobName === "pi");
		const claude = ours.some((t) => t?.eventParams?.jobName === "claude");
		console.log(`  ${String(profile.index + 1).padStart(2)}. ${profile.name.padEnd(24)} ${pi ? green("pi") : dim("pi")} ${claude ? green("claude") : dim("claude")}`);
	}
}

/** @param {ReturnType<typeof planInstall>} plan */
function printPlan(plan) {
	for (const [i, step] of plan.steps.entries()) {
		const mark = step.blocked ? red("BLOCKED") : step.changed ? yellow("change") : green("ok");
		console.log(`  ${String(i + 1).padStart(2)}. ${step.title.padEnd(22)} ${mark}`);
		for (const detail of step.details) console.log(`      ${dim(detail)}`);
	}
}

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
	else console.log(dim("The extension itself is removed separately: pi uninstall pi-iterm2-status"));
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

function nextSteps() {
	console.log();
	console.log(bold("Next"));
	console.log("  • Press ⌘⇧B (or View > Toolbelt > Show Toolbelt, then Session Status).");
	console.log(`  • Enter the workgroup with Shell > Workgroups > ${WORKGROUP_NAME}.`);
	console.log(dim("  • Run `pi` in a profile you picked: the workgroup opens and closes with it."));
}

/** The guided path: summary, one yes/no, a picker, then apply. */
async function guided(command, prefs, list, plan, options) {
	const action = command === "uninstall" ? "uninstall" : "setup";
	console.log(`${bold(action === "setup" ? "Install the iTerm2 integration for Pi" : "Remove the iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();

	const summary = summarize(plan);
	for (const line of summary.lines) console.log(line);
	console.log();
	console.log(dim(WILL_NOT_TOUCH));
	console.log(dim(`A backup of your preferences is written first, under ${supportDir()}/backups`));
	console.log();

	if (!(await confirm("Continue?"))) {
		console.log(dim("Nothing was changed."));
		return 0;
	}

	let chosen = options;
	if (action === "setup") {
		const triggersStep = plan.steps.find((step) => step.id === "triggers");
		if (triggersStep?.changed && options.profileGuids === null) {
			console.log();
			const picked = await multiSelect({
				title: "Auto-enter the Pi workgroup in these profiles:",
				items: profileChoices(list, isPiTrigger).map((choice) => ({
					label: choice.label,
					note: choice.note,
				})),
				hint: "space toggles · a all · enter accepts · q skips this step",
				allChecked: true,
			});
			// null means "skip": install no triggers at all, rather than guessing.
			const guids = picked === null ? [] : picked.map((index) => list[index].guid);
			chosen = { ...options, profileGuids: guids };
			const replanned = planInstall(prefs, chosen);
			const triggers = replanned.steps.find((step) => step.id === "triggers");
			console.log(dim(`  ${triggers ? triggers.details.join("; ") : "no triggers"}`));
			plan = replanned;
		}
	}

	if (!plan.steps.some((step) => step.changed)) {
		console.log(green("Nothing left to change."));
		return 0;
	}

	if (await isItermRunning()) {
		console.log();
		const close = await confirm(
			action === "setup"
				? "iTerm2 is running. Close it now, apply the change, and reopen it?"
				: "iTerm2 is running. Close it now, apply the change, and reopen it?",
		);
		if (close) return relaunch(action, prefsDomain(), action === "setup" ? chosen : undefined);
		console.log();
		note([
			"Applying while iTerm2 runs.",
			action === "setup"
				? "The workgroup will not appear until iTerm2 restarts, and the triggers may be lost"
				: "iTerm2 may restore what is being removed when it next saves preferences",
			"the next time iTerm2 saves preferences. Re-run with --relaunch to avoid that.",
		]);
	}

	return applyNow(action, action === "setup" ? chosen : undefined);
}

async function commandSetup(flags) {
	const prefs = await readPrefs();
	const list = profiles(prefs);
	const profileGuids = selectProfiles(list, flags.profiles);
	const reviewCommand = typeof flags.reviewCommand === "string" ? flags.reviewCommand : undefined;

	const info = packageInfo();
	const extensionInstalled = isExtensionInstalled(await readPackages(), info);
	const options = {
		profileGuids,
		reviewCommand,
		extensionInstalled,
		extensionSource: info.source,
		advanced: Boolean(flags.advanced),
	};

	const plan = planInstall(prefs, options);
	const blocked = plan.steps.find((step) => step.blocked);

	if (flags.json) {
		console.log(JSON.stringify({ domain: prefsDomain(), steps: plan.steps }, null, 2));
		return 0;
	}

	if (blocked) {
		console.error(red(`Refusing to write: ${blocked.blocked}`));
		console.error(dim("Nothing was changed."));
		return 1;
	}

	if (plan.steps.every((step) => !step.changed)) {
		console.log(green("Already installed — nothing to change."));
		return 0;
	}

	const guidedRun = interactive && !flags.apply && !flags.relaunch && !flags.yes;
	if (guidedRun) return guided("setup", prefs, list, plan, options);

	// Non-interactive: show the plan, then act only when told to.
	console.log(`${bold("iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();
	console.log(bold("Profiles"));
	printProfiles(list);
	console.log();
	console.log(bold("Plan"));
	printPlan(plan);
	console.log();

	if (flags.relaunch || flags.yes) {
		if (!(await isItermRunning())) {
			console.log(green("iTerm2 is not running, so nothing can overwrite this."));
			console.log(dim("Applying directly; iTerm2 will read it the next time it starts."));
			return applyNow("setup", options);
		}
		return relaunch("setup", prefsDomain(), options);
	}

	if (!flags.apply) {
		console.log(dim("Dry run: nothing was written."));
		console.log(`Install with: ${bold("npx pi-iterm2-status setup --relaunch")}`);
		return 0;
	}

	if (await isItermRunning()) {
		console.log(yellow("iTerm2 is running."));
		console.log("  The workgroup will not appear until it restarts, and the triggers written into");
		console.log(`  your profiles are likely to be discarded. ${bold("--relaunch")} avoids both.`);
		console.log();
	}
	return applyNow("setup", options);
}

async function commandUninstall(flags) {
	const prefs = await readPrefs();
	const record = await readRecord();
	const list = profiles(prefs);
	const plan = planUninstall(prefs, record);
	const blocked = plan.steps.find((step) => step.blocked);

	if (flags.json) {
		console.log(JSON.stringify({ domain: prefsDomain(), steps: plan.steps }, null, 2));
		return 0;
	}

	if (blocked) {
		console.error(red(`Refusing to write: ${blocked.blocked}`));
		console.error(dim("Nothing was changed."));
		return 1;
	}

	if (plan.steps.every((step) => !step.changed)) {
		console.log(green("Nothing to remove."));
		return 0;
	}

	const guidedRun = interactive && !flags.apply && !flags.relaunch && !flags.yes;
	if (guidedRun) return guided("uninstall", prefs, list, plan, { profileGuids: null });

	console.log(`${bold("Uninstall the iTerm2 integration for Pi")}   ${dim(prefsDomain())}`);
	console.log();
	console.log(bold("Plan"));
	printPlan(plan);
	console.log();

	if (flags.relaunch || flags.yes) {
		if (!(await isItermRunning())) {
			console.log(green("iTerm2 is not running, so nothing can overwrite this."));
			return applyNow("uninstall");
		}
		return relaunch("uninstall", prefsDomain(), undefined);
	}

	if (!flags.apply) {
		console.log(dim("Dry run: nothing was written."));
		console.log(`Remove with: ${bold("npx pi-iterm2-status uninstall --relaunch")}`);
		return 0;
	}
	return applyNow("uninstall");
}

async function commandStatus() {
	const prefs = await readPrefs();
	const state = isInstalled(prefs);
	const line = (label, ok, detail) =>
		console.log(`  ${label.padEnd(22)} ${ok ? green("installed") : red("missing")}  ${dim(detail)}`);

	console.log(`${bold("iTerm2 integration for Pi")}   ${dim(`domain ${prefsDomain()}`)}`);
	console.log();
	console.log(bold("State"));
	line("Session Status tool", state.toolbelt, state.toolbelt ? "" : "ToolbeltTools lacks it");
	line("Pi workgroup", state.workgroup, state.workgroupError ?? WORKGROUP_NAME);
	line(
		"Auto-enter triggers",
		state.profilesWithTriggers.length > 0,
		state.profilesWithTriggers.length > 0 ? state.profilesWithTriggers.join(", ") : "no profile reports jobName=pi",
	);

	const info = packageInfo();
	const extensionInstalled = isExtensionInstalled(await readPackages(), info);
	line("Pi extension", extensionInstalled, extensionInstalled ? info.source : `not in Pi's packages — pi install ${info.source}`);
	const apiOn = prefs.EnableAPIServer === 1 || prefs.EnableAPIServer === true;
	console.log(
		`  ${"Python API".padEnd(22)} ${apiOn ? green("enabled") : dim("not enabled")}  ${dim(apiOn ? "iTerm2 can report status itself" : "status falls back to escape sequences")}`,
	);

	const pending = await readPending();
	const lastRun = await readLastRun();
	if (pending) {
		console.log();
		console.log(yellow("A staged install has not been applied yet."));
		console.log(dim(`  ${pending.action} staged ${pending.createdAt}; waiting for iTerm2 to quit.`));
		console.log(dim(`  Log: ${relaunchLogPath()}`));
	}
	if (lastRun) {
		console.log();
		console.log(bold("Last run"));
		console.log(`  ${lastRun.ok ? green("ok") : red("failed")}  ${lastRun.action ?? "setup"}  ${dim(lastRun.at ?? "")}`);
		if (lastRun.message) console.log(`  ${dim(lastRun.message)}`);
		if (lastRun.backup) console.log(`  ${dim(`backup: ${lastRun.backup}`)}`);
	}

	console.log();
	if (state.complete) console.log(green("Complete."));
	else console.log(yellow("Incomplete — run: npx pi-iterm2-status setup"));
	return 0;
}

async function commandVerify(flags) {
	const prefs = await readPrefs();
	const info = packageInfo();
	const it2Path = resolveIt2(process.env);
	const checks = staticChecks({
		prefs,
		packages: await readPackages(),
		extension: info,
		isExtensionInstalled,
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
	}
	if (live.status === "skipped") {
		console.log(dim("For a live check: run `pi` inside iTerm2 and use /pi-iterm2-status there."));
	}
	return failed === 0 ? 0 : 1;
}

async function commandProfiles() {
	const prefs = await readPrefs();
	console.log(bold("Profiles"));
	printProfiles(profiles(prefs));
	return 0;
}

async function main() {
	let parsed;
	try {
		parsed = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(red(String(error instanceof Error ? error.message : error)));
		console.error(USAGE);
		return 2;
	}

	if (parsed.flags.help) {
		console.log(USAGE);
		return 0;
	}

	try {
		switch (parsed.command) {
			case "setup":
				return await commandSetup(parsed.flags);
			case "uninstall":
				return await commandUninstall(parsed.flags);
			case "status":
				return await commandStatus();
			case "profiles":
				return await commandProfiles();
			case "verify":
				return await commandVerify(parsed.flags);
			default:
				console.error(red(`unknown command "${parsed.command}"`));
				console.error(USAGE);
				return 2;
		}
	} catch (error) {
		console.error(red(`error: ${error instanceof Error ? error.message : String(error)}`));
		return 1;
	}
}

process.exitCode = await main();
