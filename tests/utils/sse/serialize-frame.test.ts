import { describe, expect, it } from "bun:test";

import { fail, ok } from "@/core/reply";
import {
	type EventStreamFrame,
	type EventStreamState,
	parseEventStream,
} from "@/utils/sse/parse-event-stream";
import { serializeFrame, serializeReturn } from "@/utils/sse/serialize-frame";
import type { AnySSEFrame } from "@/utils/types/sse-frame";

import { random } from "../../helpers/random";

interface Parsed {
	readonly frames: EventStreamFrame[];
	readonly state: EventStreamState;
}

const RESERVED =
	'the "return" event is reserved for the value the generator returns';
const EMPTY = "an event stream event name cannot be empty";
const LINE_BREAK = "an event stream event name cannot contain a line break";
const MAX_RETRY = 2_147_483_647;
const PREVIOUS_ID = "previous";
const DEFAULT_RETRY = 3000;

const parse = async (text: string): Promise<Parsed> => {
	const state = { lastEventId: PREVIOUS_ID, retry: DEFAULT_RETRY };
	const frames: EventStreamFrame[] = [];

	for await (const frame of parseEventStream(
		new Response(text).body!,
		state,
	)) {
		frames.push(frame);
	}

	return { frames, state };
};

const cyclic = (): unknown => {
	const value: Record<string, unknown> = {};

	value.self = value;

	return value;
};

describe("serializeFrame", () => {
	describe("fields", () => {
		it("should write id, event, retry and data in that order", () => {
			expect(
				serializeFrame({ data: 1, event: "tick", id: "7", retry: 10 }),
			).toBe("id: 7\nevent: tick\nretry: 10\ndata: 1\n\n");
		});

		it("should write only data without other fields", () => {
			expect(serializeFrame({ data: 1 })).toBe("data: 1\n\n");
		});
	});

	describe("data", () => {
		it.each<[string, unknown, string]>([
			[
				"an object",
				{ a: 1, b: { c: [true] } },
				'{"a":1,"b":{"c":[true]}}',
			],
			["an array", [1, "a", null], '[1,"a",null]'],
			["a string quoted", "hello", '"hello"'],
			["a numeric string quoted", "42", '"42"'],
			["a number", 42.5, "42.5"],
			["a boolean", false, "false"],
			["null", null, "null"],
			["undefined as null", undefined, "null"],
			["a function as null", () => 1, "null"],
			["a symbol as null", Symbol("s"), "null"],
			[
				"a Date as its ISO string",
				new Date(Date.UTC(2026, 10, 27)),
				'"2026-11-27T00:00:00.000Z"',
			],
			["through toJSON", { toJSON: () => ({ a: 1 }) }, '{"a":1}'],
			[
				"a string with line breaks escaped",
				"a\nb\r\nc\u2028\u2029\0",
				'"a\\nb\\r\\nc\u2028\u2029\\u0000"',
			],
		])("should write %s as JSON", (_, data, json) => {
			expect(serializeFrame({ data })).toBe(`data: ${json}\n\n`);
		});

		it.each<[string, unknown]>([
			["a bigint", 1n],
			["a cycle", cyclic()],
		])("should throw the TypeError of JSON.stringify for %s", (_, data) => {
			expect(() => serializeFrame({ data })).toThrow(TypeError);
		});
	});

	describe("id", () => {
		it.each([
			["LF", "a\nb"],
			["CR", "a\rb"],
			["CRLF", "a\r\nb"],
			["NUL", "a\0b"],
			["every unsafe character", "\na\r\0b\r\n"],
		])("should strip %s", (_, id) => {
			expect(serializeFrame({ data: 1, id })).toBe("id: ab\ndata: 1\n\n");
		});

		it.each([
			["an empty id", ""],
			["an id stripped to empty", "\r\n\0"],
		])("should write %s", (_, id) => {
			expect(serializeFrame({ data: 1, id })).toBe("id: \ndata: 1\n\n");
		});

		it.each(["café", "日本", "\u0080", "a\u2028b", "😀", "a\uD800"])(
			"should throw for the id %p that is not ASCII",
			(id) => {
				expect(() => serializeFrame({ data: 1, id })).toThrow(
					new TypeError("an event stream id must be ASCII"),
				);
			},
		);

		it("should throw for an id that is not ASCII even when it also has a line break", () => {
			expect(() => serializeFrame({ data: 1, id: "a\né" })).toThrow(
				new TypeError("an event stream id must be ASCII"),
			);
		});

		it("should write every ASCII character but the unsafe ones", () => {
			const ascii = String.fromCharCode(
				...Array.from({ length: 128 }, (_, code) => code),
			);

			expect(serializeFrame({ data: 1, id: ascii })).toBe(
				`id: ${ascii.replaceAll(/[\0\n\r]/gu, "")}\ndata: 1\n\n`,
			);
		});

		it("should write undefined data as null after an id", () => {
			expect(serializeFrame({ data: undefined, id: "1" })).toBe(
				"id: 1\ndata: null\n\n",
			);
		});
	});

	describe("event", () => {
		it("should omit the message event", () => {
			expect(serializeFrame({ data: 1, event: "message" })).toBe(
				"data: 1\n\n",
			);
		});

		it.each([
			["the return event", "return", RESERVED],
			["an empty event", "", EMPTY],
			["an event with LF", "ti\nck", LINE_BREAK],
			["an event with CR", "ti\rck", LINE_BREAK],
			["an event with CRLF", "ti\r\nck", LINE_BREAK],
			["an event with NUL", "ti\0ck", LINE_BREAK],
			["an event that would read as return", "re\r\nturn", LINE_BREAK],
			["an event of line breaks only", "\r\n\0", LINE_BREAK],
		])("should throw a TypeError for %s", (_, event, message) => {
			expect(() => serializeFrame({ data: 1, event })).toThrow(
				new TypeError(message),
			);
			expect(() => serializeFrame({ data: 1, event })).toThrow(TypeError);
		});
	});

	describe("retry", () => {
		it.each([
			[1500.7, "1500"],
			[0, "0"],
			[0.9, "0"],
			[1500, "1500"],
			[MAX_RETRY - 0.5, `${MAX_RETRY - 1}`],
			[MAX_RETRY, `${MAX_RETRY}`],
			[MAX_RETRY + 1, `${MAX_RETRY}`],
			[1e21, `${MAX_RETRY}`],
			[Infinity, `${MAX_RETRY}`],
		])("should write %p as %s", (retry, value) => {
			expect(serializeFrame({ data: 1, retry })).toBe(
				`retry: ${value}\ndata: 1\n\n`,
			);
		});

		it.each([-1, -0.5, Number.NaN, -Infinity])(
			"should omit %p",
			(retry) => {
				expect(serializeFrame({ data: 1, retry })).toBe("data: 1\n\n");
			},
		);
	});
});

describe("serializeReturn", () => {
	it.each<[string, unknown, string]>([
		[
			"an ok reply",
			ok({ count: 1 }),
			'{"content":{"count":1},"status":200,"success":true}',
		],
		[
			"a fail reply",
			fail("denied", { status: 401 }),
			'{"content":"denied","status":401,"success":false}',
		],
		[
			"a reply without content",
			ok(undefined),
			'{"status":204,"success":true}',
		],
		["undefined as null", undefined, "null"],
	])("should write %s as the return event", (_, value, json) => {
		expect(serializeReturn(value)).toBe(`event: return\ndata: ${json}\n\n`);
	});

	it("should throw the TypeError of JSON.stringify for a bigint", () => {
		// @ts-expect-error
		expect(() => serializeReturn(ok(1n))).toThrow(TypeError);
	});
});

describe("parity with parseEventStream", () => {
	it.each<[string, AnySSEFrame, string, string, number]>([
		[
			"data only",
			{ data: { a: 1 } },
			"message",
			PREVIOUS_ID,
			DEFAULT_RETRY,
		],
		["a string", { data: "text", id: "7" }, "message", "7", DEFAULT_RETRY],
		[
			"every field",
			{ data: [1, "x"], event: "tick", id: "1", retry: 1500 },
			"tick",
			"1",
			1500,
		],
		[
			"a sanitized id and a truncated retry",
			{ data: null, id: "a\r\nb", retry: 1500.7 },
			"message",
			"ab",
			1500,
		],
		["an empty id", { data: 0, id: "", retry: 0 }, "message", "", 0],
		[
			"an id stripped to empty",
			{ data: true, id: "\0" },
			"message",
			"",
			DEFAULT_RETRY,
		],
		[
			"an event and an omitted retry",
			{ data: "a\nb\r", event: "ev", retry: -1 },
			"ev",
			PREVIOUS_ID,
			DEFAULT_RETRY,
		],
		[
			"a retry capped at the largest timer delay",
			{ data: 1, retry: 1e21 },
			"message",
			PREVIOUS_ID,
			MAX_RETRY,
		],
		[
			"line separators and quotes",
			{
				data: { "\u2028": '"\u2029"' },
				event: "message",
				retry: Number.NaN,
			},
			"message",
			PREVIOUS_ID,
			DEFAULT_RETRY,
		],
	])("should round-trip %s", async (_, frame, event, id, retry) => {
		const { frames, state } = await parse(serializeFrame(frame));

		expect(frames).toEqual([
			{ data: JSON.stringify(frame.data), event, id },
		]);
		expect(JSON.parse(frames[0]!.data)).toEqual(frame.data);
		expect(state).toEqual({ lastEventId: id, retry });
	});

	it("should round-trip the return event", async () => {
		const reply = ok({ count: 1 });
		const { frames } = await parse(serializeReturn(reply));

		expect(frames).toEqual([
			{ data: JSON.stringify(reply), event: "return", id: PREVIOUS_ID },
		]);
	});

	it("should round-trip generated frames concatenated in one stream", async () => {
		const alphabet = [
			"a",
			"Z",
			"é",
			"😀",
			" ",
			":",
			'"',
			"\\",
			"\n",
			"\r",
			"\0",
			"\u2028",
			"\u2029",
			"\t",
		];
		const next = random(20_261_127);
		const pick = (length: number): number => Math.floor(next() * length);
		const string = (): string => {
			let value = "";

			for (let length = pick(8); length > 0; length--) {
				value += alphabet[pick(alphabet.length)];
			}

			return value;
		};
		const json = (depth: number): unknown => {
			switch (pick(depth > 2 ? 5 : 7)) {
				case 0: {
					return null;
				}
				case 1: {
					return next() < 0.5;
				}
				case 2: {
					return pick(2000) - 1000;
				}
				case 3: {
					return (next() - 0.5) * 1e6;
				}
				case 4: {
					return string();
				}
				case 5: {
					return Array.from({ length: pick(4) }, () =>
						json(depth + 1),
					);
				}
				default: {
					const value: Record<string, unknown> = {};

					for (let size = pick(4); size > 0; size--) {
						value[string()] = json(depth + 1);
					}

					return value;
				}
			}
		};
		const sent: AnySSEFrame[] = [];
		const expected: EventStreamFrame[] = [];
		let lastEventId = PREVIOUS_ID;
		let retry = DEFAULT_RETRY;
		let text = "";

		for (let i = 0; i < 2000; i++) {
			const frame: AnySSEFrame = { data: json(0) };

			if (next() < 0.5) {
				frame.id = string().replaceAll(/[^\0-\u007F]/gu, "");
				lastEventId = frame.id.replaceAll(/[\0\n\r]/gu, "");
			}

			if (next() < 0.5) {
				frame.event = `e${string().replaceAll(/[\0\n\r]/gu, "")}`;
			}

			if (next() < 0.3) {
				frame.retry = (next() - 0.2) * 10_000;

				if (frame.retry >= 0) {
					retry = Math.trunc(frame.retry);
				}
			}

			sent.push(frame);
			expected.push({
				data: JSON.stringify(frame.data),
				event: frame.event ?? "message",
				id: lastEventId,
			});
			text += serializeFrame(frame);
		}

		const { frames, state } = await parse(text);

		expect(frames).toEqual(expected);
		expect(
			frames.map((frame) => JSON.parse(frame.data) as unknown),
		).toEqual(sent.map((frame) => frame.data));
		expect(state).toEqual({ lastEventId, retry });
	});

	it("should not let data or id inject fields or frames", async () => {
		const text = [
			{ data: "a\nb" },
			{ data: "\r" },
			{ data: "\n\nevent: x\ndata: y\n\n", id: "1\n\nevent: x" },
			{
				data: "\r\n\r\nretry: 1\r\n\r\n",
				event: "tick",
				id: "2\r\nretry: 1\r\n\r\n",
			},
			{ data: 1, event: "id: 3", id: "\r\r" },
		]
			.map((frame) => serializeFrame(frame))
			.join("");
		const { frames, state } = await parse(text);

		expect(frames).toEqual([
			{ data: String.raw`"a\nb"`, event: "message", id: PREVIOUS_ID },
			{ data: String.raw`"\r"`, event: "message", id: PREVIOUS_ID },
			{
				data: String.raw`"\n\nevent: x\ndata: y\n\n"`,
				event: "message",
				id: "1event: x",
			},
			{
				data: String.raw`"\r\n\r\nretry: 1\r\n\r\n"`,
				event: "tick",
				id: "2retry: 1",
			},
			{ data: "1", event: "id: 3", id: "" },
		]);
		expect(state).toEqual({ lastEventId: "", retry: DEFAULT_RETRY });
	});

	it.each(["tick\n\ndata: injected\n\n", "\nid: 3\n\nevent", "a\rb"])(
		"should refuse to write the event %p instead of letting it inject a field",
		(event) => {
			expect(() => serializeFrame({ data: 1, event })).toThrow(
				new TypeError(LINE_BREAK),
			);
		},
	);
});
