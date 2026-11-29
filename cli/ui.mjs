/**
 * Terminal interaction for the guided installer.
 *
 * Split in two on purpose:
 *   - the decisions (`createPicker`, `pickerKey`, `pickerLines`, `confirmKey`)
 *     are pure, so raw-mode behaviour is unit-testable without a terminal;
 *   - the I/O (`confirm`, `multiSelect`) is a thin shell around them, and degrades
 *     to the safe default when `stdin` is not a TTY — which is the normal case for
 *     scripts, CI and `pi` itself.
 *
 * Everything here that can touch the terminal must leave it usable on Ctrl-C.
 */

const out = process.stdout;

/** True only when a person can actually answer. */
export const interactive = out.isTTY === true && process.stdin.isTTY === true;

const paint = (code) => (text) => (out.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
export const bold = paint("1");
export const dim = paint("2");
export const red = paint("31");
export const green = paint("32");
export const yellow = paint("33");

export const KEY = {
	up: "\u001b[A",
	down: "\u001b[B",
	escape: "\u001b",
	enter: "\r",
	newline: "\n",
	interrupt: "\u0003",
	space: " ",
};

/* ------------------------------------------------------------------ confirm */

/** `[Y/n]` or `[y/N]`, for the question line. */
export function confirmSuffix(defaultYes = true) {
	return defaultYes ? "[Y/n]" : "[y/N]";
}

/**
 * Interpret one keystroke for a yes/no question.
 * @returns {boolean | null} the answer, or null when the key means nothing
 */
export function confirmKey(key, defaultYes = true) {
	if (key === KEY.interrupt) return false;
	if (key === KEY.enter || key === KEY.newline) return defaultYes;
	if (/^y$/i.test(key)) return true;
	if (/^n$/i.test(key)) return false;
	return null;
}

/* ------------------------------------------------------------------- picker */

/**
 * @param {{ labels: string[], notes?: string[], allChecked?: boolean }} input
 */
export function createPicker({ labels, notes = [], allChecked = true }) {
	return {
		labels,
		notes: labels.map((_, index) => notes[index] ?? ""),
		selected: labels.map(() => allChecked),
		cursor: 0,
	};
}

/** The indexes currently ticked. */
export function pickerValue(state) {
	return state.selected.flatMap((on, index) => (on ? [index] : []));
}

/**
 * Apply one keystroke.
 *
 * @returns {{ done: true, value: number[] | null } | { done: false, state: any }}
 *   `value === null` means the user cancelled the step; `[]` means "tick nothing".
 */
export function pickerKey(state, key) {
	if (key === KEY.interrupt || key === "q" || key === KEY.escape) return { done: true, value: null };
	if (key === KEY.enter || key === KEY.newline) return { done: true, value: pickerValue(state) };

	const next = { ...state, selected: [...state.selected] };
	if (key === KEY.space) next.selected[next.cursor] = !next.selected[next.cursor];
	else if (key === "a" || key === "A") {
		const turnOff = next.selected.every(Boolean);
		next.selected = next.selected.map(() => !turnOff);
	} else if (key === KEY.up || key === "k") next.cursor = (next.cursor - 1 + state.labels.length) % state.labels.length;
	else if (key === KEY.down || key === "j") next.cursor = (next.cursor + 1) % state.labels.length;
	else return { done: false, state };

	return { done: false, state: next };
}

/**
 * The lines to draw. No colour, no cursor movement: the caller owns the screen.
 *
 * @param {any} state
 * @param {{ title?: string, hint?: string }} [options]
 */
export function pickerLines(state, { title = "", hint = "" } = {}) {
	/** @type {string[]} */
	const lines = [];
	if (title) lines.push(title);
	for (const [index, label] of state.labels.entries()) {
		const pointer = index === state.cursor ? ">" : " ";
		const box = state.selected[index] ? "[x]" : "[ ]";
		const note = state.notes[index] ? `  ${state.notes[index]}` : "";
		lines.push(`${pointer} ${box} ${label}${note}`);
	}
	if (hint) lines.push(hint);
	return lines;
}

/* ------------------------------------------------------------------------ I/O */

/** Ctrl-C must leave the terminal usable. */
function installInterruptGuard(restore) {
	const handler = () => {
		restore();
		out.write("\n");
		process.exit(130);
	};
	process.once("SIGINT", handler);
	return () => process.removeListener("SIGINT", handler);
}

/** Wait for one keypress with the terminal in raw mode. */
function readKey() {
	return new Promise((resolve) => {
		const stdin = process.stdin;
		const wasRaw = stdin.isRaw === true;
		const finish = (value) => {
			stdin.removeListener("data", onData);
			if (!wasRaw) stdin.setRawMode(false);
			stdin.pause();
			resolve(value);
		};
		const onData = (chunk) => finish(chunk.toString("utf8"));
		stdin.setEncoding("utf8");
		stdin.setRawMode(true);
		stdin.resume();
		stdin.once("data", onData);
	});
}

/**
 * Yes/no with a default. Returns the default when nobody can answer.
 * @param {string} question
 * @param {{ defaultYes?: boolean }} [options]
 */
export async function confirm(question, { defaultYes = true } = {}) {
	if (!interactive) return defaultYes;
	for (;;) {
		out.write(`  ${question} ${bold(confirmSuffix(defaultYes))} `);
		const removeGuard = installInterruptGuard(() => {
			process.stdin.setRawMode(false);
			process.stdin.pause();
		});
		const key = await readKey();
		removeGuard();
		out.write("\n");
		const answer = confirmKey(key, defaultYes);
		if (answer !== null) return answer;
	}
}

/**
 * Checkbox list: space toggles, `a` toggles all, arrows or j/k move, enter accepts,
 * `q` skips the step.
 *
 * @param {{ title: string, items: Array<{ label: string, note?: string }>, hint?: string, allChecked?: boolean }} options
 * @returns {Promise<number[] | null>} selected indexes, or null when skipped
 */
export async function multiSelect({ title, items, hint, allChecked = true }) {
	if (!interactive || items.length === 0) return items.map((_, index) => index);

	const stdin = process.stdin;
	if (stdin.isTTY !== true) return items.map((_, index) => index);

	const wasRaw = stdin.isRaw === true;
	stdin.setRawMode(true);
	stdin.resume();
	stdin.setEncoding("utf8");

	let state = createPicker({
		labels: items.map((item) => item.label),
		notes: items.map((item) => item.note ?? ""),
		allChecked,
	});
	const hintText = hint ?? "space toggles · a all · enter accepts · q skips this step";
	let drawn = 0;

	const draw = () => {
		if (drawn > 0) out.write(`\x1b[${drawn}A`);
		const lines = ["", ...pickerLines(state, { title, hint: hintText })];
		out.write(`${lines.map((line) => `\x1b[2K  ${line}`).join("\n")}\n`);
		drawn = lines.length;
	};

	const restore = () => {
		if (!wasRaw) stdin.setRawMode(false);
		stdin.pause();
	};
	const removeGuard = installInterruptGuard(restore);

	try {
		draw();
		for (;;) {
			const key = await readKey();
			const step = pickerKey(state, key);
			if (step.done) return step.value;
			state = step.state;
			draw();
		}
	} finally {
		removeGuard();
		restore();
	}
}

/** Print a small block of text, indented, dimmed. */
export function note(lines) {
	for (const line of Array.isArray(lines) ? lines : [lines]) out.write(`  ${dim(line)}\n`);
}
