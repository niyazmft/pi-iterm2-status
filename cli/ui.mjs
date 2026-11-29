/**
 * Terminal interaction for the guided installer.
 *
 * Kept apart from `summary.mjs` (pure text) so the decisions can be tested
 * without a terminal; everything here needs a real TTY and degrades to the safe
 * default when there is none. That matters because the installer is also run from
 * scripts, CI and `pi` itself, where `stdin` is not a terminal.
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
	const suffix = defaultYes ? "[Y/n]" : "[y/N]";
	for (;;) {
		out.write(`  ${question} ${bold(suffix)} `);
		const removeGuard = installInterruptGuard(() => {
			process.stdin.setRawMode(false);
			process.stdin.pause();
		});
		const key = await readKey();
		removeGuard();
		out.write("\n");
		if (key === "\u0003") return false;
		if (key === "\r" || key === "\n") return defaultYes;
		if (/^y$/i.test(key)) return true;
		if (/^n$/i.test(key)) return false;
	}
}

/**
 * Checkbox list. Space toggles, a toggles all, enter accepts, q skips the step.
 *
 * @param {{ title: string, items: Array<{ label: string, note?: string }>, hint?: string, allChecked?: boolean }} options
 * @returns {Promise<number[] | null>} selected indexes, or null when skipped
 */
export async function multiSelect({ title, items, hint, allChecked = true }) {
	if (!interactive || items.length === 0) return items.map((_, index) => index);

	const selected = items.map(() => allChecked);
	let cursor = 0;
	const stdin = process.stdin;

	if (stdin.isTTY !== true) return items.map((_, index) => index);
	const wasRaw = stdin.isRaw === true;
	stdin.setRawMode(true);
	stdin.resume();
	stdin.setEncoding("utf8");

	let drawn = 0;
	const draw = () => {
		if (drawn > 0) out.write(`\x1b[${drawn}A`);
		const lines = [``, `  ${bold(title)}`];
		for (const [index, item] of items.entries()) {
			const pointer = index === cursor ? bold(">") : " ";
			const box = selected[index] ? green("[x]") : "[ ]";
			const note = item.note ? ` ${dim(item.note)}` : "";
			lines.push(`\x1b[2K  ${pointer} ${box} ${item.label}${note}`);
		}
		if (hint) lines.push(`\x1b[2K  ${dim(hint)}`);
		out.write(`${lines.join("\n")}\n`);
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
			if (key === "\u0003") return null;
			if (key === "\r" || key === "\n") return selected.flatMap((on, index) => (on ? [index] : []));
			if (key === "q" || key === "\u001b") return null;
			if (key === " ") selected[cursor] = !selected[cursor];
			else if (key === "a" || key === "A") {
				const allOn = selected.every(Boolean);
				selected.fill(!allOn);
			} else if (key === "\u001b[A" || key === "k") cursor = (cursor - 1 + items.length) % items.length;
			else if (key === "\u001b[B" || key === "j") cursor = (cursor + 1) % items.length;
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
