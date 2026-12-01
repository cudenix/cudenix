import { describe, expect, it } from "bun:test";

import type { StagedResponse } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { type Fail, fail, type Ok, ok, Reply } from "@/core/reply";
import { StagedHeaders } from "@/utils/headers/staged-headers";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import { schema } from "../helpers/schema";
import { appState, serveApp } from "../helpers/serve-app";

const BAD = [{ message: "bad" }];
const BAD_ISSUES = [{ message: "bad", path: [] }];

const race = { j: 0, k: 0, ran: 0 };

const hops = async (count: number): Promise<void> => {
	for (let i = 0; i < count; i++) {
		await Promise.resolve();
	}
};

const lateSchema: StandardSchemaV1 = {
	"~standard": {
		validate: async (value) => {
			await hops(race.k);

			return { value };
		},
		vendor: "test",
		version: 1,
	},
};

const lateWrap: StandardSchemaV1 = {
	"~standard": {
		validate: async (value) => {
			await hops(race.k);

			return { value: { wrapped: value } };
		},
		vendor: "test",
		version: 1,
	},
};

const timeoutAfterHops = async () => {
	await hops(race.j);

	return fail("timeout", { status: 504 });
};

const withTimeout = (): AnyModule =>
	new Module().middleware(async (_, next) =>
		Promise.race([next(), timeoutAfterHops()]),
	);

const statuses = (seen: unknown[]): AnyModule =>
	new Module().middleware(async (context, next) => {
		const settled = await next();
		const { content } = context.response;

		if (content instanceof Reply) {
			seen.push([content.status, content.success]);
		}

		return settled;
	});

const LATE_BRANCHES: [string, () => AnyModule, boolean][] = [
	[
		"a late handler reply",
		() =>
			withTimeout().route("GET", "/a", async () => {
				await hops(race.k);
				race.ran++;

				return ok("late");
			}),
		false,
	],
	[
		"an inner boundary that catches a late throw",
		() =>
			withTimeout()
				.middleware(async (_, next) => {
					try {
						return await next();
					} catch {
						return fail("boom", { status: 500 });
					}
				})
				.route("GET", "/a", async () => {
					await hops(race.k);
					race.ran++;

					throw new Error("late");
				}),
		false,
	],
	[
		"a late async store",
		() =>
			withTimeout()
				.store(async () => {
					await hops(race.k);

					return { user: "u" };
				})
				.route("GET", "/a", () => {
					race.ran++;

					return ok("late");
				}),
		true,
	],
	[
		"an inner middleware that calls next late",
		() =>
			withTimeout()
				.middleware(async (_, next) => {
					await hops(race.k);

					return next();
				})
				.route("GET", "/a", () => {
					race.ran++;

					return ok("late");
				}),
		true,
	],
	[
		"late deferred content",
		() =>
			withTimeout().route("GET", "/a", () => {
				race.ran++;

				return ok(async () => {
					await hops(race.k);

					return "late";
				});
			}),
		false,
	],
	[
		"a late async validator",
		() =>
			withTimeout().route(
				"GET",
				"/a",
				() => {
					race.ran++;

					return ok("late");
				},
				{ validator: { request: { query: lateSchema } } },
			),
		true,
	],
	[
		"a late handler reply behind a response schema",
		() =>
			withTimeout().route(
				"GET",
				"/a",
				async () => {
					await hops(race.k);
					race.ran++;

					return ok({ id: 1 });
				},
				{ validator: { response: { 200: schema() } } },
			),
		false,
	],
	[
		"a late async response schema",
		() =>
			withTimeout().route(
				"GET",
				"/a",
				() => {
					race.ran++;

					return ok({ id: 1 });
				},
				{ validator: { response: { 200: lateWrap } } },
			),
		false,
	],
	[
		"a late SSE return",
		() =>
			withTimeout().sse("GET", "/a", async function* () {
				await hops(race.k);
				race.ran++;

				if (race.k < 0) {
					yield { data: 0 };
				}

				return ok("late");
			}),
		false,
	],
	[
		"a late handler header",
		() =>
			withTimeout().route("GET", "/a", async (context) => {
				await hops(race.k);
				context.response.headers.set("x-late", "1");
				race.ran++;

				return ok("late");
			}),
		false,
	],
];

describe("core/chain", () => {
	describe("compilation", () => {
		it("should keep the endpoints of separate apps independent", async () => {
			const first = new Cudenix(
				new Module()
					.store(() => ({ value: "first" }))
					.route("GET", "/a", (context) => ok(context.store.value)),
			).compile();
			const second = new Cudenix(
				new Module()
					.store(() => ({ value: "second" }))
					.route("GET", "/b", (context) => ok(context.store.value)),
			).compile();

			const firstResponse = await first.fetch(
				new Request("http://localhost/a"),
			);
			const secondResponse = await second.fetch(
				new Request("http://localhost/b"),
			);

			expect(await firstResponse.text()).toBe("first");
			expect(await secondResponse.text()).toBe("second");
		});

		it("should keep one dispatcher per endpoint across requests", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const endpoint = appState(server.app).methods.GET!.endpoints[0]!;
			const { dispatch } = endpoint;

			expect(endpoint.response).toBeUndefined();

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(endpoint.dispatch).toBe(dispatch);
			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v1");
		});

		it("should answer a sync, chainless route without a promise", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", () => ok("v1")),
			).compile();

			const first = app.fetch(new Request("http://localhost/a"));
			const second = app.fetch(new Request("http://localhost/a"));

			expect(first).toBeInstanceOf(Response);
			expect(await (first as Response).text()).toBe("v1");
			expect(await (second as Response).text()).toBe("v1");
		});

		it("should answer an already settled async route without a promise", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", async () => ok("v1")),
			).compile();

			const result = app.fetch(new Request("http://localhost/a"));

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("v1");
		});

		it("should answer synchronously when an async handler has already settled behind a response schema", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", async () => ok({ n: 1 }), {
					validator: { response: { 200: schema<{ n: number }>() } },
				}),
			).compile();

			const result = app.fetch(new Request("http://localhost/a"));

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe('{"n":1}');
		});

		it("should answer a suspended async route with a promise", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", async () => {
					await Promise.resolve();

					return ok("v1");
				}),
			).compile();

			const pending = app.fetch(new Request("http://localhost/a"));

			expect(pending).toBeInstanceOf(Promise);

			const result = await pending;

			expect(await result.text()).toBe("v1");
		});

		it("should drop empty validators from the bound chain", async () => {
			const app = new Cudenix(
				new Module()
					.validator({ request: {} })
					.validator({ request: {} })
					.route("GET", "/a", () => ok("v1")),
			).compile();

			const endpoint = appState(app).methods.GET!.endpoints[0]!;
			const result = app.fetch(new Request("http://localhost/a"));

			expect(endpoint.chain).toEqual([]);
			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("v1");
		});
	});

	describe("chain semantics", () => {
		it("should run a store, validator, middleware, and route in order", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "store" }))
					.validator({
						request: {
							body: schema<{ v: string }>({
								map: () => ({ v: "valid" }),
							}),
						},
					})
					.middleware(async (_, next) => next())
					.route("POST", "/a", (context) =>
						ok(`${context.store.a}:${context.request.body.v}`),
					),
			);

			const first = await server.fetch("/a", { method: "POST" });
			const second = await server.fetch("/a", { method: "POST" });

			expect(await first.text()).toBe("store:valid");
			expect(await second.text()).toBe("store:valid");
		});

		it("should short-circuit on a failing store", async () => {
			let ran = 0;

			await using server = serveApp(
				new Module()
					.store(() => fail("denied", { status: 401 }))
					.route("GET", "/a", () => {
						ran++;

						return ok("v1");
					}),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(first.status).toBe(401);
			expect(second.status).toBe(401);
			expect(ran).toBe(0);
		});

		it("should let a middleware short-circuit without calling next", async () => {
			let ran = 0;

			await using server = serveApp(
				new Module()
					.middleware(() => ok("short"))
					.route("GET", "/a", () => {
						ran++;

						return ok("v1");
					}),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(await first.text()).toBe("short");
			expect(await second.text()).toBe("short");
			expect(ran).toBe(0);
		});

		it("should stage an already resolved fail from an async middleware that skips next", async () => {
			let ran = 0;

			const app = new Cudenix(
				new Module()
					.middleware(async () => fail("denied", { status: 401 }))
					.route("GET", "/a", () => {
						ran++;

						return ok("v1");
					}),
			);

			const first = app.fetch(new Request("http://localhost/a"));
			const second = app.fetch(new Request("http://localhost/a"));

			expect(first).toBeInstanceOf(Response);
			expect((first as Response).status).toBe(401);
			expect(await (first as Response).text()).toBe("denied");
			expect((second as Response).status).toBe(401);
			expect(ran).toBe(0);
		});

		it("should keep content staged by an already resolved async middleware that returns nothing", async () => {
			const app = new Cudenix(
				new Module()
					// @ts-expect-error
					.middleware(async (context) => {
						(context.response as StagedResponse).content =
							ok("from-middleware");
					})
					.route("GET", "/a", () => ok("unreachable")),
			);

			const result = app.fetch(new Request("http://localhost/a"));

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("from-middleware");
		});

		it("should stage the reply a suspended middleware returns after next", async () => {
			const app = new Cudenix(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return ok("after");
					})
					.route("GET", "/a", () => ok("route")),
			);

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("after");
		});

		it("should 422 on a failing validator", async () => {
			let ran = 0;

			await using server = serveApp(
				new Module()
					.validator({
						request: {
							body: schema({ check: () => false, issues: BAD }),
						},
					})
					.route("POST", "/a", () => {
						ran++;

						return ok("v1");
					}),
			);

			const first = await server.fetch("/a", { method: "POST" });
			const second = await server.fetch("/a", { method: "POST" });

			expect(first.status).toBe(422);
			expect(second.status).toBe(422);
			expect(await second.json()).toEqual({ body: BAD_ISSUES });
			expect(ran).toBe(0);
		});

		it("should preserve nested middleware order", async () => {
			const order: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						order.push("m1-before");

						const done = await next();

						order.push("m1-after");

						return done;
					})
					.middleware(async (_, next) => {
						order.push("m2-before");

						const done = await next();

						order.push("m2-after");

						return done;
					})
					.route("GET", "/a", () => {
						order.push("route");

						return ok("v1");
					}),
			);

			await server.fetch("/a");

			order.length = 0;

			await server.fetch("/a");

			expect(order).toEqual([
				"m1-before",
				"m2-before",
				"route",
				"m2-after",
				"m1-after",
			]);
		});

		it("should validate every key of a multi-slot validator", async () => {
			await using server = serveApp(
				new Module()
					.validator({
						request: {
							body: schema<{ v: string }>({
								map: () => ({ v: "body" }),
							}),
							query: schema<{ v: string }>({
								map: () => ({ v: "query" }),
							}),
						},
					})
					.route("POST", "/a", (context) =>
						ok(
							`${context.request.body.v}:${context.request.query.v}`,
						),
					),
			);

			const first = await server.fetch("/a", { method: "POST" });
			const second = await server.fetch("/a", { method: "POST" });

			expect(await first.text()).toBe("body:query");
			expect(await second.text()).toBe("body:query");
		});
	});

	describe("static responses", () => {
		it("should serve a static, chainless route from a prebuilt clone", async () => {
			await using server = serveApp(
				new Module().route("GET", "/b", ok("v2")),
			);

			const endpoint = appState(server.app).methods.GET!.endpoints[0]!;

			expect(endpoint.response).toBeInstanceOf(Response);

			const native = await server.fetch("/b");
			const inProcess = server.app.fetch(new Request(server.url("/b")));
			const again = await server.app.fetch(new Request(server.url("/b")));

			expect(inProcess).toBeInstanceOf(Response);
			expect(await native.text()).toBe("v2");
			expect(await (inProcess as Response).text()).toBe("v2");
			expect(await again.text()).toBe("v2");
		});

		it("should give each static endpoint its own clone dispatcher", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/b", ok("v2"))
					.route("GET", "/c", ok("v3")),
			);

			const { endpoints } = appState(server.app).methods.GET!;
			const first = endpoints[0]!;
			const second = endpoints[1]!;

			expect(first.dispatch).not.toBe(second.dispatch);
			expect(
				first.dispatch(new Request(server.url("/b")), undefined),
			).not.toBe(first.response);

			const b = await server.fetch("/b");
			const c = await server.fetch("/c");

			expect(await b.text()).toBe("v2");
			expect(await c.text()).toBe("v3");
		});

		it("should serve a static wildcard route from a prebuilt clone", async () => {
			await using server = serveApp(
				new Module().route("GET", "/b/...rest", ok("v2")),
			);

			const endpoint = appState(server.app).methods.GET!.endpoints[0]!;

			expect(endpoint.response).toBeInstanceOf(Response);

			const first = await server.fetch("/b/x/y");
			const second = await server.fetch("/b/x/y");

			expect(await first.text()).toBe("v2");
			expect(await second.text()).toBe("v2");
		});

		it("should not prebuild a static route that has chain links", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => next())
					.route("GET", "/b", ok("v2")),
			);

			const endpoint = appState(server.app).methods.GET!.endpoints[0]!;
			const result = await server.fetch("/b");

			expect(endpoint.response).toBeUndefined();
			expect(await result.text()).toBe("v2");
		});
	});

	describe("context", () => {
		it("should expose every context field to a handler", async () => {
			const app: Cudenix<AnyModule> = new Cudenix(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-value", "v1");
					context.response.cookies.set("outgoing", "v1");

					return ok(
						String(
							context.request.raw.method === "GET" &&
								context.route === "/a" &&
								context.server === app.server &&
								Object.getPrototypeOf(context.store) === null &&
								Object.keys(context).join(",") ===
									"request,response,route,server,store",
						),
					);
				}),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("true");
			expect(result.headers.get("x-value")).toBe("v1");
			expect(result.headers.get("set-cookie")).toStartWith("outgoing=v1");
		});

		it("should accept a handler that destructures its context", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", ({ request }) =>
					ok(request.raw.method),
				),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("GET");
		});

		it("should create response cookies and headers on first access", async () => {
			const staged: StagedResponse[] = [];

			const app = new Cudenix(
				new Module()
					.route("GET", "/a", (context) => {
						staged.push(context.response as StagedResponse);

						return ok("v1");
					})
					.route("GET", "/b", (context) => {
						staged.push(context.response as StagedResponse);

						context.response.headers.set("x-value", "v1");

						return ok("v1");
					}),
			).compile();

			await app.fetch(new Request("http://localhost/a"));
			await app.fetch(new Request("http://localhost/b"));

			expect(staged[0]!.stagedCookies).toBeUndefined();
			expect(staged[0]!.stagedHeaders).toBeUndefined();
			expect(staged[1]!.stagedCookies).toBeUndefined();
			expect(staged[1]!.stagedHeaders).toBeInstanceOf(StagedHeaders);
			expect(staged[1]!.stagedHeaders).not.toBeInstanceOf(Headers);
		});

		it("should stage headers set by a handler", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-value", "v1");

					return ok("v1");
				}),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(result.headers.get("x-value")).toBe("v1");
			expect(result.headers.get("set-cookie")).toBeNull();
		});

		it("should read incoming cookies and stage outgoing ones", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: { cookies: schema<{ incoming?: string }>() },
					})
					.route("GET", "/a", (context) => {
						const incoming =
							context.request.cookies.incoming ?? null;

						context.response.cookies.set(
							"outgoing",
							incoming ?? "none",
						);

						return ok(incoming);
					}),
			).compile();

			const result = await app.fetch(
				new Request("http://localhost/a", {
					headers: { cookie: "incoming=v1" },
				}),
			);

			expect(await result.text()).toBe("v1");
			expect(result.headers.get("set-cookie")).toStartWith("outgoing=v1");
		});

		it("should combine staged content and cookies", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("outgoing", "v1");

					return ok("staged");
				}),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("staged");
			expect(result.headers.get("set-cookie")).toStartWith("outgoing=v1");
		});

		it("should combine staged cookies and headers", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("outgoing", "v1");
					context.response.headers.set("x-value", "v1");

					return ok("v1");
				}),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("v1");
			expect(result.headers.get("x-value")).toBe("v1");
			expect(result.headers.get("set-cookie")).toStartWith("outgoing=v1");
		});

		it("should keep content staged by a middleware that skips next", async () => {
			const app = new Cudenix(
				new Module()
					// @ts-expect-error
					.middleware((context) => {
						(context.response as StagedResponse).content =
							ok("from-middleware");
					})
					.route("GET", "/a", () => ok("unreachable")),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("from-middleware");
		});

		it("should let a middleware override the route content after next", async () => {
			const app = new Cudenix(
				new Module()
					// @ts-expect-error
					.middleware((context, next) => {
						void next();
						(context.response as StagedResponse).content =
							ok("overridden");
					})
					.route("GET", "/a", (context) => {
						context.response.headers.set("x-value", "v1");

						return ok("route");
					}),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("overridden");
			expect(result.headers.get("x-value")).toBe("v1");
		});

		it("should expose path params next to staged headers", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a/:id", (context) => {
					context.response.headers.set("x-value", "v1");

					return ok(context.request.params.id);
				}),
			).compile();

			const result = await app.fetch(
				new Request("http://localhost/a/42"),
			);

			expect(await result.text()).toBe("42");
			expect(result.headers.get("x-value")).toBe("v1");
		});
	});

	describe("promises", () => {
		it("should await a Promise returned by a route without an async declaration", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", (): Promise<Ok<"v1">> =>
					Promise.resolve(ok("v1")),
				),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("v1");
		});

		it("should await Promises returned by chain callbacks without an async declaration", async () => {
			const app = new Cudenix(
				new Module()
					.middleware((_context, next) => next())
					.store((): Promise<{ a: string }> =>
						Promise.resolve({ a: "v1" }),
					)
					.validator({
						request: { query: schema({ async: "resolved" }) },
					})
					.route("GET", "/a", (context) => ok(context.store.a)),
			).compile();

			const result = await app.fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("v1");
		});

		it("should await a store and middleware declared async", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => next())
					.store(async () => ({ a: "v1" }))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v1");
		});

		it("should answer a fully synchronous chain without a promise", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.middleware((_context, next) => next())
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const first = server.app.fetch(new Request(server.url("/a")));
			const second = server.app.fetch(new Request(server.url("/a")));

			expect(first).toBeInstanceOf(Response);
			expect(second).toBeInstanceOf(Response);
			expect(await (first as Response).text()).toBe("v1");
			expect(await (second as Response).text()).toBe("v1");
		});

		it("should answer with a promise when any handler suspends", async () => {
			await using server = serveApp(
				new Module()
					.store(async () => {
						await Promise.resolve();

						return { a: "v1" };
					})
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const pending = server.app.fetch(new Request(server.url("/a")));

			expect(pending).toBeInstanceOf(Promise);

			const result = await pending;

			expect(await result.text()).toBe("v1");
		});

		it("should keep a gating middleware correct in both branches", async () => {
			await using server = serveApp(
				new Module()
					.middleware((context, next) =>
						context.request.raw.headers.get("authorization")
							? next()
							: fail("denied", { status: 401 }),
					)
					.route("GET", "/a", () => ok("v1")),
			);

			const denied = await server.fetch("/a");
			const allowed = await server.fetch("/a", {
				headers: { authorization: "token" },
			});
			const deniedAgain = await server.fetch("/a");

			expect(denied.status).toBe(401);
			expect(allowed.status).toBe(200);
			expect(await allowed.text()).toBe("v1");
			expect(deniedAgain.status).toBe(401);
		});

		it("should await a bound async route handler", async () => {
			// oxlint-disable-next-line eslint/no-extra-bind -- a bound function hides its AsyncFunction constructor, which is what this test covers
			const handler = (async (): Promise<Ok<"v1">> => ok("v1")).bind(
				null,
			);

			await using server = serveApp(
				new Module().route("GET", "/a", handler),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should short-circuit on a failing bound async store", async () => {
			let ran = 0;

			const store = (async (): Promise<Fail<"denied", 401>> =>
				// oxlint-disable-next-line eslint/no-extra-bind -- a bound function hides its AsyncFunction constructor, which is what this test covers
				fail("denied", { status: 401 })).bind(null);

			await using server = serveApp(
				new Module().store(store).route("GET", "/a", () => {
					ran++;

					return ok("v1");
				}),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(first.status).toBe(401);
			expect(second.status).toBe(401);
			expect(ran).toBe(0);
		});

		it("should run a sync validator without a promise", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							query: schema<{ v: string }>({
								map: () => ({ v: "sync" }),
							}),
						},
					})
					.route("GET", "/a", (context) =>
						ok(context.request.query.v),
					),
			);

			const first = app.fetch(new Request("http://localhost/a"));
			const second = app.fetch(new Request("http://localhost/a"));

			expect(first).toBeInstanceOf(Response);
			expect(await (first as Response).text()).toBe("sync");
			expect(await (second as Response).text()).toBe("sync");
		});

		it("should run an already resolved async validator without a promise", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							query: schema<{ v: string }>({
								async: "resolved",
								map: () => ({ v: "resolved" }),
							}),
						},
					})
					.route("GET", "/a", (context) =>
						ok(context.request.query.v),
					),
			);

			const result = app.fetch(new Request("http://localhost/a"));

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("resolved");
		});

		it("should run a suspended async validator with a promise", async () => {
			await using server = serveApp(
				new Module()
					.validator({
						request: {
							body: schema<{ v: string }>({
								async: "suspended",
								map: () => ({ v: "suspended" }),
							}),
						},
					})
					.route("POST", "/a", (context) =>
						ok(context.request.body.v),
					),
			);

			const pending = server.app.fetch(
				new Request(server.url("/a"), { method: "POST" }),
			);
			const served = await server.fetch("/a", { method: "POST" });

			expect(pending).toBeInstanceOf(Promise);

			const result = await pending;

			expect(await result.text()).toBe("suspended");
			expect(await served.text()).toBe("suspended");
		});
	});

	describe("request slots", () => {
		it("should validate the raw slot in each validator and merge their outputs", async () => {
			const first = schema<{ step: string }>({
				map: () => ({ step: "1" }),
			});
			const second = schema<{ step: string }>();

			const app = new Cudenix(
				new Module()
					.validator({ request: { query: first } })
					.validator({ request: { query: second } })
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await app.fetch(
				new Request("http://localhost/a?value=first"),
			);

			expect(await result.text()).toBe("v1");
			expect(first.inputs).toEqual([{ value: "first" }]);
			expect(second.inputs).toEqual([{ value: "first" }]);
		});

		it("should hand the raw slot to a later failing validator", async () => {
			let routes = 0;

			const first = schema<{ step: string }>({
				map: () => ({ step: "1" }),
			});
			const second = schema({ check: () => false, issues: BAD });

			const app = new Cudenix(
				new Module()
					.validator({ request: { query: first } })
					.validator({ request: { query: second } })
					.route("GET", "/a", () => {
						routes++;

						return ok("v1");
					}),
			);

			const result = await app.fetch(
				new Request("http://localhost/a?value=first"),
			);

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({ query: BAD_ISSUES });
			expect(first.inputs).toEqual([{ value: "first" }]);
			expect(second.inputs).toEqual([{ value: "first" }]);
			expect(routes).toBe(0);
		});

		it("should parse the body once across validators", async () => {
			const first = schema();
			const second = schema();

			const app = new Cudenix(
				new Module()
					.validator({ request: { body: first } })
					.validator({ request: { body: second } })
					.route("POST", "/a", (context) => ok(context.request.body)),
			);

			const result = await app.fetch(
				new Request("http://localhost/a", {
					body: JSON.stringify({ value: "body" }),
					headers: { "content-type": "application/json" },
					method: "POST",
				}),
			);

			expect(await result.json()).toEqual({ value: "body" });
			expect(first.inputs).toEqual([{ value: "body" }]);
			expect(second.inputs).toEqual([{ value: "body" }]);
		});

		it("should 422 through a suspended async validator", async () => {
			let ran = 0;

			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							query: schema({
								async: "suspended",
								check: () => false,
								issues: BAD,
							}),
						},
					})
					.route("GET", "/a", () => {
						ran++;

						return ok("v1");
					}),
			);

			const pending = app.fetch(new Request("http://localhost/a?v=1"));

			expect(pending).toBeInstanceOf(Promise);

			const result = await pending;

			expect(result.status).toBe(422);
			expect(await result.json()).toEqual({ query: BAD_ISSUES });
			expect(ran).toBe(0);
		});

		it("should 422 through an already resolved async validator without a promise", async () => {
			const app = new Cudenix(
				new Module()
					.validator({
						request: {
							query: schema({
								async: "resolved",
								check: () => false,
								issues: BAD,
							}),
						},
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = app.fetch(new Request("http://localhost/a?v=1"));

			expect(result).toBeInstanceOf(Response);
			expect((result as Response).status).toBe(422);
			expect(await (result as Response).json()).toEqual({
				query: BAD_ISSUES,
			});
		});

		it("should parse cookies and headers for their validators", async () => {
			const cookies = schema();
			const headers = schema();

			const app = new Cudenix(
				new Module()
					.validator({ request: { cookies, headers } })
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await app.fetch(
				new Request("http://localhost/a", {
					headers: { cookie: "a=v1; b=v2", "x-test": "yes" },
				}),
			);

			expect(await result.text()).toBe("v1");
			expect(cookies.inputs).toEqual([{ a: "v1", b: "v2" }]);
			expect(headers.inputs[0]).toMatchObject({
				cookie: "a=v1; b=v2",
				"x-test": "yes",
			});
		});

		it("should stream SSE after validation", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { query: schema() } })
					.sse("GET", "/events", async function* ({ request }) {
						yield { data: request.query };
					}),
			);

			const result = await server.fetch("/events?v=1");

			expect(await result.text()).toBe(
				'data: {"v":"1"}\n\nevent: return\ndata: null\n\n',
			);
		});

		it("should parse params identically through native and regexp dispatch", async () => {
			const params = schema();

			await using server = serveApp(
				new Module()
					.validator({ request: { params } })
					.route("GET", "/users/:id", () => ok("v1")),
			);

			const native = await server.fetch("/users/42");
			const fallback = await server.app.fetch(
				new Request(server.url("/users/42")),
			);

			expect(await native.text()).toBe("v1");
			expect(await fallback.text()).toBe("v1");
			expect(params.inputs).toEqual([{ id: "42" }, { id: "42" }]);
		});

		it("should expose empty params when a route has no param keys", async () => {
			const app = new Cudenix(
				new Module()
					.validator({ request: { params: schema() } })
					.route("GET", "/plain", (context) =>
						ok(context.request.params),
					),
			).compile();

			const endpoint = appState(app).methods.GET!.endpoints[0]!;
			const nativeRequest = Object.assign(
				new Request("http://localhost/plain"),
				{ params: {} },
			);
			const native = await endpoint.dispatch(nativeRequest, undefined);
			const fallback = await app.fetch(
				new Request("http://localhost/plain"),
			);

			expect(await native.json()).toEqual({});
			expect(await fallback.json()).toEqual({});
		});

		it("should decode params from the match even when the request carries params", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/users/:id", (context) =>
					ok(context.request.params.id),
				),
			).compile();

			const request = Object.assign(
				new Request("http://localhost/users/from-url"),
				{ params: { id: "from-request" } },
			);
			const result = await app.fetch(request);

			expect(await result.text()).toBe("from-url");
		});

		it("should omit absent optional params", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/named/:value?", (context) =>
						ok(Object.entries(context.request.params)),
					)
					.route("GET", "/rest/...values?", (context) =>
						ok(Object.entries(context.request.params)),
					),
			).compile();

			const namedMissing = await app.fetch(
				new Request("http://localhost/named"),
			);
			const namedPresent = await app.fetch(
				new Request("http://localhost/named/v1"),
			);
			const restMissing = await app.fetch(
				new Request("http://localhost/rest"),
			);
			const restPresent = await app.fetch(
				new Request("http://localhost/rest/v1/v2"),
			);

			expect(await namedMissing.json()).toEqual([]);
			expect(await namedPresent.json()).toEqual([["value", "v1"]]);
			expect(await restMissing.json()).toEqual([]);
			expect(await restPresent.json()).toEqual([
				["values", ["v1", "v2"]],
			]);
		});

		it("should read each property of a store result once", async () => {
			let reads = 0;
			const value = {} as Record<string, unknown>;

			Object.defineProperty(value, "observed", {
				enumerable: true,
				get() {
					reads++;

					return true;
				},
			});

			const app = new Cudenix(
				new Module()
					.store(() => value)
					.validator({ request: { query: schema() } })
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await app.fetch(
				new Request("http://localhost/a?v=1"),
			);

			expect(await result.text()).toBe("v1");
			expect(reads).toBe(1);
		});

		it("should keep a store failure ahead of validation as a short circuit", async () => {
			let ran = 0;

			const query = schema();

			const app = new Cudenix(
				new Module()
					.store(() => fail("denied", { status: 401 }))
					.validator({ request: { query } })
					.route("GET", "/a", () => {
						ran++;

						return ok("v1");
					}),
			);

			const result = await app.fetch(
				new Request("http://localhost/a?v=1"),
			);

			expect(result.status).toBe(401);
			expect(query.inputs).toEqual([]);
			expect(ran).toBe(0);
		});

		it("should parse the body and hand it to the validator", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { body: schema() } })
					.route("POST", "/a", (context) => ok(context.request.body)),
			);

			const result = await server.fetch("/a", {
				body: JSON.stringify({ v: "hi" }),
				headers: { "content-type": "application/json" },
				method: "POST",
			});

			expect(await result.json()).toEqual({ v: "hi" });
		});

		it("should parse the query and hand it to the validator", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { query: schema() } })
					.route("GET", "/a", (context) => ok(context.request.query)),
			);

			const result = await server.fetch("/a?v=hi&n=2");

			expect(await result.json()).toEqual({ n: "2", v: "hi" });
		});

		it("should resolve params from a Bun-native route and hand them to the validator", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { params: schema() } })
					.route("GET", "/a/:p1", (context) =>
						ok(context.request.params),
					),
			);

			const result = await server.fetch("/a/1");

			expect(await result.json()).toEqual({ p1: "1" });
		});

		it("should resolve params through the regexp fallback and hand them to the validator", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { params: schema() } })
					.route("GET", "/a/:p1", (context) =>
						ok(context.request.params),
					),
			);

			const result = await server.app.fetch(
				new Request(server.url("/a/1")),
			);

			expect(await result.json()).toEqual({ p1: "1" });
		});

		it("should not parse a slot no validator declares", async () => {
			await using server = serveApp(
				new Module()
					.validator({ request: { body: schema() } })
					.route("POST", "/a", (context) =>
						ok(
							typeof (context.request as Record<string, unknown>)
								.query,
						),
					),
			);

			const result = await server.fetch("/a?v=hi", { method: "POST" });

			expect(await result.text()).toBe("undefined");
		});
	});

	describe("abandoned branches", () => {
		it.each(LATE_BRANCHES)(
			"should answer the timeout and stop %s from writing or running the handler after it",
			async (_, build, gated) => {
				const app = new Cudenix(build()).compile();

				for (let j = 0; j < 8; j++) {
					for (let k = j + 1; k < j + 14; k++) {
						race.j = j;
						race.k = k;
						race.ran = 0;

						const result = await app.fetch(
							new Request("http://localhost/a"),
						);
						const { ran } = race;

						expect(result.status).toBe(504);
						expect(await result.text()).toBe("timeout");

						await hops(40);

						if (gated) {
							expect(race.ran).toBe(ran);
						}
					}
				}
			},
		);

		it("should keep a header the abandoned branch set itself before the timeout answered", async () => {
			const opened = Promise.withResolvers<void>();
			const finished = Promise.withResolvers<void>();
			const result = await new Cudenix(
				new Module()
					.middleware(async (_, next) => {
						void next();
						opened.resolve();
						await hops(2);

						return fail("timeout", { status: 504 });
					})
					.route("GET", "/a", async (context) => {
						await opened.promise;
						context.response.headers.set("x-late", "1");
						await finished.promise;

						return ok("late");
					}),
			).fetch(new Request("http://localhost/a"));

			finished.resolve();

			expect(result.status).toBe(504);
			expect(await result.text()).toBe("timeout");
			expect(result.headers.get("x-late")).toBe("1");
		});

		it("should answer what an outer middleware returns around a branch a timeout cut", async () => {
			const gate = Promise.withResolvers<void>();
			const result = await new Cudenix(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return ok("outer");
					})
					.middleware(async (_, next) => {
						void next();
						await hops(2);

						return fail("timeout", { status: 504 });
					})
					.route("GET", "/a", async () => {
						await gate.promise;

						return ok("late");
					}),
			).fetch(new Request("http://localhost/a"));

			gate.resolve();

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("outer");
		});

		it("should run the downstream again when a middleware calls next after it settled", async () => {
			const result = await new Cudenix(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return next();
					})
					.route("GET", "/a", async () => {
						await hops(2);

						return ok("again");
					}),
			).fetch(new Request("http://localhost/a"));

			expect(await result.text()).toBe("again");
		});
	});

	describe("Response replies", () => {
		it.each<[string, () => Reply<unknown, number, boolean>]>([
			["a Response", () => ok(new Response(null, { status: 404 }))],
			[
				"deferred content that produces a Response",
				() => ok(() => new Response(null, { status: 404 })),
			],
			[
				"async deferred content that produces a Response",
				() => ok(async () => new Response(null, { status: 404 })),
			],
		])(
			"should show a middleware the status and success of %s",
			async (_, reply) => {
				const seen: unknown[] = [];
				const result = await new Cudenix(
					statuses(seen).route("GET", "/a", reply),
				).fetch(new Request("http://localhost/a"));

				expect(result.status).toBe(404);
				expect(seen).toEqual([[404, false]]);
			},
		);

		it("should keep the status of the reply for deferred content that is not a Response", async () => {
			const seen: unknown[] = [];
			const result = await new Cudenix(
				statuses(seen).route("GET", "/a", () =>
					ok(async () => "made", { status: 201 }),
				),
			).fetch(new Request("http://localhost/a"));

			expect(result.status).toBe(201);
			expect(await result.text()).toBe("made");
			expect(seen).toEqual([[201, true]]);
		});
	});
});
