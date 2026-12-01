import { describe, expect, it } from "bun:test";

import {
	encodePathLiteral,
	needsPathEncoding,
} from "@/utils/paths/encode-path-literal";

describe("utils/paths/encode-path-literal", () => {
	it.each([
		["/users", "/users"],
		["/café", "/caf%C3%A9"],
		['/a"b', "/a%22b"],
		["/a b", "/a%20b"],
		["/a?b#c", "/a%3Fb%23c"],
		["/a<b>c", "/a%3Cb%3Ec"],
		["/a^b`c{d}", "/a%5Eb%60c%7Bd%7D"],
		["/a\u007Fb", "/a%7Fb"],
		["/\uD800", "/%EF%BF%BD"],
		["/%41", "/%41"],
		["/a:b|c", "/a:b|c"],
	])("should encode %p as %p", (literal, encoded) => {
		expect(encodePathLiteral(literal)).toBe(encoded);
		expect(needsPathEncoding(literal)).toBe(literal !== encoded);
	});

	it("should need encoding exactly for the code units it encodes", () => {
		const mismatches: number[] = [];

		for (let charCode = 0; charCode <= 0xff_ff; charCode++) {
			const character = String.fromCharCode(charCode);

			if (
				needsPathEncoding(character) !==
				(encodePathLiteral(character) !== character)
			) {
				mismatches.push(charCode);
			}
		}

		expect(mismatches).toEqual([]);
	});
});
