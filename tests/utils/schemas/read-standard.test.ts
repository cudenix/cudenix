import { describe, expect, it } from "bun:test";

import { readStandard } from "@/utils/schemas/read-standard";

const validate = (value: unknown): { value: unknown } => ({ value });
const props = { validate, vendor: "test", version: 1 as const };

describe("readStandard", () => {
	it("should read the props of an object schema", () => {
		expect(readStandard({ "~standard": props })).toBe(props);
	});

	it("should read the props of a callable schema", () => {
		const schema = Object.assign(() => undefined, { "~standard": props });

		expect(readStandard(schema)).toBe(props);
	});

	it.each([
		["undefined", undefined],
		["null", null],
		["a string", "~standard"],
		["a function without ~standard", () => undefined],
		["an object without ~standard", {}],
		["an empty ~standard", { "~standard": {} }],
		[
			"~standard without validate",
			{ "~standard": { vendor: "x", version: 1 } },
		],
		[
			"~standard with a non-function validate",
			{ "~standard": { validate: 1 } },
		],
		["a null ~standard", { "~standard": null }],
	])("should reject %s", (_, value) => {
		expect(readStandard(value)).toBeUndefined();
	});
});
