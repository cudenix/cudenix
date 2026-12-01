import { describe, expect, it } from "bun:test";

import { parseUrlencoded } from "@/utils/urls/parse-urlencoded";

import { random } from "../../helpers/random";

const parseForm = (text: string): Record<string, unknown> =>
	parseUrlencoded(text, 0, text.length, false);

const parseSearch = (text: string): Record<string, unknown> =>
	parseUrlencoded(text, 0, text.length, true);

const inheritedKeys = [
	"__proto__",
	"constructor",
	"toString",
	"hasOwnProperty",
	"valueOf",
];

const searchParams = (text: string): Record<string, unknown> => {
	const params: Record<string, unknown> = {};

	for (const [key, value] of new URLSearchParams(text)) {
		const current = params[key];

		if (current === undefined) {
			params[key] = value;
		} else if (Array.isArray(current)) {
			current.push(value);
		} else {
			params[key] = [current, value];
		}
	}

	return params;
};

describe("parseUrlencoded", () => {
	describe("range", () => {
		it("should parse only the pairs between start and end", () => {
			expect(parseUrlencoded("/a?b=v1&c=v2#d=v3", 3, 12, true)).toEqual({
				b: "v1",
				c: "v2",
			});
		});

		it("should cut a value at end even without a separator", () => {
			expect(parseUrlencoded("a=v1v2", 0, 4, false)).toEqual({ a: "v1" });
		});

		it.each([
			["start equals end", 2, 2],
			["start is past end", 4, 2],
		])("should return an empty dictionary when %s", (_, start, end) => {
			const result = parseUrlencoded("a=v1&b=v2", start, end, true);

			expect(Object.keys(result)).toHaveLength(0);
			expect(Object.getPrototypeOf(result)).toBeNull();
		});
	});

	describe("shared behavior", () => {
		it.each([
			["a=v1&b=v2", { a: "v1", b: "v2" }],
			["a", { a: "" }],
			["a=", { a: "" }],
			["a=v1=v2", { a: "v1=v2" }],
			["&&a=v1&&", { a: "v1" }],
			["a+b=v1+v2", { "a b": "v1 v2" }],
			["a%20b=%C3%A9", { "a b": "é" }],
			["a=%2B+%26", { a: "+ &" }],
			["a=1&b=true&c=null", { a: "1", b: "true", c: "null" }],
			["a=1&b=2&a=3&b=4&a=5", { a: ["1", "3", "5"], b: ["2", "4"] }],
		])("should parse %p the same way in both modes", (text, expected) => {
			expect(parseForm(text)).toEqual(expected);
			expect(parseSearch(text)).toEqual(expected);
		});

		it.each([
			["a=%2&b=%", { a: "%2", b: "%" }],
			["a=%ZZ%20", { a: "%ZZ " }],
			["a=%E9", { a: "�" }],
			["%E0%A4=v1", { "�": "v1" }],
			["a=é%FF", { a: "é�" }],
			["a=%EF%BB%BFv1%FF", { a: "﻿v1�" }],
		])("should decode malformed %p without throwing", (text, expected) => {
			expect(parseForm(text)).toEqual(expected);
			expect(parseSearch(text)).toEqual(expected);
		});

		it.each([
			["form", parseForm],
			["query", parseSearch],
		])(
			"should return a dictionary without a prototype in %s mode",
			(_, parse) => {
				expect(Object.getPrototypeOf(parse("a=v1"))).toBeNull();
				expect(Object.getPrototypeOf(parse(""))).toBeNull();
			},
		);

		it.each(inheritedKeys)(
			"should keep `%s` as an own key in both modes",
			(key) => {
				for (const parse of [parseForm, parseSearch]) {
					const result = parse(`${key}=v1&a=v2`);

					expect(Object.keys(result)).toEqual([key, "a"]);
					expect(
						Object.getOwnPropertyDescriptor(result, key),
					).toEqual({
						configurable: true,
						enumerable: true,
						value: "v1",
						writable: true,
					});
					expect(Object.getPrototypeOf(result)).toBeNull();
				}
			},
		);

		it.each(inheritedKeys)(
			"should collect a repeated `%s` into an own array in both modes",
			(key) => {
				for (const parse of [parseForm, parseSearch]) {
					const result = parse(`${key}=v1&${key}=v2&${key}=v3`);

					expect(Object.keys(result)).toEqual([key]);
					expect(Reflect.get(result, key)).toEqual([
						"v1",
						"v2",
						"v3",
					]);
					expect(Object.getPrototypeOf(result)).toBeNull();
				}
			},
		);

		it("should leave Object.prototype untouched", () => {
			const names = Object.getOwnPropertyNames(Object.prototype);
			const descriptors = names.map((name) =>
				Object.getOwnPropertyDescriptor(Object.prototype, name),
			);

			for (const parse of [parseForm, parseSearch]) {
				parse(
					inheritedKeys
						.flatMap((key) => [`${key}=v1`, `${key}=v2`])
						.join("&"),
				);
			}

			expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(names);
			expect(
				names.map((name) =>
					Object.getOwnPropertyDescriptor(Object.prototype, name),
				),
			).toEqual(descriptors);
		});

		it.each([
			["form", parseForm],
			["query", parseSearch],
		])(
			"should parse 64 000 distinct keys repeated twice in linear time in %s mode",
			(_, parse) => {
				const pairs = Array.from(
					{ length: 64_000 },
					(_unused, i) => `k${i}=v`,
				).join("&");
				const text = `${pairs}&${pairs}`;
				const started = performance.now();
				const result = parse(text);
				const elapsed = performance.now() - started;

				expect(Object.keys(result)).toHaveLength(64_000);
				expect(result.k63999).toEqual(["v", "v"]);
				// the quadratic registry takes 3.9–7.2 s; 1 s leaves room on a shared machine
				expect(elapsed).toBeLessThan(1000);
			},
		);
	});

	describe("query mode", () => {
		it("should drop pairs with an empty key", () => {
			expect(parseSearch("=v1&a=v2")).toEqual({ a: "v2" });
		});

		it.each([
			['a={"b":1}', { a: { b: 1 } }],
			["a=[1,2]", { a: [1, 2] }],
			["a={%22b%22%3A1}", { a: { b: 1 } }],
			["a=[1%2C2%5D", { a: [1, 2] }],
			["a=%7B%22b%22%3A1%7D", { a: '{"b":1}' }],
			["a=%5B1%5D", { a: "[1]" }],
			["a=%5B%5D", { a: "[]" }],
			["a=%7B%7D", { a: "{}" }],
			["a=+[1]", { a: " [1]" }],
			["a={b}", { a: "{b}" }],
			["a={", { a: "{" }],
			["a=[1,2}", { a: "[1,2}" }],
			["a=[1]+", { a: "[1] " }],
			['a={"b":1}+', { a: '{"b":1} ' }],
		])("should parse %p with JSON detection", (text, expected) => {
			expect(parseSearch(text)).toEqual(expected);
		});

		it.each([
			["a=[1,2]&a=v1", { a: [[1, 2], "v1"] }],
			["a=v1&a=[1,2]", { a: ["v1", [1, 2]] }],
			["a=[1]&a=[2]", { a: [[1], [2]] }],
			["a=v1&a=v2", { a: ["v1", "v2"] }],
			["a=[1]&a=v1&a=[2]", { a: [[1], "v1", [2]] }],
			["a=v1&a=[1]&a=[2]", { a: ["v1", [1], [2]] }],
			['a={"b":1}&a={"b":2}', { a: [{ b: 1 }, { b: 2 }] }],
			["a=[1]&b=[2]&b=v1&a=v2", { a: [[1], "v2"], b: [[2], "v1"] }],
		])(
			"should keep JSON values apart from repetition in %p",
			(text, expected) => {
				expect(parseSearch(text)).toEqual(expected);
			},
		);
	});

	describe("form mode", () => {
		it("should keep a pair with an empty key and a value", () => {
			expect(parseForm("=v1&a=v2")).toEqual({ "": "v1", a: "v2" });
		});

		it("should keep a name ending with [] as it is", () => {
			expect(parseForm("a[]=v1&a[]=v2&b[]=v3&c%5B%5D=v4")).toEqual({
				"a[]": ["v1", "v2"],
				"b[]": "v3",
				"c[]": "v4",
			});
		});

		it("should leave JSON-shaped values as strings", () => {
			expect(parseForm('a={"b":1}&c=[1,2]')).toEqual({
				a: '{"b":1}',
				c: "[1,2]",
			});
		});

		it("should match URLSearchParams on generated bodies", () => {
			const fragments = [
				"a",
				"b",
				"v1",
				"=",
				"&",
				"+",
				"%20",
				"%",
				"%zz",
				"%C3",
				"%C3%A9",
				"%ED%A0%80",
				"%3D",
				"%26",
			];
			const differences: string[] = [];

			const next = random(1_234_567);

			for (let i = 0; i < 3000; i++) {
				const parts = 1 + Math.floor(next() * 8);

				let text = "";

				for (let part = 0; part < parts; part++) {
					text += fragments[Math.floor(next() * fragments.length)];
				}

				if (
					!Bun.deepEquals(parseForm(text), searchParams(text), true)
				) {
					differences.push(text);
				}
			}

			expect(differences).toEqual([]);
		});
	});
});
