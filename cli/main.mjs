#!/usr/bin/env node
/**
 * `pi-iterm2-status` — installer CLI for the Pi iTerm2 integration.
 *
 * Reads iTerm2's preferences, computes what would change, and only writes when
 * told to. Default is a dry run: printing the diff is the safe way to discover
 * that our assumptions about a user's iTerm2 are wrong.
 */

import { prefsDomain, readPrefs, writePrefs, supportDir, readRecord, writeRecord, deleteRecord, recordPath } from "./prefs.mjs";
import { isInstalled, planInstall, planUninstall, profiles, WORKGROUP_ID, WORKGROUP_NAME } from "./plan.mjs";

const tty = process.stdout.isTTY === true;
const paint = (code) => (/** @type {string} */ text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = paint("1");
const dim = paint("2");
const red = paint("31");
const green = paint("32");
const yellow = paint("33");
const cyan = paint("36");

const USAGE = `${bold("pi-iterm2-status")} — iTerm2 integration for the Pi coding agent

${bold("Usage")}
  npx pi-iterm2-status setup [options]      plan the install (writes only with --apply)
  npx pi-iterm2-status uninstall [options]  reverse it (writes only with --apply)
  npx pi-iterm2-status status               what is currently installed
  npx pi-iterm2-status profiles             list profiles and their trigger state

${bold("Options")}
  --apply                  actually write preferences (default: dry run)
  --profiles all|none|1,2  profiles for the auto-enter triggers (default: all)
  --review-command CMD     command the Review pane runs
  --json                   machine-readable output
  --advanced               also enable the Python API and the hook transport (not yet implemented)
  -h, --help               this text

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
		const marks = [pi ? green("pi") : dim("pi"), claude ? cyan("claude") : dim("claude")];
		console.log(`  ${String(profile.index + 1).padStart(2)}. ${profile.name.padEnd(24)} ${marks.join(" ")}`);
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

async function commandSetup(flags) {
	if (flags.advanced) {
		console.log(yellow("--advanced (Python API + hook transport) is not implemented in this build."));
		console.log(dim("The default path needs no Python API and no iTerm2 restart."));
		console.log();
	}

	const prefs = await readPrefs();
	const list = profiles(prefs);
	const profileGuids = selectProfiles(list, flags.profiles);
	const reviewCommand = typeof flags.reviewCommand === "string" ? flags.reviewCommand : undefined;

	console.log(`${bold("iTerm2 integration for Pi")}   ${dim(`domain ${prefsDomain()}`)}`);
	console.log();
	console.log(bold("Profiles"));
	printProfiles(list);
	console.log();

	const plan = planInstall(prefs, { profileGuids, reviewCommand });
	const blocked = plan.steps.find((step) => step.blocked);

	console.log(bold("Plan"));
	printPlan(plan);
	console.log();

	if (flags.json) {
		console.log(JSON.stringify({ domain: prefsDomain(), steps: plan.steps }, null, 2));
		return 0;
	}

	if (blocked) {
		console.log(red(`Refusing to write: ${blocked.blocked}`));
		console.log(dim("Nothing was changed."));
		return 1;
	}

	if (plan.steps.every((step) => !step.changed)) {
		console.log(green("Already installed — nothing to change."));
		return 0;
	}

	if (!flags.apply) {
		console.log(dim("Dry run: nothing was written."));
		console.log(`Apply with:  ${bold("npx pi-iterm2-status setup --apply")}`);
		return 0;
	}

	const result = await writePrefs(plan.next);
	console.log(green("Preferences written and verified."));
	if (result.backup) console.log(dim(`Backup: ${result.backup}`));
	const previous = (await readRecord()) ?? {};
	await writeRecord({
		version: 1,
		installedAt: new Date().toISOString(),
		workgroupId: WORKGROUP_ID,
		// Merge, so re-running setup never forgets an earlier addition.
		toolbeltAdded: [...new Set([...(previous.toolbeltAdded ?? []), ...plan.record.toolbeltAdded])],
		triggers: plan.record.triggers,
		backup: result.backup ?? previous.backup ?? null,
		recordPath: recordPath(),
	});

	console.log();
	console.log(bold("Next"));
	console.log("  • Press ⌘⇧B (or View > Toolbelt > Show Toolbelt) to show the toolbelt.");
	console.log(`  • Enter the workgroup with Shell > Workgroups > ${WORKGROUP_NAME}.`);
	console.log(dim("  • If a restart of iTerm2 is ever needed, the installer asks first; it never quits"));
	console.log(dim("    iTerm2 on its own, because it may be running inside it."));
	return 0;
}

async function commandUninstall(flags) {
	const prefs = await readPrefs();
	const record = await readRecord();
	const plan = planUninstall(prefs, record);
	const blocked = plan.steps.find((step) => step.blocked);

	console.log(`${bold("Uninstall the iTerm2 integration for Pi")}   ${dim(`domain ${prefsDomain()}`)}`);
	console.log();
	if (!record) {
		console.log(yellow("No record of a previous install."));
		console.log(dim("Nothing will be removed that another tool might have added (the Session Status"));
		console.log(dim("tool stays). Only the Pi workgroup and jobName=pi triggers are cleaned up."));
		console.log();
	}

	console.log(bold("Plan"));
	printPlan(plan);
	console.log();

	if (flags.json) {
		console.log(JSON.stringify({ domain: prefsDomain(), steps: plan.steps }, null, 2));
		return 0;
	}
	if (blocked) {
		console.log(red(`Refusing to write: ${blocked.blocked}`));
		console.log(dim("Nothing was changed."));
		return 1;
	}
	if (plan.steps.every((step) => !step.changed)) {
		console.log(green("Nothing to remove."));
		await deleteRecord();
		return 0;
	}
	if (!flags.apply) {
		console.log(dim("Dry run: nothing was written."));
		console.log(`Remove with:  ${bold("npx pi-iterm2-status uninstall --apply")}`);
		return 0;
	}

	const result = await writePrefs(plan.next);
	await deleteRecord();
	console.log(green("Preferences written and verified."));
	if (result.backup) console.log(dim(`Backup kept at: ${result.backup}`));
	console.log(dim(`Removed record ${recordPath()}`));
	console.log();
	console.log(dim("The extension itself is removed separately: pi uninstall pi-iterm2-status"));
	return 0;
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
	console.log();
	if (state.complete) console.log(green("Complete."));
	else console.log(yellow("Incomplete — run: npx pi-iterm2-status setup"));
	return state.complete ? 0 : 0;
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
