import { describe, expect, it } from "bun:test";

import { percentDecode } from "@/utils/encodings/percent-decode";
import { decodeRestParam } from "@/utils/urls/decode-rest-param";

import { random as seeded } from "../../helpers/random";

describe("decodeRestParam", () => {
	it.each([
		["return one empty segment for an empty value", "", [""]],
		["decode a value without separators", "a%20b", ["a b"]],
		["split a value without escapes", "a/b/c", ["a", "b", "c"]],
		[
			"preserve empty segments without escapes",
			"/a//b/",
			["", "a", "", "b", ""],
		],
		["decode an escape in the first segment", "a%20b/c", ["a b", "c"]],
		[
			"decode an escape in a middle segment",
			"a/b%20c/d",
			["a", "b c", "d"],
		],
		["decode an escape in the last segment", "a/b/c%21", ["a", "b", "c!"]],
		[
			"preserve empty segments next to an encoded one",
			"/a%20b//c/",
			["", "a b", "", "c", ""],
		],
		["keep dots that are not a whole segment", "a%20./..b", ["a .", "..b"]],
		[
			"keep raw dots that are not a whole segment",
			".a/a./..b/b../.../.well-known",
			[".a", "a.", "..b", "b..", "...", ".well-known"],
		],
		["keep a dot-led last segment", "a/.b", ["a", ".b"]],
		["keep a dot-led only segment", "..x", ["..x"]],
	] as const)("should %s", (_, value, expected) => {
		expect(decodeRestParam(value)).toEqual([...expected]);
	});

	it.each([
		["an encoded slash", "a%2Fb/c"],
		["a lowercase encoded slash", "a/%2fb"],
		["an encoded backslash", "a%5Cb"],
		["a lowercase encoded backslash", "a%5cb"],
		["an encoded NUL", "%00x"],
		["an encoded dot segment", "a/%2e%2e/b"],
		["an encoded single dot", "%2E/b"],
		["a mixed dot segment", "a/%2E."],
		["a raw dot segment", "../secret"],
		["a raw single dot", "./secret"],
		["a raw dot segment in the middle", "a/../secret"],
		["a raw single dot in the middle", "a/./b"],
		["a raw dot segment at the end", "a/.."],
		["a raw single dot at the end", "a/."],
		["only a raw dot segment", ".."],
		["only a raw single dot", "."],
		["a raw dot segment after an empty one", "a//../b"],
		["a raw dot segment beside an escape", "a%20b/../c"],
		["a raw dot segment after an escape", "%2e%2e%2F/.."],
	] as const)("should reject a value with %s", (_, value) => {
		expect(decodeRestParam(value)).toBeUndefined();
	});
});

const reference = (value: string): string[] | undefined => {
	const segments = value.split("/");

	if (segments.some((segment) => segment === "." || segment === "..")) {
		return undefined;
	}

	if (!value.includes("%")) {
		return segments;
	}

	if (/%(?:2f|5c|00)/iu.test(value)) {
		return undefined;
	}

	const decoded = segments.map((segment) => percentDecode(segment));

	return decoded.some((segment) => segment === "." || segment === "..")
		? undefined
		: decoded;
};

describe("decodeRestParam against a reference", () => {
	it("should agree on random values of dots, slashes, escapes, and letters", () => {
		const pieces = [".", "..", "/", "a", "%2e", "%20", "%2F", "b."];
		const random = seeded(17);

		for (let i = 0; i < 20_000; i++) {
			let value = "";

			for (let j = Math.floor(random() * 8); j > 0; j--) {
				value += pieces[Math.floor(random() * pieces.length)]!;
			}

			expect({ decoded: decodeRestParam(value), value }).toEqual({
				decoded: reference(value),
				value,
			});
		}
	});
});
