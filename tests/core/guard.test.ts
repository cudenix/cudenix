import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { internalServerError } from "@/core/guard";

describe("core/guard", () => {
	const errors = spyOn(console, "error").mockImplementation(() => undefined);

	afterEach(() => {
		errors.mockClear();
	});

	it("should log the error and answer an empty 500 without leaking it", async () => {
		const error = new Error("secret");
		const response = internalServerError(error);

		expect(response.status).toBe(500);
		expect(await response.text()).toBe("");
		expect(response.headers.get("content-type")).toBeNull();
		expect(errors).toHaveBeenCalledTimes(1);
		expect(errors.mock.calls[0]).toEqual([error]);
	});

	it("should answer a fresh response every time", () => {
		expect(internalServerError(1)).not.toBe(internalServerError(2));
	});
});
