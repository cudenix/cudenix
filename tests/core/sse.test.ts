import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	mock,
	spyOn,
} from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, on } from "node:events";
import { rmSync } from "node:fs";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { type AnyFail, type AnyOk, fail, ok } from "@/core/reply";
import type { SSEGenerator } from "@/core/route";
import { BUN_IDLE_TIMEOUT, LISTEN_SERVERS } from "@/core/servers";
import {
	encodeFirst,
	endedStream,
	keepAlive,
	keepAliveFor,
	serveStream,
	type SettleReturn,
	stream,
	unixKeepAliveInterval,
} from "@/core/sse";
import { client } from "@/ecosystem/client/client";
import { IN_MEMORY_REQUESTS } from "@/utils/requests/in-memory-requests";
import { parseEventStream } from "@/utils/sse/parse-event-stream";
import type { Ticker } from "@/utils/timers/create-ticker";
import type { AnySSEFrame } from "@/utils/types/sse-frame";

import { builtAtImport } from "../helpers/built-at-import";
import { schema } from "../helpers/schema";
import { serveApp } from "../helpers/serve-app";
import { socketPath } from "../helpers/socket-path";
import { tick } from "../helpers/tick";
import { withBoundary } from "../helpers/with-boundary";

interface FakeServer {
	readonly server: Bun.Server<unknown>;
	readonly timeouts: number[];
}

type Fetch = (path: `/${string}`, init?: RequestInit) => Promise<Response>;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const RETURN_NULL = "event: return\ndata: null\n\n";
const FAILED = 'event: return\ndata: {"status":500,"success":false}\n\n';
const THROWN = new Error("thrown");

let errors: Mock<typeof console.error>;

const settleMicrotasks = async (): Promise<void> => {
	for (let i = 0; i < 20; i++) {
		await tick();
	}
};

const fakeServer = (): FakeServer => {
	const timeouts: number[] = [];

	return {
		server: {
			timeout: (_request: Request, seconds: number): void => {
				timeouts.push(seconds);
			},
		} as unknown as Bun.Server<unknown>,
		timeouts,
	};
};

const closesWhenIdle = async (
	address: { port: number } | { unix: string },
	target: string,
	within: number,
): Promise<{ closed: boolean; received: string }> => {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	const socket: Bun.SocketHandler<undefined> = {
		close(): void {
			resolve(true);
		},
		data(_socket, chunk): void {
			received += chunk.toString();
		},
	};
	let received = "";

	const connection = await ("unix" in address
		? Bun.connect({ socket, unix: address.unix })
		: Bun.connect({ hostname: "127.0.0.1", port: address.port, socket }));

	connection.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\n\r\n`);

	const timer = setTimeout(() => {
		resolve(false);
	}, within);
	const closed = await promise;

	clearTimeout(timer);
	connection.end();

	return { closed, received };
};

const inMemory = (module: AnyModule): Fetch => {
	const app = new Cudenix(module);

	return async (path, init) =>
		app.fetch(new Request(`http://localhost${path}`, init));
};

const decode = (result: {
	done?: boolean | undefined;
	value?: Uint8Array | undefined;
}): string => (result.done === true ? "<done>" : DECODER.decode(result.value));

const encode = (text: string): Uint8Array => ENCODER.encode(text);

const passThrough = (
	value: AnyFail | AnyOk | void,
): AnyFail | AnyOk | undefined => value as AnyFail | AnyOk | undefined;

const leading = (iterator: SSEGenerator): SSEGenerator =>
	(async function* () {
		yield { data: 1 };

		return yield* iterator;
	})();

const open = async (
	iterator: SSEGenerator,
	first: Uint8Array,
	settle: SettleReturn,
	release: () => void,
	served: Ticker | undefined,
): Promise<ReadableStream<Uint8Array>> => {
	if (served === undefined) {
		return stream(iterator, first, settle, release, undefined);
	}

	const placed = Promise.withResolvers<ReadableStream<Uint8Array>>();

	void serveStream(
		leading(iterator),
		settle,
		release,
		served,
		undefined,
		(_, opening) => {
			opening(first);
		},
		placed.resolve,
	);

	return placed.promise;
};

const openReader = async (...args: Parameters<typeof open>) => {
	const body = await open(...args);

	return body.getReader();
};

const idle = (gate: Promise<void>): SSEGenerator<AnySSEFrame, void> =>
	(async function* () {
		await gate;

		yield { data: 2 };
	})();

const twoFrames = async function* (): SSEGenerator<
	{ data: string },
	undefined
> {
	yield { data: "v1" };
	yield { data: "v2" };
};

const feed = async function* ({
	request,
}: {
	request: { params: { room: string } };
}): SSEGenerator<{ data: string }, undefined> {
	yield { data: request.params.room };
};

const keep = (): void => undefined;

const throwsNow = (): string => {
	throw THROWN;
};

const throwsLater = async (): Promise<string> => {
	await Bun.sleep(0);

	throw THROWN;
};

const zero = (request: Request, server: Bun.Server<unknown>): Response => {
	server.timeout(request, 0);

	return new Response("ok");
};

const serve = <const Routes extends AnyModule>(
	mode: "app" | "url",
	module: Routes,
) => {
	const app = new Cudenix(module);
	const unix = socketPath();

	if (mode === "url") {
		app.listen({ unix });
	}

	return {
		api:
			mode === "url"
				? client<typeof app>("http://localhost", { unix })
				: client(app),
		async [Symbol.asyncDispose](): Promise<void> {
			await app.server?.stop(true);
			rmSync(unix, { force: true });
		},
	};
};

const gated = (gate: Promise<void>) =>
	new Module()
		.sse("GET", "/fail", async function* () {
			await gate;

			if (THROWN instanceof Error) {
				return fail("denied", { status: 401 });
			}

			yield { data: 1 };
		})
		.sse("GET", "/throw", async function* () {
			await gate;

			if (THROWN instanceof Error) {
				throw THROWN;
			}

			yield { data: 1 };
		})
		.sse("GET", "/frame", async function* () {
			await gate;

			yield { data: 1 };
		});

const windowed = (module: AnyModule) => {
	const { server, timeouts } = fakeServer();
	const ticker = keepAliveFor(server);
	const watch = spyOn(ticker, "watch").mockReturnValue(undefined);
	const unwatch = spyOn(ticker, "unwatch").mockReturnValue(undefined);
	const app = new Cudenix(module);

	return {
		fetch: (path: `/${string}`, method = "GET", signal?: AbortSignal) =>
			app.fetch(
				new Request(`http://localhost${path}`, {
					method,
					signal: signal ?? null,
				}),
				server,
			),
		[Symbol.dispose](): void {
			watch.mockRestore();
			unwatch.mockRestore();
		},
		tick: (): void => {
			watch.mock.calls.at(-1)![0]();
		},
		timeouts,
		unwatch,
		watch,
	};
};

const windowedInMemory = (module: AnyModule) => {
	const watch = spyOn(keepAlive, "watch").mockReturnValue(undefined);
	const unwatch = spyOn(keepAlive, "unwatch").mockReturnValue(undefined);
	const app = new Cudenix(module);

	return {
		fetch: (path: `/${string}`) =>
			Promise.resolve(app.fetch(new Request(`http://localhost${path}`))),
		[Symbol.dispose](): void {
			watch.mockRestore();
			unwatch.mockRestore();
		},
		tick: (): void => {
			watch.mock.calls.at(-1)![0]();
		},
	};
};

const lateFrames = (gate: Promise<void>, cleaned: () => void) =>
	new Module().sse("GET", "/a", async function* () {
		try {
			await gate;

			yield { data: 1 };
			yield { data: 2 };
			yield { data: 3 };
		} finally {
			cleaned();
		}
	});

describe("core/sse", () => {
	beforeEach(() => {
		errors = spyOn(console, "error").mockReturnValue(undefined);
	});

	afterEach(() => {
		errors.mockRestore();
	});

	it("should build no encoder, ticker table, or opening set at import, leaving only the shared keep-alive ticker to an app that never streams", () => {
		expect(
			builtAtImport("src/core/sse.ts", [
				"Map",
				"Set",
				"TextEncoder",
				"WeakMap",
			]),
		).toEqual({ Map: 0, Set: 1, TextEncoder: 0, WeakMap: 0 });
	});

	it("should open the window of the first stream of a process when it is an in-memory one that waits", async () => {
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { keepAlive } from "@/core/sse";
const beats = [];
keepAlive.watch = (beat) => { beats.push(beat); };
keepAlive.unwatch = () => undefined;
const gate = Promise.withResolvers();
const app = new Cudenix(new Module().sse("GET", "/a", async function* () { await gate.promise; yield { data: 1 }; }));
const pending = app.fetch(new Request("http://localhost/a"));
for (let i = 0; i < 20; i++) await null;
beats[0]();
beats[0]();
const reader = (await pending).body.getReader();
const decoder = new TextDecoder();
const first = await reader.read();
gate.resolve();
let rest = "";
for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decoder.decode(chunk.value);
process.stdout.write(JSON.stringify([decoder.decode(first.value), rest, beats.length]));`,
			],
			{ cwd: `${import.meta.dir}/../..`, stderr: "pipe", stdout: "pipe" },
		);
		const [output, logged, code] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);

		expect([code, logged]).toEqual([0, ""]);
		expect(JSON.parse(output)).toEqual([
			":\n\n",
			`data: 1\n\n${RETURN_NULL}`,
			2,
		]);
	});

	describe("response shape", () => {
		it("should answer 200 with text/event-stream, no-cache and no connection header in memory", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1 };
				}),
			)("/a");

			expect(result.status).toBe(200);
			expect(result.headers.get("content-type")).toBe(
				"text/event-stream",
			);
			expect(result.headers.get("cache-control")).toBe("no-cache");
			expect(result.headers.get("connection")).toBeNull();
			expect(await result.text()).toBe(`data: 1\n\n${RETURN_NULL}`);
		});

		it("should answer the same stream over the network", async () => {
			await using server = serveApp(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1 };
				}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(result.headers.get("content-type")).toBe(
				"text/event-stream",
			);
			expect(result.headers.get("cache-control")).toBe("no-cache");
			expect(await result.text()).toBe(`data: 1\n\n${RETURN_NULL}`);
		});

		it("should send the headers and cookies the generator sets before its first yield", async () => {
			await using server = serveApp(
				new Module().sse("GET", "/a", async function* ({ response }) {
					response.headers.set("x-room", "a");
					response.cookies.set("seen", "1");

					yield { data: 1 };
				}),
			);

			const result = await server.fetch("/a");

			expect(result.headers.get("x-room")).toBe("a");
			expect(result.headers.get("set-cookie")).toStartWith("seen=1");
			expect(await result.text()).toBe(`data: 1\n\n${RETURN_NULL}`);
		});

		it("should send x-accel-buffering set by a middleware", async () => {
			const result = await inMemory(
				new Module()
					.middleware(({ response }, next) => {
						response.headers.set("x-accel-buffering", "no");

						return next();
					})
					.sse("GET", "/a", async function* () {
						yield { data: 1 };
					}),
			)("/a");

			expect(result.headers.get("x-accel-buffering")).toBe("no");
			expect(result.headers.get("content-type")).toBe(
				"text/event-stream",
			);
		});

		it("should keep a content-type staged before the first yield", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* ({ response }) {
					response.headers.set(
						"content-type",
						"text/event-stream;charset=utf-8",
					);

					yield { data: 1 };
				}),
			)("/a");

			expect(result.headers.get("content-type")).toBe(
				"text/event-stream;charset=utf-8",
			);
		});
	});

	describe("frames", () => {
		it("should write data as JSON with its event, id and retry fields", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					yield { data: { a: 1 } };
					yield { data: "x", event: "tick", id: "7", retry: 1500.9 };
					yield { data: 42 };
					yield { data: "42" };

					return ok({ total: 4 });
				}),
			)("/a");

			expect(await result.text()).toBe(
				'data: {"a":1}\n\nid: 7\nevent: tick\nretry: 1500\ndata: "x"\n\ndata: 42\n\ndata: "42"\n\nevent: return\ndata: {"content":{"total":4},"status":200,"success":true}\n\n',
			);
		});

		it("should end with a null return frame when the generator returns nothing", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1 };
				}),
			)("/a");

			expect(await result.text()).toBe(`data: 1\n\n${RETURN_NULL}`);
		});

		it("should write a fail returned after the first yield as the return frame", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1 };

					return fail("gone", { status: 410 });
				}),
			)("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe(
				'data: 1\n\nevent: return\ndata: {"content":"gone","status":410,"success":false}\n\n',
			);
		});

		it.each([
			["sync", () => ok(() => 5)],
			[
				"async",
				() =>
					ok(async () => {
						await tick();

						return 5;
					}),
			],
		] as const)(
			"should resolve %s deferred content of the return value",
			async (_, reply) => {
				const result = await inMemory(
					new Module().sse("GET", "/a", async function* () {
						yield { data: 1 };

						return reply();
					}),
				)("/a");

				expect(await result.text()).toBe(
					'data: 1\n\nevent: return\ndata: {"content":5,"status":200,"success":true}\n\n',
				);
			},
		);

		it("should open a stream with only the return frame for an ok returned before the first yield", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* ({ request }) {
					if (request.raw.method === "GET") {
						return ok({ snapshot: [1, 2] });
					}

					yield { data: 1 };
				}),
			)("/a");

			expect(result.status).toBe(200);
			expect(result.headers.get("content-type")).toBe(
				"text/event-stream",
			);
			expect(await result.text()).toBe(
				'event: return\ndata: {"content":{"snapshot":[1,2]},"status":200,"success":true}\n\n',
			);
		});

		it("should open a stream with only a null return frame for a generator that ends before its first yield", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* ({ request }) {
					if (request.raw.method !== "GET") {
						yield { data: 1 };
					}
				}),
			)("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe(RETURN_NULL);
		});

		it("should not let a data string or an id inject fields or frames", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					yield { data: "a\n\nevent: x\ndata: 1", id: "1\nevent: y" };
					yield { data: "b\r\nretry: 1", event: "t" };
				}),
			)("/a");
			const state = { lastEventId: "", retry: 3000 };
			const frames = [];

			for await (const frame of parseEventStream(result.body!, state)) {
				frames.push(frame);
			}

			expect(frames).toEqual([
				{
					data: String.raw`"a\n\nevent: x\ndata: 1"`,
					event: "message",
					id: "1event: y",
				},
				{
					data: String.raw`"b\r\nretry: 1"`,
					event: "t",
					id: "1event: y",
				},
				{ data: "null", event: "return", id: "1event: y" },
			]);
			expect(state.retry).toBe(3000);
		});
	});

	describe("before the first yield", () => {
		it("should answer a fail returned before the first yield as a typed HTTP reply in memory and over the network", async () => {
			const module = new Module().sse(
				"GET",
				"/a",
				async function* ({ request }) {
					if (request.raw.headers.get("authorization") === null) {
						return fail(
							{ reason: "unauthorized" },
							{ status: 401 },
						);
					}

					yield { data: 1 };
				},
			);

			await using server = serveApp(module);

			for (const result of [
				await inMemory(module)("/a"),
				await server.fetch("/a"),
			]) {
				expect(result.status).toBe(401);
				expect(result.headers.get("content-type")).toStartWith(
					"application/json",
				);
				expect(await result.json()).toEqual({ reason: "unauthorized" });
			}
		});

		it("should validate a fail returned before the first yield", async () => {
			const result = await inMemory(
				new Module().sse(
					"GET",
					"/a",
					async function* ({ request }) {
						if (request.raw.method === "GET") {
							return fail("missing", { status: 404 });
						}

						yield { data: 1 };
					},
					{
						validator: {
							response: {
								404: schema({
									map: (value: string) => `${value}!`,
								}),
							},
						},
					},
				),
			)("/a");

			expect(result.status).toBe(404);
			expect(await result.text()).toBe("missing!");
		});

		it("should hand a throw to the boundary and run the generator's finally", async () => {
			const caught: unknown[] = [];
			let cleaned = 0;

			const result = await inMemory(
				withBoundary(new Module(), caught).sse(
					"GET",
					"/a",
					async function* ({ request }) {
						try {
							if (request.raw.method === "GET") {
								throw THROWN;
							}

							yield { data: 1 };
						} finally {
							cleaned++;
						}
					},
				),
			)("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("boom");
			expect(caught).toEqual([THROWN]);
			expect(cleaned).toBe(1);
			expect(errors).toHaveBeenCalledTimes(0);
		});

		it("should answer an empty 500 for a throw without a boundary and log it once", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/a", async function* ({ request }) {
					if (request.raw.method === "GET") {
						throw THROWN;
					}

					yield { data: 1 };
				}),
			)("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("");
			expect(errors).toHaveBeenCalledTimes(1);
			expect(errors).toHaveBeenCalledWith(THROWN);
		});

		it.each([
			["a bigint", { data: 1n }, TypeError],
			[
				"the reserved return event",
				{ data: 1, event: "return" },
				TypeError,
			],
			["an empty event", { data: 1, event: "" }, TypeError],
			[
				"an event with a line break",
				{ data: 1, event: "t\n\ndata: z" },
				TypeError,
			],
		] as const)(
			"should hand a first frame with %s to the boundary and run the finally",
			async (_, frame, kind) => {
				const caught: unknown[] = [];
				let cleaned = 0;

				const result = await inMemory(
					// @ts-expect-error
					withBoundary(new Module(), caught).sse(
						"GET",
						"/a",
						async function* () {
							try {
								yield frame;
								yield { data: "unreached" };
							} finally {
								cleaned++;
							}
						},
					),
				)("/a");

				expect(result.status).toBe(500);
				expect(caught).toHaveLength(1);
				expect(caught[0]).toBeInstanceOf(kind);
				expect(cleaned).toBe(1);
				expect(errors).toHaveBeenCalledTimes(0);
			},
		);

		it("should log a cleanup that rejects after a first frame that cannot be serialized", async () => {
			const caught: unknown[] = [];
			const cleanup = new Error("cleanup");

			const result = await inMemory(
				// @ts-expect-error - a bigint frame is not JSON, which is the subject
				withBoundary(new Module(), caught).sse("GET", "/a", () => {
					const generator = (async function* () {
						yield { data: 1n };
					})();

					generator.return = () => Promise.reject(cleanup);

					return generator;
				}),
			)("/a");

			expect(result.status).toBe(500);
			expect(caught[0]).toBeInstanceOf(TypeError);
			expect(errors).toHaveBeenCalledTimes(1);
			expect(errors).toHaveBeenCalledWith(cleanup);
		});

		it("should let a wrapping middleware see an error before the first yield but not after it", async () => {
			const caught: unknown[] = [];
			const fetch = inMemory(
				withBoundary(new Module(), caught)
					.sse("GET", "/early", async function* ({ request }) {
						if (request.raw.method === "GET") {
							throw THROWN;
						}

						yield { data: 1 };
					})
					.sse("GET", "/late", async function* () {
						yield { data: 1 };

						throw THROWN;
					}),
			);

			const early = await fetch("/early");
			const late = await fetch("/late");

			expect(early.status).toBe(500);
			expect(late.status).toBe(200);
			expect(await late.text()).toBe(`data: 1\n\n${FAILED}`);
			expect(caught).toEqual([THROWN]);
			expect(errors).toHaveBeenCalledTimes(1);
		});
	});

	describe("errors after the first frame", () => {
		const MID_STREAM: [string, () => AnyModule][] = [
			[
				"a throw",
				() =>
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };

							throw THROWN;
						} finally {
							cleaned.resolve();
						}
					}),
			],
			[
				"a bigint frame",
				() =>
					// @ts-expect-error - a bigint frame is not JSON, which is the subject
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };
							yield { data: 3n };
						} finally {
							cleaned.resolve();
						}
					}),
			],
			[
				"the reserved return event",
				() =>
					// @ts-expect-error
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };
							yield { data: 3, event: "return" };
						} finally {
							cleaned.resolve();
						}
					}),
			],
			[
				"an event with a line break",
				() =>
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };
							yield { data: 3, event: "t\n\ndata: z" };
						} finally {
							cleaned.resolve();
						}
					}),
			],
			[
				"a return value that does not match its schema",
				() =>
					new Module().sse(
						"GET",
						"/a",
						async function* () {
							try {
								yield { data: 1 };
								yield { data: 2 };

								return ok("v1");
							} finally {
								cleaned.resolve();
							}
						},
						{
							validator: {
								response: {
									200: schema({ check: () => false }),
								},
							},
						},
					),
			],
			[
				"a deferred return value that throws",
				() =>
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };

							return ok(() => {
								throw THROWN;
							});
						} finally {
							cleaned.resolve();
						}
					}),
			],
			[
				"a deferred return value that rejects",
				() =>
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };

							return ok(async () => {
								await tick();

								throw THROWN;
							});
						} finally {
							cleaned.resolve();
						}
					}),
			],
			[
				"a return value that cannot be serialized",
				() =>
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };
							yield { data: 2 };

							// @ts-expect-error
							return ok({ n: 1n });
						} finally {
							cleaned.resolve();
						}
					}),
			],
		];

		let cleaned: PromiseWithResolvers<void>;

		beforeEach(() => {
			cleaned = Promise.withResolvers<void>();
		});

		it.each(MID_STREAM)(
			"should end the stream with an unhandled error return frame after %s in memory",
			async (_, build) => {
				const result = await inMemory(build())("/a");

				expect(result.status).toBe(200);
				expect(await result.text()).toBe(
					`data: 1\n\ndata: 2\n\n${FAILED}`,
				);
				await cleaned.promise;
				expect(errors).toHaveBeenCalledTimes(1);
			},
		);

		it.each(MID_STREAM)(
			"should end the stream with an unhandled error return frame after %s over the network",
			async (_, build) => {
				await using server = serveApp(build());

				const result = await server.fetch("/a");

				expect(result.status).toBe(200);
				expect(await result.text()).toBe(
					`data: 1\n\ndata: 2\n\n${FAILED}`,
				);
				await cleaned.promise;
				expect(errors).toHaveBeenCalledTimes(1);
			},
		);
	});

	describe("cancellation", () => {
		it("should run the finally once when the body is cancelled with the generator in a yield", async () => {
			let cleaned = 0;

			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					try {
						yield { data: 1 };
						yield { data: 2 };
					} finally {
						cleaned++;
					}
				}),
			)("/a");

			await result.body!.cancel();

			expect(cleaned).toBe(1);
			expect(errors).toHaveBeenCalledTimes(0);
		});

		it.each([
			["drop a pending next that yields", false],
			["log a pending next that throws", true],
		] as const)(
			"should %s after the body is cancelled",
			async (_, throws) => {
				const gate = Promise.withResolvers<void>();
				const cleaned = Promise.withResolvers<void>();

				const result = await inMemory(
					new Module().sse("GET", "/a", async function* () {
						try {
							yield { data: 1 };

							await gate.promise;

							if (throws) {
								throw THROWN;
							}

							yield { data: 2 };
						} finally {
							cleaned.resolve();
						}
					}),
				)("/a");
				const reader = result.body!.getReader();

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				const pending = reader.read();
				const cancelled = reader.cancel();

				gate.resolve();

				await cancelled;
				await cleaned.promise;

				expect(decode(await pending)).toBe("<done>");
				expect(errors.mock.calls).toEqual(throws ? [[THROWN]] : []);
			},
		);

		it("should ignore a return value still settling when the body is cancelled", async () => {
			const gate = Promise.withResolvers<void>();

			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1 };

					return ok(async () => {
						await gate.promise;

						return 2;
					});
				}),
			)("/a");
			const reader = result.body!.getReader();

			await reader.read();

			const pending = reader.read();

			await tick();
			await tick();

			const cancelled = reader.cancel();

			gate.resolve();

			await cancelled;
			await Bun.sleep(1);

			expect(decode(await pending)).toBe("<done>");
			expect(errors).toHaveBeenCalledTimes(0);
		});

		describe.each([
			["pulled", undefined],
			["direct", keepAlive],
		] as const)("%s stream", (_, served) => {
			it("should log a pending next that throws after the body is cancelled", async () => {
				const gate = Promise.withResolvers<void>();
				const reader = await openReader(
					(async function* () {
						await gate.promise;

						if (THROWN instanceof Error) {
							throw THROWN;
						}

						yield { data: 2 };
					})(),
					encode("data: 1\n\n"),
					passThrough,
					keep,
					served,
				);

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				const cancelled = reader.cancel();

				gate.resolve();
				await cancelled;
				await settleMicrotasks();

				expect(errors.mock.calls).toEqual([[THROWN]]);
			});

			it("should drop a return value that settles after the body is cancelled", async () => {
				const gate = Promise.withResolvers<void>();
				const reader = await openReader(
					(async function* () {
						yield* [];
					})(),
					encode("data: 1\n\n"),
					async () => {
						await gate.promise;

						return ok(2);
					},
					keep,
					served,
				);

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				await settleMicrotasks();

				const cancelled = reader.cancel();

				gate.resolve();
				await cancelled;
				await settleMicrotasks();

				expect(decode(await reader.read())).toBe("<done>");
				expect(errors).toHaveBeenCalledTimes(0);
			});
		});

		it("should log a cleanup that rejects when the body is cancelled", async () => {
			const cleanup = new Error("cleanup");

			const result = await inMemory(
				new Module().sse("GET", "/a", () => {
					const generator = (async function* () {
						yield { data: 1 };
						yield { data: 2 };
					})();

					generator.return = () => Promise.reject(cleanup);

					return generator;
				}),
			)("/a");

			expect(await result.body!.cancel()).toBeUndefined();
			expect(errors).toHaveBeenCalledTimes(1);
			expect(errors).toHaveBeenCalledWith(cleanup);
		});

		it("should abort the request signal and run the finally when the client goes away", async () => {
			const aborted = Promise.withResolvers<void>();
			const cleaned = Promise.withResolvers<void>();

			await using server = serveApp(
				new Module().sse("GET", "/a", async function* ({ request }) {
					const { signal } = request.raw;

					signal.addEventListener("abort", () => {
						aborted.resolve();
					});

					try {
						for (let i = 0; !signal.aborted; i++) {
							yield { data: i };

							await Bun.sleep(5);
						}
					} finally {
						cleaned.resolve();
					}
				}),
			);

			const controller = new AbortController();
			const result = await server.fetch("/a", {
				signal: controller.signal,
			});

			await result.body!.getReader().read();

			controller.abort();

			await aborted.promise;
			await cleaned.promise;
		});
	});

	describe("client gone", () => {
		it.each(["app", "url"] as const)(
			"should not log the abort of the request signal when a client in %s mode stops reading",
			async (mode) => {
				const bus = new EventEmitter();
				const cleaned = Promise.withResolvers<void>();
				const module = new Module().sse(
					"GET",
					"/bus",
					async function* ({ request }) {
						try {
							for await (const [n] of on(bus, "n", {
								signal: request.raw.signal,
							}) as AsyncIterableIterator<[number]>) {
								yield { data: n };
							}
						} finally {
							cleaned.resolve();
						}
					},
				);
				const timer = setInterval(() => {
					bus.emit("n", 1);
				}, 2);

				try {
					await using served = serve(mode, module);

					const reply = await served.api.bus.get();
					let frames = 0;

					for await (const frame of reply.content as AsyncIterable<unknown>) {
						expect(frame).toEqual({
							data: 1,
							event: "message",
							id: "",
						});

						frames++;

						if (frames === 3) {
							break;
						}
					}

					await cleaned.promise;
					await Bun.sleep(5);

					expect(errors).toHaveBeenCalledTimes(0);
				} finally {
					clearInterval(timer);
				}
			},
		);

		it("should still log an error that is not the abort of an aborted request", async () => {
			const controller = new AbortController();
			const reader = stream(
				(async function* () {
					controller.abort();

					if (THROWN instanceof Error) {
						throw THROWN;
					}

					yield { data: 2 };
				})(),
				encode("data: 1\n\n"),
				passThrough,
				keep,
				controller,
			).getReader();

			expect(decode(await reader.read())).toBe("data: 1\n\n");
			expect(decode(await reader.read())).toBe(FAILED);
			expect(errors.mock.calls).toEqual([[THROWN]]);
		});

		it.each([
			["its reason", (signal: AbortSignal): unknown => signal.reason],
			[
				"an AbortError",
				(): unknown => new DOMException("gone", "AbortError"),
			],
		])(
			"should end without a frame or a log when the generator throws %s of the aborted request",
			async (_, reason) => {
				const controller = new AbortController();
				const reader = stream(
					(async function* () {
						controller.abort();

						if (THROWN instanceof Error) {
							throw reason(controller.signal);
						}

						yield { data: 2 };
					})(),
					encode("data: 1\n\n"),
					passThrough,
					keep,
					controller,
				).getReader();

				expect(decode(await reader.read())).toBe("data: 1\n\n");
				expect(decode(await reader.read())).toBe("<done>");
				expect(errors).toHaveBeenCalledTimes(0);
			},
		);

		it("should keep the async context of the request in a generator served over a unix socket", async () => {
			const storage = new AsyncLocalStorage<string>();
			const seen: Record<string, (string | undefined)[]> = {};
			const note = (key: string): void => {
				(seen[key] ??= []).push(storage.getStore());
			};
			const cleaned = Promise.withResolvers<void>();

			await using served = serve(
				"url",
				new Module()
					.middleware((_, next) => storage.run("request", next))
					.sse("GET", "/events", async function* () {
						note("before the first yield");
						yield { data: 1 };
						await Bun.sleep(1);
						note("after the first yield");
						yield { data: 2 };
						note("after the second yield");

						return ok("done");
					})
					.sse("GET", "/endless", async function* () {
						try {
							for (let i = 0; ; i++) {
								yield { data: i };
								await Bun.sleep(1);
							}
						} finally {
							note("finally after cancel");
							cleaned.resolve();
						}
					}),
			);

			const events = await served.api.events.get();

			for await (const _ of events.content as AsyncIterable<unknown>) {
				// drains the stream
			}

			const endless = await served.api.endless.get();

			for await (const _ of endless.content as AsyncIterable<unknown>) {
				break;
			}

			await cleaned.promise;

			expect(seen).toEqual({
				"after the first yield": ["request"],
				"after the second yield": ["request"],
				"before the first yield": ["request"],
				"finally after cancel": ["request"],
			});
		});
	});

	describe("keep-alive", () => {
		let watch: Mock<typeof keepAlive.watch>;
		let unwatch: Mock<typeof keepAlive.unwatch>;

		const lastTick = (): (() => void) => watch.mock.calls.at(-1)![0];

		beforeEach(() => {
			watch = spyOn(keepAlive, "watch");
			unwatch = spyOn(keepAlive, "unwatch");
		});

		afterEach(() => {
			watch.mockRestore();
			unwatch.mockRestore();
		});

		describe.each([
			["pulled", undefined],
			["direct", keepAlive],
		] as const)("%s stream", (_, served) => {
			it("should watch one tick on the shared ticker and unwatch it when the stream ends", async () => {
				const release = mock(keep);
				const body = await open(
					(async function* () {
						yield { data: 2 };
					})(),
					encode("data: 1\n\n"),
					passThrough,
					release,
					served,
				);
				const text = await new Response(body).text();

				expect(text).toBe(`data: 1\n\ndata: 2\n\n${RETURN_NULL}`);
				expect(watch).toHaveBeenCalledTimes(1);
				expect(unwatch.mock.calls).toEqual([[lastTick()]]);
				expect(release).toHaveBeenCalledTimes(1);
			});

			it("should unwatch its tick and release once when the stream fails", async () => {
				const release = mock(keep);
				const body = await open(
					(async function* () {
						await tick();

						if (THROWN instanceof Error) {
							throw THROWN;
						}

						yield { data: 2 };
					})(),
					encode("data: 1\n\n"),
					passThrough,
					release,
					served,
				);

				expect(await new Response(body).text()).toBe(
					`data: 1\n\n${FAILED}`,
				);
				expect(unwatch.mock.calls).toEqual([[lastTick()]]);
				expect(release).toHaveBeenCalledTimes(1);
				expect(errors.mock.calls).toEqual([[THROWN]]);
			});

			it("should unwatch its tick and release once when the body is cancelled", async () => {
				const gate = Promise.withResolvers<void>();
				const release = mock(keep);
				const reader = await openReader(
					idle(gate.promise),
					encode("data: 1\n\n"),
					passThrough,
					release,
					served,
				);

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				const cancelled = reader.cancel();

				gate.resolve();
				await cancelled;

				expect(unwatch.mock.calls).toEqual([[lastTick()]]);
				expect(release).toHaveBeenCalledTimes(1);
			});

			it("should report a cleanup that throws when the body is cancelled", async () => {
				const failure = new Error("cleanup");
				const gate = Promise.withResolvers<void>();
				const cleanup = (): void => {
					throw failure;
				};
				const reader = await openReader(
					(async function* () {
						try {
							yield { data: 2 };
							await gate.promise;
							yield { data: 3 };
						} finally {
							cleanup();
						}
					})(),
					encode("data: 1\n\n"),
					passThrough,
					keep,
					served,
				);

				let received = "";

				while (!received.includes("data: 2")) {
					received += decode(await reader.read());
				}

				const cancelled = reader.cancel();

				gate.resolve();
				await cancelled;
				await settleMicrotasks();

				expect(errors.mock.calls).toEqual([[failure]]);
			});

			it("should release once when the body is cancelled before it is read", async () => {
				const release = mock(keep);
				let cleaned = 0;

				const body = await open(
					(async function* () {
						try {
							yield { data: 2 };
						} finally {
							cleaned++;
						}
					})(),
					encode("data: 1\n\n"),
					passThrough,
					release,
					served,
				);

				await body.cancel();

				expect(release).toHaveBeenCalledTimes(1);
				expect(cleaned).toBe(0);
			});
		});

		describe("pulled stream", () => {
			it("should write a comment only after a whole interval without a frame", async () => {
				const gate = Promise.withResolvers<void>();
				const reader = stream(
					idle(gate.promise),
					encode("data: 1\n\n"),
					passThrough,
					keep,
					undefined,
				).getReader();
				const keepAliveTick = lastTick();

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				const pending = reader.read();

				keepAliveTick();
				await settleMicrotasks();

				expect(Bun.peek.status(pending)).toBe("pending");

				keepAliveTick();

				expect(decode(await pending)).toBe(":\n\n");

				gate.resolve();

				expect(decode(await reader.read())).toBe("data: 2\n\n");
				expect(decode(await reader.read())).toBe(RETURN_NULL);
				expect(decode(await reader.read())).toBe("<done>");
			});

			it("should not write a comment after an interval that sent a frame", async () => {
				const second = Promise.withResolvers<void>();
				const third = Promise.withResolvers<void>();
				const reader = stream(
					(async function* () {
						await second.promise;

						yield { data: 2 };

						await third.promise;

						yield { data: 3 };
					})(),
					encode("data: 1\n\n"),
					passThrough,
					keep,
					undefined,
				).getReader();
				const keepAliveTick = lastTick();

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				keepAliveTick();
				second.resolve();

				expect(decode(await reader.read())).toBe("data: 2\n\n");

				keepAliveTick();

				const pending = reader.read();

				await settleMicrotasks();

				expect(Bun.peek.status(pending)).toBe("pending");

				third.resolve();

				expect(decode(await pending)).toBe("data: 3\n\n");
				expect(decode(await reader.read())).toBe(RETURN_NULL);
			});

			it("should not queue a comment while a chunk waits to be read", async () => {
				const gate = Promise.withResolvers<void>();
				const reader = stream(
					idle(gate.promise),
					encode("data: 1\n\n"),
					passThrough,
					keep,
					undefined,
				).getReader();
				const keepAliveTick = lastTick();

				keepAliveTick();
				keepAliveTick();
				keepAliveTick();

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				const pending = reader.read();

				await settleMicrotasks();

				expect(Bun.peek.status(pending)).toBe("pending");

				gate.resolve();

				expect(decode(await pending)).toBe("data: 2\n\n");

				await reader.cancel();
			});
		});

		describe("direct stream", () => {
			it("should not write a comment after the interval that opened it", async () => {
				const begun = Promise.withResolvers<void>();
				const second = Promise.withResolvers<void>();
				const placed =
					Promise.withResolvers<ReadableStream<Uint8Array>>();

				void serveStream(
					leading(idle(second.promise)),
					passThrough,
					keep,
					keepAlive,
					undefined,
					async (_, opening) => {
						await begun.promise;
						opening(encode("data: 1\n\n"));
					},
					placed.resolve,
				);
				await settleMicrotasks();

				const keepAliveTick = lastTick();

				keepAliveTick();
				begun.resolve();

				const text = new Response(await placed.promise).text();

				await settleMicrotasks();
				keepAliveTick();
				second.resolve();

				expect(await text).toBe(`data: 1\n\ndata: 2\n\n${RETURN_NULL}`);
			});

			it("should write a comment only after a whole interval without a frame", async () => {
				const second = Promise.withResolvers<void>();
				const third = Promise.withResolvers<void>();
				const text = new Response(
					await open(
						(async function* () {
							await second.promise;

							yield { data: 2 };

							await third.promise;

							yield { data: 3 };
						})(),
						encode("data: 1\n\n"),
						passThrough,
						keep,
						keepAlive,
					),
				).text();

				await settleMicrotasks();

				const keepAliveTick = lastTick();

				keepAliveTick();
				second.resolve();
				await settleMicrotasks();
				keepAliveTick();
				keepAliveTick();
				third.resolve();

				expect(await text).toBe(
					`data: 1\n\ndata: 2\n\n:\n\ndata: 3\n\n${RETURN_NULL}`,
				);
			});
		});
	});

	describe("idle timeout", () => {
		const IDLE_ROUTES = new Module()
			.sse("GET", "/early", async function* ({ request }) {
				if (request.raw.method === "GET") {
					return fail("denied", { status: 401 });
				}

				yield { data: 1 };
			})
			.sse("GET", "/deferred", async function* ({ request }) {
				if (request.raw.method === "GET") {
					return fail(async () => "denied", { status: 401 });
				}

				yield { data: 1 };
			})
			.sse("GET", "/empty", async function* ({ request }) {
				if (request.raw.method !== "GET") {
					yield { data: 1 };
				}
			})
			.sse("GET", "/throws", async function* ({ request }) {
				if (request.raw.method === "GET") {
					throw THROWN;
				}

				yield { data: 1 };
			})
			.sse("GET", "/unserializable", async function* () {
				yield { data: 1n as never };
			})
			.sse("GET", "/finished", async function* () {
				yield { data: 1 };
			})
			.sse("GET", "/broken", async function* () {
				yield { data: 1 };

				throw THROWN;
			})
			.sse("GET", "/open", async function* () {
				yield { data: 1 };
				yield { data: 2 };
			})
			.middleware(async (_, next) => {
				await next();

				return ok("replaced");
			})
			.sse("GET", "/replaced", async function* () {
				yield { data: 1 };
			})
			.sse("GET", "/sync", () => {
				throw THROWN;
			});

		const served = async (
			target: `/${string}`,
			registered: number | undefined,
			read: (result: Response) => Promise<unknown> = async (result) =>
				result.text(),
		): Promise<number[]> => {
			const { server, timeouts } = fakeServer();

			if (registered !== undefined) {
				LISTEN_SERVERS.set(server, registered);
			}

			await read(
				await new Cudenix(IDLE_ROUTES).fetch(
					new Request(`http://localhost${target}`),
					server,
				),
			);
			await settleMicrotasks();

			return timeouts;
		};

		it.each([
			"/early",
			"/deferred",
			"/empty",
			"/throws",
			"/unserializable",
			"/finished",
			"/broken",
			"/replaced",
		] as const)(
			"should disable the idle timeout of a served request to %s and restore the listen value once",
			async (target) => {
				expect(await served(target, 7)).toEqual([0, 7]);
			},
		);

		it("should restore the idle timeout when the client cancels the stream", async () => {
			expect(
				await served("/open", 7, async (result) => {
					const reader = result.body!.getReader();

					await reader.read();
					await reader.cancel();
				}),
			).toEqual([0, 7]);
		});

		it("should still find no idleTimeout on a server that Bun.serve created, which is why a foreign server gets Bun's default back", async () => {
			const unix = socketPath();
			const server = Bun.serve({
				fetch: () => new Response(),
				idleTimeout: 20,
				unix,
			} as unknown as Parameters<typeof Bun.serve>[0]);

			try {
				expect("idleTimeout" in server).toBe(false);
			} finally {
				await server.stop(true);
				rmSync(unix, { force: true });
			}
		});

		it("should restore Bun's default for a server that listen did not create", async () => {
			expect(await served("/finished", undefined)).toEqual([
				0,
				BUN_IDLE_TIMEOUT,
			]);
		});

		it("should time out the request the server handed even after a middleware replaces request.raw", async () => {
			const timed: Request[] = [];
			const server = {
				timeout: (request: Request): void => {
					timed.push(request);
				},
			} as unknown as Bun.Server<unknown>;
			const app = new Cudenix(
				new Module()
					.middleware((context, next) => {
						const { raw } = context.request;

						context.request.raw = new Request(raw);

						return next();
					})
					.sse("GET", "/a", async function* () {
						yield { data: 1 };
					}),
			);
			const request = new Request("http://localhost/a");
			const result = await app.fetch(request, server);

			await result.text();

			expect(timed).toEqual([request, request]);
			expect(timed[0]).toBe(request);
			expect(timed[1]).toBe(request);
		});

		it("should leave the idle timeout alone for a handler that throws before it returns a generator", async () => {
			expect(await served("/sync", 7)).toEqual([]);
		});

		it.each([
			[0, 15_000],
			[5, 1500],
			[8, 1500],
			[9, 3500],
			[10, 3500],
			[12, 3500],
			[13, 5500],
			[32, 13_500],
			[33, 15_000],
			[3600, 15_000],
		])(
			"should keep a unix stream with idleTimeout %p alive every %p ms",
			(idleTimeout, interval) => {
				expect(unixKeepAliveInterval(idleTimeout)).toBe(interval);
			},
		);

		it.each([1, 2, 3, 4])(
			"should leave idleTimeout %p at the default interval, since listen refuses it for an app with event streams",
			(idleTimeout) => {
				expect(unixKeepAliveInterval(idleTimeout)).toBe(15_000);
			},
		);

		it("should pick and cache one shared ticker per server from its transport and idle timeout", () => {
			const tcp = { port: 4321 } as unknown as Bun.Server<unknown>;
			const unix = { port: undefined } as unknown as Bun.Server<unknown>;
			const sameTimeout = {
				port: undefined,
			} as unknown as Bun.Server<unknown>;
			const unregistered = {
				port: undefined,
			} as unknown as Bun.Server<unknown>;
			const disabled = {
				port: undefined,
			} as unknown as Bun.Server<unknown>;

			LISTEN_SERVERS.set(tcp, 5);
			LISTEN_SERVERS.set(unix, 5);
			LISTEN_SERVERS.set(sameTimeout, 6);
			LISTEN_SERVERS.set(disabled, 0);

			const ticker = keepAliveFor(unix);

			expect(keepAliveFor(tcp)).toBe(keepAlive);
			expect(keepAliveFor(disabled)).toBe(keepAlive);
			expect(ticker.interval).toBe(1500);
			LISTEN_SERVERS.set(unix, 9);

			expect(keepAliveFor(unix)).toBe(ticker);
			expect(keepAliveFor(sameTimeout)).toBe(ticker);
			expect(keepAliveFor(unregistered).interval).toBe(3500);
			expect(keepAlive.interval).toBe(15_000);
		});

		it("should watch a stream served over a unix socket on the ticker of its server", async () => {
			const { server } = fakeServer();
			const unix = Object.assign(server, { port: undefined });

			LISTEN_SERVERS.set(unix, 7);

			const watch = spyOn(keepAliveFor(unix), "watch");

			try {
				const result = await new Cudenix(IDLE_ROUTES).fetch(
					new Request("http://localhost/finished"),
					unix,
				);

				expect(await result.text()).toBe(`data: 1\n\n${RETURN_NULL}`);
				expect(watch).toHaveBeenCalledTimes(1);
			} finally {
				watch.mockRestore();
			}
		});

		it("should leave the idle timeout alone for a request from the in-memory transport", async () => {
			const { server, timeouts } = fakeServer();
			const request = new Request("http://localhost/finished");

			IN_MEMORY_REQUESTS.add(request);

			const result = await new Cudenix(IDLE_ROUTES).fetch(
				request,
				server,
			);

			expect(await result.text()).toBe(`data: 1\n\n${RETURN_NULL}`);
			expect(timeouts).toEqual([]);
		});

		it(
			"should let a socket close when idle after every way an event stream ends over TCP, keep a stream quiet for 6 s open past idleTimeout over TCP, and keep a quiet stream open past idleTimeout over a unix socket before and after its first frame, which Bun does not do by itself",
			async () => {
				const WITHIN = 7000;
				const unix = socketPath();
				const quietUnix = socketPath();
				const busyUnix = socketPath();
				const bare = Bun.serve({
					fetch: zero,
					hostname: "127.0.0.1",
					idleTimeout: 1,
					port: 0,
				});
				const bareUnix = Bun.serve({
					fetch: zero,
					idleTimeout: 1,
					unix,
				} as unknown as Parameters<typeof Bun.serve>[0]);
				const busy = Bun.serve({
					fetch: () =>
						new Response(
							new ReadableStream({
								async pull(controller): Promise<void> {
									for (let i = 0; i < 12; i++) {
										await controller.write(".");
										await Bun.sleep(500);
									}

									controller.close();
								},
								type: "direct",
							}),
						),
					idleTimeout: 1,
					unix: busyUnix,
				} as unknown as Parameters<typeof Bun.serve>[0]);
				const app = new Cudenix(
					new Module()
						.use(IDLE_ROUTES)
						.sse("GET", "/silent", async function* () {
							yield { data: 1 };

							await Bun.sleep(6000);

							yield { data: 2 };
						}),
				);
				const { port } = app.listen({
					hostname: "127.0.0.1",
					idleTimeout: 1,
					port: 0,
				});
				const quiet = new Cudenix(
					new Module()
						.sse("GET", "/quiet", async function* () {
							yield { data: 1 };

							await Bun.sleep(8500);

							yield { data: 2 };
						})
						.sse("GET", "/late", async function* () {
							await Bun.sleep(8500);

							yield { data: 1 };
						}),
				);

				quiet.listen({ idleTimeout: 5, unix: quietUnix });

				try {
					const [cut, kept, late, silent, held, ignored, ...ended] =
						await Promise.all([
							(async (): Promise<string> => {
								try {
									const result = await fetch(
										"http://localhost/",
										{ unix: busyUnix } as RequestInit,
									);

									await result.text();

									return "complete";
								} catch {
									return "cut";
								}
							})(),
							fetch("http://localhost/quiet", {
								unix: quietUnix,
							} as RequestInit).then(async (result) =>
								result.text(),
							),
							fetch("http://localhost/late", {
								unix: quietUnix,
							} as RequestInit).then(async (result) =>
								result.text(),
							),
							fetch(`http://127.0.0.1:${port}/silent`).then(
								async (result) => result.text(),
							),
							closesWhenIdle({ port: bare.port! }, "/", WITHIN),
							closesWhenIdle({ unix }, "/", WITHIN),
							...[
								"/early",
								"/empty",
								"/throws",
								"/finished",
								"/broken",
							].map(async (target) =>
								closesWhenIdle({ port: port! }, target, WITHIN),
							),
						]);

					expect(cut).toBe("cut");
					expect(kept).toStartWith("data: 1\n\n:\n\n");
					expect(kept).toEndWith(`data: 2\n\n${RETURN_NULL}`);
					expect(late).toStartWith(":\n\n");
					expect(late).toEndWith(`data: 1\n\n${RETURN_NULL}`);
					expect(silent).toBe(`data: 1\n\ndata: 2\n\n${RETURN_NULL}`);
					expect(held.received).toEndWith("ok");
					expect(held.closed).toBe(false);
					expect(ignored.received).toEndWith("ok");
					expect(ignored.closed).toBe(true);

					for (const { closed, received } of ended) {
						expect(received).toStartWith("HTTP/1.1 ");
						expect(closed).toBe(true);
					}
				} finally {
					await bare.stop(true);
					await bareUnix.stop(true);
					await app.server!.stop(true);
					await quiet.server!.stop(true);
					await busy.stop(true);
					rmSync(busyUnix, { force: true });
					rmSync(unix, { force: true });
					rmSync(quietUnix, { force: true });
				}
			},
			{ timeout: 15_000 },
		);
	});

	describe("first-frame window", () => {
		it.each([
			[
				"/fail",
				'event: return\ndata: {"content":"denied","status":401,"success":false}\n\n',
				0,
			],
			["/throw", FAILED, 1],
			["/frame", `data: 1\n\n${RETURN_NULL}`, 0],
		] as const)(
			"should open a served stream to %s with a comment on the second tick of its ticker and end it with what the generator does later",
			async (path, rest, logged) => {
				const gate = Promise.withResolvers<void>();

				using served = windowed(gated(gate.promise));

				const pending = served.fetch(path);

				await settleMicrotasks();
				served.tick();
				await settleMicrotasks();

				expect(Bun.peek.status(pending)).toBe("pending");

				served.tick();

				const result = await pending;
				const reader = result.body!.getReader();

				expect(result.status).toBe(200);
				expect(decode(await reader.read())).toBe(":\n\n");

				gate.resolve();

				let text = "";

				for (
					let chunk = await reader.read();
					!chunk.done;
					chunk = await reader.read()
				) {
					text += decode(chunk);
				}

				expect(text).toBe(rest);
				expect(served.watch).toHaveBeenCalledTimes(1);
				expect(served.unwatch.mock.calls).toEqual([
					[served.watch.mock.calls[0]![0]],
				]);
				expect(served.timeouts).toEqual([0, BUN_IDLE_TIMEOUT]);
				expect(errors).toHaveBeenCalledTimes(logged);
			},
		);

		it.each([
			["a fail", "/fail", 401],
			["a throw", "/throw", 500],
		] as const)(
			"should answer %s that comes before the second tick as an HTTP reply",
			async (_, path, status) => {
				const gate = Promise.withResolvers<void>();

				using served = windowed(
					withBoundary(new Module()).use(gated(gate.promise)),
				);

				const pending = served.fetch(path);

				served.tick();
				gate.resolve();

				const result = await pending;

				expect(result.status).toBe(status);
				expect(result.headers.get("content-type")).not.toBe(
					"text/event-stream",
				);
				expect(served.watch).toHaveBeenCalledTimes(1);
				expect(served.unwatch.mock.calls).toEqual([
					[served.watch.mock.calls[0]![0]],
				]);
				expect(served.timeouts).toEqual([0, BUN_IDLE_TIMEOUT]);
			},
		);

		it.each([
			["synchronously", throwsNow, false],
			["asynchronously", throwsLater, false],
			["synchronously after the generator waits", throwsNow, true],
			["asynchronously after the generator waits", throwsLater, true],
		] as const)(
			"should hand an in-memory deferred fail that throws %s before the first frame to the boundary",
			async (_, deferred, waits) => {
				const caught: unknown[] = [];
				const app = new Cudenix(
					withBoundary(new Module(), caught).sse(
						"GET",
						"/a",
						async function* () {
							if (waits) {
								await Bun.sleep(0);
							}

							if (THROWN instanceof Error) {
								return fail(deferred);
							}

							yield { data: 1 };
						},
					),
				);

				const result = await app.fetch(
					new Request("http://localhost/a"),
				);

				expect(result.status).toBe(500);
				expect(caught).toEqual([THROWN]);
			},
		);

		it("should hand a deferred fail that throws before the first frame of a served stream to the boundary", async () => {
			const caught: unknown[] = [];

			using served = windowed(
				withBoundary(new Module(), caught).sse(
					"GET",
					"/a",
					async function* () {
						if (THROWN instanceof Error) {
							return fail(() => {
								throw THROWN;
							});
						}

						yield { data: 1 };
					},
				),
			);

			const result = await served.fetch("/a");

			expect(result.status).toBe(500);
			expect(caught).toEqual([THROWN]);
			expect(served.unwatch.mock.calls).toEqual([
				[served.watch.mock.calls[0]![0]],
			]);
			expect(served.timeouts).toEqual([0, BUN_IDLE_TIMEOUT]);
		});

		it("should keep a fast stream on the tick it watched before its first frame", async () => {
			using served = windowed(gated(Promise.resolve()));

			const result = await served.fetch("/frame");
			const reader = result.body!.getReader();

			expect(decode(await reader.read())).toBe("data: 1\n\n");
			served.tick();
			served.tick();

			expect(decode(await reader.read())).toBe(RETURN_NULL);
			expect(served.watch).toHaveBeenCalledTimes(1);
			expect(served.unwatch).toHaveBeenCalledTimes(1);
		});

		it.each([
			["an in-memory", windowedInMemory],
			["a served", windowed],
		] as const)(
			"should keep streaming %s stream whose first frame comes after the window opened",
			async (_, windowedApp) => {
				const gate = Promise.withResolvers<void>();
				let cleaned = 0;

				using opened = windowedApp(
					lateFrames(gate.promise, () => {
						cleaned++;
					}),
				);

				const pending = opened.fetch("/a");

				await settleMicrotasks();
				opened.tick();
				await settleMicrotasks();
				opened.tick();

				const result = await pending;
				const reader = result.body!.getReader();

				expect(decode(await reader.read())).toBe(":\n\n");

				gate.resolve();

				let text = "";

				for (
					let chunk = await reader.read();
					!chunk.done;
					chunk = await reader.read()
				) {
					text += decode(chunk);
				}

				await settleMicrotasks();
				expect(text).toBe(
					`data: 1\n\ndata: 2\n\ndata: 3\n\n${RETURN_NULL}`,
				);
				expect(cleaned).toBe(1);
				expect(errors).not.toHaveBeenCalled();
			},
		);

		it("should answer 200 to a HEAD that outlasts the window", async () => {
			const gate = Promise.withResolvers<void>();

			using served = windowed(gated(gate.promise));

			const pending = served.fetch("/fail", "HEAD");

			served.tick();
			served.tick();

			const result = await pending;

			gate.resolve();

			expect(result.status).toBe(200);
			expect(result.headers.has("date")).toBe(true);

			await result.body?.cancel();
		});

		it("should cancel a stream the window opens after something else took the reply and log what the generator throws later", async () => {
			const gate = Promise.withResolvers<void>();
			const cleaned = Promise.withResolvers<void>();

			using served = windowed(
				new Module()
					.middleware(async (_, next) => {
						void next();

						await gate.promise;

						return ok("replaced");
					})
					.sse("GET", "/a", async function* () {
						try {
							await Bun.sleep(1);

							if (THROWN instanceof Error) {
								throw THROWN;
							}

							yield { data: 1 };
						} finally {
							cleaned.resolve();
						}
					}),
			);

			const pending = served.fetch("/a");

			await settleMicrotasks();
			gate.resolve();
			await settleMicrotasks();
			served.tick();
			served.tick();

			const result = await pending;

			expect(await result.text()).toBe("replaced");
			await cleaned.promise;
			await settleMicrotasks();
			expect(served.unwatch).toHaveBeenCalledTimes(1);
			expect(errors.mock.calls).toEqual([[THROWN]]);
		});

		it("should cancel a stream the window opens after something else took the reply and not log the abort the generator throws later", async () => {
			const gate = Promise.withResolvers<void>();
			const thrown = Promise.withResolvers<void>();
			const cleaned = Promise.withResolvers<void>();
			const controller = new AbortController();

			using served = windowed(
				new Module()
					.middleware(async (_, next) => {
						void next();

						await gate.promise;

						return ok("replaced");
					})
					.sse("GET", "/a", async function* ({ request }) {
						try {
							await thrown.promise;

							const { signal } = request.raw;

							if (signal.aborted) {
								throw signal.reason;
							}

							yield { data: 1 };
						} finally {
							cleaned.resolve();
						}
					}),
			);

			const pending = served.fetch("/a", "GET", controller.signal);

			await settleMicrotasks();
			gate.resolve();
			await settleMicrotasks();
			served.tick();
			served.tick();

			const result = await pending;

			expect(await result.text()).toBe("replaced");
			controller.abort();
			thrown.resolve();
			await cleaned.promise;
			await settleMicrotasks();
			expect(served.unwatch).toHaveBeenCalledTimes(1);
			expect(errors).not.toHaveBeenCalled();
		});

		it.each([
			[
				"/fail",
				'event: return\ndata: {"content":"denied","status":401,"success":false}\n\n',
			],
			["/frame", `data: 1\n\n${RETURN_NULL}`],
		] as const)(
			"should open an in-memory stream to %s with a comment on the second tick of the shared ticker, as a served one",
			async (path, rest) => {
				const gate = Promise.withResolvers<void>();
				const watch = spyOn(keepAlive, "watch").mockReturnValue(
					undefined,
				);
				const unwatch = spyOn(keepAlive, "unwatch").mockReturnValue(
					undefined,
				);

				try {
					const { server, timeouts } = fakeServer();
					const marked = new Request(`http://localhost${path}`);

					IN_MEMORY_REQUESTS.add(marked);

					const app = new Cudenix(gated(gate.promise));
					const pending = [
						Promise.resolve(
							app.fetch(new Request(`http://localhost${path}`)),
						),
						Promise.resolve(app.fetch(marked, server)),
					];

					await settleMicrotasks();

					const beats = watch.mock.calls.map(([beat]) => beat);

					expect(beats).toHaveLength(2);

					for (const beat of beats) {
						beat();
					}

					await settleMicrotasks();

					for (const result of pending) {
						expect(Bun.peek.status(result)).toBe("pending");
					}

					for (const beat of beats) {
						beat();
					}

					const results = await Promise.all(pending);
					const readers = results.map((result) => {
						expect(result.status).toBe(200);

						return result.body!.getReader();
					});

					for (const reader of readers) {
						expect(decode(await reader.read())).toBe(":\n\n");
					}

					gate.resolve();

					for (const reader of readers) {
						let text = "";

						for (
							let chunk = await reader.read();
							!chunk.done;
							chunk = await reader.read()
						) {
							text += decode(chunk);
						}

						expect(text).toBe(rest);
					}

					for (const beat of beats) {
						expect(unwatch).toHaveBeenCalledWith(beat);
					}

					expect(timeouts).toEqual([]);
				} finally {
					watch.mockRestore();
					unwatch.mockRestore();
				}
			},
		);

		it.each([
			["/fail", 401, 0],
			["/frame", 200, 1],
		] as const)(
			"should not watch the shared ticker for the window of an in-memory stream to %s whose generator does not wait",
			async (path, status, watches) => {
				const watch = spyOn(keepAlive, "watch");

				try {
					const app = new Cudenix(
						new Module()
							.sse("GET", "/fail", async function* () {
								if (THROWN instanceof Error) {
									return fail("denied", { status: 401 });
								}

								yield { data: 1 };
							})
							.sse("GET", "/frame", async function* () {
								yield { data: 1 };
							}),
					);
					const result = await app.fetch(
						new Request(`http://localhost${path}`),
					);

					await settleMicrotasks();
					expect(result.status).toBe(status);
					expect(watch).toHaveBeenCalledTimes(watches);
					await result.body?.cancel();
				} finally {
					watch.mockRestore();
				}
			},
		);

		it("should let the ticker drop a stream nobody reads once its first tick passed and it is collected", async () => {
			const watch = spyOn(keepAlive, "watch");
			const unwatch = spyOn(keepAlive, "unwatch");
			const collected = Promise.withResolvers<void>();
			const registry = new FinalizationRegistry<void>(() => {
				collected.resolve();
			});

			try {
				const app = new Cudenix(
					new Module().sse("GET", "/a", async function* () {
						const held = new Uint8Array(1024);

						registry.register(held);

						yield { data: held.length };
						yield { data: held.byteLength };
					}),
				);

				await app.fetch(new Request("http://localhost/a"));

				const beat = watch.mock.calls.at(-1)![0];

				beat();
				watch.mockClear();
				unwatch.mockClear();

				for (
					let i = 0;
					i < 100 && Bun.peek.status(collected.promise) === "pending";
					i++
				) {
					Bun.gc(true);
					await Promise.race([collected.promise, Bun.sleep(5)]);
				}

				expect(Bun.peek.status(collected.promise)).toBe("fulfilled");

				beat();

				expect(unwatch).toHaveBeenLastCalledWith(beat);
			} finally {
				watch.mockRestore();
				unwatch.mockRestore();
			}
		});

		it("should keep the keep-alive of a stream someone reads after a collection", async () => {
			const watch = spyOn(keepAlive, "watch");
			const gate = Promise.withResolvers<void>();

			try {
				const app = new Cudenix(
					new Module().sse("GET", "/a", async function* () {
						yield { data: 1 };
						await gate.promise;
					}),
				);
				const result = await app.fetch(
					new Request("http://localhost/a"),
				);
				const reader = result.body!.getReader();

				expect(decode(await reader.read())).toBe("data: 1\n\n");

				const pending = reader.read();
				const beat = watch.mock.calls.at(-1)![0];

				for (let i = 0; i < 5; i++) {
					Bun.gc(true);
					await Bun.sleep(1);
				}

				beat();
				beat();

				expect(decode(await pending)).toBe(":\n\n");
				gate.resolve();
				await reader.cancel();
			} finally {
				watch.mockRestore();
			}
		});
	});

	describe("backpressure", () => {
		it("should not pull frames nobody reads in memory", async () => {
			let produced = 0;

			const result = await inMemory(
				new Module().sse("GET", "/a", async function* () {
					for (let i = 0; ; i++) {
						produced++;

						yield { data: i };
					}
				}),
			)("/a");

			await Bun.sleep(20);

			expect(produced).toBeLessThanOrEqual(2);

			await result.body!.cancel();
		});

		it("should keep the frames produced for a client that stops reading bounded", async () => {
			const TOTAL = 100_000;
			const payload = "y".repeat(1000);
			const unix = socketPath();
			let produced = 0;

			const app = new Cudenix(
				new Module().sse("GET", "/a", async function* () {
					for (let i = 0; i < TOTAL; i++) {
						produced++;

						yield { data: payload };
					}
				}),
			);

			app.listen({ unix });

			try {
				const socket = await Bun.connect({
					socket: {
						data(): void {
							socket.pause();
						},
					},
					unix,
				});

				socket.write("GET /a HTTP/1.1\r\nHost: localhost\r\n\r\n");

				await Bun.sleep(300);

				expect(produced).toBeGreaterThan(0);
				expect(produced).toBeLessThan(TOTAL / 10);

				socket.end();
			} finally {
				await app.server!.stop(true);
				rmSync(unix, { force: true });
			}
		});
	});

	describe("dispatch", () => {
		it("should stream identically through native routes, the fallback and app.fetch", async () => {
			const module = new Module()
				.sse("GET", "/n", twoFrames)
				.sse("GET", "/p/:id", twoFrames)
				.sse("GET", "/r/...rest", twoFrames);

			await using server = serveApp(module);

			const expected = `data: "v1"\n\ndata: "v2"\n\n${RETURN_NULL}`;
			const fetchApp = inMemory(module);

			for (const path of ["/n", "/p/1", "/r/a/b"] as const) {
				const served = await server.fetch(path);
				const fetched = await fetchApp(path);

				expect(await served.text()).toBe(expected);
				expect(await fetched.text()).toBe(expected);
			}

			expect(server.fallbackCalls()).toBe(1);
		});
	});

	describe("handlers", () => {
		it("should accept a function that returns a generator", async () => {
			const result = await inMemory(
				new Module().sse("GET", "/rooms/:room", (context) =>
					feed(context),
				),
			)("/rooms/a");

			expect(await result.text()).toBe(`data: "a"\n\n${RETURN_NULL}`);
		});

		it("should stream from a POST with a validated body", async () => {
			const result = await inMemory(
				new Module().sse(
					"POST",
					"/chat",
					async function* ({ request }) {
						const tokens = request.body.prompt.split(" ");

						for (const token of tokens) {
							yield { data: token, event: "token" };
						}

						return ok({ tokens: tokens.length });
					},
					{
						validator: {
							request: { body: schema<{ prompt: string }>() },
						},
					},
				),
			)("/chat", {
				body: JSON.stringify({ prompt: "a b" }),
				headers: { "content-type": "application/json" },
				method: "POST",
			});

			expect(await result.text()).toBe(
				'event: token\ndata: "a"\n\nevent: token\ndata: "b"\n\nevent: return\ndata: {"content":{"tokens":2},"status":200,"success":true}\n\n',
			);
		});

		it("should resume from a validated last-event-id header", async () => {
			const result = await inMemory(
				new Module().sse(
					"GET",
					"/a",
					async function* ({ request }) {
						const from = Number(
							request.headers["last-event-id"] ?? "0",
						);

						for (let id = from + 1; id <= from + 2; id++) {
							yield { data: id, id: `${id}` };
						}
					},
					{
						validator: {
							request: {
								headers: schema<{ "last-event-id"?: string }>(),
							},
						},
					},
				),
			)("/a", { headers: { "last-event-id": "5" } });

			expect(await result.text()).toBe(
				`id: 6\ndata: 6\n\nid: 7\ndata: 7\n\n${RETURN_NULL}`,
			);
		});

		it("should let a middleware answer 204 without calling the generator", async () => {
			let called = 0;

			const result = await inMemory(
				new Module()
					.middleware(({ request }, next) =>
						request.raw.headers.get("last-event-id") === "done"
							? ok(undefined)
							: next(),
					)
					.sse("GET", "/a", async function* () {
						called++;

						yield { data: 1 };
					}),
			)("/a", { headers: { "last-event-id": "done" } });

			expect(result.status).toBe(204);
			expect(called).toBe(0);
		});
	});

	describe("encodeFirst and endedStream", () => {
		it("should encode a serializable first frame synchronously", () => {
			const iterator = (async function* () {
				yield { data: 1 };
			})();

			expect(
				DECODER.decode(
					encodeFirst(iterator, { data: 1 }) as Uint8Array,
				),
			).toBe("data: 1\n\n");
		});

		it("should throw a return value that cannot be serialized before opening a stream", () => {
			// @ts-expect-error
			expect(() => endedStream(ok({ n: 1n }))).toThrow(TypeError);
		});
	});
});
