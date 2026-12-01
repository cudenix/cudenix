import {
	afterEach,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
	type Mock,
	spyOn,
} from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { keepAlive } from "@/core/sse";
import { client, type ClientInit } from "@/ecosystem/client/client";
import { isEventStream } from "@/ecosystem/client/reply";
import {
	type DecodedFrame,
	readEventStream,
	type Reconnect,
	type StreamOwner,
} from "@/ecosystem/client/sse";
import type { Transport } from "@/ecosystem/client/transport";
import { parseContent } from "@/utils/bodies/parse-content";

import { collectFrames } from "../../helpers/collect-frames";
import { rejection } from "../../helpers/rejection";
import { CLIENT_MODES, serveClient } from "../../helpers/serve-client";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const EVENT_STREAM = { "content-type": "text/event-stream" };
const CUT = new Error("cut");
const ENDED = "the event stream ended without a return frame";
const FAILED = 'event: return\ndata: {"status":500,"success":false}\n\n';
const MAX_DELAY = 2_147_483_647;
let errors: Mock<typeof console.error>;

const streamOf = <Reply extends { readonly success: boolean }>(
	reply: Reply,
): Extract<Reply, { success: true }> extends { content: infer Content }
	? Content
	: never => {
	if (!reply.success) {
		throw new Error("expected an event stream");
	}

	return (reply as unknown as { content: never }).content;
};

const framesOf = (reply: { readonly content: unknown }) =>
	reply.content as AsyncIterable<unknown>;

const chunked = (chunks: string[]): ReadableStream<Uint8Array> => {
	let index = 0;

	return new ReadableStream<Uint8Array>({
		pull(controller): void {
			if (index === chunks.length) {
				controller.close();

				return;
			}

			controller.enqueue(ENCODER.encode(chunks[index]));
			index++;
		},
	});
};

const failing = (chunks: string[]): ReadableStream<Uint8Array> => {
	let index = 0;

	return new ReadableStream<Uint8Array>({
		pull(controller): void {
			if (index === chunks.length) {
				controller.error(CUT);

				return;
			}

			controller.enqueue(ENCODER.encode(chunks[index]));
			index++;
		},
	});
};

const eventStream = (body: ReadableStream<Uint8Array> | string): Response =>
	new Response(body, { headers: EVENT_STREAM });

const cutter = (quiet = false) => {
	let gate = Promise.withResolvers<void>();

	return {
		cut: (): void => {
			gate.resolve();
			gate = Promise.withResolvers<void>();
		},
		response: (text: string): Response => {
			const { promise } = gate;

			return eventStream(
				new ReadableStream<Uint8Array>({
					async pull(controller): Promise<void> {
						await promise;
						// a reason-less error keeps Bun.serve from logging the cut
						controller.error(quiet ? undefined : CUT);
					},
					start(controller): void {
						controller.enqueue(ENCODER.encode(text));
					},
				}),
			);
		},
	};
};

const collectCutting = async (
	stream: AsyncIterable<unknown>,
	cut: () => void,
): Promise<unknown[]> => {
	const frames: unknown[] = [];

	for await (const frame of stream) {
		frames.push(frame);
		cut();
	}

	return frames;
};

const serveRaw = (respond: (request: Request) => Response) => {
	const requests: Request[] = [];
	const server = Bun.serve({
		fetch(request): Response {
			requests.push(request);

			return respond(request);
		},
		hostname: "127.0.0.1",
		port: 0,
	});

	return {
		requests,
		server,
		async [Symbol.asyncDispose]() {
			await server.stop(true);
		},
	};
};

const rawShape = new Cudenix(
	new Module()
		.sse("GET", "/raw", async function* () {
			yield { data: 1 };
		})
		.sse("POST", "/raw", async function* () {
			yield { data: 1 };
		}),
);

const retryWaits = (ms: number): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>();
	const original = globalThis.setTimeout;
	const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
		handler: () => void,
		delay: number,
	) => {
		if (delay === ms) {
			spy.mockRestore();
			resolve();
		}

		return original(handler, delay);
	}) as typeof setTimeout);

	return promise;
};

const recordWaits = () => {
	const delays: number[] = [];
	const original = globalThis.setTimeout;
	const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
		handler: () => void,
		delay: number,
	) => {
		delays.push(delay);

		return original(handler, 0);
	}) as typeof setTimeout);

	return {
		delays,
		[Symbol.dispose]() {
			spy.mockRestore();
		},
	};
};

const reconnectWith = (
	transport: Transport,
	init?: BunFetchRequestInit,
	rebuild?: Reconnect["rebuild"],
): Reconnect => ({
	init: init ?? { method: "GET" },
	isEventStream,
	parseContent,
	rebuild,
	transport,
	url: "http://localhost/feed",
});

const abortOf = (signal: AbortSignal): Promise<boolean> => {
	const { promise, resolve } = Promise.withResolvers<boolean>();

	signal.addEventListener(
		"abort",
		() => {
			resolve(signal.aborted);
		},
		{ once: true },
	);

	return promise;
};

const unreachable: Transport = () => {
	throw new Error("unexpected reconnection");
};

const decodeBytes = (header: null | string): string =>
	DECODER.decode(Uint8Array.from(header ?? "", (char) => char.charCodeAt(0)));

const cutOnce = (cuts: ReturnType<typeof cutter>) =>
	new Module()
		.middleware(({ request }, next) =>
			request.raw.headers.get("last-event-id") === null
				? ok(cuts.response("id: 1\nretry: 1\ndata: 1\n\n"))
				: next(),
		)
		.sse("GET", "/feed", async function* ({ request }) {
			yield { data: `after ${request.raw.headers.get("last-event-id")}` };

			return ok({ resumed: true });
		});

describe("ecosystem/client/sse", () => {
	beforeEach(() => {
		errors = spyOn(console, "error").mockReturnValue(undefined);
	});

	afterEach(() => {
		errors.mockRestore();
	});

	describe.each(CLIENT_MODES)("with %s", (mode) => {
		it("should decode JSON frames with their event and id and end with the returned reply", async () => {
			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* () {
					yield { data: { a: 1 } };
					yield { data: "42", event: "tick", id: "7" };
					yield { data: 42 };
					yield { data: [null, true], id: "" };

					return ok({ total: 4 });
				}),
			);

			const reply = await served.api.feed.get();

			expect(reply.status).toBe(200);
			expect(reply.success).toBe(true);
			expect(await collectFrames(streamOf(reply))).toEqual([
				{ data: { a: 1 }, event: "message", id: "" },
				{ data: "42", event: "tick", id: "7" },
				{ data: 42, event: "message", id: "7" },
				{ data: [null, true], event: "message", id: "" },
				{
					data: { content: { total: 4 }, status: 200, success: true },
					event: "return",
					id: "",
				},
			]);
		});

		it("should end with an undefined return frame when the generator returns nothing", async () => {
			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* () {
					yield { data: 1, id: "1" };
				}),
			);

			const reply = await served.api.feed.get();

			expect(await collectFrames(streamOf(reply))).toEqual([
				{ data: 1, event: "message", id: "1" },
				{ data: undefined, event: "return", id: "1" },
			]);
		});

		it("should open a stream with only the return frame for an ok returned before the first yield", async () => {
			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* ({ request }) {
					if (request.raw.method === "GET") {
						return ok("early");
					}

					yield { data: 1 };
				}),
			);

			const reply = await served.api.feed.get();

			expect(await collectFrames(streamOf(reply))).toEqual([
				{
					data: { content: "early", status: 200, success: true },
					event: "return",
					id: "",
				},
			]);
		});

		it("should answer a fail before the first yield and a failing middleware as plain JSON replies", async () => {
			await using served = serveClient(
				mode,
				new Module()
					.sse("GET", "/closed", async function* ({ request }) {
						if (request.raw.method === "GET") {
							return fail({ reason: "closed" }, { status: 403 });
						}

						yield { data: 1 };
					})
					.middleware(({ request }, next) =>
						request.raw.headers.get("authorization") === null
							? fail("unauthorized", { status: 401 })
							: next(),
					)
					.sse("GET", "/private", async function* () {
						yield { data: 1 };
					}),
			);

			const closed = await served.api.closed.get();
			const refused = await served.api.private.get();

			expect(closed.status).toBe(403);
			expect(closed.success).toBe(false);
			expect(closed.content).toEqual({ reason: "closed" });
			expect(refused.status).toBe(401);
			expect(refused.content).toBe("unauthorized");
			expect(typeof refused.content).toBe("string");
		});

		it("should run a generator that fails mid-stream once and end with a typed unhandled error return frame", async () => {
			let runs = 0;

			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* () {
					runs++;

					yield { data: 1, id: "1", retry: 0 };

					throw CUT;
				}),
			);

			const reply = await served.api.feed.get();
			const frames: unknown[] = [];

			for await (const frame of streamOf(reply)) {
				frames.push(frame);

				if (frame.event === "return" && frame.data?.status === 500) {
					expectTypeOf(frame.data.content).toEqualTypeOf<undefined>();
					expectTypeOf(frame.data.raw).toEqualTypeOf<Response>();
					expect(frame.data.raw.status).toBe(200);
				}
			}

			expect(frames).toEqual([
				{ data: 1, event: "message", id: "1" },
				{
					data: {
						content: undefined,
						raw: expect.any(Response) as unknown,
						status: 500,
						success: false,
					},
					event: "return",
					id: "1",
				},
			]);
			expect(runs).toBe(1);
			expect(errors).toHaveBeenCalledWith(CUT);
		});

		it("should reconnect a cut GET after the server retry with last-event-id", async () => {
			const cuts = cutter();

			await using served = serveClient(mode, cutOnce(cuts));

			const reply = await served.api.feed.get();

			expect(await collectCutting(framesOf(reply), cuts.cut)).toEqual([
				{ data: 1, event: "message", id: "1" },
				{ data: "after 1", event: "message", id: "1" },
				{
					data: {
						content: { resumed: true },
						status: 200,
						success: true,
					},
					event: "return",
					id: "1",
				},
			]);
		});

		it("should reconnect without last-event-id when no frame had an id and keep a live signal", async () => {
			const cuts = cutter();
			const seen: (null | string)[] = [];

			await using served = serveClient(
				mode,
				new Module()
					.middleware(({ request }, next) => {
						seen.push(request.raw.headers.get("last-event-id"));

						return seen.length === 1
							? ok(cuts.response("retry: 1\ndata: 1\n\n"))
							: next();
					})
					.sse("GET", "/feed", async function* () {
						yield { data: 2 };
					}),
			);

			const controller = new AbortController();
			const reply = await served.api.feed.get({
				signal: controller.signal,
			});

			expect(await collectCutting(framesOf(reply), cuts.cut)).toEqual([
				{ data: 1, event: "message", id: "" },
				{ data: 2, event: "message", id: "" },
				{ data: undefined, event: "return", id: "" },
			]);
			expect(seen).toEqual([null, null]);
		});

		it("should retry the reconnection after a network error, backing off", async () => {
			const cuts = cutter();

			await using served = serveClient(mode, cutOnce(cuts));

			const target = (mode === "url" ? globalThis : served.app) as {
				fetch: (request: Request) => Promise<Response>;
			};
			const original = target.fetch.bind(target);

			let resumes = 0;

			const spy = spyOn(target, "fetch").mockImplementation(
				async (request) => {
					if (request.headers.has("last-event-id")) {
						resumes++;

						if (resumes === 1) {
							throw new TypeError("network down");
						}
					}

					return original(request);
				},
			);

			try {
				using waits = recordWaits();

				const reply = await served.api.feed.get();

				expect(await collectCutting(framesOf(reply), cuts.cut)).toEqual(
					[
						{ data: 1, event: "message", id: "1" },
						{ data: "after 1", event: "message", id: "1" },
						{
							data: {
								content: { resumed: true },
								status: 200,
								success: true,
							},
							event: "return",
							id: "1",
						},
					],
				);
				expect(resumes).toBe(2);
				expect(waits.delays).toEqual([1, 250]);
			} finally {
				spy.mockRestore();
			}
		});

		it.each([
			["a 204", () => ok(undefined), undefined, 204],
			["a 400", () => fail("bad", { status: 400 }), "bad", 400],
			["a 401", () => fail("gone", { status: 401 }), "gone", 401],
			["another content-type", () => ok("plain text"), "plain text", 200],
			[
				"an unhandled error",
				() => {
					throw new Error("boom");
				},
				undefined,
				500,
			],
		])(
			"should end with the reply of a reconnection that answers %s",
			async (_name, answer, content, status) => {
				const cuts = cutter();

				let hits = 0;

				await using served = serveClient(
					mode,
					new Module()
						.middleware(({ request }, next) => {
							hits++;

							return request.raw.headers.get("last-event-id") ===
								null
								? next()
								: answer();
						})
						.route("GET", "/feed", () =>
							ok(cuts.response("id: 1\nretry: 1\ndata: 1\n\n")),
						),
				);

				const reply = await served.api.feed.get();
				const frames = await collectCutting(framesOf(reply), cuts.cut);

				expect(frames).toEqual([
					{ data: 1, event: "message", id: "1" },
					{
						data: {
							content,
							raw: expect.any(Response) as unknown,
							status,
							success: status < 400,
						},
						event: "return",
						id: "1",
					},
				]);
				expect(
					(frames[1] as { data: { raw: Response } }).data.raw.status,
				).toBe(status);
				expect(hits).toBe(2);
			},
		);

		it("should not abort the request signal of a reconnection that ends the stream with a plain reply", async () => {
			const cuts = cutter();
			const signals: AbortSignal[] = [];

			await using served = serveClient(
				mode,
				new Module()
					.middleware(({ request }, next) => {
						signals.push(request.raw.signal);

						return signals.length === 1
							? next()
							: fail("gone", { status: 410 });
					})
					.route("GET", "/feed", () =>
						ok(cuts.response("id: 1\nretry: 1\ndata: 1\n\n")),
					),
			);

			const reply = await served.api.feed.get();
			const frames = await collectCutting(framesOf(reply), cuts.cut);

			expect(frames).toEqual([
				{ data: 1, event: "message", id: "1" },
				{
					data: {
						content: "gone",
						raw: expect.any(Response) as unknown,
						status: 410,
						success: false,
					},
					event: "return",
					id: "1",
				},
			]);
			expect([signals.length, signals[1]?.aborted]).toEqual([2, false]);
		});

		it("should not reconnect a cut POST", async () => {
			const cuts = cutter();

			let hits = 0;

			await using served = serveClient(
				mode,
				new Module().route("POST", "/feed", () => {
					hits++;

					return ok(cuts.response("retry: 1\ndata: 1\n\n"));
				}),
			);

			const reply = await served.api.feed.post();
			const iterator = framesOf(reply)[Symbol.asyncIterator]();

			expect(await iterator.next()).toEqual({
				done: false,
				value: { data: 1, event: "message", id: "" },
			});

			const pending = iterator.next();

			cuts.cut();

			const error = await rejection(pending);

			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).not.toBe(ENDED);
			expect(hits).toBe(1);
		});

		it("should send a non-Latin1 last event id as its UTF-8 bytes", async () => {
			const cuts = cutter();
			const received: string[] = [];

			await using served = serveClient(
				mode,
				new Module()
					.middleware(({ request }, next) =>
						request.raw.headers.get("last-event-id") === null
							? ok(
									cuts.response(
										"id: 日本\nretry: 1\ndata: 1\n\n",
									),
								)
							: next(),
					)
					.sse("GET", "/feed", async function* ({ request }) {
						received.push(
							decodeBytes(
								request.raw.headers.get("last-event-id"),
							),
						);

						yield { data: 2 };
					}),
			);

			const reply = await served.api.feed.get();

			expect(await collectCutting(framesOf(reply), cuts.cut)).toEqual([
				{ data: 1, event: "message", id: "日本" },
				{ data: 2, event: "message", id: "日本" },
				{ data: undefined, event: "return", id: "日本" },
			]);
			expect(received).toEqual(["日本"]);
		});

		it.each(["sync", "async"])(
			"should call a %s init function again on every reconnection",
			async (kind) => {
				const cuts = cutter();
				const tokens: (null | string)[] = [];

				let calls = 0;

				const init = (): ReturnType<
					Extract<ClientInit, () => unknown>
				> => {
					calls++;

					const value = {
						headers: { authorization: `token-${calls}` },
					};

					return kind === "sync" ? value : Promise.resolve(value);
				};

				await using served = serveClient(
					mode,
					new Module().route("GET", "/feed", ({ request }) => {
						tokens.push(request.raw.headers.get("authorization"));

						return ok(
							tokens.length < 3
								? cuts.response(
										`id: ${tokens.length}\nretry: 1\ndata: 1\n\n`,
									)
								: eventStream("event: return\ndata: null\n\n"),
						);
					}),
					init,
				);

				const reply = await served.api.feed.get();

				expect(await collectCutting(framesOf(reply), cuts.cut)).toEqual(
					[
						{ data: 1, event: "message", id: "1" },
						{ data: 1, event: "message", id: "2" },
						{ data: undefined, event: "return", id: "2" },
					],
				);
				expect(tokens).toEqual(["token-1", "token-2", "token-3"]);
			},
		);

		it("should reject with the error of an init function that fails while reconnecting", async () => {
			const cuts = cutter();
			const boom = new Error("no token");

			let calls = 0;
			let hits = 0;

			await using served = serveClient(
				mode,
				new Module().route("GET", "/feed", () => {
					hits++;

					return ok(cuts.response("retry: 1\ndata: 1\n\n"));
				}),
				() => {
					calls++;

					if (calls > 1) {
						throw boom;
					}

					return {};
				},
			);

			const reply = await served.api.feed.get();

			expect(
				await rejection(collectCutting(framesOf(reply), cuts.cut)),
			).toBe(boom);
			expect(hits).toBe(1);
		});

		it("should run the server generator's finally on break", async () => {
			const cleaned = Promise.withResolvers<void>();

			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* () {
					try {
						for (let i = 0; ; i++) {
							yield { data: i };

							await Bun.sleep(1);
						}
					} finally {
						cleaned.resolve();
					}
				}),
			);

			const reply = await served.api.feed.get();
			const frames: unknown[] = [];

			for await (const frame of streamOf(reply)) {
				frames.push(frame);

				if (frames.length === 2) {
					break;
				}
			}

			await cleaned.promise;

			expect(frames).toEqual([
				{ data: 0, event: "message", id: "" },
				{ data: 1, event: "message", id: "" },
			]);
		});

		it.each([false, true])(
			"should abort the generator's request signal on break (call signal: %p)",
			async (withSignal) => {
				const aborted = Promise.withResolvers<boolean>();

				await using served = serveClient(
					mode,
					new Module().sse(
						"GET",
						"/feed",
						async function* ({ request }) {
							const { signal } = request.raw;

							yield { data: 1 };

							aborted.resolve(await abortOf(signal));
						},
					),
				);

				const controller = new AbortController();
				const reply = await served.api.feed.get(
					withSignal ? { signal: controller.signal } : undefined,
				);

				for await (const frame of streamOf(reply)) {
					expect(frame).toEqual({
						data: 1,
						event: "message",
						id: "",
					});

					break;
				}

				expect(await aborted.promise).toBe(true);
				expect(controller.signal.aborted).toBe(false);
			},
		);

		it("should not abort the generator's request signal after the stream ends with its return frame", async () => {
			let signal: AbortSignal | undefined;

			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* ({ request }) {
					signal = request.raw.signal;

					yield { data: 1 };

					return ok("done");
				}),
			);

			const reply = await served.api.feed.get();

			expect(await collectFrames(framesOf(reply))).toEqual([
				{ data: 1, event: "message", id: "" },
				{
					data: { content: "done", status: 200, success: true },
					event: "return",
					id: "",
				},
			]);
			expect(signal?.aborted).toBe(false);
		});

		it("should abort the generator's request signal with the call signal", async () => {
			const aborted = Promise.withResolvers<boolean>();
			const reason = new Error("stop");

			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* ({ request }) {
					const { signal } = request.raw;

					yield { data: 1 };

					aborted.resolve(await abortOf(signal));
				}),
			);

			const controller = new AbortController();
			const reply = await served.api.feed.get({
				signal: controller.signal,
			});
			const iterator = streamOf(reply)[Symbol.asyncIterator]();

			await iterator.next();

			const pending = iterator.next();

			controller.abort(reason);

			expect(await rejection(pending)).toBe(reason);
			expect(await aborted.promise).toBe(true);
		});

		it("should throw the signal reason when aborted in the middle of the stream", async () => {
			const reason = new Error("stop reading");
			const never = Promise.withResolvers<never>();

			await using served = serveClient(
				mode,
				new Module().sse("GET", "/feed", async function* () {
					yield { data: 1 };

					await never.promise;
				}),
			);

			const controller = new AbortController();
			const reply = await served.api.feed.get({
				signal: controller.signal,
			});
			const iterator = streamOf(reply)[Symbol.asyncIterator]();

			expect(await iterator.next()).toEqual({
				done: false,
				value: { data: 1, event: "message", id: "" },
			});

			const pending = iterator.next();

			controller.abort(reason);

			expect(await rejection(pending)).toBe(reason);
		});

		it("should throw the signal reason when aborted while waiting to reconnect", async () => {
			const cuts = cutter();
			const reason = new Error("stop waiting");
			const waiting = retryWaits(60_000);

			let hits = 0;

			await using served = serveClient(
				mode,
				new Module().route("GET", "/feed", () => {
					hits++;

					return ok(cuts.response("retry: 60000\ndata: 1\n\n"));
				}),
			);

			const controller = new AbortController();
			const reply = await served.api.feed.get({
				signal: controller.signal,
			});
			const iterator = framesOf(reply)[Symbol.asyncIterator]();

			await iterator.next();

			const pending = iterator.next();

			cuts.cut();
			await waiting;
			controller.abort(reason);

			expect(await rejection(pending)).toBe(reason);

			expect(hits).toBe(1);
		});
	});

	describe("with the app", () => {
		it("should let a stream nobody iterates be collected once the keep-alive ticked", async () => {
			const collected = Promise.withResolvers<void>();
			const registry = new FinalizationRegistry<void>(() => {
				collected.resolve();
			});
			const api = client(
				new Cudenix(
					new Module().sse("GET", "/feed", async function* () {
						const held = new Uint8Array(1024);

						registry.register(held);

						yield { data: held.length };
						yield { data: held.byteLength };
					}),
				),
			);

			const watch = spyOn(keepAlive, "watch");

			try {
				const reply = await api.feed.get();

				expect(reply.status).toBe(200);
				watch.mock.calls.at(-1)![0]();
			} finally {
				watch.mockRestore();
			}

			for (
				let i = 0;
				i < 100 && Bun.peek.status(collected.promise) === "pending";
				i++
			) {
				Bun.gc(true);
				await Promise.race([collected.promise, Bun.sleep(5)]);
			}

			expect(Bun.peek.status(collected.promise)).toBe("fulfilled");
		});
	});

	describe("with a hand-written server", () => {
		it("should parse CRLF, lone CR, split chunks, a BOM, comments and retry", async () => {
			await using raw = serveRaw(() =>
				eventStream(
					chunked([
						"﻿: comment\r\nid: a\r",
						"\nevent: tick\rretry: 5\r\nda",
						'ta: {"x"\n',
						"data: :1}\r\n\r",
						'\nevent: other\ndata: "two"\n\n',
						"event: return\ndata: null\n\n",
					]),
				),
			);

			const api = client<typeof rawShape>(raw.server.url.origin);
			const reply = await api.raw.get();

			expect(await collectFrames(streamOf(reply))).toEqual([
				{ data: { x: 1 }, event: "tick", id: "a" },
				{ data: "two", event: "other", id: "a" },
				{ data: undefined, event: "return", id: "a" },
			]);
		});

		it("should throw a SyntaxError for data that is not JSON without reconnecting", async () => {
			await using raw = serveRaw(() =>
				eventStream("retry: 1\ndata: 1\n\ndata: {oops\n\n"),
			);

			const api = client<typeof rawShape>(raw.server.url.origin);
			const reply = await api.raw.get();
			const iterator = streamOf(reply)[Symbol.asyncIterator]();

			expect(await iterator.next()).toEqual({
				done: false,
				value: { data: 1, event: "message", id: "" },
			});
			expect(await rejection(iterator.next())).toBeInstanceOf(
				SyntaxError,
			);
			expect(raw.requests.length).toBe(1);
		});

		it("should reconnect a cut stream with the last id and the call headers", async () => {
			const cuts = cutter(true);

			await using raw = serveRaw((request) =>
				request.headers.get("last-event-id") === null
					? cuts.response("retry: 1\nid: 9\ndata: 1\n\n")
					: eventStream(
							'data: 2\n\nevent: return\ndata: {"done":1}\n\n',
						),
			);

			const api = client<typeof rawShape>(raw.server.url.origin);
			const reply = await api.raw.get({ headers: { "x-keep": "1" } });

			expect(await collectCutting(streamOf(reply), cuts.cut)).toEqual([
				{ data: 1, event: "message", id: "9" },
				{ data: 2, event: "message", id: "9" },
				{ data: { done: 1 }, event: "return", id: "9" },
			]);
			expect(
				raw.requests.map((request) => [
					request.headers.get("last-event-id"),
					request.headers.get("x-keep"),
				]),
			).toEqual([
				[null, "1"],
				["9", "1"],
			]);
		});

		it.each(["GET", "POST"] as const)(
			"should not reconnect a %s stream that ends without a return frame",
			async (method) => {
				await using raw = serveRaw(() =>
					eventStream("retry: 1\nid: 1\ndata: 1\n\n"),
				);

				const api = client<typeof rawShape>(raw.server.url.origin);
				const reply = await (method === "GET"
					? api.raw.get()
					: api.raw.post());
				const frames: unknown[] = [];
				const error = await rejection(
					(async () => {
						for await (const frame of streamOf(reply)) {
							frames.push(frame);
						}
					})(),
				);

				expect(error).toBeInstanceOf(TypeError);
				expect((error as TypeError).message).toBe(ENDED);
				expect(frames).toEqual([
					{ data: 1, event: "message", id: "1" },
				]);
				expect(raw.requests.length).toBe(1);
			},
		);

		it("should retry a reconnection the network refuses, backing off", async () => {
			const cuts = cutter(true);
			const original = globalThis.fetch;
			const refused = Promise.withResolvers<void>();

			let calls = 0;

			await using raw = serveRaw((request) =>
				request.headers.get("last-event-id") === null
					? cuts.response("retry: 1\nid: 1\ndata: 1\n\n")
					: eventStream("event: return\ndata: null\n\n"),
			);

			const spy = spyOn(globalThis, "fetch").mockImplementation((async (
				request: Request,
			) => {
				calls++;

				if (calls === 2) {
					refused.resolve();

					return original(
						new Request("http://127.0.0.1:1/", request),
					);
				}

				return original(request);
			}) as typeof fetch);

			try {
				using waits = recordWaits();

				const api = client<typeof rawShape>(raw.server.url.origin);
				const reply = await api.raw.get();

				expect(await collectCutting(streamOf(reply), cuts.cut)).toEqual(
					[
						{ data: 1, event: "message", id: "1" },
						{ data: undefined, event: "return", id: "1" },
					],
				);
				await refused.promise;
				expect(calls).toBe(3);
				expect(waits.delays).toEqual([1, 250]);
			} finally {
				spy.mockRestore();
			}
		});
	});

	describe("readEventStream", () => {
		it("should throw that a stream without a return frame ended, without reconnecting", async () => {
			for (const reconnect of [undefined, reconnectWith(unreachable)]) {
				const frames: DecodedFrame[] = [];
				const error = await rejection(
					(async () => {
						for await (const frame of readEventStream(
							eventStream("retry: 1\ndata: 1\n\n"),
							undefined,
							reconnect,
							undefined,
						)) {
							frames.push(frame);
						}
					})(),
				);

				expect(error).toBeInstanceOf(TypeError);
				expect((error as TypeError).message).toBe(ENDED);
				expect(frames).toEqual([{ data: 1, event: "message", id: "" }]);
			}
		});

		it.each([
			["without reconnecting", undefined],
			["even when it could reconnect", reconnectWith(unreachable)],
		])(
			"should end with an unhandled error frame for the 500 frame a failing server writes, %s",
			async (_, reconnect) => {
				const response = eventStream(`id: 4\ndata: 1\n\n${FAILED}`);

				expect(
					await collectFrames(
						readEventStream(
							response,
							undefined,
							reconnect,
							undefined,
						),
					),
				).toEqual([
					{ data: 1, event: "message", id: "4" },
					{
						data: {
							content: undefined,
							raw: response,
							status: 500,
							success: false,
						},
						event: "return",
						id: "4",
					},
				]);
			},
		);

		it.each([
			'{"content":"x","status":500,"success":false}',
			'{"status":500,"success":true}',
			'{"status":501,"success":false}',
			"[500]",
			'"failed"',
		])(
			"should keep the return frame %s as the server wrote it",
			async (data) => {
				expect(
					await collectFrames(
						readEventStream(
							eventStream(`event: return\ndata: ${data}\n\n`),
							undefined,
							undefined,
							undefined,
						),
					),
				).toEqual([
					{
						data: JSON.parse(data) as unknown,
						event: "return",
						id: "",
					},
				]);
			},
		);

		it.each([
			[
				"drop it after the server resets the id",
				"retry: 1\nid: 9\ndata: 1\n\nid\ndata: 2\n\n",
				[
					{ data: 1, event: "message", id: "9" },
					{ data: 2, event: "message", id: "" },
				],
				null,
			],
			[
				"keep it while the server sends no id",
				"retry: 1\ndata: 1\n\n",
				[{ data: 1, event: "message", id: "5" }],
				"5",
			],
		] as const)(
			"should start from the last-event-id of the first request and %s",
			async (_, text, frames, resumed) => {
				const seen: (null | string)[] = [];
				const reconnect = reconnectWith(
					(request) => {
						seen.push(request.headers.get("last-event-id"));

						return eventStream("event: return\ndata: null\n\n");
					},
					{ headers: { "last-event-id": "5" }, method: "GET" },
				);

				using waits = recordWaits();

				expect(
					await collectFrames(
						readEventStream(
							eventStream(failing([text])),
							undefined,
							reconnect,
							undefined,
						),
					),
				).toEqual([
					...frames,
					{ data: undefined, event: "return", id: resumed ?? "" },
				]);
				expect(seen).toEqual([resumed]);
				expect(waits.delays).toEqual([1]);
			},
		);

		it.each([
			[
				0,
				30_000,
				[0, 250, 500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000],
			],
			[
				400,
				30_000,
				[
					400, 400, 800, 1600, 3200, 6400, 12_800, 25_600, 30_000,
					30_000,
				],
			],
			[
				40_000,
				40_000,
				[
					40_000, 40_000, 40_000, 40_000, 40_000, 40_000, 40_000,
					40_000, 40_000, 40_000,
				],
			],
		])(
			"should back off from a retry of %p ms up to %p ms while reconnections fail",
			async (retry, _, delays) => {
				let calls = 0;

				const reconnect = reconnectWith(() => {
					calls++;

					if (calls < delays.length) {
						throw new TypeError("network down");
					}

					return eventStream("event: return\ndata: null\n\n");
				});

				using waits = recordWaits();

				await collectFrames(
					readEventStream(
						eventStream(failing([`retry: ${retry}\ndata: 1\n\n`])),
						undefined,
						reconnect,
						undefined,
					),
				);

				expect(waits.delays).toEqual(delays);
			},
		);

		it("should wait the server retry again once a reconnection opens a stream", async () => {
			let calls = 0;

			const reconnect = reconnectWith(() => {
				calls++;

				if (calls === 1 || calls === 3 || calls === 4) {
					throw new TypeError("network down");
				}

				return calls === 2
					? eventStream(failing(["data: 2\n\n"]))
					: eventStream("event: return\ndata: null\n\n");
			});

			using waits = recordWaits();

			await collectFrames(
				readEventStream(
					eventStream(failing(["retry: 0\ndata: 1\n\n"])),
					undefined,
					reconnect,
					undefined,
				),
			);

			expect(waits.delays).toEqual([0, 250, 0, 250, 500]);
			expect(calls).toBe(5);
		});

		it("should throw a read error when it cannot reconnect", async () => {
			const frames: DecodedFrame[] = [];

			expect(
				await rejection(
					(async () => {
						for await (const frame of readEventStream(
							eventStream(failing(["data: 1\n\n"])),
							undefined,
							undefined,
							undefined,
						)) {
							frames.push(frame);
						}
					})(),
				),
			).toBe(CUT);
			expect(frames).toEqual([{ data: 1, event: "message", id: "" }]);
		});

		it("should reconnect after a read error with the last id and the server retry", async () => {
			const seen: Request[] = [];
			const reconnect = reconnectWith(
				(request) => {
					seen.push(request);

					return eventStream("event: return\ndata: 2\n\n");
				},
				{ headers: { "x-a": "1" }, method: "GET" },
			);

			using waits = recordWaits();

			expect(
				await collectFrames(
					readEventStream(
						eventStream(failing(["retry: 1\nid: 5\ndata: 1\n\n"])),
						undefined,
						reconnect,
						undefined,
					),
				),
			).toEqual([
				{ data: 1, event: "message", id: "5" },
				{ data: 2, event: "return", id: "5" },
			]);
			expect(waits.delays).toEqual([1]);
			expect(seen.map((request) => request.url)).toEqual([
				"http://localhost/feed",
			]);
			expect(seen[0]!.headers.get("last-event-id")).toBe("5");
			expect(seen[0]!.headers.get("x-a")).toBe("1");
		});

		it("should wait 3000 ms before a reconnection when the server sent no retry", async () => {
			using waits = recordWaits();

			await collectFrames(
				readEventStream(
					eventStream(failing(["data: 1\n\n"])),
					undefined,
					reconnectWith(() =>
						eventStream("event: return\ndata: null\n\n"),
					),
					undefined,
				),
			);

			expect(waits.delays).toEqual([3000]);
		});

		it.each([
			["2147483648", MAX_DELAY],
			["99999999999999999999999", MAX_DELAY],
			["2147483646", 2_147_483_646],
		])(
			"should clamp a retry of %s ms to the longest timer delay",
			async (retry, delay) => {
				using waits = recordWaits();

				await collectFrames(
					readEventStream(
						eventStream(failing([`retry: ${retry}\ndata: 1\n\n`])),
						undefined,
						reconnectWith(() =>
							eventStream("event: return\ndata: null\n\n"),
						),
						undefined,
					),
				);

				expect(waits.delays).toEqual([delay]);
			},
		);

		it("should end with the reply of a reconnection that is not an event stream", async () => {
			const answer = Response.json({ a: 1 }, { status: 404 });

			expect(
				await collectFrames(
					readEventStream(
						eventStream(failing(["retry: 1\ndata: 1\n\n"])),
						undefined,
						reconnectWith(() => answer),
						undefined,
					),
				),
			).toEqual([
				{ data: 1, event: "message", id: "" },
				{
					data: {
						content: { a: 1 },
						raw: answer,
						status: 404,
						success: false,
					},
					event: "return",
					id: "",
				},
			]);
			expect(answer.bodyUsed).toBe(true);
		});

		it("should end with the reply of a reconnection with a null body", async () => {
			let calls = 0;

			const reconnect = reconnectWith(() => {
				calls++;

				return new Response(null, { headers: EVENT_STREAM });
			});
			const frames = await collectFrames(
				readEventStream(
					eventStream(failing(["retry: 1\nid: 3\ndata: 1\n\n"])),
					undefined,
					reconnect,
					undefined,
				),
			);

			expect(frames).toEqual([
				{ data: 1, event: "message", id: "3" },
				{
					data: {
						content: undefined,
						raw: expect.any(Response) as unknown,
						status: 200,
						success: true,
					},
					event: "return",
					id: "3",
				},
			]);
			expect(calls).toBe(1);
		});

		it("should encode a non-Latin1 last event id as its UTF-8 bytes", async () => {
			const ids: (null | string)[] = [];

			await collectFrames(
				readEventStream(
					eventStream(failing(["retry: 1\nid: é日\ndata: 1\n\n"])),
					undefined,
					reconnectWith((request) => {
						ids.push(request.headers.get("last-event-id"));

						return eventStream("event: return\ndata: null\n\n");
					}),
					undefined,
				),
			);

			expect(ids).toEqual(["\u00C3\u00A9\u00E6\u0097\u00A5"]);
			expect(decodeBytes(ids[0]!)).toBe("é日");
		});

		it.each(["é", "naïve", "ÿ"])(
			"should encode a non-ASCII Latin1 last event id %j as its UTF-8 bytes like EventSource",
			async (id) => {
				const ids: (null | string)[] = [];

				await collectFrames(
					readEventStream(
						eventStream(
							failing([`retry: 1\nid: ${id}\ndata: 1\n\n`]),
						),
						undefined,
						reconnectWith((request) => {
							ids.push(request.headers.get("last-event-id"));

							return eventStream("event: return\ndata: null\n\n");
						}),
						undefined,
					),
				);

				expect(decodeBytes(ids[0]!)).toBe(id);
			},
		);

		it("should reject with the error of a rebuild that fails, without sending", async () => {
			const boom = new Error("no token");

			expect(
				await rejection(
					collectFrames(
						readEventStream(
							eventStream(failing(["retry: 1\ndata: 1\n\n"])),
							undefined,
							reconnectWith(
								unreachable,
								{ method: "GET" },
								() => {
									throw boom;
								},
							),
							undefined,
						),
					),
				),
			).toBe(boom);
		});

		it("should tie reconnections to the owner signal and leave the owner alone when the stream ends with a return frame", async () => {
			const owned = new AbortController();
			const user = new AbortController();
			const signals: AbortSignal[] = [];

			let aborts = 0;

			const owner: StreamOwner = {
				abort(): void {
					aborts++;
					owned.abort();
				},
				signal: owned.signal,
			};

			for (const init of [
				{ method: "GET" },
				{ method: "GET", signal: user.signal },
			]) {
				await collectFrames(
					readEventStream(
						eventStream(failing(["retry: 1\ndata: 1\n\n"])),
						undefined,
						reconnectWith((request, sent) => {
							signals.push(request.signal);

							expect(sent.signal ?? undefined).toBe(init.signal);

							return eventStream("event: return\ndata: null\n\n");
						}, init),
						owner,
					),
				);
			}

			expect(aborts).toBe(0);
			expect(signals.map((signal) => signal.aborted)).toEqual([
				false,
				false,
			]);

			owned.abort();

			expect(signals.map((signal) => signal.aborted)).toEqual([
				true,
				true,
			]);
		});

		it.each([
			["a break", "retry: 1\ndata: 1\n\ndata: 2\n\n", true],
			["a frame that is not JSON", "data: {\n\n", false],
			[
				"a reconnection whose body cannot be parsed",
				"retry: 1\ndata: 1\n\n",
				false,
			],
		] as const)(
			"should abort the owner after %s",
			async (_, chunk, stop) => {
				let aborts = 0;

				const owner: StreamOwner = {
					abort(): void {
						aborts++;
					},
					signal: new AbortController().signal,
				};
				const iterator = readEventStream(
					eventStream(failing([chunk])),
					undefined,
					reconnectWith(
						() =>
							new Response("{oops", {
								headers: { "content-type": "application/json" },
								status: 400,
							}),
					),
					owner,
				);

				if (stop) {
					await iterator.next();
					await iterator.return(undefined);
				} else {
					await rejection(collectFrames(iterator));
				}

				expect(aborts).toBe(1);
			},
		);

		it("should throw the signal reason when the signal aborts a reconnection", async () => {
			const controller = new AbortController();
			const reason = new Error("stop reconnecting");
			const iterator = readEventStream(
				eventStream(failing(["retry: 1\ndata: 1\n\n"])),
				controller.signal,
				reconnectWith(() => {
					controller.abort(reason);

					throw new DOMException("aborted", "AbortError");
				}),
				undefined,
			);

			await iterator.next();

			expect(await rejection(iterator.next())).toBe(reason);
		});

		it("should throw the signal reason when the read fails before the abort reaches it", async () => {
			const controller = new AbortController();
			const reason = new Error("stop");
			const gate = Promise.withResolvers<void>();

			let reads = 0;

			const body = new ReadableStream<Uint8Array>({
				async pull(stream): Promise<void> {
					reads++;

					if (reads === 1) {
						stream.enqueue(ENCODER.encode("data: 1\n\n"));

						return;
					}

					await gate.promise;
					stream.error(new DOMException("aborted", "AbortError"));
					controller.abort(reason);
				},
			});
			const iterator = readEventStream(
				eventStream(body),
				controller.signal,
				undefined,
				undefined,
			);

			await iterator.next();

			const pending = iterator.next();

			gate.resolve();

			expect(await rejection(pending)).toBe(reason);
		});
	});
});
