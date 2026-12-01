import { describe, expect, it } from "bun:test";

import {
	isKeyableSegment,
	isStaticSegment,
	PLAIN_SEGMENT,
} from "@/utils/paths/segment-kind";

describe("utils/paths/segment-kind", () => {
	it("should tell a static segment from a param or a rest", () => {
		expect(isStaticSegment("a")).toBe(true);
		expect(isStaticSegment("..x")).toBe(true);
		expect(isStaticSegment(":id")).toBe(false);
		expect(isStaticSegment(":id?")).toBe(false);
		expect(isStaticSegment("...rest")).toBe(false);
	});

	it("should key only a plain static segment or the end of the path", () => {
		expect(isKeyableSegment(undefined)).toBe(true);
		expect(isKeyableSegment("api")).toBe(true);
		expect(isKeyableSegment("café")).toBe(false);
		expect(isKeyableSegment(":id")).toBe(false);
		expect(PLAIN_SEGMENT.test("a.b~c-d_e")).toBe(true);
	});
});
