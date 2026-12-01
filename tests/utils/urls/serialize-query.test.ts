import { describe, expect, it } from "bun:test";

import { parseQuery } from "@/utils/urls/parse-query";
import { serializeQuery } from "@/utils/urls/serialize-query";

describe("serializeQuery", () => {
	describe("output", () => {
		it.each<Record<string, unknown>>([
			{},
			{ a: undefined },
			{ a: null },
			{ a: undefined, b: null },
		])("should return an empty string for %p", (query) => {
			expect(serializeQuery(query)).toBe("");
		});

		it("should prefix the first pair with ? and join the rest with &", () => {
			expect(serializeQuery({ a: "v1", b: "v2", c: "v3" })).toBe(
				"?a=v1&b=v2&c=v3",
			);
		});

		it("should start with ? when the first keys are omitted", () => {
			expect(serializeQuery({ a: undefined, b: null, c: "v1" })).toBe(
				"?c=v1",
			);
		});

		it("should keep the insertion order of the own keys", () => {
			const query = Object.create({ inherited: "v0" }) as Record<
				string,
				unknown
			>;

			query.b = "v1";
			query.a = "v2";

			expect(serializeQuery(query)).toBe("?b=v1&a=v2");
		});

		it("should read a dictionary without a prototype", () => {
			const query = Object.create(null) as Record<string, unknown>;

			query.a = 1;

			expect(serializeQuery(query)).toBe("?a=1");
		});

		it.each<[value: unknown, encoded: string]>([
			["v1", "v1"],
			["", ""],
			[0, "0"],
			[-1.5, "-1.5"],
			[Number.NaN, "NaN"],
			[true, "true"],
			[false, "false"],
			[10n, "10"],
			[new Date(0), "1970-01-01T00%3A00%3A00.000Z"],
			[[], "[%5D"],
			[["v1"], "[%22v1%22%5D"],
			[[1, null], "[1%2Cnull%5D"],
			[{ b: 1 }, "{%22b%22%3A1%7D"],
			[{ b: "[{" }, "{%22b%22%3A%22%5B%7B%22%7D"],
			["[1]", "%5B1%5D"],
			['{"b":1}', "%7B%22b%22%3A1%7D"],
			[{ toJSON: () => "v1" }, "%22v1%22"],
			[{ toJSON: () => [1] }, "[1%5D"],
			[{ toJSON: () => undefined }, "undefined"],
		])("should serialize %p as %p", (value, encoded) => {
			expect(serializeQuery({ a: value })).toBe(`?a=${encoded}`);
		});

		it("should percent-encode keys and values", () => {
			expect(serializeQuery({ "a b&=?#+%/é": "c d&=?#+%/𝄞" })).toBe(
				"?a%20b%26%3D%3F%23%2B%25%2F%C3%A9=c%20d%26%3D%3F%23%2B%25%2F%F0%9D%84%9E",
			);
		});
	});

	describe("errors", () => {
		it("should throw a URIError on a lone surrogate", () => {
			expect(() =>
				serializeQuery({ a: String.fromCharCode(0xd8_00) }),
			).toThrow(URIError);
		});

		it("should throw a RangeError on an invalid Date", () => {
			expect(() => serializeQuery({ a: new Date(Number.NaN) })).toThrow(
				RangeError,
			);
		});
	});

	describe("round trip through parseQuery", () => {
		it.each<
			[query: Record<string, unknown>, parsed: Record<string, unknown>]
		>([
			[{ a: "v1" }, { a: "v1" }],
			[{ a: "" }, { a: "" }],
			[{ a: "& = ? # + % /" }, { a: "& = ? # + % /" }],
			[{ a: "%41%zz%" }, { a: "%41%zz%" }],
			[{ a: "é ñ 中" }, { a: "é ñ 中" }],
			[{ a: "𝄞😀" }, { a: "𝄞😀" }],
			[{ "k &=?#+%/é𝄞": "v1" }, { "k &=?#+%/é𝄞": "v1" }],
			[
				{ a: 1, b: -1.5, c: true, d: false },
				{ a: "1", b: "-1.5", c: "true", d: "false" },
			],
			[{ a: [] }, { a: [] }],
			[{ a: ["v1"] }, { a: ["v1"] }],
			[{ a: [1, "v1", true, null] }, { a: [1, "v1", true, null] }],
			[
				{ a: { b: { c: [1, { d: "&?#" }] } } },
				{ a: { b: { c: [1, { d: "&?#" }] } } },
			],
			[{ a: new Date(0) }, { a: "1970-01-01T00:00:00.000Z" }],
			[{ a: undefined, b: null, c: "v1" }, { c: "v1" }],
			[{ a: "[1]" }, { a: "[1]" }],
			[{ a: "{}" }, { a: "{}" }],
			[{ a: "[]" }, { a: "[]" }],
			[{ a: '{"b":1}' }, { a: '{"b":1}' }],
			[{ a: ["[1]", "{}", "[]"] }, { a: ["[1]", "{}", "[]"] }],
			[{ a: { b: "[1]" } }, { a: { b: "[1]" } }],
			[{ a: "[x" }, { a: "[x" }],
			[{ a: "{x}" }, { a: "{x}" }],
			[{ a: '"v1"' }, { a: '"v1"' }],
		])("should round-trip %p", (query, parsed) => {
			expect(parseQuery(`http://x/p${serializeQuery(query)}`)).toEqual(
				parsed,
			);
		});
	});
});
