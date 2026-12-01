import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	spyOn,
} from "bun:test";

import { Context } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module, type ModuleState } from "@/core/module";
import { fail, ok, Reply } from "@/core/reply";
import {
	readResponses,
	type ResponseSchemas,
	validateReply,
	validateStaticReply,
} from "@/core/response-validator";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import { request } from "../helpers/request";
import { schema } from "../helpers/schema";
import { appState, serveApp } from "../helpers/serve-app";
import { withBoundary } from "../helpers/with-boundary";

interface Row {
	createdAt: Date;
	id: string;
	passwordHash: string;
}

const ROW: Row = { createdAt: new Date(0), id: "1", passwordHash: "x" };

const PUBLIC = { createdAt: "1970-01-01T00:00:00.000Z", id: "1" };

const publicUser = (async?: "resolved" | "suspended") =>
	schema<{ createdAt: string; id: string }, Row>({
		async,
		map: ({ createdAt, id }) => ({
			createdAt: createdAt.toISOString(),
			id,
		}),
	});

const rejecting = (async?: "resolved" | "suspended") =>
	schema({
		async,
		check: () => false,
		issues: [{ message: "bad", path: [{ key: "id" }] }],
	});

const thrown = (run: () => unknown): unknown => {
	try {
		run();
	} catch (error) {
		return error;
	}

	return undefined;
};

const contextWith = (content: unknown) => {
	const context = new Context(request("/a"), undefined, "/a", undefined);

	context.response.content = content as Reply<unknown>;

	return context;
};

const unchecked = (schemas: ResponseSchemas): ResponseSchemas => schemas;

const users = (async?: "resolved" | "suspended"): AnyModule =>
	new Module()
		.route(
			"GET",
			"/users/:id",
			({ request: { params } }) =>
				params.id === "0"
					? fail({ reason: "missing" as const }, { status: 404 })
					: ok(ROW),
			{
				validator: {
					response: {
						200: publicUser(async),
						404: schema<{ reason: "missing" }>({
							map: () => ({ reason: "missing" }),
						}),
					},
				},
			},
		)
		.route("POST", "/users", () => ok(ROW, { status: 201 }), {
			validator: { response: unchecked({ 200: rejecting() }) },
		});

const mismatchRoute = (module: AnyModule): AnyModule =>
	module.route("GET", "/a", () => ok({ id: 1 }), {
		validator: { response: { 200: rejecting() } },
	});

const staticMismatch = () =>
	new Cudenix(
		new Module().route("GET", "/a", fail({ id: 1 }, { status: 404 }), {
			validator: { response: { 404: rejecting() } },
		}),
	);

const withResponse = (response: unknown) =>
	new Cudenix(
		new Module().route("GET", "/a", () => ok("v1"), {
			validator: { response: response as ResponseSchemas },
		}),
	);

const sseApp = (
	ending: "early fail" | "early ok" | "fail" | "ok",
	async?: "resolved" | "suspended",
): Cudenix<AnyModule> =>
	new Cudenix(
		new Module().sse(
			"GET",
			"/events",
			async function* () {
				if (ending === "early fail") {
					return fail(ROW, { status: 404 });
				}

				if (ending === "early ok") {
					return ok(ROW);
				}

				yield { data: 1 };

				return ending === "ok" ? ok(ROW) : fail(ROW, { status: 404 });
			},
			{
				validator: {
					response: {
						200: publicUser(async),
						404: publicUser(async),
					},
				},
			},
		),
	);

const readEvents = async (app: Cudenix<AnyModule>): Promise<Response> =>
	app.fetch(new Request("http://localhost/events"));

let errors: Mock<typeof console.error>;

describe("core/response-validator", () => {
	beforeEach(() => {
		errors = spyOn(console, "error").mockReturnValue(undefined);
	});

	afterEach(() => {
		errors.mockRestore();
	});

	describe("readResponses", () => {
		it("should skip a route without schemas, with an empty object or with only undefined values", () => {
			expect(readResponses(undefined)).toBeUndefined();
			expect(readResponses({})).toBeUndefined();
			expect(readResponses({ 200: undefined, 99: undefined })).toBe(
				undefined,
			);
		});

		it("should read ~standard once per status into a prototype-less table", () => {
			const { "~standard": standard } = schema();

			let reads = 0;

			const counted: StandardSchemaV1 = {
				get "~standard"() {
					reads++;

					return standard;
				},
			};
			const bound = readResponses({
				200: counted,
				204: undefined,
				404: counted,
			})!;

			expect(reads).toBe(2);
			expect(Object.getPrototypeOf(bound)).toBeNull();
			expect(Object.keys(bound)).toEqual(["200", "404"]);
			expect(bound[200]).toBe(standard);
		});

		it("should read a callable Standard Schema", () => {
			const { "~standard": standard } = schema();
			const callable = Object.assign(() => undefined, {
				"~standard": standard,
			});

			expect(readResponses({ 200: callable })![200]).toBe(standard);
		});

		it.each(["199", "600", "20", "2000", "abc", "200.5"])(
			"should throw on the status %p",
			(status) => {
				expect(() => readResponses({ [status]: schema() })).toThrow(
					`response schema status "${status}" must be between 200 and 599`,
				);
			},
		);

		it.each([null, {}, { v: 1 }, { "~standard": {} }])(
			"should throw on a value that is not a Standard Schema (%p)",
			(value) => {
				expect(() => readResponses({ 201: value })).toThrow(
					"response schema for status 201 must be a Standard Schema",
				);
			},
		);
	});

	describe("validateReply", () => {
		it("should leave a context without a reply untouched", () => {
			const standards = readResponses({ 200: rejecting() })!;
			const stream = new ReadableStream();

			expect(
				validateReply(contextWith(undefined), standards),
			).toBeUndefined();
			expect(
				validateReply(contextWith(stream), standards),
			).toBeUndefined();
		});

		it("should keep the reply when the schema returns the same value", () => {
			const reply = ok({ id: "1" });
			const context = contextWith(reply);

			void validateReply(context, readResponses({ 200: schema() })!);

			expect(context.response.content).toBe(reply);
		});

		it("should replace the reply with the output and keep status and success", () => {
			const context = contextWith(fail(ROW, { status: 409 }));

			void validateReply(context, readResponses({ 409: publicUser() })!);

			expect(context.response.content).toBeInstanceOf(Reply);
			expect(context.response.content).toEqual(
				fail(PUBLIC, { status: 409 }),
			);
		});

		it("should validate an already resolved schema without a promise", () => {
			const context = contextWith(ok(ROW));

			expect(
				validateReply(
					context,
					readResponses({ 200: publicUser("resolved") })!,
				),
			).toBeUndefined();
			expect(
				(context.response.content as Reply<unknown>).content,
			).toEqual(PUBLIC);
		});

		it("should return a promise for a suspended schema", async () => {
			const context = contextWith(ok(ROW));
			const pending = validateReply(
				context,
				readResponses({ 200: publicUser("suspended") })!,
			);

			expect(pending).toBeInstanceOf(Promise);

			await pending;

			expect(
				(context.response.content as Reply<unknown>).content,
			).toEqual(PUBLIC);
		});

		it("should throw with the status, method, route and normalized issues", () => {
			const error = thrown(() =>
				validateReply(
					contextWith(ok({ id: 1 })),
					readResponses({ 200: rejecting() })!,
				),
			) as Error;

			expect(error).toBeInstanceOf(Error);
			expect(error.message).toBe(
				'response 200 of "GET /a" does not match its schema',
			);
			expect(error.cause).toEqual([{ message: "bad", path: ["id"] }]);
		});

		it("should unstage the rejected reply before throwing", () => {
			const context = contextWith(ok({ id: 1 }));

			thrown(() =>
				validateReply(context, readResponses({ 200: rejecting() })!),
			);

			expect(context.response.content).toBeUndefined();
		});

		it.each([undefined, "resolved", "suspended"] as const)(
			"should cancel the stream of a reply its %p schema rejects",
			async (async) => {
				let cancelled = 0;
				const body = new ReadableStream<Uint8Array>({
					cancel() {
						cancelled++;
					},
				});
				const context = contextWith(ok(body));
				const pending = Promise.try(() =>
					validateReply(
						context,
						readResponses({ 200: rejecting(async) })!,
					),
				);

				await pending.catch(() => undefined);

				expect(context.response.content).toBeUndefined();
				expect(cancelled).toBe(1);
			},
		);

		it("should reject for a suspended schema with issues and unstage the reply", async () => {
			const context = contextWith(ok({ id: 1 }));
			const pending = validateReply(
				context,
				readResponses({ 200: rejecting("suspended") })!,
			) as Promise<void>;
			const error = (await pending.catch(
				(error_: unknown) => error_,
			)) as Error;

			expect(error.message).toBe(
				'response 200 of "GET /a" does not match its schema',
			);
			expect(context.response.content).toBeUndefined();
		});
	});

	describe("validateStaticReply", () => {
		it("should return the reply untouched without a schema for its status or with a raw Response", () => {
			const standards = readResponses({ 404: rejecting() })!;
			const plain = ok("v1");
			const raw = ok(new Response("x", { status: 404 }));

			expect(validateStaticReply(plain, standards, "GET /a")).toBe(plain);
			expect(validateStaticReply(raw, standards, "GET /a")).toBe(raw);
		});

		it("should validate a sync and an already resolved schema", () => {
			const same = ok({ id: "1" });

			expect(
				validateStaticReply(
					same,
					readResponses({ 200: schema() })!,
					"GET /a",
				),
			).toBe(same);
			expect(
				validateStaticReply(
					ok(ROW),
					readResponses({ 200: publicUser("resolved") })!,
					"GET /a",
				),
			).toEqual(ok(PUBLIC));
		});

		it("should defer a pending schema to the request and swallow its later rejection", async () => {
			const later =
				Promise.withResolvers<StandardSchemaV1.Result<unknown>>();
			const pending: StandardSchemaV1 = {
				"~standard": {
					validate: () => later.promise,
					vendor: "test",
					version: 1,
				},
			};

			expect(
				validateStaticReply(
					ok("v1"),
					readResponses({ 200: pending })!,
					"GET /a",
				),
			).toBeUndefined();

			later.reject(new Error("late"));

			await Bun.sleep(0);
		});

		it("should throw with the route, the status and normalized issues", () => {
			const error = thrown(() =>
				validateStaticReply(
					fail({ id: 1 }, { status: 404 }),
					readResponses({ 404: rejecting() })!,
					"GET /a",
				),
			) as Error;

			expect(error.message).toBe(
				'static route "GET /a" does not match its response schema for status 404',
			);
			expect(error.cause).toEqual([{ message: "bad", path: ["id"] }]);
		});
	});

	describe("dispatch", () => {
		it.each([undefined, "resolved", "suspended"] as const)(
			"should strip and transform the reply of a declared status (%s)",
			async (async) => {
				const app = new Cudenix(users(async));

				const one = await app.fetch(request("/users/1"));
				const missing = await app.fetch(request("/users/0"));

				expect(one.status).toBe(200);
				expect(await one.json()).toEqual(PUBLIC);
				expect(missing.status).toBe(404);
				expect(await missing.json()).toEqual({ reason: "missing" });
			},
		);

		it("should leave a status without a schema untouched", async () => {
			const app = new Cudenix(users());

			const result = await app.fetch(
				request("/users", { method: "POST" }),
			);

			expect(result.status).toBe(201);
			expect(await result.json()).toEqual({
				...ROW,
				createdAt: ROW.createdAt.toISOString(),
			});
		});

		it("should answer the same over the network", async () => {
			await using server = serveApp(users("suspended"));

			const one = await server.fetch("/users/1");

			expect(await one.json()).toEqual(PUBLIC);
			expect(server.fallbackCalls()).toBe(0);
		});

		it("should validate sync and async deferred content once it resolves", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/sync", () => ok(() => ROW), {
						validator: { response: { 200: publicUser() } },
					})
					.route(
						"GET",
						"/async",
						() =>
							ok(async () => {
								await Promise.resolve();

								return ROW;
							}),
						{ validator: { response: { 200: publicUser() } } },
					),
			);

			const sync = await app.fetch(request("/sync"));
			const async = await app.fetch(request("/async"));

			expect(await sync.json()).toEqual(PUBLIC);
			expect(await async.json()).toEqual(PUBLIC);
		});

		it("should validate the reply of a resolved and a suspended async handler", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/resolved", async () => ok(ROW), {
						validator: { response: { 200: publicUser() } },
					})
					.route(
						"GET",
						"/suspended",
						async () => {
							await Promise.resolve();

							return ok(ROW);
						},
						{ validator: { response: { 200: publicUser() } } },
					),
			);

			const resolved = await app.fetch(request("/resolved"));
			const suspended = await app.fetch(request("/suspended"));

			expect(await resolved.json()).toEqual(PUBLIC);
			expect(await suspended.json()).toEqual(PUBLIC);
		});

		it("should not validate a raw Response and keep its instance", async () => {
			const raw = new Response("raw", { status: 200 });
			const check = schema({ check: () => false });
			const app = new Cudenix(
				new Module().route("GET", "/a", () => ok(raw), {
					validator: { response: { 200: check } },
				}),
			);

			const result = await app.fetch(request("/a"));

			expect(result).toBe(raw);
			expect(await result.text()).toBe("raw");
			expect(check.inputs).toEqual([]);
		});

		it("should hand a ReadableStream and a Blob to the schema as they are", async () => {
			const stream = new ReadableStream();
			const blob = new Blob(["b"]);
			const seen = schema();
			const app = new Cudenix(
				new Module()
					.route("GET", "/stream", () => ok(stream), {
						validator: { response: { 200: seen } },
					})
					.route("GET", "/blob", () => ok(blob), {
						validator: { response: { 200: seen } },
					}),
			);

			await app.fetch(request("/stream"));
			await app.fetch(request("/blob"));

			expect(seen.inputs).toEqual([stream, blob]);
		});

		it("should not validate the replies of a middleware, a store or a request validator", async () => {
			const check = schema({ check: () => false });
			const validators = {
				validator: {
					request: { query: rejecting() },
					response: unchecked({ 401: check, 403: check, 422: check }),
				},
			};
			const app = new Cudenix(
				new Module()
					.group((module) =>
						module
							.middleware(() => fail("no", { status: 401 }))
							.route("GET", "/m", () => ok("v1"), {
								validator: {
									response: unchecked({ 401: check }),
								},
							}),
					)
					.group((module) =>
						module
							.store(() => fail("no", { status: 403 }))
							.route("GET", "/s", () => ok("v1"), {
								validator: {
									response: unchecked({ 403: check }),
								},
							}),
					)
					.route("GET", "/v", () => ok("v1"), validators),
			);

			const responses = await Promise.all(
				["/m", "/s", "/v"].map(async (path) =>
					app.fetch(request(path)),
				),
			);
			const statuses = responses.map((response) => response.status);

			expect(statuses).toEqual([401, 403, 422]);
			expect(check.inputs).toEqual([]);
		});

		it("should answer the boundary's fail or an empty 500 when the reply does not match", async () => {
			const guarded = await new Cudenix(
				mismatchRoute(withBoundary(new Module())),
			).fetch(request("/a"));
			const bare = await new Cudenix(mismatchRoute(new Module())).fetch(
				request("/a"),
			);

			expect(guarded.status).toBe(500);
			expect(await guarded.text()).toBe("boom");
			expect(bare.status).toBe(500);
			expect(bare.headers.get("content-type")).toBeNull();
			expect(await bare.text()).toBe("");
			expect(errors).toHaveBeenCalledTimes(1);
			expect((errors.mock.calls[0]![0] as Error).message).toBe(
				'response 200 of "GET /a" does not match its schema',
			);
		});

		it.each([undefined, "suspended"] as const)(
			"should not let a middleware that swallows the error send the rejected reply (%s)",
			async (async) => {
				const swallow = (async (_, next) => {
					try {
						return await next();
					} catch {
						return undefined;
					}
				}) as Parameters<AnyModule["middleware"]>[0];

				await using server = serveApp(
					new Module()
						.middleware(swallow)
						.route("GET", "/a", () => ok(ROW), {
							validator: { response: { 200: rejecting(async) } },
						}),
				);

				for (const result of [
					await server.app.fetch(request("/a")),
					await server.fetch("/a"),
				]) {
					expect(result.status).toBe(204);
					expect(await result.text()).toBe("");
				}
			},
		);

		it("should validate a derived HEAD like its GET, failure included", async () => {
			const module = new Module()
				.route("GET", "/a", () => ok(ROW), {
					validator: { response: { 200: publicUser() } },
				})
				.route("GET", "/b", () => ok({ id: 1 }), {
					validator: { response: { 200: rejecting() } },
				});
			const app = new Cudenix(module);

			const get = await app.fetch(request("/a"));
			const head = await app.fetch(request("/a", { method: "HEAD" }));
			const failed = await app.fetch(request("/b", { method: "HEAD" }));

			expect(head.status).toBe(200);
			expect(head.headers.get("content-type")).toBe(
				get.headers.get("content-type"),
			);
			expect(await head.text()).toBe("");
			expect(failed.status).toBe(500);
			expect((errors.mock.calls[0]![0] as Error).message).toBe(
				'response 200 of "HEAD /b" does not match its schema',
			);
		});

		it("should not validate the automatic OPTIONS", async () => {
			const check = schema({ check: () => false });
			const app = new Cudenix(
				new Module().route("GET", "/a", () => ok("v1"), {
					validator: {
						response: unchecked({ 200: check, 204: check }),
					},
				}),
			);

			const result = await app.fetch(
				request("/a", { method: "OPTIONS" }),
			);

			expect(result.status).toBe(204);
			expect(check.inputs).toEqual([]);
		});

		it("should behave like a route without schemas for an empty response object", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", () => ok("v1"), {
					validator: { response: {} },
				}),
			).compile();

			const result = app.fetch(request("/a"));

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("v1");
			expect(appState(app).methods.GET!.endpoints[0]!.chain).toEqual([]);
		});

		it("should add no validator link for a route with response schemas only", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", () => ok(ROW), {
					validator: { response: { 200: publicUser() } },
				}),
			).compile();

			const result = await app.fetch(request("/a"));

			expect(appState(app).methods.GET!.endpoints[0]!.chain).toEqual([]);
			expect(await result.json()).toEqual(PUBLIC);
		});
	});

	describe("static routes", () => {
		it("should validate a static route once in compile", async () => {
			const seen = publicUser();
			const app = new Cudenix(
				new Module().route("GET", "/a", ok(ROW), {
					validator: { response: { 200: seen } },
				}),
			).compile();

			const endpoint = appState(app).methods.GET!.endpoints[0]!;
			const first = await app.fetch(request("/a"));
			const second = await app.fetch(request("/a"));
			const head = await app.fetch(request("/a", { method: "HEAD" }));

			expect(endpoint.response).toBeInstanceOf(Response);
			expect(await first.json()).toEqual(PUBLIC);
			expect(await second.json()).toEqual(PUBLIC);
			expect(head.headers.get("content-type")).toBe(
				"application/json;charset=utf-8",
			);
			expect(seen.inputs).toHaveLength(1);
		});

		it("should serve the validated body from the native route", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", ok(ROW), {
					validator: { response: { 200: publicUser() } },
				}),
			);

			const result = await server.fetch("/a");
			const head = await server.fetch("/a", { method: "HEAD" });

			expect(await result.json()).toEqual(PUBLIC);
			expect(head.status).toBe(200);
			expect(server.fallbackCalls()).toBe(0);
		});

		it("should keep a static route with an unchanged reply or a raw Response", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/a", ok({ id: "1" }), {
						validator: { response: { 200: schema() } },
					})
					.route("GET", "/raw", ok(new Response("raw")), {
						validator: { response: { 200: rejecting() } },
					}),
			);

			const plain = await app.fetch(request("/a"));
			const raw = await app.fetch(request("/raw"));

			expect(await plain.json()).toEqual({ id: "1" });
			expect(await raw.text()).toBe("raw");
		});

		it("should validate a static route behind a chain once in compile", async () => {
			const seen = publicUser();
			const same = schema();
			const app = new Cudenix(
				new Module()
					.middleware((context, next) => {
						context.response.headers.set("x-a", "1");

						return next();
					})
					.route("GET", "/a", ok(ROW), {
						validator: { response: { 200: seen } },
					})
					.route("GET", "/b", ok({ id: "1" }), {
						validator: { response: { 200: same } },
					}),
			);

			const first = await app.fetch(request("/a"));
			const second = await app.fetch(request("/a"));
			const unchanged = await app.fetch(request("/b"));

			expect(first.headers.get("x-a")).toBe("1");
			expect(await first.json()).toEqual(PUBLIC);
			expect(await second.json()).toEqual(PUBLIC);
			expect(await unchanged.json()).toEqual({ id: "1" });
			expect(seen.inputs).toHaveLength(1);
			expect(same.inputs).toHaveLength(1);
		});

		it.each([
			["without a chain", (module: AnyModule) => module],
			[
				"behind a chain",
				(module: AnyModule) => module.middleware((_, next) => next()),
			],
		])(
			"should validate per request when the schema stays pending %s",
			async (_, upstream) => {
				const seen = publicUser("suspended");
				const app = new Cudenix(
					upstream(new Module()).route("GET", "/a", ok(ROW), {
						validator: { response: { 200: seen } },
					}),
				);

				const first = await app.fetch(request("/a"));
				const second = await app.fetch(request("/a"));

				expect(await first.json()).toEqual(PUBLIC);
				expect(await second.json()).toEqual(PUBLIC);
				expect(seen.inputs).toHaveLength(3);
			},
		);

		it("should throw the same error from compile, listen and the first fetch", () => {
			const message =
				'static route "GET /a" does not match its response schema for status 404';

			expect(() => staticMismatch().compile()).toThrow(message);
			expect(() =>
				staticMismatch().listen({ hostname: "127.0.0.1", port: 0 }),
			).toThrow(message);
			expect(() => staticMismatch().fetch(request("/a"))).toThrow(
				message,
			);
		});
	});

	describe("declaration", () => {
		it("should throw on the route declaration on an invalid status and a value that is not a schema", () => {
			expect(() => withResponse({ 199: schema() })).toThrow(
				'response schema status "199" must be between 200 and 599',
			);
			expect(() => withResponse({ 600: schema() })).toThrow(
				'response schema status "600" must be between 200 and 599',
			);
			expect(() => withResponse({ 200: { v: 1 } })).toThrow(
				"response schema for status 200 must be a Standard Schema",
			);
			expect(() =>
				new Module().sse(
					"GET",
					"/events",
					async function* () {
						yield { data: 1 };
					},
					{
						validator: {
							response: { 200: { "~standard": {} } } as never,
						},
					},
				),
			).toThrow(
				"response schema for status 200 must be a Standard Schema",
			);
		});

		it("should ignore a response schema whose value is undefined", async () => {
			const app = withResponse({ 200: undefined, 404: schema() });
			const result = await app.fetch(request("/a"));

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
			expect(
				Object.keys(
					appState(app.compile()).methods.GET!.endpoints[0]!.route
						.validator!.responses!,
				),
			).toEqual(["404"]);
		});

		it("should throw when a module validator declares response schemas", () => {
			const module = new Module();

			expect(() =>
				module.validator({
					request: {},
					response: { 200: schema() },
				} as never),
			).toThrow(
				"a module validator takes request schemas only; declare response schemas on the route",
			);
			expect((module as unknown as ModuleState).chain).toEqual([]);
		});
	});

	describe("event stream routes", () => {
		it.each([undefined, "resolved", "suspended"] as const)(
			"should validate and transform a fail returned before the first yield (%s)",
			async (async) => {
				const result = await readEvents(sseApp("early fail", async));

				expect(result.status).toBe(404);
				expect(await result.json()).toEqual(PUBLIC);
			},
		);

		it.each([
			["ok", 200, true, "data: 1\n\n"],
			["fail", 404, false, "data: 1\n\n"],
			["early ok", 200, true, ""],
		] as const)(
			"should validate and transform the %s return value of the stream",
			async (ending, status, success, frames) => {
				for (const async of [undefined, "suspended"] as const) {
					const result = await readEvents(sseApp(ending, async));

					expect(result.status).toBe(200);
					expect(await result.text()).toBe(
						`${frames}event: return\ndata: ${JSON.stringify({ content: PUBLIC, status, success })}\n\n`,
					);
				}
			},
		);

		it("should end the stream with an unhandled error return frame when the return value does not match its schema", async () => {
			const result = await new Cudenix(
				new Module().sse(
					"GET",
					"/events",
					async function* () {
						yield { data: 1 };

						return ok({ id: 1 });
					},
					{
						validator: {
							response: {
								200: schema({
									check: () => false,
									issues: [
										{
											message: "bad id",
											path: [{ key: "id" }],
										},
									],
								}),
							},
						},
					},
				),
			).fetch(new Request("http://localhost/events"));

			expect(await result.text()).toBe(
				'data: 1\n\nevent: return\ndata: {"status":500,"success":false}\n\n',
			);
			expect(errors).toHaveBeenCalledTimes(1);

			const error = errors.mock.calls[0]![0] as Error;

			expect(error.message).toBe(
				'response 200 of "GET /events" does not match its schema',
			);
			expect(error.cause).toEqual([{ message: "bad id", path: ["id"] }]);
		});
	});
});
