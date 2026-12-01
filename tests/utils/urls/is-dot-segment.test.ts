import { describe, expect, it } from "bun:test";

import { isDotSegment } from "@/utils/urls/is-dot-segment";

describe("isDotSegment", () => {
	it.each([".", ".."])("should accept %p", (value) => {
		expect(isDotSegment(value)).toBe(true);
	});

	it.each(["", "...", ".a", "a.", "..a", "%2e", "a", "/.."])(
		"should reject %p",
		(value) => {
			expect(isDotSegment(value)).toBe(false);
		},
	);
});
