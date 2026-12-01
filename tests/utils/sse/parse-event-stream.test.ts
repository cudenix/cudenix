import { describe, expect, it } from "bun:test";

import {
	type EventStreamFrame,
	type EventStreamState,
	parseEventStream,
} from "@/utils/sse/parse-event-stream";

import { rejection } from "../../helpers/rejection";

type Chunk = number[] | string;

interface Source {
	readonly body: ReadableStream<Uint8Array>;
	readonly cancels: unknown[];
}

const encoder = new TextEncoder();

const source = (chunks: readonly Chunk[], open = false): Source => {
	const cancels: unknown[] = [];
	let index = 0;
	const body = new ReadableStream<Uint8Array>({
		cancel(reason): void {
			cancels.push(reason);
		},
		pull(controller): void {
			const chunk = chunks[index++];

			if (chunk === undefined) {
				if (!open) {
					controller.close();
				}

				return;
			}

			controller.enqueue(
				typeof chunk === "string"
					? encoder.encode(chunk)
					: new Uint8Array(chunk),
			);
		},
	});

	return { body, cancels };
};

const createState = (lastEventId = ""): EventStreamState => ({
	lastEventId,
	retry: 3000,
});

const collect = async (
	chunks: readonly Chunk[],
	state = createState(),
): Promise<EventStreamFrame[]> => {
	const frames: EventStreamFrame[] = [];

	for await (const frame of parseEventStream(source(chunks).body, state)) {
		frames.push(frame);
	}

	return frames;
};

const message = (data: string, id = "", event = "message") => ({
	data,
	event,
	id,
});

describe("parseEventStream", () => {
	describe("frames", () => {
		it("should dispatch a frame without event as message", async () => {
			expect(await collect(["data: a\n\n"])).toEqual([message("a")]);
		});

		it("should dispatch a frame with its event", async () => {
			expect(await collect(["event: tick\ndata: a\n\n"])).toEqual([
				message("a", "", "tick"),
			]);
		});

		it("should join multiline data with LF", async () => {
			expect(await collect(["data: a\ndata:\ndata: b\n\n"])).toEqual([
				message("a\n\nb"),
			]);
		});

		it("should dispatch every frame of a chunk in order", async () => {
			expect(
				await collect(["data: a\n\nevent: e\ndata: b\n\ndata: c\n\n"]),
			).toEqual([message("a"), message("b", "", "e"), message("c")]);
		});

		it("should reset the event after each blank line", async () => {
			expect(
				await collect(["event: e\n\ndata: a\n\nevent:\ndata: b\n\n"]),
			).toEqual([message("a"), message("b")]);
		});

		it("should not dispatch without a data field", async () => {
			expect(await collect(["event: e\nid: 1\n\n\n\n"])).toEqual([]);
		});

		it("should dispatch an empty data field", async () => {
			expect(await collect(["data:\n\ndata\n\n"])).toEqual([
				message(""),
				message(""),
			]);
		});
	});

	describe("line endings", () => {
		it.each([
			["LF", "event: e\ndata: a\ndata: b\n\n"],
			["CRLF", "event: e\r\ndata: a\r\ndata: b\r\n\r\n"],
			["CR", "event: e\rdata: a\rdata: b\r\r"],
			["mixed", "event: e\rdata: a\r\ndata: b\n\r"],
		])("should split lines on %s", async (_, text) => {
			expect(await collect([text])).toEqual([message("a\nb", "", "e")]);
		});

		it("should read a CR ending a chunk and a LF starting the next as one line ending", async () => {
			expect(
				await collect(["data: a\r", "\ndata: b\r", "\n\r", "\n"]),
			).toEqual([message("a\nb")]);
		});

		it.each([
			[["data: a\r", "\r", "data: b\n", "\n"]],
			[["data: a\r", "\n\n", "data: b\n", "\n"]],
			[["data: a\r\r", "data: b\n", "\n"]],
		])(
			"should end the event after a CR that ends a chunk and still read the next one from %j",
			async (chunks) => {
				expect(await collect(chunks)).toEqual([
					message("a"),
					message("b"),
				]);
			},
		);

		it("should read a CR ending a chunk followed by other text as a line ending", async () => {
			expect(await collect(["data: a\r", "data: b\r", "\r"])).toEqual([
				message("a\nb"),
			]);
		});

		it("should dispatch on a CR ending a chunk without waiting for the next one", async () => {
			const { body } = source(["data: a\r\r"], true);
			const iterator = parseEventStream(body, createState());

			expect(await iterator.next()).toEqual({
				done: false,
				value: message("a"),
			});

			await iterator.return();
		});

		it("should keep a pending CR across chunks that decode to nothing", async () => {
			expect(
				await collect(["data: a\r", [], [0xc3], [0xa9, 0x0a, 0x0a]]),
			).toEqual([message("a")]);
			expect(await collect(["data: a\r", [], "\ndata: b\n\n"])).toEqual([
				message("a\nb"),
			]);
		});

		it("should join a line split across chunks", async () => {
			expect(
				await collect(["da", "ta: hel", "lo", " world\n", "\n"]),
			).toEqual([message("hello world")]);
		});

		it("should join a line split across chunks after complete lines", async () => {
			expect(
				await collect(["data: a\n\ndata: lo", "ng\nda", "ta: x\n\n"]),
			).toEqual([message("a"), message("long\nx")]);
		});
	});

	describe("decoding", () => {
		it.each([
			["2-byte", "é"],
			["3-byte", "€"],
			["4-byte", "😀"],
		])(
			"should decode a %s character split between chunks",
			async (_, text) => {
				const bytes = [...encoder.encode(`data: ${text}\n\n`)];
				const end = bytes.length - 2;

				for (let at = 7; at < end; at++) {
					expect(
						await collect([bytes.slice(0, at), bytes.slice(at)]),
					).toEqual([message(text)]);
				}
			},
		);

		it("should replace invalid UTF-8 with U+FFFD", async () => {
			expect(
				await collect([
					[0x64, 0x61, 0x74, 0x61, 0x3a, 0xff, 0x0a, 0x0a],
				]),
			).toEqual([message("\uFFFD")]);
		});

		it("should strip a leading BOM", async () => {
			expect(await collect(["\uFEFFdata: a\n\n"])).toEqual([
				message("a"),
			]);
		});

		it("should strip a leading BOM split between chunks", async () => {
			expect(
				await collect([[0xef, 0xbb], [0xbf], "data: a\n\n"]),
			).toEqual([message("a")]);
		});

		it("should keep a BOM after the start", async () => {
			expect(
				await collect(["data: \uFEFFa\n\n\uFEFFdata: b\n\n"]),
			).toEqual([message("\uFEFFa")]);
		});

		it("should parse a Response body", async () => {
			const response = new Response(source(["id: 1\ndata: a\n\n"]).body, {
				headers: { "content-type": "text/event-stream" },
			});
			const frames: EventStreamFrame[] = [];

			for await (const frame of parseEventStream(
				response.body!,
				createState(),
			)) {
				frames.push(frame);
			}

			expect(frames).toEqual([message("a", "1")]);
		});
	});

	describe("fields", () => {
		it("should ignore comments", async () => {
			expect(
				await collect([":comment\n: data: x\ndata: a\n:\n\n"]),
			).toEqual([message("a")]);
		});

		it("should read a line without colon as a field with an empty value", async () => {
			expect(await collect(["event\ndata\ndata\n\n"])).toEqual([
				message("\n"),
			]);
		});

		it("should strip one space after the colon", async () => {
			expect(
				await collect([
					"event:  e\ndata:a\ndata: b\ndata:  c\ndata: \ndata:d: e\n\n",
				]),
			).toEqual([message("a\nb\n c\n\nd: e", "", " e")]);
		});

		it("should compare field names exactly", async () => {
			expect(
				await collect([
					"Data: x\ndata : x\nevents: x\nretryy: 1\nids: x\nid\0: x\ndata: a\n\n",
				]),
			).toEqual([message("a")]);
		});

		it("should ignore unknown fields", async () => {
			expect(
				await collect(["foo: bar\nx\nabcd: y\nabcde: z\ndata: a\n\n"]),
			).toEqual([message("a")]);
		});

		it("should ignore an id containing NUL", async () => {
			const state = createState();

			expect(
				await collect(["id: 1\n\nid: a\0b\ndata: a\n\n"], state),
			).toEqual([message("a", "1")]);
			expect(state.lastEventId).toBe("1");
		});

		it("should reset the last event id with an empty id", async () => {
			const state = createState("7");

			expect(
				await collect(["data: a\n\nid\ndata: b\n\n"], state),
			).toEqual([message("a", "7"), message("b")]);
			expect(state.lastEventId).toBe("");
		});

		it("should keep the last event id across frames and in the state", async () => {
			const state = createState();

			expect(
				await collect(
					["id: 1\ndata: a\n\ndata: b\n\nid: 2\n\ndata: c\n\n"],
					state,
				),
			).toEqual([
				message("a", "1"),
				message("b", "1"),
				message("c", "2"),
			]);
			expect(state.lastEventId).toBe("2");
		});

		it("should store an id on a blank line even without dispatching", async () => {
			const state = createState();

			expect(await collect(["id: 3\n\n"], state)).toEqual([]);
			expect(state.lastEventId).toBe("3");
		});

		it("should start from the state's last event id", async () => {
			const state = createState("9");

			expect(await collect(["data: a\n\n"], state)).toEqual([
				message("a", "9"),
			]);
		});

		it("should not store the id of an event the stream never ends", async () => {
			const state = createState();

			expect(
				await collect(["id: 1\ndata: a\n\nid: 2\ndata: b\n"], state),
			).toEqual([message("a", "1")]);
			expect(state.lastEventId).toBe("1");
		});

		it("should set retry from ASCII digits", async () => {
			const state = createState();

			expect(await collect(["retry: 2500\n"], state)).toEqual([]);
			expect(state.retry).toBe(2500);
		});

		it.each(["1a", "-1", "", " 1", "1.5", "+1", "١"])(
			"should ignore retry %p",
			async (value) => {
				const state = createState();

				await collect([`retry: ${value}\nretry\n`], state);

				expect(state.retry).toBe(3000);
			},
		);

		it("should not read the colon of a later line", async () => {
			const state = createState("5");

			expect(
				await collect(["a\nevent\nid\ndata\nx: y\ndata: b\n\n"], state),
			).toEqual([message("\nb")]);
			expect(state.lastEventId).toBe("");
		});

		it.each([
			"dataX: y",
			"da:ta",
			"ids: 1",
			"events: x",
			"retrying: 1",
			"rerun: 7",
			"d",
			"e: x",
			"i",
			"r: 1",
		])("should ignore the line %p", async (line) => {
			const state = createState("5");

			expect(await collect([`${line}\ndata: a\n\n`], state)).toEqual([
				message("a", "5"),
			]);
			expect(state).toEqual(createState("5"));
		});

		it("should reset the event type with an event field without colon", async () => {
			expect(await collect(["event: x\nevent\ndata: a\n\n"])).toEqual([
				message("a"),
			]);
		});

		it("should keep retry with a retry field without colon", async () => {
			const state = createState();

			await collect(["retry: 10\nretry\n"], state);

			expect(state.retry).toBe(10);
		});

		it(
			"should skip lines without colon in linear time",
			async () => {
				expect(
					await collect([`${"a\n".repeat(1_048_576)}data: a\n\n`]),
				).toEqual([message("a")]);
			},
			{ timeout: 2000 },
		);
	});

	describe("end of stream", () => {
		it("should discard an event without its blank line", async () => {
			expect(await collect(["data: a\n\ndata: b\n"])).toEqual([
				message("a"),
			]);
		});

		it("should discard an unterminated line", async () => {
			expect(await collect(["data: a\n\ndata: b"])).toEqual([
				message("a"),
			]);
		});

		it("should finish on an empty stream", async () => {
			expect(await collect([])).toEqual([]);
		});

		it("should release the body", async () => {
			const { body } = source(["data: a\n\n"]);

			for await (const frame of parseEventStream(body, createState())) {
				expect(frame).toEqual(message("a"));
			}

			expect(body.locked).toBe(false);
		});
	});

	describe("cancellation", () => {
		it("should cancel the body when the consumer breaks", async () => {
			const { body, cancels } = source(["data: a\n\ndata: b\n\n"], true);

			for await (const frame of parseEventStream(body, createState())) {
				expect(frame).toEqual(message("a"));

				break;
			}

			expect(cancels).toStrictEqual([undefined]);
			expect(body.locked).toBe(false);
		});

		it("should cancel the body and throw the reason when the signal is already aborted", async () => {
			const reason = new Error("stop");
			const { body, cancels } = source(["data: a\n\n"], true);
			const iterator = parseEventStream(
				body,
				createState(),
				AbortSignal.abort(reason),
			);

			expect(await rejection(iterator.next())).toBe(reason);
			expect(cancels).toEqual([reason]);
			expect(body.locked).toBe(false);
		});

		it("should cancel the body and throw the reason when the signal aborts during a read", async () => {
			const reason = new Error("stop");
			const controller = new AbortController();
			const { body, cancels } = source([], true);
			const next = parseEventStream(
				body,
				createState(),
				controller.signal,
			).next();

			await Bun.sleep(0);
			controller.abort(reason);

			expect(await rejection(next)).toBe(reason);
			expect(cancels).toEqual([reason]);
		});

		it("should throw the reason when the signal aborts between frames", async () => {
			const reason = new Error("stop");
			const controller = new AbortController();
			const { body, cancels } = source(["data: a\n\ndata: b\n\n"], true);
			const iterator = parseEventStream(
				body,
				createState(),
				controller.signal,
			);

			expect(await iterator.next()).toEqual({
				done: false,
				value: message("a"),
			});

			controller.abort(reason);

			expect(await rejection(iterator.next())).toBe(reason);
			expect(cancels).toEqual([reason]);
		});

		it("should parse to the end with a signal that never aborts", async () => {
			const controller = new AbortController();
			const frames: EventStreamFrame[] = [];

			for await (const frame of parseEventStream(
				source(["data: a\n\n"]).body,
				createState(),
				controller.signal,
			)) {
				frames.push(frame);
			}

			controller.abort();

			expect(frames).toEqual([message("a")]);
		});

		it("should rethrow a body error", async () => {
			const error = new Error("broken");
			const body = new ReadableStream<Uint8Array>({
				pull(controller): void {
					controller.error(error);
				},
			});

			expect(
				await rejection(parseEventStream(body, createState()).next()),
			).toBe(error);
		});
	});
});
