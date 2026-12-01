import { describe, expect, it } from "bun:test";

import {
	EVENT_STREAM,
	JSON_MEDIA_TYPE,
	JSON_SUFFIX_MEDIA_TYPE,
	MULTIPART_MEDIA_TYPE,
	TEXT_MEDIA_TYPE,
	TEXT_PLAIN_TYPE,
	URLENCODED_MEDIA_TYPE,
} from "@/utils/headers/media-types";

const PATTERNS = [
	[
		"EVENT_STREAM",
		EVENT_STREAM,
		[
			"text/event-stream",
			"Text/Event-Stream",
			"text/event-stream; charset=utf-8",
			"text/event-stream \t;x",
			"text/event-stream, text/plain",
		],
		[
			"text/event-streams",
			"text/event-stream-x",
			" text/event-stream",
			"text/plain",
			"",
		],
	],
	[
		"JSON_MEDIA_TYPE",
		JSON_MEDIA_TYPE,
		[
			"application/json",
			"Application/JSON",
			"application/json;charset=utf-8",
			"application/json \t;x",
			"application/json, application/json",
		],
		[
			"application/jsonl",
			"application/json-seq",
			"application/x-ndjson",
			"application/problem+json",
			" application/json",
		],
	],
	[
		"JSON_SUFFIX_MEDIA_TYPE",
		JSON_SUFFIX_MEDIA_TYPE,
		[
			"application/problem+json",
			"APPLICATION/VND.API+JSON",
			"application/merge-patch+json; charset=utf-8",
			"image/x+json\t,x",
		],
		[
			"application/json",
			"application/x+jsonp",
			"application/a b+json",
			"application/x;y+json",
			"application/x,y+json",
		],
	],
	[
		"MULTIPART_MEDIA_TYPE",
		MULTIPART_MEDIA_TYPE,
		[
			"multipart/form-data",
			"Multipart/Form-Data; boundary=x",
			"multipart/form-data \t;boundary=x",
		],
		["multipart/form-datax", "multipart/mixed", " multipart/form-data"],
	],
	[
		"TEXT_MEDIA_TYPE",
		TEXT_MEDIA_TYPE,
		["text/plain", "TEXT/HTML", "text/event-stream", "text/"],
		["text", "texts/plain", " text/plain", "application/text"],
	],
	[
		"URLENCODED_MEDIA_TYPE",
		URLENCODED_MEDIA_TYPE,
		[
			"application/x-www-form-urlencoded",
			"Application/X-WWW-Form-Urlencoded; charset=UTF-8",
			"application/x-www-form-urlencoded\t,x",
		],
		[
			"application/x-www-form-urlencodedx",
			"application/x-ndjson",
			" application/x-www-form-urlencoded",
		],
	],
] as const;

describe("media types", () => {
	describe.each(PATTERNS)("%s", (_, pattern, matches, misses) => {
		it.each(matches)("should match %p", (value) => {
			expect(pattern.test(value)).toBe(true);
		});

		it.each(misses)("should not match %p", (value) => {
			expect(pattern.test(value)).toBe(false);
		});

		it("should keep no state between tests", () => {
			expect(pattern.global || pattern.sticky).toBe(false);
		});
	});

	it("should spell TEXT_PLAIN_TYPE as the Fetch default for a string body", () => {
		expect(TEXT_PLAIN_TYPE).toBe("text/plain;charset=utf-8");
		expect(new Blob(["v1"], { type: TEXT_PLAIN_TYPE }).type).toBe(
			TEXT_PLAIN_TYPE,
		);
	});
});
