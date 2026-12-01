import { describe, expect, it } from "bun:test";

describe("index", () => {
	it("should export exactly its runtime surface", async () => {
		const entry = await import("@/index");

		expect(Object.keys(entry).toSorted()).toEqual([
			"Cudenix",
			"Module",
			"Reply",
			"fail",
			"ok",
			"publish",
			"topic",
		]);
	});
});
