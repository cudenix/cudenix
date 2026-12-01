import { describe, expect, it } from "bun:test";

import { readFormData } from "@/utils/bodies/read-form-data";

const form = (
	entries: readonly (readonly [string, Blob | string])[],
): FormData => {
	const formData = new FormData();

	for (const [name, value] of entries) {
		formData.append(name, value);
	}

	return formData;
};

describe("readFormData", () => {
	it("should keep single values and collect repeated names into an array", () => {
		const file = new File(["v2"], "b.txt");
		const result = readFormData(
			form([
				["a", "v1"],
				["b", file],
				["c", "v3"],
				["c", "v4"],
				["c", "v5"],
			]),
		);

		expect(Object.getPrototypeOf(result)).toBeNull();
		expect(Object.keys(result)).toEqual(["a", "b", "c"]);
		expect(result.a).toBe("v1");
		expect(result.b).toBe(file);
		expect(result.c).toEqual(["v3", "v4", "v5"]);
	});

	it("should always read a name ending with [] as an array, in first-seen order", () => {
		const result = readFormData(
			form([
				["a", "v0"],
				["b[]", "v1"],
				["c[]", "v2"],
				["c[]", "v3"],
				["d", "v4"],
				["d[]", "v5"],
				["e[]", "v6"],
				["e", "v7"],
				["e", "v8"],
			]),
		);

		expect(Object.getPrototypeOf(result)).toBeNull();
		expect(Object.keys(result)).toEqual(["a", "b", "c", "d", "e"]);
		expect({ ...result }).toEqual({
			a: "v0",
			b: ["v1"],
			c: ["v2", "v3"],
			d: ["v4", "v5"],
			e: ["v6", "v7", "v8"],
		});
	});

	it("should read a name ending with [] as an array when it is the first of the form", () => {
		expect({
			...readFormData(
				form([
					["tags[]", "a"],
					["name", "n"],
				]),
			),
		}).toEqual({ name: "n", tags: ["a"] });
	});

	it("should put the values of a name before those of its [] twin when both repeat interleaved", () => {
		const result = readFormData(
			form([
				["a", "v1"],
				["a[]", "v2"],
				["a", "v3"],
			]),
		);

		expect(result.a).toEqual(["v1", "v3", "v2"]);
	});

	it.each(["[]", "a[", "a]", "a[0]", "a[ ]"])(
		"should keep the name %p as it is",
		(name) => {
			expect(Object.keys(readFormData(form([[name, "v1"]])))).toEqual([
				name,
			]);
		},
	);

	it.each<[string, string, unknown]>([
		["without a [] name", "constructor", "v2"],
		["with a [] name", "constructor[]", ["v2"]],
	])(
		"should keep names inherited from Object.prototype as own fields %s",
		(_, name, constructor) => {
			const result = readFormData(
				form([
					["__proto__", "v1"],
					[name, "v2"],
					["toString", "v3"],
				]),
			);

			expect(Object.getPrototypeOf(result)).toBeNull();
			expect(Object.getOwnPropertyNames(result)).toEqual([
				"__proto__",
				"constructor",
				"toString",
			]);
			expect(
				Object.getOwnPropertyDescriptor(result, "__proto__")?.value,
			).toBe("v1");
			expect(
				Object.getOwnPropertyDescriptor(result, "constructor")?.value,
			).toEqual(constructor);
			expect(
				Object.getOwnPropertyDescriptor(result, "toString")?.value,
			).toBe("v3");
			expect(({} as Record<string, unknown>).v1).toBeUndefined();
		},
	);

	it("should read an empty form as an object without a prototype", () => {
		const result = readFormData(new FormData());

		expect(Object.getPrototypeOf(result)).toBeNull();
		expect(Object.keys(result)).toEqual([]);
	});
});
