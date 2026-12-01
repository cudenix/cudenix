import { describe, expect, it } from "bun:test";

describe("ecosystem/plugins/cors/index", () => {
	it("should export exactly its runtime surface", async () => {
		const entry = await import("@/ecosystem/plugins/cors/index");

		expect(Object.keys(entry).toSorted()).toEqual(["cors"]);
	});
});
