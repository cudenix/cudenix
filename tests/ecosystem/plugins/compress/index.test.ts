import { describe, expect, it } from "bun:test";

describe("ecosystem/plugins/compress/index", () => {
	it("should export exactly its runtime surface", async () => {
		const entry = await import("@/ecosystem/plugins/compress/index");

		expect(Object.keys(entry).toSorted()).toEqual(["compress"]);
	});
});
