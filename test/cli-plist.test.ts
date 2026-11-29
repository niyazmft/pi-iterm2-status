import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildBplist, parseBplist } from "../cli/bplist.mjs";
import { deepEqual, firstDifference } from "../cli/equal.mjs";

describe("bplist", () => {
	test("round-trips every type iTerm2 stores", () => {
		const original = {
			String: "hello",
			Unicode: "héllo — 世界 🎉",
			Nul: "\x00",
			Int: 42,
			NegativeInt64: -7,
			Int64Sentinel: -1,
			Real: 0.3591529428958893,
			True: true,
			False: false,
			Data: new Uint8Array([0x5b, 0x7b, 0x22, 0x00, 0xff]),
			When: { $date: 785000000.996017 },
			List: [1, "two", [3]],
			Nested: { a: { b: [{ c: "d" }] } },
			Empty: {},
			EmptyList: [],
		};
		const bytes = buildBplist(original);
		assert.equal(deepEqual(parseBplist(bytes), original), true);
	});

	test("a NUL byte survives, which is why this is not XML", () => {
		const bytes = buildBplist({ "HotKey Characters": "\x00" });
		assert.equal((parseBplist(bytes) as any)["HotKey Characters"], "\x00");
	});

	test("long strings use the extended length form", () => {
		const long = "x".repeat(70000);
		assert.equal((parseBplist(buildBplist({ long })) as any).long, long);
	});

	test("dates keep sub-millisecond precision", () => {
		const when = { $date: 785000000.996017 };
		assert.equal((parseBplist(buildBplist({ when })) as any).when.$date, when.$date);
	});

	test("rejects a file that is not a binary plist", () => {
		assert.throws(() => parseBplist(new TextEncoder().encode("<?xml version=")), /too short|header/);
	});

	test("deduplicates repeated strings but preserves structure", () => {
		const value = { a: "same", b: "same", c: ["same", "same"] };
		assert.equal(deepEqual(parseBplist(buildBplist(value)), value), true);
		assert.ok(buildBplist(value).length < buildBplist({ a: "same", b: "other", c: ["x", "y"] }).length);
	});
});

describe("deepEqual", () => {
	test("ignores key order", () => {
		assert.equal(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
	});

	test("distinguishes values, lengths and types", () => {
		assert.equal(deepEqual([1, 2], [1, 2, 3]), false);
		assert.equal(deepEqual({ a: new Uint8Array([1]) }, { a: new Uint8Array([2]) }), false);
		assert.equal(deepEqual({ a: 1 }, { a: true }), false);
	});

	test("reports the first difference as a path", () => {
		assert.equal(firstDifference({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }) as string | null, "a.b.c");
		assert.equal(firstDifference({ a: 1 }, { a: 1 }), null);
	});
});
