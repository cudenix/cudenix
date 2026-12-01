import { describe, expect, it } from "bun:test";

import { STALE } from "@/core/stale";

describe("core/stale", () => {
	it("should be an empty chain no one can extend", () => {
		expect(STALE).toEqual([]);
		expect(Object.isFrozen(STALE)).toBe(true);
	});
});
