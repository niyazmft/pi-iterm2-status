/**
 * The preferences fixture the installer tests share.
 *
 * Not a `*.test.ts` file on purpose: `node --test test/*.test.ts` must not try to run
 * it as a suite.
 */

import { ENTER_ACTION, encodeWorkgroups } from "../cli/plan.mjs";

/** Three profiles, one Claude trigger, and Claude's workgroup already present. */
export function fixture() {
	return {
		ToolbeltTools: ["Jobs"],
		Workgroups: encodeWorkgroups([
			{ uniqueIdentifier: "builtin.claudeCode", name: "Claude Code", sessions: [] },
		]),
		"New Bookmarks": [
			{
				Name: "Default",
				Guid: "GUID-A",
				Triggers: [{ action: ENTER_ACTION, eventParams: { jobName: "claude" } }],
			},
			{ Name: "Hotkey Window", Guid: "GUID-B", Triggers: [] },
			{ Guid: "GUID-C" },
		],
	};
}
