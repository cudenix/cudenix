import { describe, expect, it } from "bun:test";

import { parseCookies } from "@/utils/cookies/parse-cookies";

import { random } from "../../helpers/random";

const bunCookies = (header: string): Record<string, string> =>
	new Bun.CookieMap(header).toJSON();

describe("parseCookies", () => {
	describe("parity with Bun.CookieMap", () => {
		it.each([
			["return no cookies for an empty header", "", {}],
			["split pairs on '; '", "a=v1; b=v2", { a: "v1", b: "v2" }],
			[
				"split pairs on a bare ';' and ignore a trailing one",
				"ab=1;cd=2;",
				{ ab: "1", cd: "2" },
			],
			["skip an empty chunk", "a=1;; b=2", { a: "1", b: "2" }],
			["skip a chunk without '='", "a; b=1", { b: "1" }],
			["drop an empty name", "=v1; b=1", { b: "1" }],
			["drop a whitespace-only name", " \t=v1; b=1", { b: "1" }],
			["keep an empty value", "a=; b=1", { a: "", b: "1" }],
			[
				"reduce a whitespace-only value to an empty string",
				"a= ; b=\t",
				{ a: "", b: "" },
			],
			[
				"keep additional '=' characters in the value",
				"a=v1=v2",
				{ a: "v1=v2" },
			],
			[
				"keep quotes and inner whitespace in the value",
				'a="v1 v2"',
				{ a: '"v1 v2"' },
			],
			[
				"trim spaces and tabs around names and values",
				" \tab \t= \tv1 \t; b=v2",
				{ ab: "v1", b: "v2" },
			],
			["keep the first value of a repeated name", "a=1; a=2", { a: "1" }],
			[
				"keep the first value of a repeated name even when it is empty",
				"a=; a=1",
				{ a: "" },
			],
			["percent-decode a value", "a=a%20b%3Dc", { a: "a b=c" }],
			["leave a name percent-encoded", "a%20b=c%20d", { "a%20b": "c d" }],
			[
				"decode only the values that carry an escape",
				"a%20b=v1; c=d%20e; f=g+h; i=%7B",
				{ "a%20b": "v1", c: "d e", f: "g+h", i: "{" },
			],
			[
				"decode a value after an escape in a skipped chunk",
				"%; a=b%20c",
				{ a: "b c" },
			],
			[
				"replace a malformed escape and the two characters after it",
				"promo=50%_off",
				{ promo: "50�ff" },
			],
			["replace a trailing '%'", "pct=100%", { pct: "100�" }],
		] as const)("should %s", (_, header, expected) => {
			expect(parseCookies(header)).toEqual(expected);
			expect(bunCookies(header)).toEqual(expected);
		});

		it.each(["__proto__", "constructor", "toString"])(
			"should keep the first `%s` cookie as an own property",
			(name) => {
				for (const [raw, value] of [
					["v%201", "v 1"],
					["", ""],
				] as const) {
					const header = `${name}=${raw}; b=v2; ${name}=later`;
					const result = parseCookies(header);

					expect(result).toEqual(bunCookies(header));
					expect(Object.getPrototypeOf(result)).toBe(
						Object.prototype,
					);
					expect(
						Object.getOwnPropertyDescriptor(result, name),
					).toEqual({
						configurable: true,
						enumerable: true,
						value,
						writable: true,
					});
				}
			},
		);

		it.each([
			[
				"ASCII",
				987_654_321,
				[
					"a",
					"b",
					"A",
					"1",
					"2",
					"=",
					";",
					" ",
					"\t",
					"%",
					"%2",
					"%20",
					"%ZZ",
					"%C3%A9",
					"%7B",
					"%3D",
					"%3B",
					"_",
					"+",
					"-",
					"__proto__",
					"constructor",
				],
			],
			[
				"non-ASCII",
				123_456_789,
				[
					"a",
					"b",
					"1",
					"=",
					";",
					" ",
					"%",
					"%2",
					"%A",
					"%G",
					"%20",
					"%ZZ",
					"%C3",
					"%80",
					"%C3%A9",
					"%E2%82%AC",
					"%F0%9F%98%80",
					"é",
					"Ã",
					"©",
					"Ā",
					"€",
					"０",
					"😀",
					"%é",
					"%2é",
					"%Ã©",
					"%Ā",
					"%A€",
					"%０",
					"%😀",
					"%1😀",
					"__proto__",
				],
			],
		] as const)(
			"should match Bun.CookieMap on generated %s headers",
			(_, initialSeed, alphabet) => {
				const next = random(initialSeed);

				for (let iteration = 0; iteration < 5000; iteration++) {
					let header = "";

					for (
						let part = 1 + Math.floor(next() * 11);
						part > 0;
						part--
					) {
						header +=
							alphabet[Math.floor(next() * alphabet.length)];
					}

					expect(parseCookies(header)).toEqual(bunCookies(header));
				}
			},
		);
	});

	describe("divergences from Bun.CookieMap", () => {
		it("should keep a lone surrogate outside an escape", () => {
			expect(parseCookies("a=\uD800%20")).toEqual({ a: "\uD800 " });
			expect(bunCookies("a=\uD800%20")).toEqual({ a: "� " });
		});

		it("should trim only spaces and tabs", () => {
			expect(parseCookies("a= v1 ; \nb=v2\r")).toEqual({
				a: " v1 ",
				"\nb": "v2\r",
			});
		});
	});

	describe("name cache", () => {
		it("should find a cached name at another position", () => {
			expect(parseCookies("session=v1")).toEqual({ session: "v1" });
			expect(parseCookies("a=1; \tsession = v2")).toEqual({
				a: "1",
				session: "v2",
			});
		});

		it.each([
			["have the same hash", "Aa", "BB"],
			["extend one another", "fo", "for"],
		] as const)(
			"should keep names sharing a slot apart when they %s",
			(_, first, second) => {
				expect(
					parseCookies(`${first}=1; ${second}=2; ${first}=3`),
				).toEqual({ [first]: "1", [second]: "2" });
				expect(parseCookies(`${second}=1; ${first}=2`)).toEqual({
					[first]: "2",
					[second]: "1",
				});
			},
		);

		it("should parse a name too long to be cached on every call", () => {
			const name = "n".repeat(65);

			for (let round = 0; round < 2; round++) {
				expect(parseCookies(`${name}=v${round}`)).toEqual({
					[name]: `v${round}`,
				});
			}
		});
	});
});
