/**
 * Binary property list (`bplist00`) reader and writer.
 *
 * Written by hand because the two zero-dependency alternatives both destroy data:
 * `plutil -convert xml1/json` refuses iTerm2's preferences outright (a profile
 * stores `HotKey Characters` as a NUL byte, which XML cannot represent), and
 * `defaults read` prints `<data>` blobs truncated and drops control characters.
 *
 * Only `defaults import`/`export` are lossless, and they speak binary plists
 * natively. So this file sits between them: read bytes, mutate plain JS, write
 * bytes. Types covered are exactly the ones iTerm2 uses (dict, array, string,
 * int, real, bool, data, date) plus CF$UID for safety.
 *
 * Plain JS mapping: object, Array, string, number, bigint, boolean, null,
 * Uint8Array (data), Date, `{ "$uid": n }` (CF$UID).
 */

const HEADER = "bplist00";
const EPOCH_MS = Date.UTC(2001, 0, 1);

/** @param {unknown} buf */
function toBytes(buf) {
	if (buf instanceof Uint8Array) return buf;
	if (typeof buf === "string") return new TextEncoder().encode(buf);
	throw new TypeError("bplist: expected Uint8Array or string");
}

function readUInt(bytes, offset, size) {
	let value = 0;
	for (let i = 0; i < size; i += 1) value = value * 256 + bytes[offset + i];
	return value;
}

function readUIntBig(bytes, offset, size) {
	let value = 0n;
	for (let i = 0; i < size; i += 1) value = value * 256n + BigInt(bytes[offset + i]);
	return value;
}

/** 64-bit (and wider) integers are signed two's complement in CFPropertyList. */
function readIntBig(bytes, offset, size) {
	const unsigned = readUIntBig(bytes, offset, size);
	const limit = 1n << BigInt(size * 8);
	return unsigned >= limit / 2n ? unsigned - limit : unsigned;
}

function byteSize(n) {
	if (n < 0x100) return 1;
	if (n < 0x10000) return 2;
	if (n < 0x100000000) return 4;
	return 8;
}

/** Parse a binary plist into plain JS values. */
export function parseBplist(buf) {
	const bytes = toBytes(buf);
	if (bytes.length < 40) throw new Error("bplist: file too short");
	for (let i = 0; i < 8; i += 1) {
		if (bytes[i] !== HEADER.charCodeAt(i)) throw new Error("bplist: bad header");
	}

	const trailer = bytes.length - 32;
	const offsetIntSize = bytes[trailer + 6];
	const refSize = bytes[trailer + 7];
	const numObjects = readUInt(bytes, trailer + 8, 8);
	const topObject = readUInt(bytes, trailer + 16, 8);
	const tableOffset = readUInt(bytes, trailer + 24, 8);

	if (topObject >= numObjects) throw new Error("bplist: top object out of range");

	/** @type {any[]} */
	const cache = new Array(numObjects);
	const offsetOf = (index) => readUInt(bytes, tableOffset + index * offsetIntSize, offsetIntSize);

	/** Lengths are an inline nibble or a following int object. */
	function readLength(off, low) {
		if (low !== 0xf) return { length: low, start: off + 1 };
		const marker = bytes[off + 1];
		if (marker >> 4 !== 1) throw new Error("bplist: bad length marker");
		const size = 1 << (marker & 0xf);
		return { length: readUInt(bytes, off + 2, size), start: off + 2 + size };
	}

	/** @param {number} index */
	function object(index) {
		const cached = cache[index];
		if (cached !== undefined) return cached;

		const off = offsetOf(index);
		const marker = bytes[off];
		const high = marker >> 4;
		const low = marker & 0xf;
		/** @type {any} */
		let value;

		switch (high) {
			case 0x0:
				value = marker === 0x09 ? true : marker === 0x08 ? false : null;
				break;

			case 0x1: {
				const size = 1 << low;
				const big = size >= 8 ? readIntBig(bytes, off + 1, size) : readUIntBig(bytes, off + 1, size);
				// Keep ordinary numbers as Number; oversized values stay BigInt.
				value =
					big >= -BigInt(Number.MAX_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)
						? Number(big)
						: big;
				break;
			}

			case 0x2: {
				const width = low === 2 ? 4 : 8;
				const view = new DataView(bytes.buffer, bytes.byteOffset + off + 1, width);
				value = width === 4 ? view.getFloat32(0, false) : view.getFloat64(0, false);
				break;
			}

			case 0x3:
				// Keep the raw double: a JS Date only holds milliseconds, and iTerm2's
				// timestamps carry microseconds. Round-tripping through Date would
				// silently rewrite values this tool does not own.
				value = {
					$date: new DataView(bytes.buffer, bytes.byteOffset + off + 1, 8).getFloat64(0, false),
				};
				break;

			case 0x4: {
				const { length, start } = readLength(off, low);
				value = bytes.slice(start, start + length);
				break;
			}

			case 0x5: {
				const { length, start } = readLength(off, low);
				value = new TextDecoder("utf-8").decode(bytes.subarray(start, start + length));
				break;
			}

			case 0x6: {
				const { length, start } = readLength(off, low);
				const units = new Uint8Array(length * 2);
				for (let i = 0; i < length; i += 1) {
					units[i * 2] = bytes[start + i * 2 + 1];
					units[i * 2 + 1] = bytes[start + i * 2];
				}
				value = new TextDecoder("utf-16le").decode(units);
				break;
			}

			case 0x8:
				value = { $uid: Number(readUIntBig(bytes, off + 1, low + 1)) };
				break;

			case 0xa:
			case 0xb:
			case 0xc: {
				const { length, start } = readLength(off, low);
				value = [];
				cache[index] = value; // cycle guard
				for (let i = 0; i < length; i += 1) {
					value.push(object(readUInt(bytes, start + i * refSize, refSize)));
				}
				return value;
			}

			case 0xd: {
				const { length, start } = readLength(off, low);
				/** @type {Record<string, any>} */
				const dict = {};
				cache[index] = dict;
				const valueStart = start + length * refSize;
				for (let i = 0; i < length; i += 1) {
					const key = object(readUInt(bytes, start + i * refSize, refSize));
					dict[String(key)] = object(readUInt(bytes, valueStart + i * refSize, refSize));
				}
				return dict;
			}

			default:
				throw new Error(`bplist: unsupported marker 0x${marker.toString(16)}`);
		}

		cache[index] = value;
		return value;
	}

	return object(topObject);
}

function encodeUtf16be(text) {
	const units = [];
	for (let i = 0; i < text.length; i += 1) units.push(text.charCodeAt(i));
	const out = new Uint8Array(units.length * 2);
	for (let i = 0; i < units.length; i += 1) {
		out[i * 2] = units[i] >> 8;
		out[i * 2 + 1] = units[i] & 0xff;
	}
	return out;
}

/** Marker + payload for an integer, smallest legal width; negatives as int64. */
function encodeInt(value) {
	const big = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
	if (big < 0n) {
		const out = new Uint8Array(9);
		out[0] = 0x13;
		new DataView(out.buffer).setBigInt64(1, big, false);
		return out;
	}
	for (const size of [1, 2, 4, 8]) {
		if (big < 1n << BigInt(size * 8)) {
			const out = new Uint8Array(1 + size);
			out[0] = 0x10 | Math.log2(size);
			let rest = big;
			for (let i = size; i >= 1; i -= 1) {
				out[i] = Number(rest & 0xffn);
				rest >>= 8n;
			}
			return out;
		}
	}
	throw new RangeError("bplist: integer out of range");
}

function encodeRef(index, refSize) {
	const out = new Uint8Array(refSize);
	let rest = index;
	for (let i = refSize - 1; i >= 0; i -= 1) {
		out[i] = rest & 0xff;
		rest = Math.floor(rest / 256);
	}
	return out;
}

/** Length prefix: inline nibble when < 15, otherwise an int object follows. */
function encodeLength(base, length) {
	if (length < 15) return concat([new Uint8Array([base | length])]);
	return concat([new Uint8Array([base | 0xf]), encodeInt(length)]);
}

function concat(parts) {
	let total = 0;
	for (const p of parts) total += p.length;
	const out = new Uint8Array(total);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/**
 * Serialize plain JS values to a binary plist.
 *
 * Two passes: the object table is built first so references know their width,
 * then every object is encoded with a uniform `refSize`.
 */
export function buildBplist(root) {
	/** @type {any[]} */
	const nodes = [];
	const scalars = new Map();

	function push(node) {
		nodes.push(node);
		return nodes.length - 1;
	}

	/** @param {any} value */
	function ref(value) {
		if (value === null || value === undefined) return push({ kind: "null" });
		if (typeof value === "boolean") return push({ kind: "bool", value });
		if (typeof value === "number" || typeof value === "bigint") {
			const isInt = typeof value === "bigint" || Number.isInteger(value);
			const key = `${isInt ? "i" : "r"}:${String(value)}`;
			const hit = scalars.get(key);
			if (hit !== undefined) return hit;
			const index = push({ kind: isInt ? "int" : "real", value });
			scalars.set(key, index);
			return index;
		}
		if (typeof value === "string") {
			const hit = scalars.get(`s:${value}`);
			if (hit !== undefined) return hit;
			const index = push({ kind: "string", value });
			scalars.set(`s:${value}`, index);
			return index;
		}
		if (value instanceof Date) {
			const key = `t:${value.getTime()}`;
			const hit = scalars.get(key);
			if (hit !== undefined) return hit;
			const index = push({ kind: "date", value });
			scalars.set(key, index);
			return index;
		}
		if (typeof value === "object" && "$date" in value) {
			const key = `t:${value.$date}`;
			const hit = scalars.get(key);
			if (hit !== undefined) return hit;
			const index = push({ kind: "date", value: { $date: Number(value.$date) } });
			scalars.set(key, index);
			return index;
		}
		if (value instanceof Uint8Array) {
			const key = `b:${Buffer.from(value).toString("base64")}`;
			const hit = scalars.get(key);
			if (hit !== undefined) return hit;
			const index = push({ kind: "data", value });
			scalars.set(key, index);
			return index;
		}
		if (Array.isArray(value)) {
			const index = push({ kind: "array", refs: [] });
			nodes[index].refs = value.map(ref);
			return index;
		}
		if (typeof value === "object") {
			if ("$uid" in value) return push({ kind: "uid", value: Number(value.$uid) });
			const index = push({ kind: "dict", entries: [] });
			nodes[index].entries = Object.entries(value).map(([k, v]) => [ref(k), ref(v)]);
			return index;
		}
		throw new TypeError(`bplist: unsupported value ${String(value)}`);
	}

	const top = ref(root);
	const refSize = Math.max(1, byteSize(nodes.length - 1));

	const encoded = nodes.map((node) => {
		switch (node.kind) {
			case "null":
				return new Uint8Array([0x00]);
			case "bool":
				return new Uint8Array([node.value ? 0x09 : 0x08]);
			case "int":
				return encodeInt(node.value);
			case "real": {
				const out = new Uint8Array(9);
				out[0] = 0x23;
				new DataView(out.buffer).setFloat64(1, Number(node.value), false);
				return out;
			}
			case "date": {
				const out = new Uint8Array(9);
				out[0] = 0x33;
				const seconds = node.value instanceof Date ? (node.value.getTime() - EPOCH_MS) / 1000 : node.value.$date;
				new DataView(out.buffer).setFloat64(1, seconds, false);
				return out;
			}
			case "data":
				return concat([encodeLength(0x40, node.value.length), node.value]);
			case "string": {
				// eslint-disable-next-line no-control-regex
				const ascii = /^[\x00-\x7f]*$/.test(node.value);
				if (ascii) {
					const payload = new TextEncoder().encode(node.value);
					return concat([encodeLength(0x50, payload.length), payload]);
				}
				const payload = encodeUtf16be(node.value);
				return concat([encodeLength(0x60, payload.length / 2), payload]);
			}
			case "uid": {
				const size = byteSize(node.value);
				const out = new Uint8Array(1 + size);
				out[0] = 0x80 | (size - 1);
				let rest = node.value;
				for (let i = size; i >= 1; i -= 1) {
					out[i] = rest & 0xff;
					rest = Math.floor(rest / 256);
				}
				return out;
			}
			case "array": {
				const refs = node.refs.map((r) => encodeRef(r, refSize));
				return concat([encodeLength(0xa0, refs.length), ...refs]);
			}
			case "dict": {
				const keys = node.entries.map(([k]) => encodeRef(k, refSize));
				const values = node.entries.map(([, v]) => encodeRef(v, refSize));
				return concat([encodeLength(0xd0, node.entries.length), ...keys, ...values]);
			}
			default:
				throw new TypeError(`bplist: cannot encode ${String(node.kind)}`);
		}
	});

	const offsets = [];
	let cursor = 8;
	for (const buf of encoded) {
		offsets.push(cursor);
		cursor += buf.length;
	}
	const tableOffset = cursor;
	const offsetIntSize = byteSize(tableOffset);

	const table = new Uint8Array(offsets.length * offsetIntSize);
	for (let i = 0; i < offsets.length; i += 1) {
		table.set(encodeRef(offsets[i], offsetIntSize), i * offsetIntSize);
	}

	const trailer = new Uint8Array(32);
	trailer[6] = offsetIntSize;
	trailer[7] = refSize;
	const dv = new DataView(trailer.buffer);
	dv.setBigUint64(8, BigInt(nodes.length), false);
	dv.setBigUint64(16, BigInt(top), false);
	dv.setBigUint64(24, BigInt(tableOffset), false);

	return concat([
		new TextEncoder().encode(HEADER),
		...encoded,
		table,
		trailer,
	]);
}
