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
import { type AnyModule, Module } from "@/core/module";
import { type AnyOk, fail, ok, type Reply } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import type { AnyClientReply } from "@/ecosystem/client/reply";
import { cors } from "@/ecosystem/plugins/cors/cors";

import { HANDSHAKE } from "../helpers/raw-request";
import { schema } from "../helpers/schema";
import { serveApp, type ServedApp } from "../helpers/serve-app";
import { tick } from "../helpers/tick";
import { withBoundary } from "../helpers/with-boundary";

type Build = (module: AnyModule, path: `/${string}`) => AnyModule;

type LooseCall = (init?: RequestInit) => Promise<AnyClientReply>;

interface Mode {
	fallbackCalls: number;
	name: string;
	open: (module: AnyModule) => Target;
	path: (this: void, name: string) => `/${string}`;
	target: (this: void, name: string) => `/${string}`;
}

type Target = AsyncDisposable & Pick<ServedApp, "fallbackCalls" | "fetch">;

class DomainError extends Error {}

const THROWN = new Error("thrown");

const timeout = async () => {
	await Bun.sleep(5);

	return fail("timeout", { status: 504 });
};

const nativePath = (name: string): `/${string}` => `/${name}`;

const MODES: Mode[] = [
	{
		fallbackCalls: 0,
		name: "app.fetch in memory",
		open: (module) => {
			const app = new Cudenix(module);

			return {
				fallbackCalls: () => 0,
				fetch: async (path, init) =>
					app.fetch(new Request(`http://localhost${path}`, init)),
				[Symbol.asyncDispose]: () => Promise.resolve(),
			};
		},
		path: nativePath,
		target: nativePath,
	},
	{
		fallbackCalls: 1,
		name: "listen on a fallback route",
		open: (module) => serveApp(module),
		path: (name) => `/${name}/...rest`,
		target: (name) => `/${name}/x`,
	},
	{
		fallbackCalls: 0,
		name: "listen on a native route",
		open: (module) => serveApp(module),
		path: nativePath,
		target: nativePath,
	},
	{
		fallbackCalls: 0,
		name: "listen with development on a native route",
		open: (module) => serveApp(module, { listen: { development: true } }),
		path: nativePath,
		target: nativePath,
	},
];

const ORIGIN = "http://a.test";

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const observed = () => {
	const state = {
		cancelled: 0,
		stream: new ReadableStream<Uint8Array>({
			cancel() {
				state.cancelled++;
			},
			pull(controller) {
				controller.enqueue(new TextEncoder().encode("chunk"));
			},
		}),
	};

	return state;
};

const LATE_STREAMS: [
	string,
	(
		module: AnyModule,
		stream: ReadableStream<Uint8Array>,
		gate: Promise<void>,
	) => AnyModule,
][] = [
	[
		"a deferred reply resolves to",
		(module, stream, gate) =>
			module.route("GET", "/a", () =>
				ok(async () => {
					await gate;

					return stream;
				}),
			),
	],
	[
		"a route with response schemas returns",
		(module, stream, gate) =>
			module.route(
				"GET",
				"/a",
				async () => {
					await gate;

					return ok(stream);
				},
				{ validator: { response: { 200: schema() } } },
			),
	],
	[
		"a middleware below the timeout returns",
		(module, stream, gate) =>
			module
				.middleware(async () => {
					await gate;

					return ok(stream);
				})
				.route("GET", "/a", () => ok("unreached")),
	],
];

const clientTarget = (module: AnyModule): Target => {
	const api = client(new Cudenix(module)) as unknown as Record<
		string,
		{ get: LooseCall }
	>;

	return {
		fallbackCalls: () => 0,
		fetch: async (path, init) => {
			const reply = await api[path.slice(1)]!.get(init);
			const { content, status } = reply;

			return new Response(
				NULL_BODY_STATUSES.has(status) || content === undefined
					? null
					: typeof content === "string"
						? content
						: JSON.stringify(content),
				{ headers: reply.raw.headers, status },
			);
		},
		[Symbol.asyncDispose]: () => Promise.resolve(),
	};
};

const STAGING_MODES: Pick<Mode, "name" | "open" | "path" | "target">[] = [
	...MODES,
	{
		name: "client(app)",
		open: clientTarget,
		path: nativePath,
		target: nativePath,
	},
];

const stageRepresentation = (context: {
	response: { cookies: Bun.CookieMap; headers: Headers };
}): void => {
	const { cookies, headers } = context.response;

	headers.set("cache-control", "max-age=60");
	headers.set("content-type", "text/csv");
	headers.set("etag", '"v1"');
	headers.set("last-modified", "Thu, 01 Jan 2026 00:00:00 GMT");
	headers.set("x-trace", "t1");
	cookies.set("session", "token");
};

const syncBoundary = (module: AnyModule): AnyModule =>
	module.middleware((_, next) => {
		try {
			return next();
		} catch {
			return fail("boom", { status: 500 });
		}
	});

const STAGED_THROWS: [
	string,
	(module: AnyModule, path: `/${string}`) => AnyModule,
][] = [
	[
		"a sync handler behind a sync boundary",
		(module, path) =>
			syncBoundary(module).route("GET", path, (context) => {
				stageRepresentation(context);

				throw THROWN;
			}),
	],
	[
		"a sync handler behind an async boundary",
		(module, path) =>
			withBoundary(module).route("GET", path, (context) => {
				stageRepresentation(context);

				throw THROWN;
			}),
	],
	[
		"a suspended handler behind an async boundary",
		(module, path) =>
			withBoundary(module).route("GET", path, async (context) => {
				stageRepresentation(context);
				await tick();

				throw THROWN;
			}),
	],
	[
		"a handler behind cors outside the boundary",
		(module, path) =>
			withBoundary(module.middleware(cors({ origin: ORIGIN }))).route(
				"GET",
				path,
				async (context) => {
					stageRepresentation(context);
					await tick();

					throw THROWN;
				},
			),
	],
	[
		"a handler behind cors inside the boundary",
		(module, path) =>
			withBoundary(module)
				.middleware(cors({ origin: ORIGIN }))
				.route("GET", path, async (context) => {
					stageRepresentation(context);
					await tick();

					throw THROWN;
				}),
	],
	[
		"a handler that appends set-cookie to the headers",
		(module, path) =>
			withBoundary(module).route("GET", path, async (context) => {
				stageRepresentation(context);
				context.response.headers.append("set-cookie", "theme=dark");
				await tick();

				throw THROWN;
			}),
	],
];

interface Finally {
	cleaned: number;
	readonly done: Promise<void>;
	readonly gate: PromiseWithResolvers<void>;
	stream: (this: void) => AsyncGenerator<{ data: number }, void>;
}

const watchFinally = (gated = false): Finally => {
	const done = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const state: Finally = {
		cleaned: 0,
		done: done.promise,
		gate,
		async *stream() {
			try {
				if (gated) {
					await gate.promise;
				}

				yield { data: 1 };
				yield { data: 2 };
			} finally {
				state.cleaned++;
				done.resolve();
			}
		},
	};

	return state;
};

const REPLACED_STREAMS: [
	string,
	(module: AnyModule, path: `/${string}`, watched: Finally) => AnyModule,
	(result: Response) => Promise<void>,
	boolean,
][] = [
	[
		"a middleware that returns a reply after next",
		(module, path, watched) =>
			module
				.middleware(async (_, next) => {
					await next();

					return ok("replaced");
				})
				.sse("GET", path, watched.stream),
		async (result) => {
			expect(result.status).toBe(200);
			expect(await result.text()).toBe("replaced");
		},
		false,
	],
	[
		"a middleware that throws after next without a boundary",
		(module, path, watched) =>
			module
				.middleware(async (_, next) => {
					await next();

					throw THROWN;
				})
				.sse("GET", path, watched.stream),
		async (result) => expectGuard(result),
		false,
	],
	[
		"a middleware that throws after next inside a boundary",
		(module, path, watched) =>
			withBoundary(module)
				.middleware(async (_, next) => {
					await next();

					throw THROWN;
				})
				.sse("GET", path, watched.stream),
		async (result) => expectBoom(result),
		false,
	],
	[
		"a timeout that answers before the first frame",
		(module, path, watched) =>
			module
				.middleware(async (_, next) =>
					Promise.race([next(), timeout()]),
				)
				.sse("GET", path, watched.stream),
		async (result) => {
			expect(result.status).toBe(504);
			expect(await result.text()).toBe("timeout");
		},
		true,
	],
	[
		"a sync middleware that throws while the first frame is pending",
		(module, path, watched) =>
			module
				.middleware((_, next) => {
					void next();

					throw THROWN;
				})
				.sse("GET", path, watched.stream),
		async (result) => expectGuard(result),
		true,
	],
];

const expectCleanBoom = async (
	result: Response,
	withCors: boolean,
): Promise<void> => {
	expect(result.status).toBe(500);
	expect(await result.text()).toBe("boom");
	expect(result.headers.get("content-type")).not.toBe("text/csv");
	expect(result.headers.get("cache-control")).toBeNull();
	expect(result.headers.get("etag")).toBeNull();
	expect(result.headers.get("last-modified")).toBeNull();
	expect(result.headers.get("set-cookie")).toBeNull();
	expect(result.headers.get("x-trace")).toBe("t1");
	expect(result.headers.get("access-control-allow-origin")).toBe(
		withCors ? ORIGIN : null,
	);
	expect(errors).toHaveBeenCalledTimes(0);
};

const UPSTREAMS: [string, (module: AnyModule) => AnyModule][] = [
	["sync", (module) => module.middleware((_, next) => next())],
	[
		"async",
		(module) =>
			module.middleware(async (_, next) => {
				await tick();

				return next();
			}),
	],
];

const THROW_POINTS: [string, Build, RequestInit?][] = [
	[
		"sync middleware before next",
		(module, path) =>
			module
				.middleware(() => {
					throw THROWN;
				})
				.route("GET", path, () => ok("unreached")),
	],
	[
		"async middleware before next",
		(module, path) =>
			module
				.middleware(async () => {
					await tick();

					throw THROWN;
				})
				.route("GET", path, () => ok("unreached")),
	],
	[
		"sync middleware after next",
		(module, path) =>
			module
				.middleware((_, next) => {
					void next();

					throw THROWN;
				})
				.route("GET", path, () => ok("discarded")),
	],
	[
		"async middleware after next",
		(module, path) =>
			module
				.middleware(async (_, next) => {
					await next();

					throw THROWN;
				})
				.route("GET", path, () => ok("discarded")),
	],
	[
		"sync store",
		(module, path) =>
			module
				.store((): { a: string } => {
					throw THROWN;
				})
				.route("GET", path, () => ok("unreached")),
	],
	[
		"async store",
		(module, path) =>
			module
				.store(async (): Promise<{ a: string }> => {
					await tick();

					throw THROWN;
				})
				.route("GET", path, () => ok("unreached")),
	],
	[
		"sync module validator",
		(module, path) =>
			module
				.validator({
					request: {
						query: schema({
							map: () => {
								throw THROWN;
							},
						}),
					},
				})
				.route("GET", path, () => ok("unreached")),
	],
	[
		"async module validator",
		(module, path) =>
			module
				.validator({
					request: {
						query: schema({
							async: "suspended",
							map: () => {
								throw THROWN;
							},
						}),
					},
				})
				.route("GET", path, () => ok("unreached")),
	],
	[
		"sync route validator",
		(module, path) =>
			module.route("GET", path, () => ok("unreached"), {
				validator: {
					request: {
						query: schema({
							map: () => {
								throw THROWN;
							},
						}),
					},
				},
			}),
	],
	[
		"async route validator",
		(module, path) =>
			module.route("GET", path, () => ok("unreached"), {
				validator: {
					request: {
						query: schema({
							async: "suspended",
							map: () => {
								throw THROWN;
							},
						}),
					},
				},
			}),
	],
	[
		"sync handler",
		(module, path) =>
			module.route("GET", path, () => {
				throw THROWN;
			}),
	],
	[
		"async handler without suspending",
		(module, path) =>
			module.route("GET", path, async () => {
				throw THROWN;
			}),
	],
	[
		"suspended async handler",
		(module, path) =>
			module.route("GET", path, async () => {
				await tick();

				throw THROWN;
			}),
	],
	[
		"deferred sync content",
		(module, path) =>
			module.route("GET", path, () =>
				ok(() => {
					throw THROWN;
				}),
			),
	],
	[
		"deferred async content",
		(module, path) =>
			module.route("GET", path, () =>
				ok(async () => {
					await tick();

					throw THROWN;
				}),
			),
	],
	[
		"deferred sync content of a static-value route",
		(module, path) =>
			module.route(
				"GET",
				path,
				ok(() => {
					throw THROWN;
				}),
			),
	],
	[
		"deferred async content of a static-value route",
		(module, path) =>
			module.route(
				"GET",
				path,
				ok(async () => {
					await tick();

					throw THROWN;
				}),
			),
	],
	[
		"sync body schema",
		(module, path) =>
			module.route("POST", path, () => ok("unreached"), {
				validator: {
					request: {
						body: schema({
							map: () => {
								throw THROWN;
							},
						}),
					},
				},
			}),
		{ method: "POST" },
	],
	[
		"sync response schema",
		(module, path) =>
			module.route("GET", path, () => ok("v1"), {
				validator: {
					response: {
						200: schema({
							map: () => {
								throw THROWN;
							},
						}),
					},
				},
			}),
	],
	[
		"async response schema",
		(module, path) =>
			module.route("GET", path, () => ok("v1"), {
				validator: {
					response: {
						200: schema({
							async: "suspended",
							map: () => {
								throw THROWN;
							},
						}),
					},
				},
			}),
	],
	[
		"response schema of a deferred async content",
		(module, path) =>
			module.route(
				"GET",
				path,
				() =>
					ok(async () => {
						await tick();

						return "v1";
					}),
				{
					validator: {
						response: {
							200: schema({
								map: () => {
									throw THROWN;
								},
							}),
						},
					},
				},
			),
	],
	[
		"SSE handler before it returns its generator",
		(module, path) =>
			module.sse("GET", path, () => {
				throw THROWN;
			}),
	],
	[
		"SSE generator before its first yield",
		(module, path) =>
			module.sse("GET", path, async function* () {
				if (THROWN instanceof Error) {
					throw THROWN;
				}

				yield { data: "unreached" };
			}),
	],
	[
		"suspended SSE generator before its first yield",
		(module, path) =>
			module.sse("GET", path, async function* () {
				await tick();

				if (THROWN instanceof Error) {
					throw THROWN;
				}

				yield { data: "unreached" };
			}),
	],
	[
		"first SSE frame that cannot be serialized",
		(module, path) =>
			module.sse("GET", path, async function* () {
				yield {
					data: {
						toJSON: () => {
							throw THROWN;
						},
					},
				};
			}),
	],
	[
		"deferred content of an SSE value returned before the first yield",
		(module, path) =>
			module.sse("GET", path, async function* () {
				if (!(THROWN instanceof Error)) {
					yield { data: "unreached" };
				}

				return ok(async () => {
					await tick();

					throw THROWN;
				});
			}),
	],
	[
		"response schema of an SSE fail returned before the first yield",
		(module, path) =>
			module.sse(
				"GET",
				path,
				async function* () {
					if (!(THROWN instanceof Error)) {
						yield { data: "unreached" };
					}

					return fail("missing", { status: 404 });
				},
				{
					validator: {
						response: {
							404: schema({
								async: "suspended",
								map: () => {
									throw THROWN;
								},
							}),
						},
					},
				},
			),
	],
];

const MID_STREAM: [string, Build][] = [
	[
		"SSE generator",
		(module, path) =>
			module.sse("GET", path, async function* () {
				yield { data: 1 };

				throw THROWN;
			}),
	],
	[
		"SSE frame that cannot be serialized",
		(module, path) =>
			module.sse("GET", path, async function* () {
				yield { data: 1 };
				yield {
					data: {
						toJSON: () => {
							throw THROWN;
						},
					},
				};
			}),
	],
	[
		"deferred content of the SSE terminal value",
		(module, path) =>
			module.sse("GET", path, async function* () {
				yield { data: 1 };

				return ok(() => {
					throw THROWN;
				});
			}),
	],
	[
		"response schema of the SSE terminal value",
		(module, path) =>
			module.sse(
				"GET",
				path,
				async function* () {
					yield { data: 1 };

					return ok("v1");
				},
				{
					validator: {
						response: {
							200: schema({
								async: "suspended",
								map: () => {
									throw THROWN;
								},
							}),
						},
					},
				},
			),
	],
];

const cyclic: Record<string, unknown> = {};

cyclic.self = cyclic;

const OUTSIDE_THE_CHAIN: [string, Build][] = [
	[
		"a bigint in the JSON content",
		// @ts-expect-error
		(module, path) => module.route("GET", path, () => ok({ n: 1n })),
	],
	[
		"a cyclic JSON content",
		(module, path) => module.route("GET", path, () => ok(cyclic)),
	],
	[
		"a throwing toJSON",
		(module, path) =>
			module.route("GET", path, () =>
				ok({
					toJSON: () => {
						throw THROWN;
					},
				}),
			),
	],
	[
		"an invalid status",
		(module, path) =>
			module.route("GET", path, () =>
				ok("v1", { status: 1000 } as never),
			),
	],
];

const domainBoundary = () =>
	new Module().middleware(async (_, next) => {
		try {
			return await next();
		} catch (error) {
			if (error instanceof DomainError) {
				return fail("missing", { status: 404 });
			}

			return fail("boom", { status: 500 });
		}
	});

const mismatch = (
	module: AnyModule,
	routePath: `/${string}`,
	async?: "suspended",
): AnyModule =>
	module.route("GET", routePath, () => ok({ id: 1 }), {
		validator: {
			response: {
				200: schema({
					async,
					check: () => false,
					issues: [{ message: "bad id", path: [{ key: "id" }] }],
				}),
			},
		},
	});

const throwingHandshake = (
	module: AnyModule,
	routePath: `/${string}`,
): AnyModule =>
	module
		.store((): { never: true } => {
			throw THROWN;
		})
		.ws(routePath, {});

let errors: Mock<typeof console.error>;

const expectBoom = async (result: Response): Promise<void> => {
	expect(result.status).toBe(500);
	expect(await result.text()).toBe("boom");
	expect(errors).toHaveBeenCalledTimes(0);
};

const expectGuard = async (result: Response): Promise<void> => {
	expect(result.status).toBe(500);
	expect(result.headers.get("content-type")).toBeNull();
	expect(await result.text()).toBe("");
	expect(errors).toHaveBeenCalledTimes(1);
	expect(errors.mock.calls[0]![0]).toBeInstanceOf(Error);
};

describe("core/chain errors", () => {
	beforeEach(() => {
		errors = spyOn(console, "error").mockReturnValue(undefined);
	});

	afterEach(() => {
		errors.mockRestore();
	});

	describe.each(MODES)("$name", (mode) => {
		const { path, target } = mode;

		it("should reach the route through this mode", async () => {
			await using served = mode.open(
				new Module().route("GET", path("a"), () => ok("v1")),
			);

			const result = await served.fetch(target("a"));

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
			expect(served.fallbackCalls()).toBe(mode.fallbackCalls);
		});

		describe.each(UPSTREAMS)(
			"with a %s link before the throw",
			(_, upstream) => {
				it.each(THROW_POINTS)(
					"should answer the boundary's fail for a throw from the %s",
					async (_point, build, ...init: [RequestInit?]) => {
						await using served = mode.open(
							build(
								upstream(withBoundary(new Module())),
								path("a"),
							),
						);

						await expectBoom(
							await served.fetch(target("a"), ...init),
						);
					},
				);

				it.each(THROW_POINTS)(
					"should answer an empty 500 for a throw from the %s without a boundary",
					async (_point, build, ...init: [RequestInit?]) => {
						await using served = mode.open(
							build(upstream(new Module()), path("a")),
						);

						await expectGuard(
							await served.fetch(target("a"), ...init),
						);
						expect(errors).toHaveBeenCalledWith(THROWN);
					},
				);
			},
		);

		describe("invalid staged headers", () => {
			const INVALID_HEADERS: [string, Build][] = [
				[
					"a header value with a line break set by the handler",
					(module, routePath) =>
						module.route("GET", routePath, (context) => {
							context.response.headers.set(
								"x-a",
								"a\r\nset-cookie: pwn=1",
							);

							return ok("unreached");
						}),
				],
				[
					"a header name appended by a middleware after next",
					(module, routePath) =>
						module
							.middleware(async (context, next) => {
								const settled = await next();

								context.response.headers.append("x a", "1");

								return settled;
							})
							.route("GET", routePath, () => ok("unreached")),
				],
			];

			it.each(INVALID_HEADERS)(
				"should answer the boundary's fail for %s",
				async (_, build) => {
					await using served = mode.open(
						build(withBoundary(new Module()), path("a")),
					);

					const result = await served.fetch(target("a"));

					await expectBoom(result);
					expect(result.headers.get("set-cookie")).toBeNull();
					expect(result.headers.get("x-a")).toBeNull();
				},
			);

			it.each(INVALID_HEADERS)(
				"should answer an empty 500 for %s without a boundary",
				async (_, build) => {
					await using served = mode.open(
						build(new Module(), path("a")),
					);

					await expectGuard(await served.fetch(target("a")));
					expect(errors.mock.calls[0]![0]).toBeInstanceOf(TypeError);
				},
			);
		});

		describe("websocket handshake", () => {
			const handshake = { headers: HANDSHAKE };

			it("should answer the boundary's fail for a throw in the handshake chain", async () => {
				await using served = mode.open(
					throwingHandshake(withBoundary(new Module()), path("a")),
				);

				await expectBoom(await served.fetch(target("a"), handshake));
			});

			it("should answer an empty 500 for a throw in the handshake chain without a boundary", async () => {
				await using served = mode.open(
					throwingHandshake(new Module(), path("a")),
				);

				await expectGuard(await served.fetch(target("a"), handshake));
				expect(errors).toHaveBeenCalledWith(THROWN);
			});

			it("should answer the fallback route's boundary for a GET without upgrade", async () => {
				await using served = mode.open(
					withBoundary(new Module())
						.ws(path("a"), {})
						.route("GET", path("a"), () => {
							throw THROWN;
						}),
				);

				await expectBoom(await served.fetch(target("a")));
			});
		});

		describe("outside the chain", () => {
			it.each(OUTSIDE_THE_CHAIN)(
				"should answer an empty 500 for %s despite the boundary",
				async (_, build) => {
					await using served = mode.open(
						build(withBoundary(new Module()), path("a")),
					);

					await expectGuard(await served.fetch(target("a")));
				},
			);

			it("should answer an empty 500 for a throw inside the boundary's catch", async () => {
				await using served = mode.open(
					new Module()
						.middleware(async (_, next) => {
							try {
								return await next();
							} catch {
								throw THROWN;
							}
						})
						.route("GET", path("a"), () => {
							throw new Error("inner");
						}),
				);

				await expectGuard(await served.fetch(target("a")));
				expect(errors).toHaveBeenCalledWith(THROWN);
			});

			it("should answer an empty 500 for an async throw past a sync boundary", async () => {
				await using served = mode.open(
					new Module()
						.middleware((_, next) => {
							try {
								return next();
							} catch {
								return fail("boom", { status: 500 });
							}
						})
						.route("GET", path("a"), async () => {
							await tick();

							throw THROWN;
						}),
				);

				await expectGuard(await served.fetch(target("a")));
				expect(errors).toHaveBeenCalledWith(THROWN);
			});

			it("should answer an empty 500 for a route declared before the boundary", async () => {
				await using served = mode.open(
					withBoundary(
						new Module().route("GET", path("a"), () => {
							throw THROWN;
						}),
					).route("GET", path("b"), () => {
						throw THROWN;
					}),
				);

				await expectBoom(await served.fetch(target("b")));
				await expectGuard(await served.fetch(target("a")));
			});
		});

		describe("after the first SSE frame", () => {
			it.each(MID_STREAM)(
				"should end the stream with an unhandled error return frame for a throw from the %s and keep it from the boundary",
				async (_, build) => {
					const caught: unknown[] = [];

					await using served = mode.open(
						build(
							new Module().middleware(async (_context, next) => {
								try {
									return await next();
								} catch (error) {
									caught.push(error);

									return fail("boom", { status: 500 });
								}
							}),
							path("a"),
						),
					);

					const result = await served.fetch(target("a"));

					expect(result.status).toBe(200);
					expect(result.headers.get("content-type")).toBe(
						"text/event-stream",
					);
					expect(await result.text()).toBe(
						'data: 1\n\nevent: return\ndata: {"status":500,"success":false}\n\n',
					);
					expect(caught).toEqual([]);
					expect(errors).toHaveBeenCalledTimes(1);
					expect(errors).toHaveBeenCalledWith(THROWN);
				},
			);
		});

		describe("event streams a middleware discards", () => {
			it.each(REPLACED_STREAMS)(
				"should run the generator's finally once for %s",
				async (_, build, expectAnswer, gated) => {
					const watched = watchFinally(gated);

					await using served = mode.open(
						build(new Module(), path("a"), watched),
					);

					await expectAnswer(await served.fetch(target("a")));

					watched.gate.resolve();
					await watched.done;
					await tick();

					expect(watched.cleaned).toBe(1);
				},
			);
		});

		describe("response validation", () => {
			it.each([undefined, "suspended"] as const)(
				"should answer the boundary's fail for a reply that does not match its schema (%s)",
				async (async) => {
					await using served = mode.open(
						mismatch(withBoundary(new Module()), path("a"), async),
					);

					await expectBoom(await served.fetch(target("a")));
				},
			);

			it.each([undefined, "suspended"] as const)(
				"should answer an empty 500 for a reply that does not match its schema without a boundary (%s)",
				async (async) => {
					await using served = mode.open(
						mismatch(new Module(), path("a"), async),
					);

					await expectGuard(await served.fetch(target("a")));

					const error = errors.mock.calls[0]![0] as Error;

					expect(error.message).toBe(
						`response 200 of "GET ${path("a")}" does not match its schema`,
					);
					expect(error.cause).toEqual([
						{ message: "bad id", path: ["id"] },
					]);
				},
			);
		});

		it("should answer a malformed body with a typed 400 the boundary never sees", async () => {
			const caught: unknown[] = [];

			await using served = mode.open(
				new Module()
					.middleware(async (_, next) => {
						try {
							return await next();
						} catch (error) {
							caught.push(error);

							return fail("boom", { status: 500 });
						}
					})
					.route("POST", path("a"), () => ok("unreached"), {
						validator: { request: { body: schema() } },
					}),
			);

			const result = await served.fetch(target("a"), {
				body: "{",
				headers: { "content-type": "application/json" },
				method: "POST",
			});

			expect(result.status).toBe(400);
			expect(await result.json()).toEqual({
				body: [{ message: "malformed request body", path: [] }],
			});
			expect(caught).toEqual([]);
			expect(errors).toHaveBeenCalledTimes(0);
		});

		it("should map a domain error to its own fail", async () => {
			await using served = mode.open(
				domainBoundary()
					.route("GET", path("a"), () => {
						throw new DomainError("missing");
					})
					.route("GET", path("b"), () => {
						throw THROWN;
					}),
			);

			const missing = await served.fetch(target("a"));

			expect(missing.status).toBe(404);
			expect(await missing.text()).toBe("missing");
			await expectBoom(await served.fetch(target("b")));
		});
	});

	describe.each(STAGING_MODES)(
		"what a caught failure leaves staged ($name)",
		(mode) => {
			const { path, target } = mode;
			const fromOrigin = { headers: { origin: ORIGIN } };

			it.each(STAGED_THROWS)(
				"should drop the representation headers and cookies staged by %s",
				async (name, build) => {
					await using served = mode.open(
						build(new Module(), path("a")),
					);

					await expectCleanBoom(
						await served.fetch(target("a"), fromOrigin),
						name.includes("cors"),
					);
				},
			);

			it("should keep the headers and cookies staged before a reply that replaces a settled next", async () => {
				await using served = mode.open(
					new Module()
						.middleware(async (_, next) => {
							await next();

							return ok("replaced");
						})
						.route("GET", path("a"), (context) => {
							stageRepresentation(context);

							return ok("route");
						}),
				);

				const result = await served.fetch(target("a"));

				expect(await result.text()).toBe("replaced");
				expect(result.headers.get("content-type")).toBe("text/csv");
				expect(result.headers.get("etag")).toBe('"v1"');
				expect(result.headers.get("set-cookie")).toStartWith(
					"session=token",
				);
			});

			it("should keep the cookies staged before the next of a boundary that catches", async () => {
				await using served = mode.open(
					withBoundary(
						new Module().middleware((context, next) => {
							context.response.cookies.set("refresh", "rotated");

							return next();
						}),
					).route("GET", path("a"), (context) => {
						context.response.headers.set("etag", '"v1"');

						throw THROWN;
					}),
				);

				const result = await served.fetch(target("a"));

				expect(result.status).toBe(500);
				expect(await result.text()).toBe("boom");
				expect(result.headers.getSetCookie()).toEqual([
					"refresh=rotated; Path=/; SameSite=Lax",
				]);
				expect(result.headers.get("etag")).toBeNull();
			});

			it("should keep the cookies a failed downstream adds to a cookie map staged before its next", async () => {
				await using served = mode.open(
					withBoundary(
						new Module().middleware((context, next) => {
							context.response.cookies.set("refresh", "rotated");

							return next();
						}),
					).route("GET", path("a"), (context) => {
						context.response.cookies.set("session", "token");

						throw THROWN;
					}),
				);

				const result = await served.fetch(target("a"));

				expect(result.status).toBe(500);
				expect(result.headers.getSetCookie()).toEqual([
					"refresh=rotated; Path=/; SameSite=Lax",
					"session=token; Path=/; SameSite=Lax",
				]);
			});

			it("should answer a timeout without what the abandoned downstream staged", async () => {
				const gate = Promise.withResolvers<void>();

				await using served = mode.open(
					new Module()
						.middleware(async (_, next) =>
							Promise.race([next(), timeout()]),
						)
						.route("GET", path("a"), async (context) => {
							stageRepresentation(context);
							await gate.promise;

							return ok("late");
						}),
				);

				const result = await served.fetch(target("a"));

				gate.resolve();

				expect(result.status).toBe(504);
				expect(await result.text()).toBe("timeout");
				expect(result.headers.get("content-type")).not.toBe("text/csv");
				expect(result.headers.get("etag")).toBeNull();
				expect(result.headers.get("set-cookie")).toBeNull();
				expect(result.headers.get("x-trace")).toBe("t1");
			});

			it.each([undefined, "suspended"] as const)(
				"should not send a reply rejected by its schema through a middleware that swallows the error (%s)",
				async (async) => {
					const swallow = (async (_, next) => {
						try {
							return await next();
						} catch {
							return undefined;
						}
					}) as Parameters<AnyModule["middleware"]>[0];

					await using served = mode.open(
						new Module()
							.middleware(swallow)
							.route(
								"GET",
								path("a"),
								() => ok({ name: "a", passwordHash: "secret" }),
								{
									validator: {
										response: {
											200: schema({
												async,
												check: () => false,
											}),
										},
									},
								},
							),
					);

					const result = await served.fetch(target("a"));

					expect(result.status).toBe(204);
					expect(await result.text()).toBe("");
				},
			);
		},
	);

	describe("live content a failure discards", () => {
		const LIVE: [
			string,
			(state: ReturnType<typeof observed>) => unknown,
		][] = [
			["a stream", (state) => state.stream],
			["a Response body", (state) => new Response(state.stream)],
			[
				"an async iterable",
				(state) => {
					const iterator: AsyncIterableIterator<string> = {
						next: async () => ({ done: false, value: "chunk" }),
						return: async () => {
							state.cancelled++;

							return { done: true, value: undefined };
						},
						[Symbol.asyncIterator]: () => iterator,
					};

					return iterator;
				},
			],
		];

		it.each(LIVE)(
			"should cancel %s staged before a throw a boundary catches",
			async (_, content) => {
				const state = observed();
				const result = await new Cudenix(
					withBoundary(new Module())
						.middleware(async (_context, next) => {
							await next();

							throw THROWN;
						})
						.route("GET", "/a", () => ok(content(state) as string)),
				).fetch(new Request("http://localhost/a"));

				await tick();
				await tick();

				expect(result.status).toBe(500);
				expect(await result.text()).toBe("boom");
				expect(state.cancelled).toBe(1);
			},
		);

		it.each(LIVE)(
			"should cancel %s that arrives after a timeout",
			async (_, content) => {
				const state = observed();
				const gate = Promise.withResolvers<void>();
				const result = await new Cudenix(
					new Module()
						.middleware(async (_context, next) =>
							Promise.race([next(), timeout()]),
						)
						.route("GET", "/a", async () => {
							await gate.promise;

							return ok(content(state) as string);
						}),
				).fetch(new Request("http://localhost/a"));

				gate.resolve();

				for (let i = 0; i < 10; i++) {
					await tick();
				}

				expect(result.status).toBe(504);
				expect(await result.text()).toBe("timeout");
				expect(state.cancelled).toBe(1);
			},
		);

		it.each(LATE_STREAMS)(
			"should cancel the stream %s after a timeout",
			async (_, build) => {
				const state = observed();
				const gate = Promise.withResolvers<void>();
				const result = await new Cudenix(
					build(
						new Module().middleware(async (_context, next) =>
							Promise.race([next(), timeout()]),
						),
						state.stream,
						gate.promise,
					),
				).fetch(new Request("http://localhost/a"));

				gate.resolve();

				for (let i = 0; i < 10; i++) {
					await tick();
				}

				expect(result.status).toBe(504);
				expect(await result.text()).toBe("timeout");
				expect(state.cancelled).toBe(1);
			},
		);

		it("should answer the stream a boundary returns from a downstream that threw after staging it", async () => {
			let cancelled = 0;
			const body = new ReadableStream<Uint8Array>({
				cancel() {
					cancelled++;
				},
				start(controller) {
					controller.enqueue(new TextEncoder().encode("chunk"));
					controller.close();
				},
			});
			const result = await new Cudenix(
				new Module()
					.middleware(async (context, next) => {
						try {
							return await next();
						} catch {
							return context.response.content as AnyOk;
						}
					})
					.middleware(async (_context, next) => {
						await next();

						throw THROWN;
					})
					.route("GET", "/a", () => ok(body)),
			).fetch(new Request("http://localhost/a"));

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("chunk");
			expect(cancelled).toBe(0);
		});

		it("should not cancel a body a middleware rewraps after a settled next", async () => {
			let cancelled = 0;
			const body = new ReadableStream<Uint8Array>({
				cancel() {
					cancelled++;
				},
				start(controller) {
					controller.enqueue(new TextEncoder().encode("chunk"));
					controller.close();
				},
			});
			const result = await new Cudenix(
				new Module()
					.middleware(async (context, next) => {
						await next();

						const original = (
							context.response.content as Reply<Response>
						).content;

						return ok(
							new Response(original.body, {
								headers: { "x-wrapped": "1" },
							}),
						);
					})
					.route("GET", "/a", () => ok(new Response(body))),
			).fetch(new Request("http://localhost/a"));

			expect(result.status).toBe(200);
			expect(result.headers.get("x-wrapped")).toBe("1");
			expect(await result.text()).toBe("chunk");
			expect(cancelled).toBe(0);
		});
	});

	it("should not leave a reply staged under a boundary whose deferred fail rejects", async () => {
		const swallow = (async (_context, next) => {
			try {
				return await next();
			} catch {
				return undefined;
			}
		}) as Parameters<AnyModule["middleware"]>[0];
		const result = await new Cudenix(
			new Module()
				.middleware(swallow)
				.middleware(async (_context, next) => {
					try {
						return await next();
					} catch {
						return fail(async () => {
							await tick();

							throw THROWN;
						});
					}
				})
				.middleware(async (_context, next) => {
					await next();

					throw THROWN;
				})
				.route("GET", "/a", () => ok("secret")),
		).fetch(new Request("http://localhost/a"));

		expect(result.status).toBe(204);
		expect(await result.text()).toBe("");
	});

	describe("types", () => {
		it("should add the boundary's fails to the reply union of the routes after it", () => {
			const module = domainBoundary().route("GET", "/a", () => ok("a"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<
				| Reply<"a">
				| Reply<"boom", 500, false>
				| Reply<"missing", 404, false>
			>();
		});

		it("should leave the boundary's fails out of a route declared before it", () => {
			const module = new Module()
				.route("GET", "/a", () => ok("a"))
				.use(domainBoundary());

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Reply<"a">>();
		});
	});
});

const fetchApp = (module: AnyModule, init?: RequestInit): Promise<Response> =>
	Promise.resolve(
		new Cudenix(module).fetch(new Request("http://localhost/a", init)),
	);

const attemptReply = (
	attempt: number,
	context: { response: { cookies: Bun.CookieMap } },
) => {
	context.response.cookies.set(`attempt${attempt}`, "1");

	return attempt === 1
		? fail("conflict", { status: 409 })
		: ok(`committed ${attempt}`);
};

const retried = (
	build: (module: AnyModule, attempt: () => number) => AnyModule,
) => {
	let attempts = 0;
	const module = new Module().middleware(async (context, next) => {
		const first = await next();
		const staged = context.response.content as
			| Reply<unknown, number, boolean>
			| undefined;

		return staged?.status === 409 ? next() : first;
	});

	return {
		attempts: () => attempts,
		module: build(module, () => ++attempts),
	};
};

const deferredTimeout = (gate: Promise<void>) => async () => {
	await Bun.sleep(5);

	return fail(
		async () => {
			await gate;

			return "timeout";
		},
		{ status: 504 },
	);
};

const wrappedStream = (yields: number) => {
	let flushed = 0;
	const module = new Module()
		.middleware(async (context, next) => {
			const first = await next();
			const body = context.response.content;

			return body instanceof ReadableStream
				? ok(
						body.pipeThrough(
							new TransformStream({
								flush(): void {
									flushed++;
								},
							}),
						),
					)
				: first;
		})
		.sse("GET", "/a", async function* () {
			for (let i = 0; i < yields; i++) {
				yield { data: i };
			}

			return ok("done");
		});

	return { flushed: () => flushed, module };
};

describe("core/chain failure semantics", () => {
	it.each([
		[
			"a sync throw",
			() => {
				throw THROWN;
			},
		],
		[
			"an async throw",
			async () => {
				await tick();

				throw THROWN;
			},
		],
	] as const)(
		"should drop the representation headers and cookies a boundary sets in its catch after %s",
		async (_, handler) => {
			const result = await fetchApp(
				new Module()
					.middleware(async (context, next) => {
						try {
							return await next();
						} catch {
							context.response.headers.set(
								"content-type",
								"application/problem+json",
							);
							context.response.headers.set(
								"cache-control",
								"no-store",
							);
							context.response.headers.set("x-error", "1");
							context.response.cookies.delete("sid");

							return fail(
								{ title: "Not Found" },
								{ status: 404 },
							);
						}
					})
					.route("GET", "/a", (context) => {
						context.response.headers.set(
							"cache-control",
							"max-age=60",
						);
						context.response.cookies.set("half", "written");

						return handler();
					}),
				{ headers: { cookie: "sid=abc" } },
			);

			expect(result.status).toBe(404);
			expect(result.headers.get("content-type")).toBe(
				"application/json;charset=utf-8",
			);
			expect(result.headers.get("cache-control")).toBeNull();
			expect(result.headers.get("x-error")).toBe("1");
			expect(result.headers.getSetCookie()).toEqual([]);
		},
	);

	it.each([
		[
			"a sync throw",
			() => {
				throw THROWN;
			},
		],
		[
			"an async throw",
			async () => {
				await tick();

				throw THROWN;
			},
		],
	] as const)(
		"should answer the representation headers and cookies of an error that an outer layer sets after its next, after %s",
		async (_, handler) => {
			const result = await fetchApp(
				withBoundary(
					new Module().middleware(async (context, next) => {
						const answered = await next();
						const staged = context.response.content as
							| Reply<unknown, number, boolean>
							| undefined;

						if (staged !== undefined && !staged.success) {
							context.response.headers.set(
								"content-type",
								"application/problem+json",
							);
							context.response.headers.set(
								"cache-control",
								"no-store",
							);
							context.response.cookies.delete("sid");
						}

						return answered;
					}),
				).route("GET", "/a", (context) => {
					context.response.headers.set("cache-control", "max-age=60");
					context.response.cookies.set("half", "written");

					return handler();
				}),
				{ headers: { cookie: "sid=abc" } },
			);

			expect(result.status).toBe(500);
			expect(result.headers.get("content-type")).toBe(
				"application/problem+json",
			);
			expect(result.headers.get("cache-control")).toBe("no-store");
			expect(result.headers.getSetCookie()).toEqual([
				"sid=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax",
			]);
		},
	);

	it("should keep the representation headers an outer layer staged before a failed next", async () => {
		const result = await fetchApp(
			withBoundary(
				new Module().middleware((context, next) => {
					context.response.headers.set("cache-control", "no-store");
					context.response.headers.set("content-language", "es");

					return next();
				}),
			).route("GET", "/a", (context) => {
				context.response.headers.set("content-type", "text/csv");
				context.response.headers.set("etag", '"a"');
				context.response.headers.set("x-route", "1");

				throw THROWN;
			}),
		);

		expect(result.status).toBe(500);
		expect(result.headers.get("cache-control")).toBe("no-store");
		expect(result.headers.get("content-language")).toBe("es");
		expect(result.headers.get("content-type")).toBeNull();
		expect(result.headers.get("etag")).toBeNull();
		expect(result.headers.get("x-route")).toBe("1");
	});

	it("should keep the value a failed downstream sets on a representation header an outer layer staged before its next", async () => {
		const result = await fetchApp(
			withBoundary(
				new Module().middleware((context, next) => {
					context.response.headers.set("cache-control", "no-store");

					return next();
				}),
			).route("GET", "/a", (context) => {
				context.response.headers.set("cache-control", "max-age=60");

				throw THROWN;
			}),
		);

		expect(result.status).toBe(500);
		expect(result.headers.get("cache-control")).toBe("max-age=60");
	});

	it.each([
		[
			"a sync handler",
			(module: AnyModule, attempt: () => number) =>
				module.route("GET", "/a", (context) =>
					attemptReply(attempt(), context),
				),
		],
		[
			"an async handler",
			(module: AnyModule, attempt: () => number) =>
				module.route("GET", "/a", async (context) => {
					await tick();

					return attemptReply(attempt(), context);
				}),
		],
		[
			"an async store",
			(module: AnyModule, attempt: () => number) =>
				module
					.store(async () => {
						await tick();

						return { user: "u" };
					})
					.route("GET", "/a", (context) =>
						attemptReply(attempt(), context),
					),
		],
	] as const)(
		"should answer the last attempt of a second next with %s",
		async (_, build) => {
			const { attempts, module } = retried(build);
			const result = await fetchApp(module);

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("committed 2");
			expect(result.headers.getSetCookie()).toEqual([
				"attempt2=1; Path=/; SameSite=Lax",
			]);
			expect(attempts()).toBe(2);
		},
	);

	it.each([
		["a route body validator", false, undefined],
		["a module and a route body validator", true, undefined],
		["an async body validator", false, "suspended"],
	] as const)(
		"should validate the same body again on a second next with %s",
		async (_, shared, async) => {
			const body = schema<{ n: number }>({ async });
			const { attempts, module } = retried((built, attempt) =>
				(shared
					? (built.validator({
							request: { body: schema({ async }) },
						}) as AnyModule)
					: built
				).route(
					"POST",
					"/a",
					(context) =>
						attempt() === 1
							? fail("conflict", { status: 409 })
							: ok(
									`committed ${(context.request.body as { n: number }).n}`,
								),
					{ validator: { request: { body } } },
				),
			);
			const result = await fetchApp(module, {
				body: JSON.stringify({ n: 5 }),
				headers: { "content-type": "application/json" },
				method: "POST",
			});

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("committed 5");
			expect(body.inputs).toEqual([{ n: 5 }, { n: 5 }]);
			expect(attempts()).toBe(2);
		},
	);

	it.each([
		["a route params validator", false],
		["a module and a route params validator", true],
	] as const)(
		"should validate the router params again on a second next with %s",
		async (_, shared) => {
			const params = schema<{ id: number }, { id: string }>({
				check: (value) =>
					typeof (value as { id: unknown }).id === "string",
				map: ({ id }) => ({ id: id.length }),
			});
			const { attempts, module } = retried((built, attempt) =>
				(shared
					? (built.validator({
							request: { params: schema() },
						}) as AnyModule)
					: built
				).route(
					"GET",
					"/:id",
					(context) =>
						attempt() === 1
							? fail("conflict", { status: 409 })
							: ok(
									`committed ${(context.request.params as { id: number }).id}`,
								),
					{ validator: { request: { params } } },
				),
			);
			const result = await fetchApp(module);

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("committed 1");
			expect(params.inputs).toEqual([{ id: "a" }, { id: "a" }]);
			expect(attempts()).toBe(2);
		},
	);

	it("should drop every header the first attempt staged on a second next", async () => {
		const { module } = retried((built, attempt) =>
			built.route("GET", "/a", (context) => {
				const current = attempt();

				context.response.headers.append(
					"server-timing",
					`db;dur=${current}`,
				);
				context.response.headers.set("x-attempt", String(current));

				if (current === 1) {
					context.response.headers.set("location", "/conflict");
					context.response.headers.set("retry-after", "1");

					return fail("conflict", { status: 409 });
				}

				return ok("committed 2");
			}),
		);
		const result = await fetchApp(module);

		expect(result.status).toBe(200);
		expect(result.headers.get("location")).toBeNull();
		expect(result.headers.get("retry-after")).toBeNull();
		expect(result.headers.get("server-timing")).toBe("db;dur=2");
		expect(result.headers.get("x-attempt")).toBe("2");
	});

	it("should keep what an attempt appends to a header staged before the next, and drop what the middleware stages between its nexts", async () => {
		let attempts = 0;
		const result = await fetchApp(
			new Module()
				.middleware((context, next) => {
					context.response.headers.set("vary", "Origin");

					return next();
				})
				.middleware(async (context, next) => {
					const first = await next();
					const staged = context.response.content as
						| Reply<unknown, number, boolean>
						| undefined;

					if (staged?.status !== 409) {
						return first;
					}

					context.response.headers.set("x-retried", "1");

					return next();
				})
				.route("GET", "/a", (context) => {
					context.response.headers.append("vary", "accept-language");

					return ++attempts === 1
						? fail("conflict", { status: 409 })
						: ok("committed 2");
				}),
		);

		expect(result.status).toBe(200);
		expect(result.headers.get("vary")).toBe(
			"Origin, accept-language, accept-language",
		);
		expect(result.headers.get("x-retried")).toBeNull();
	});

	it.each([
		[
			"a sync throw without a boundary",
			(module: AnyModule) =>
				module.route("GET", "/a", (context) => {
					context.response.headers.set("etag", '"v1"');

					throw THROWN;
				}),
			{},
		],
		[
			"an async throw without a boundary",
			(module: AnyModule) =>
				module.route("GET", "/a", async (context) => {
					context.response.headers.set("etag", '"v1"');
					await tick();

					throw THROWN;
				}),
			{},
		],
		[
			"a reply a boundary cannot catch",
			(module: AnyModule) =>
				withBoundary(module).route("GET", "/a", (context) => {
					context.response.headers.set("etag", '"v1"');

					return ok(cyclic as never);
				}),
			{},
		],
		[
			"an async reply a boundary cannot catch",
			(module: AnyModule) =>
				withBoundary(module).route("GET", "/a", async (context) => {
					await tick();
					context.response.headers.set("etag", '"v1"');

					return ok({
						toJSON: () => {
							throw THROWN;
						},
					} as never);
				}),
			{},
		],
		[
			"a handshake reply that cannot be serialized",
			(module: AnyModule) =>
				module
					.middleware((context) => {
						context.response.headers.set("etag", '"v1"');

						return fail(cyclic as never, { status: 401 });
					})
					.ws("/a", {}),
			HANDSHAKE,
		],
	] as const)(
		"should keep the CORS headers that survive a failure on the last-resort 500 of %s",
		async (_, build, handshake) => {
			const logged = spyOn(console, "error").mockReturnValue(undefined);

			try {
				const result = await fetchApp(
					build(
						new Module()
							.middleware(cors({ origin: "http://app.test" }))
							.middleware((context, next) => {
								context.response.headers.set(
									"x-request-id",
									"r1",
								);
								context.response.cookies.set("sid", "1");

								return next();
							}),
					),
					{ headers: { ...handshake, origin: "http://app.test" } },
				);

				expect(result.status).toBe(500);
				expect(await result.text()).toBe("");
				expect(result.headers.get("access-control-allow-origin")).toBe(
					"http://app.test",
				);
				expect(result.headers.get("vary")).toBe("Origin");
				expect(result.headers.get("x-request-id")).toBe("r1");
				expect(result.headers.get("content-type")).toBeNull();
				expect(result.headers.get("etag")).toBeNull();
				expect(result.headers.get("set-cookie")).toBeNull();
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		},
	);

	it.each([
		[
			"a GET reply that cannot be serialized from a sync chain",
			"GET",
			(module: AnyModule) =>
				module.route("GET", "/a", () => ok(cyclic as never)),
			{},
		],
		[
			"a HEAD reply that cannot be serialized from a sync chain",
			"HEAD",
			(module: AnyModule) =>
				module.route("GET", "/a", () => ok(cyclic as never)),
			{},
		],
		[
			"a HEAD reply that cannot be serialized from an async chain",
			"HEAD",
			(module: AnyModule) =>
				module.route("GET", "/a", async () => {
					await tick();

					return ok(cyclic as never);
				}),
			{},
		],
		[
			"a handshake reply that cannot be serialized from a sync chain",
			"GET",
			(module: AnyModule) =>
				module
					.middleware(() => fail(cyclic as never, { status: 401 }))
					.ws("/a", {}),
			HANDSHAKE,
		],
		[
			"a handshake reply that cannot be serialized from an async chain",
			"GET",
			(module: AnyModule) =>
				module
					.middleware(async () => {
						await tick();

						return fail(cyclic as never, { status: 401 });
					})
					.ws("/a", {}),
			HANDSHAKE,
		],
	] as const)(
		"should answer the last-resort 500 with the CORS headers of %s",
		async (_, method, build, handshake) => {
			const logged = spyOn(console, "error").mockReturnValue(undefined);

			try {
				const result = await fetchApp(
					build(
						new Module().middleware(
							cors({ origin: "http://app.test" }),
						),
					),
					{
						headers: { ...handshake, origin: "http://app.test" },
						method,
					},
				);

				expect(result.status).toBe(500);
				expect(result.headers.get("access-control-allow-origin")).toBe(
					"http://app.test",
				);
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		},
	);

	it.each([
		[
			"a stream from a sync handler",
			(state: ReturnType<typeof observed>): unknown => state.stream,
			false,
		],
		[
			"a Response body from a sync handler",
			(state: ReturnType<typeof observed>): unknown =>
				new Response(state.stream),
			false,
		],
		[
			"a stream from an async handler",
			(state: ReturnType<typeof observed>): unknown => state.stream,
			true,
		],
	] as const)(
		"should cancel the live body of the first attempt when a middleware calls next again, with %s",
		async (_, content, delayed) => {
			const state = observed();
			const { attempts, module } = retried((built, attempt) => {
				const reply = () =>
					attempt() === 1
						? fail(content(state) as string, { status: 409 })
						: ok("committed 2");

				return delayed
					? built.route("GET", "/a", async () => {
							await tick();

							return reply();
						})
					: built.route("GET", "/a", reply);
			});
			const result = await fetchApp(module);

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("committed 2");
			await tick();
			expect(state.cancelled).toBe(1);
			expect(attempts()).toBe(2);
		},
	);

	it("should not let a handler that settles during a deferred timeout answer", async () => {
		const gate = Promise.withResolvers<void>();
		const result = await fetchApp(
			new Module()
				.middleware(async (_, next) =>
					Promise.race([next(), deferredTimeout(gate.promise)()]),
				)
				.route("GET", "/a", async () => {
					await Bun.sleep(10);
					gate.resolve();

					return ok("late");
				}),
		);

		expect(result.status).toBe(504);
		expect(await result.text()).toBe("timeout");
	});

	it("should not run the handler after a store that settles during a deferred timeout", async () => {
		const gate = Promise.withResolvers<void>();
		let runs = 0;
		const result = await fetchApp(
			new Module()
				.middleware(async (_, next) =>
					Promise.race([next(), deferredTimeout(gate.promise)()]),
				)
				.store(async () => {
					await Bun.sleep(10);
					gate.resolve();

					return { user: "u" };
				})
				.route("GET", "/a", () => {
					runs++;

					return ok("late");
				}),
		);

		expect(result.status).toBe(504);
		expect(runs).toBe(0);
	});

	it("should cancel the live content of a reply a middleware replaces after a settled next", async () => {
		const state = observed();
		const result = await fetchApp(
			new Module()
				.middleware(async (_, next) => {
					await next();

					return ok("replaced");
				})
				.route("GET", "/a", () => ok(state.stream)),
		);

		expect(await result.text()).toBe("replaced");
		await tick();
		expect(state.cancelled).toBe(1);
	});

	it.each([
		[
			"a stream",
			(state: ReturnType<typeof observed>): unknown => state.stream,
		],
		[
			"a Response body",
			(state: ReturnType<typeof observed>): unknown =>
				new Response(state.stream),
		],
	] as const)(
		"should cancel %s staged before a throw no boundary catches",
		async (_, content) => {
			const spy = spyOn(console, "error").mockImplementation(
				() => undefined,
			);

			try {
				const state = observed();
				const result = await fetchApp(
					new Module()
						.middleware(async (_context, next) => {
							await next();

							throw THROWN;
						})
						.route("GET", "/a", () => ok(content(state) as string)),
				);

				await tick();

				expect(result.status).toBe(500);
				expect(state.cancelled).toBe(1);
			} finally {
				spy.mockRestore();
			}
		},
	);

	it.each([1, 3])(
		"should stream every frame of an event stream a middleware wraps (%i frames)",
		async (yields) => {
			const rejections: unknown[] = [];
			const onRejection = (error: unknown): void => {
				rejections.push(error);
			};

			process.on("unhandledRejection", onRejection);

			try {
				const { flushed, module } = wrappedStream(yields);
				const result = await fetchApp(module);
				const text = await result.text();

				await tick();

				expect(text).toContain(`data: ${yields - 1}\n\n`);
				expect(text).toContain("event: return\n");
				expect(flushed()).toBe(1);
				expect(rejections).toEqual([]);
			} finally {
				process.off("unhandledRejection", onRejection);
			}
		},
	);

	it("should not log a client that aborts before the first event", async () => {
		const spy = spyOn(console, "error").mockImplementation(() => undefined);

		try {
			const controller = new AbortController();
			const pending = fetchApp(
				new Module().sse("GET", "/a", async function* ({ request }) {
					const { signal } = request.raw;
					const first = Promise.withResolvers<string>();

					signal.addEventListener("abort", () => {
						first.reject(signal.reason as Error);
					});

					yield { data: await first.promise };
				}),
				{ signal: controller.signal },
			);

			await tick();
			controller.abort();

			const result = await pending;

			expect(result.status).toBe(500);
			expect(spy).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});

	it("should answer an empty 500 the boundary never sees for a reply that cannot be serialized", async () => {
		const spy = spyOn(console, "error").mockImplementation(() => undefined);

		try {
			const caught: unknown[] = [];
			const loop: Record<string, unknown> = {};

			loop.self = loop;

			const result = await fetchApp(
				withBoundary(new Module(), caught).route("GET", "/a", () =>
					ok(loop),
				),
			);

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("");
			expect(caught).toEqual([]);
			expect(spy).toHaveBeenCalledTimes(1);
		} finally {
			spy.mockRestore();
		}
	});
});
