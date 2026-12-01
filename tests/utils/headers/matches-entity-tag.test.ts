import { describe, expect, it } from "bun:test";

import { matchesEntityTag } from "@/utils/headers/matches-entity-tag";

const TAG = '"v1"';

describe("matchesEntityTag", () => {
	it.each([
		["the same tag", TAG],
		["the tag in a list", '"v0", "v1"'],
		["the tag first in a list", '"v1", "v0"'],
		["the tag in a list without spaces", '"v0","v1"'],
		["the tag in a list after a tab", '"v0",\t"v1"'],
		["the tag among blanks", '  "v1"  '],
		["the tag after an empty member", ', "v1"'],
		["the tag after a member that is no tag", 'v0 x, "v1"'],
		["the tag without quotes, as Bun does", "v1"],
		["any tag", "*"],
		["any tag among blanks", " * "],
	])("should match %s with either comparison", (_, field) => {
		expect(matchesEntityTag(field, TAG, false)).toBe(true);
		expect(matchesEntityTag(field, TAG, true)).toBe(true);
	});

	it.each([
		["another tag", '"v2"'],
		["a list of other tags", '"v0", W/"v2"'],
		["an empty field", ""],
		["a tag that contains it", '"v1x"'],
		["the tag followed by text", '"v1"x'],
		["the tag with an unclosed quote", '"v1'],
		["two tags without a comma", '"v1" "v1"'],
		["any tag inside a list", '*, "v2"'],
		["any tag twice", "*, *"],
		["a lowercase weak prefix", 'w/"v1"'],
		["blanks inside the quotes", '" v1"'],
	])("should not match %s with either comparison", (_, field) => {
		expect(matchesEntityTag(field, TAG, false)).toBe(false);
		expect(matchesEntityTag(field, TAG, true)).toBe(false);
	});

	it.each([
		["the weak form of the tag", 'W/"v1"'],
		["the weak form with blanks after the prefix", 'W/ "v1"'],
		["the weak form in a list", '"v0", W/"v1"'],
	])("should match %s only weakly", (_, field) => {
		expect(matchesEntityTag(field, TAG, true)).toBe(true);
		expect(matchesEntityTag(field, TAG, false)).toBe(false);
	});

	it("should read a comma inside quotes as part of the tag", () => {
		const listed = '"a,b"';

		expect(matchesEntityTag(listed, listed, false)).toBe(true);
		expect(matchesEntityTag('"x", "a,b"', listed, false)).toBe(true);
		expect(matchesEntityTag('"x"y, "a,b"', listed, true)).toBe(true);
		expect(matchesEntityTag('"a", "b"', listed, true)).toBe(false);
		expect(matchesEntityTag('x"y, "a,b"', listed, true)).toBe(false);
	});

	it("should compare a weak tag of the response only weakly", () => {
		const weak = 'W/"v1"';

		expect(matchesEntityTag(TAG, weak, true)).toBe(true);
		expect(matchesEntityTag(weak, weak, true)).toBe(true);
		expect(matchesEntityTag(weak, weak, false)).toBe(false);
		expect(matchesEntityTag('"v2"', weak, true)).toBe(false);
		expect(matchesEntityTag("*", weak, false)).toBe(true);
	});

	it("should parse a field equal to the tag like any other field", () => {
		const blankWeak = ' W/"v1"';
		const unquotedList = '"a", "b"';

		expect(matchesEntityTag(blankWeak, blankWeak, true)).toBe(false);
		expect(matchesEntityTag(unquotedList, unquotedList, false)).toBe(false);
		expect(matchesEntityTag(" v1", "v1", false)).toBe(true);
		expect(matchesEntityTag("v1", "v1", true)).toBe(true);
		expect(matchesEntityTag(TAG, 'W/"v1"', false)).toBe(false);
	});

	it("should match only any tag when the response has none", () => {
		expect(matchesEntityTag("*", undefined, false)).toBe(true);
		expect(matchesEntityTag('""', undefined, false)).toBe(false);
		expect(matchesEntityTag("", undefined, true)).toBe(false);
	});

	it("should read a lone quote as a bare tag, not as an empty quoted one", () => {
		expect(matchesEntityTag(' "', '"', true)).toBe(true);
		expect(matchesEntityTag(' ""', '"', true)).toBe(false);
	});
});
