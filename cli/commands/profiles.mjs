/**
 * `profiles` — the profiles iTerm2 knows, and which of them carry our triggers.
 */

import { profiles } from "../plan.mjs";
import { readPrefs } from "../prefs.mjs";
import { printProfiles } from "../console.mjs";
import { bold } from "../ui.mjs";

export async function run() {
	const prefs = await readPrefs();
	console.log(bold("Profiles"));
	printProfiles(profiles(prefs));
	return 0;
}
