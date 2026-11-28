/**
 * Structural equality for parsed plist values.
 *
 * `JSON.stringify` is not usable here: preferences contain `BigInt` sentinels
 * (`Screen`/`Space` are uint64 max), `Date`, and `Uint8Array` data blobs, and
 * key order is not meaningful.
 */

/** @param {any} a @param {any} b */
export function deepEqual(a, b) {
	if (a === b) return true;
	if (typeof a !== typeof b) return false;

	if (typeof a === "bigint" || typeof b === "bigint") return String(a) === String(b);
	if (typeof a === "number" || typeof b === "number") {
		// NaN, and bigint/number pairs already handled above
		return Number(a) === Number(b);
	}
	if (a === null || b === null) return false;

	if (a instanceof Date || b instanceof Date) {
		return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
	}

	if (a instanceof Uint8Array || b instanceof Uint8Array) {
		if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
		return true;
	}

	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i])) return false;
		return true;
	}

	if (typeof a === "object") {
		const ka = Object.keys(a);
		const kb = Object.keys(b);
		if (ka.length !== kb.length) return false;
		for (const k of ka) {
			if (!Object.hasOwn(b, k)) return false;
			if (!deepEqual(a[k], b[k])) return false;
		}
		return true;
	}

	return false;
}

/** First difference between two plist values, as a path, or null when equal. */
export function firstDifference(a, b, path = "") {
	if (deepEqual(a, b)) return null;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return path || "<root>";
	if (a instanceof Uint8Array || b instanceof Uint8Array || a instanceof Date || b instanceof Date) {
		return path || "<root>";
	}
	if (Array.isArray(a) !== Array.isArray(b)) return path || "<root>";
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const k of keys) {
		if (!Object.hasOwn(a, k)) return `${path}.${k} (missing on left)`;
		if (!Object.hasOwn(b, k)) return `${path}.${k} (missing on right)`;
		const diff = firstDifference(a[k], b[k], path ? `${path}.${k}` : k);
		if (diff !== null) return diff;
	}
	return path || "<root>";
}
