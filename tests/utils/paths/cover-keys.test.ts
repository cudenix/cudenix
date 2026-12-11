import { describe, expect, it } from "bun:test";

import { coverKeys, isPatternSegment } from "@/utils/paths/cover-keys";

describe("utils/paths/cover-keys", () => {
	it.each([
		["/", ["/"]],
		["/a/:id", ["/a/:id"]],
		["/a/:id?", ["/a", "/a/:id"]],
		["/a/:x?/:y?", ["/a", "/a/:x", "/a/:y", "/a/:x/:y"]],
		["/files/...path", ["/files/*"]],
		["/files/...path?", ["/files", "/files/*"]],
		["/café", ["/caf%C3%A9", "/caf%c3%a9"]],
		["/*draft", ["/*"]],
	] as const)("should cover %p with the Bun route keys that reach it", (path, keys) => {
		expect(coverKeys(path)).toEqual([...keys]);
	});

	it.each([
		["/a:b", ["/a:b"]],
		["/opens/09:30", ["/opens/09:30"]],
		["/v1/:id/books:batchGet", ["/v1/:id/books:batchGet"]],
		["/:id/v:id", ["/:id/v:id"]],
	] as const)(
		"should cover %p with its literal key, since Bun reads a colon inside a segment literally",
		(path, keys) => {
			expect(coverKeys(path)).toEqual([...keys]);
		},
	);

	it.each([
		["a:b", false],
		["09:30", false],
		["*x", true],
		[":a", false],
		["a", false],
	] as const)(
		"should tell whether Bun reads the segment %p as a pattern",
		(segment, isPattern) => {
			expect(isPatternSegment(segment)).toBe(isPattern);
		},
	);
});
