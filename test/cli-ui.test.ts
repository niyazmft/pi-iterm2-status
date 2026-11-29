import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { KEY, confirmKey, confirmSuffix, createPicker, pickerKey, pickerLines, pickerValue } from "../cli/ui.mjs";

/**
 * The interactive layer used to be reachable only by driving a real pseudo-terminal.
 * Its decisions are now pure, so the keys are tested here and the I/O that remains is
 * a thin shell around them.
 */

const labels = ["Default", "Hotkey Window", "Work"];

describe("yes/no prompt", () => {
	test("names the default in the prompt", () => {
		assert.equal(confirmSuffix(true), "[Y/n]");
		assert.equal(confirmSuffix(false), "[y/N]");
	});

	test("accepts y and n in either case", () => {
		assert.equal(confirmKey("y"), true);
		assert.equal(confirmKey("Y"), true);
		assert.equal(confirmKey("n"), false);
		assert.equal(confirmKey("N"), false);
	});

	test("enter takes the default", () => {
		assert.equal(confirmKey(KEY.enter, true), true);
		assert.equal(confirmKey(KEY.enter, false), false);
		assert.equal(confirmKey(KEY.newline, true), true);
	});

	test("ignores anything else so the prompt can ask again", () => {
		assert.equal(confirmKey("x"), null);
		assert.equal(confirmKey(KEY.up), null);
	});

	test("ctrl-c is a no", () => {
		assert.equal(confirmKey(KEY.interrupt), false);
	});
});

describe("profile picker", () => {
	const picker = () => createPicker({ labels });

	test("starts with everything ticked, or nothing", () => {
		assert.deepEqual(pickerValue(picker()), [0, 1, 2]);
		assert.deepEqual(pickerValue(createPicker({ labels, allChecked: false })), []);
	});

	test("space toggles the row under the cursor only", () => {
		const step = pickerKey(picker(), KEY.space);
		assert.equal(step.done, false);
		assert.deepEqual(pickerValue((step as any).state), [1, 2]);
	});

	test("a ticked nothing means nothing is installed", () => {
		const step = pickerKey(picker(), KEY.space);
		const accepted = pickerKey((step as any).state, KEY.enter);
		assert.deepEqual(accepted, { done: true, value: [1, 2] });
	});

	test("arrows and j/k move the cursor and wrap", () => {
		let state = picker();
		state = (pickerKey(state, KEY.down) as any).state;
		assert.equal(state.cursor, 1);
		state = (pickerKey(state, "j") as any).state;
		assert.equal(state.cursor, 2);
		state = (pickerKey(state, KEY.down) as any).state;
		assert.equal(state.cursor, 0, "wraps to the top");
		state = (pickerKey(state, KEY.up) as any).state;
		assert.equal(state.cursor, 2, "wraps to the bottom");
	});

	test("a toggles everything, twice returns to the start", () => {
		const off = (pickerKey(picker(), "a") as any).state;
		assert.deepEqual(pickerValue(off), []);
		const on = (pickerKey(off, "a") as any).state;
		assert.deepEqual(pickerValue(on), [0, 1, 2]);
	});

	test("q, escape and ctrl-c cancel the step rather than accepting", () => {
		for (const key of ["q", KEY.escape, KEY.interrupt]) {
			assert.deepEqual(pickerKey(picker(), key), { done: true, value: null }, `key ${JSON.stringify(key)}`);
		}
	});

	test("unrecognised keys change nothing", () => {
		const state = picker();
		const step = pickerKey(state, "z");
		assert.equal(step.done, false);
		assert.equal((step as any).state, state);
	});

	test("renders a cursor, boxes and notes", () => {
		const state = createPicker({ labels, notes: ["already has pi triggers"] });
		const lines = pickerLines(state, { title: "Profiles:", hint: "space toggles" });
		assert.equal(lines[0], "Profiles:");
		assert.equal(lines[1], "> [x] Default  already has pi triggers");
		assert.equal(lines[2], "  [x] Hotkey Window");
		assert.equal(lines.at(-1), "space toggles");
	});
});
