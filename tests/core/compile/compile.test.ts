import { describe, expect, expectTypeOf, it } from "bun:test";

import { compileRoute } from "@/core/compile/compile";
import { flatten } from "@/core/compile/flatten";
import { MAX_CAPTURES } from "@/core/compile/router";
import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import type { HttpMethod } from "@/utils/types/http-method";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import { fetchText } from "../../helpers/fetch-text";
import { schema } from "../../helpers/schema";
import { appState, serveApp } from "../../helpers/serve-app";

const declare = (
	method: HttpMethod,
	request: { body: StandardSchemaV1 } | { query: StandardSchemaV1 },
): Parameters<typeof compileRoute>[0] => {
	const [declared] = flatten(
		new Module().validator({ request }).route("POST", "/x", ok("x")),
		[],
	);

	return { ...declared!, route: { ...declared!.route, method } };
};

const compiledOf = (module: AnyModule) => compileRoute(flatten(module, [])[0]!);

const uppercase = () =>
	schema<string, string>({ map: (value) => value.toUpperCase() });

describe("core/compile/compile", () => {
	describe("paths", () => {
		it("should serve a route registered at the root path", async () => {
			await using server = serveApp(
				new Module().route("GET", "/", () => ok("v1")),
			);

			const result = await server.fetch("/");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should 404 an unknown path when only the root is registered", async () => {
			await using server = serveApp(
				new Module().route("GET", "/", () => ok("v1")),
			);

			const hit = await server.fetch("/");
			const miss = await server.fetch("/a");

			expect(hit.status).toBe(200);
			expect(miss.status).toBe(404);
		});

		it("should dispatch a deeply nested static path", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/b/c", () => ok("v1")),
			);

			const result = await server.fetch("/a/b/c");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should 404 a request with a trailing slash on a static route", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const exact = await server.fetch("/a");
			const trailing = await server.fetch("/a/");

			expect(exact.status).toBe(200);
			expect(trailing.status).toBe(404);
		});

		it("should 404 a request whose casing differs from the route", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const exact = await server.fetch("/a");
			const upper = await server.fetch("/A");

			expect(exact.status).toBe(200);
			expect(upper.status).toBe(404);
		});

		it("should ignore the query string when matching a path", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a?b=c");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should ignore a URL fragment when matching a path", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const result = await server.app.fetch(
				new Request(`${server.url("/a")}#frag`),
			);

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should 404 a request that extends past a registered path", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const exact = await server.fetch("/a");
			const extended = await server.fetch("/a/b");

			expect(exact.status).toBe(200);
			expect(extended.status).toBe(404);
		});

		it("should 404 a request that stops short of a registered path", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/b", () => ok("v1")),
			);

			const exact = await server.fetch("/a/b");
			const partial = await server.fetch("/a");

			expect(exact.status).toBe(200);
			expect(partial.status).toBe(404);
		});
	});

	describe("methods", () => {
		describe("dispatch", () => {
			it("should dispatch a single GET route", async () => {
				await using server = serveApp(
					new Module().route("GET", "/a", () => ok("get")),
				);

				const result = await server.fetch("/a");

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("get");
			});

			it("should dispatch a single POST route", async () => {
				await using server = serveApp(
					new Module().route("POST", "/a", () => ok("post")),
				);

				const result = await server.fetch("/a", { method: "POST" });

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("post");
			});

			it("should dispatch PUT, PATCH, and DELETE routes", async () => {
				await using server = serveApp(
					new Module()
						.route("PUT", "/a", () => ok("put"))
						.route("PATCH", "/a", () => ok("patch"))
						.route("DELETE", "/a", () => ok("delete")),
				);

				const put = await server.fetch("/a", { method: "PUT" });
				const patch = await server.fetch("/a", { method: "PATCH" });
				const remove = await server.fetch("/a", { method: "DELETE" });

				expect(await put.text()).toBe("put");
				expect(await patch.text()).toBe("patch");
				expect(await remove.text()).toBe("delete");
			});
		});

		describe("discrimination", () => {
			it("should route by method when GET and POST share a path", async () => {
				await using server = serveApp(
					new Module()
						.route("GET", "/a", () => ok("get"))
						.route("POST", "/a", () => ok("post")),
				);

				const get = await server.fetch("/a");
				const post = await server.fetch("/a", { method: "POST" });

				expect(await get.text()).toBe("get");
				expect(await post.text()).toBe("post");
			});

			it("should answer 405 with allow for a known path requested with an unregistered method", async () => {
				await using server = serveApp(
					new Module().route("GET", "/a", () => ok("get")),
				);

				const get = await server.fetch("/a");
				const result = await server.fetch("/a", { method: "DELETE" });

				expect(get.status).toBe(200);
				expect(result.status).toBe(405);
				expect(result.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			});

			it("should answer 405 for a path that exists only under a different method", async () => {
				await using server = serveApp(
					new Module()
						.route("GET", "/a", () => ok("get"))
						.route("POST", "/b", () => ok("post")),
				);

				const get = await server.fetch("/a");
				const result = await server.fetch("/a", { method: "POST" });

				expect(get.status).toBe(200);
				expect(result.status).toBe(405);
				expect(result.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			});

			it("should answer HEAD from a GET route without content and OPTIONS automatically", async () => {
				await using server = serveApp(
					new Module().route("GET", "/a", () => ok("get")),
				);

				const get = await server.fetch("/a");
				const head = await server.fetch("/a", { method: "HEAD" });
				const options = await server.fetch("/a", { method: "OPTIONS" });

				expect(get.status).toBe(200);
				expect(head.status).toBe(200);
				expect(await head.text()).toBe("");
				expect(options.status).toBe(204);
				expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			});

			it("should answer HEAD identically for native and fallback routes", async () => {
				await using server = serveApp(
					new Module()
						.route("GET", "/native", () => ok("v1"))
						// a rest parameter keeps this off Bun's native router
						.route("GET", "/fallback/...rest", () => ok("v2")),
				);

				const native = await server.fetch("/native", {
					method: "HEAD",
				});
				const fallback = await server.fetch("/fallback/a/b", {
					method: "HEAD",
				});

				expect(native.status).toBe(200);
				expect(fallback.status).toBe(200);
				expect(await native.text()).toBe("");
				expect(await fallback.text()).toBe("");
			});

			it("should prefer a declared HEAD route over the one derived from GET", async () => {
				await using server = serveApp(
					new Module()
						.route("GET", "/a", () => ok("get"))
						.route("HEAD", "/a", () => ok(null, { status: 204 })),
				);

				const result = await server.fetch("/a", { method: "HEAD" });

				expect(result.status).toBe(204);
			});
		});

		describe("query", () => {
			it("should serve a QUERY route through the regexp fallback", async () => {
				await using server = serveApp(
					new Module().route("QUERY", "/a", () => ok("query")),
				);

				const result = await server.fetch("/a", {
					body: "b1",
					method: "QUERY",
				});

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("query");
				expect(
					appState(server.app).routes["/a"]?.QUERY,
				).toBeUndefined();
			});

			it("should expose the QUERY content to the handler", async () => {
				await using server = serveApp(
					new Module().route("QUERY", "/a", async (context) =>
						ok(await context.request.raw.text()),
					),
				);

				const result = await server.fetch("/a", {
					body: "b1",
					method: "QUERY",
				});

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("b1");
			});

			it("should route by method when GET and QUERY share a path", async () => {
				await using server = serveApp(
					new Module()
						.route("GET", "/a", () => ok("get"))
						.route("QUERY", "/a", () => ok("query")),
				);

				const get = await server.fetch("/a");
				const query = await server.fetch("/a", {
					body: "b1",
					method: "QUERY",
				});

				expect(await get.text()).toBe("get");
				expect(await query.text()).toBe("query");
			});

			it("should match params on a QUERY route", async () => {
				await using server = serveApp(
					new Module().route("QUERY", "/a/:p1", (context) =>
						ok(context.request.params.p1),
					),
				);

				const result = await server.fetch("/a/b", {
					body: "b1",
					method: "QUERY",
				});

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("b");
			});

			it("should not implicitly answer QUERY from a GET route", async () => {
				await using server = serveApp(
					new Module().route("GET", "/a", () => ok("get")),
				);

				const get = await server.fetch("/a");
				const query = await server.fetch("/a", {
					body: "b1",
					method: "QUERY",
				});

				expect(get.status).toBe(200);
				expect(query.status).toBe(405);
			});

			it("should expose a QUERY route to clients under its lowercase key", () => {
				const module = new Module().route("QUERY", "/a", () =>
					ok("v1"),
				);
				const api = client(new Cudenix(module));

				expectTypeOf<
					NonNullable<
						(typeof module)["~routes"]
					>["a"]["query"]["method"]
				>().toEqualTypeOf<"QUERY">();
				expectTypeOf(api.a.query).toBeFunction();
			});
		});

		describe("non-canonical verbs", () => {
			it("should dispatch a custom verb route declared on a regexp-only path", async () => {
				await using server = serveApp(
					new Module().route("PURGE", "/a/...r1", () => ok("purge")),
				);

				const purge = await server.fetch("/a/b", { method: "PURGE" });
				const get = await server.fetch("/a/b");

				expect(purge.status).toBe(200);
				expect(await purge.text()).toBe("purge");
				expect(get.status).toBe(405);
				expect(get.headers.get("allow")).toBe("PURGE, OPTIONS");
			});

			it("should serve a custom verb on a static path through the regexp fallback", async () => {
				await using server = serveApp(
					new Module().route("PURGE", "/a", () => ok("purge")),
				);

				const result = await server.fetch("/a", { method: "PURGE" });

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("purge");
				expect(
					appState(server.app).routes["/a"]?.PURGE,
				).toBeUndefined();
			});
		});
	});

	describe("params", () => {
		it("should match exactly one segment with a required param", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1", () => ok("v1")),
			);

			const result = await server.fetch("/a/1");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should 404 when the param segment is missing", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1", () => ok("v1")),
			);

			const hit = await server.fetch("/a/1");
			const bare = await server.fetch("/a");
			const trailing = await server.fetch("/a/");

			expect(hit.status).toBe(200);
			expect(bare.status).toBe(404);
			expect(trailing.status).toBe(404);
		});

		it("should not let a param span multiple segments", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1", () => ok("v1")),
			);

			const single = await server.fetch("/a/1");
			const spanning = await server.fetch("/a/1/2");

			expect(single.status).toBe(200);
			expect(spanning.status).toBe(404);
		});

		it("should match multiple params separated by literal segments", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1/b/:p2", () => ok("v1")),
			);

			const hit = await server.fetch("/a/1/b/2");
			const miss = await server.fetch("/a/1/c/2");

			expect(hit.status).toBe(200);
			expect(await hit.text()).toBe("v1");
			expect(miss.status).toBe(404);
		});

		it("should match URL-encoded characters inside a param segment", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1", () => ok("v1")),
			);

			const result = await server.fetch("/a/1%202");

			expect(result.status).toBe(200);
		});

		it("should match an optional param with and without the segment", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1?", () => ok("v1")),
			);

			const without = await server.fetch("/a");
			const withSegment = await server.fetch("/a/1");
			const extra = await server.fetch("/a/1/2");

			expect(without.status).toBe(200);
			expect(withSegment.status).toBe(200);
			expect(extra.status).toBe(404);
		});

		it("should keep an all-optional param visible to handlers and optional to clients", () => {
			const module = new Module().route(
				"GET",
				"/optional-only/:value?",
				(context) => {
					expectTypeOf(context.request.params).branded.toEqualTypeOf<{
						value?: string | undefined;
					}>();

					return ok("v1");
				},
			);
			const api = client(new Cudenix(module));

			type Options = NonNullable<
				Parameters<(typeof api)["optional-only"][":value?"]["get"]>[0]
			>;

			expectTypeOf<Options>().toHaveProperty("params");
			expectTypeOf<NonNullable<unknown>>().toExtend<Options>();
			expectTypeOf<{ params: undefined }>().toExtend<Options>();
			expectTypeOf<{
				params: NonNullable<unknown>;
			}>().toExtend<Options>();
			expectTypeOf<{ params: { value: string } }>().toExtend<Options>();
		});

		it("should type optional params like their runtime shape for handlers and clients", () => {
			const module = new Module().route(
				"GET",
				"/typed/:required/:optional?",
				(context) => {
					expectTypeOf(context.request.params).branded.toEqualTypeOf<{
						optional?: string | undefined;
						required: string;
					}>();

					return ok("v1");
				},
			);
			const api = client(new Cudenix(module));

			type Options = NonNullable<
				Parameters<
					(typeof api)["typed"][":required"][":optional?"]["get"]
				>[0]
			>;

			expectTypeOf<{
				params: { required: string };
			}>().toExtend<Options>();
			expectTypeOf<{
				params: { optional: undefined; required: string };
			}>().toExtend<Options>();
			expectTypeOf<NonNullable<unknown>>().not.toExtend<Options>();
		});

		it("should answer the root path when the only segment is an optional param", async () => {
			await using server = serveApp(
				new Module().route("GET", "/:p1?", () => ok("v1")),
			);

			const root = await server.fetch("/");
			const withSegment = await server.fetch("/1");

			expect(root.status).toBe(200);
			expect(withSegment.status).toBe(200);
		});

		it("should expose URL params on the context without a validator", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1", (context) =>
					ok(context.request.params),
				),
			);

			const result = await server.fetch("/a/1");

			expect(await result.json()).toEqual({ p1: "1" });
		});
	});

	describe("rest", () => {
		it("should match a single segment with a rest param", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/...r1", () => ok("v1")),
			);

			const result = await server.fetch("/a/1");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should match multiple segments with a rest param", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/...r1", () => ok("v1")),
			);

			const result = await server.fetch("/a/1/2/3");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should 404 the bare prefix of a rest param route", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/...r1", () => ok("v1")),
			);

			const hit = await server.fetch("/a/1");
			const bare = await server.fetch("/a");

			expect(hit.status).toBe(200);
			expect(bare.status).toBe(404);
		});

		it("should match the bare prefix when the rest param is optional", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/...r1?", () => ok("v1")),
			);

			const bare = await server.fetch("/a");
			const deep = await server.fetch("/a/1/2");

			expect(bare.status).toBe(200);
			expect(deep.status).toBe(200);
		});
	});

	describe("optional rest", () => {
		it("should match the bare prefix and any depth with an optional rest param", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/...r1?", (context) =>
					ok(context.request.params.r1 ?? []),
				),
			);

			for (const [path, status, body] of [
				["/a", 200, "[]"],
				["/a/1", 200, '["1"]'],
				["/a/1/2", 200, '["1","2"]'],
				["/a/", 200, '[""]'],
				["/a/1/", 200, '["1",""]'],
				["/a//1", 200, '["","1"]'],
				["/ab", 404, ""],
				["/a/x%2Fy", 404, ""],
			] as const) {
				const served = await server.fetch(path);
				const direct = await server.app.fetch(
					new Request(server.url(path)),
				);

				expect({ path, status: served.status }).toEqual({
					path,
					status,
				});
				expect(await served.text()).toBe(body);
				expect({ path, status: direct.status }).toEqual({
					path,
					status,
				});
				expect(await direct.text()).toBe(body);
			}
		});

		it.each<[string, [`/${string}`, string][]]>([
			[
				"/...path?",
				[
					["/", "none"],
					["/users", '["users"]'],
					["/users/", '["users",""]'],
					["/missing/", '["missing",""]'],
					["/a//b", '["a","","b"]'],
				],
			],
			[
				"/api/...path?",
				[
					["/api", "none"],
					["/api/", '[""]'],
					["/api/x/", '["x",""]'],
					["/api//x", '["","x"]'],
					["/api/users/", '["users",""]'],
				],
			],
		])(
			"should catch every url under %j, trailing slash and empty segments included",
			async (catchAll, cases) => {
				await using server = serveApp(
					new Module()
						.route("GET", "/api/users", ok("users"))
						.route("GET", catchAll as "/...path?", (context) =>
							ok(context.request.params.path ?? "none"),
						),
				);

				for (const [path, body] of cases) {
					const served = await server.fetch(path);
					const direct = await server.app.fetch(
						new Request(server.url("/") + path.slice(1)),
					);
					expect({ path, status: served.status }).toEqual({
						path,
						status: 200,
					});
					expect(await served.text()).toBe(body);
					expect({ path, status: direct.status }).toEqual({
						path,
						status: 200,
					});
					expect(await direct.text()).toBe(body);
				}

				const doubled = await server.app.fetch(
					new Request(`${server.url("/")}/users/`),
				);

				expect(await doubled.text()).toBe(
					catchAll === "/...path?" ? '["","users",""]' : "",
				);
			},
		);
	});

	describe("syntax", () => {
		it.each([
			[
				"/files/*",
				'route path "/files/*" uses "*"; use ...name or ...name?',
			],
			[
				"/files/*?",
				'route path "/files/*?" uses "*"; use ...name or ...name?',
			],
			[
				"/docs/:id/edit?",
				'route path "/docs/:id/edit?" makes the static segment "edit" optional; only :name? and ...name? can be optional',
			],
			[
				String.raw`/a\b`,
				String.raw`route path "/a\b" cannot contain a backslash`,
			],
			[
				"/x/:id.json",
				'route path "/x/:id.json" has an invalid param name "id.json"',
			],
			["/x/:", 'route path "/x/:" has an invalid param name ""'],
			["/x/...", 'route path "/x/..." has an invalid param name ""'],
			["/p/:a:b", 'route path "/p/:a:b" has an invalid param name "a:b"'],
			["/x/:a/:a", 'route path "/x/:a/:a" repeats the param name "a"'],
			[
				"/x/:a/...a?",
				'route path "/x/:a/...a?" repeats the param name "a"',
			],
		] as const)(
			"should throw the same error for %s from compile, listen and the first fetch",
			(path, message) => {
				const module = (): AnyModule =>
					new Module().route("GET", path as "/x", ok("v1"));
				const app = new Cudenix(module());

				expect(() => app.compile()).toThrow(message);
				expect(() => app.compile()).toThrow(message);
				expect(() =>
					new Cudenix(module()).listen({
						hostname: "127.0.0.1",
						port: 0,
					}),
				).toThrow(message);
				expect(() =>
					new Cudenix(module()).fetch(
						new Request("http://localhost/x"),
					),
				).toThrow(message);
				expect(appState(app).methods).toEqual({});
				expect(appState(app).routes).toEqual({});
			},
		);

		it("should reject a backslash inherited from a module prefix", () => {
			const app = new Cudenix(
				new Module({ prefix: String.raw`/v1\x` as "/v1" }).route(
					"GET",
					"/a",
					ok("v1"),
				),
			);

			expect(() => app.compile()).toThrow(
				String.raw`route path "/v1\x/a" cannot contain a backslash`,
			);
		});
	});

	describe("mixed segments", () => {
		it("should match a rest param followed by a trailing literal segment", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/...r1/b", () => ok("v1")),
			);

			const single = await server.fetch("/a/1/b");
			const deep = await server.fetch("/a/1/2/b");
			const ignoresQuery = await server.fetch("/a/1/b?x=1");
			const bare = await server.fetch("/a/b");
			const overshoot = await server.fetch("/a/1/b/c");

			expect(single.status).toBe(200);
			expect(deep.status).toBe(200);
			expect(ignoresQuery.status).toBe(200);
			expect(bare.status).toBe(404);
			expect(overshoot.status).toBe(404);
		});

		it("should match a param segment followed by a rest segment", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a/:p1/...r2", () => ok("v1")),
			);

			const single = await server.fetch("/a/1/2");
			const deep = await server.fetch("/a/1/2/3");
			const missingRest = await server.fetch("/a/1");
			const bare = await server.fetch("/a");

			expect(single.status).toBe(200);
			expect(deep.status).toBe(200);
			expect(missingRest.status).toBe(404);
			expect(bare.status).toBe(404);
		});
	});

	describe("precedence", () => {
		it("should prefer a static route over a param route for its literal segment", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a/:p1", () => ok("param"))
					.route("GET", "/a/b", () => ok("static")),
			);

			const literal = await server.fetch("/a/b");
			const dynamic = await server.fetch("/a/1");

			expect(await literal.text()).toBe("static");
			expect(await dynamic.text()).toBe("param");
		});

		it("should prefer a param route over a rest route for single-segment paths", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a/...r1", () => ok("rest"))
					.route("GET", "/a/:p1", () => ok("param")),
			);

			const single = await server.fetch("/a/1");
			const deep = await server.fetch("/a/1/2");

			expect(await single.text()).toBe("param");
			expect(await deep.text()).toBe("rest");
		});

		it("should prefer an optional param over a rest param regardless of registration order", async () => {
			await using restFirst = serveApp(
				new Module()
					.route("GET", "/a/...r1", () => ok("rest"))
					.route("GET", "/a/:p1?", () => ok("optional")),
			);
			await using optionalFirst = serveApp(
				new Module()
					.route("GET", "/a/:p1?", () => ok("optional"))
					.route("GET", "/a/...r1", () => ok("rest")),
			);

			const rest = await restFirst.fetch("/a/1");
			const optional = await optionalFirst.fetch("/a/1");

			expect(await rest.text()).toBe("optional");
			expect(await optional.text()).toBe("optional");
		});

		it.each([
			[["/a/:b?", "/a/:c"], "/a/:b?", "/a/:b", '"GET /a/:c"'],
			[["/a/:c", "/a/:b?"], "/a/:b?", "/a/:b", '"GET /a/:c"'],
			[["/a/:id", "/a/:id?"], "/a/:id?", "/a/:id", '"GET /a/:id"'],
			[["/a", "/a/:id/:x", "/a/:id?"], "/a/:id?", "/a", '"GET /a"'],
			[["/:id?", "/:x", "/b"], "/:id?", "/:id", '"GET /:x"'],
			[["/a/:x?", "/a/:y/:z?"], "/a/:x?", "/a/:x", '"GET /a/:y/:z?"'],
			[["/a/:x?", "/a/:x?/:y?"], "/a/:x?/:y?", "/a", '"GET /a/:x?"'],
			[
				["/:b?/x/y", "/:a/x/...r"],
				"/:b?/x/y",
				"/:b/x/y",
				'"GET /:a/x/...r"',
			],
			[
				["/:lang?", "/:lang?/about"],
				"/:lang?/about",
				"/about",
				'"GET /:lang?"',
			],
			[
				["/:slug", "/:lang?/docs"],
				"/:lang?/docs",
				"/docs",
				'"GET /:slug"',
			],
		] as const)(
			"should reject %j, where earlier routes hide a form of an optional",
			(paths, dead, form, covering) => {
				let module: AnyModule = new Module();

				for (const path of paths) {
					module = module.route("GET", path as "/a/:c", ok(path));
				}

				expect(() => new Cudenix(module).compile()).toThrow(
					`route "GET ${dead}" cannot be reached as "${form}": ${covering} matches it first`,
				);
			},
		);

		it("should name every route that hides a form of an optional together", () => {
			const module = new Module()
				.route("GET", "/x/:a/y", ok("one"))
				.route("GET", "/x/:a/...s/y", ok("more"))
				.route("GET", "/x/...r?/y", ok("optional"));

			expect(() => new Cudenix(module).compile()).toThrow(
				'route "GET /x/...r?/y" cannot be reached as "/x/...r/y": "GET /x/:a/y" and "GET /x/:a/...s/y" match it first',
			);
		});

		it.each([
			["/a/:x?/:y", "/a/:z/:w?", "/a/:x?/:y", "/a/:z/:w?"],
			["/:a?/:b?", "/:c?/:d?", "/:c?/:d?", "/:a?/:b?"],
			["/x/:a/...r?", "/x/:b/...s?", "/x/:b/...s?", "/x/:a/...r?"],
			["/x/...r", "/x/:a/...s?", "/x/...r", "/x/:a/...s?"],
			["/:b?/x/y", "/:a/...r?", "/:b?/x/y", "/:a/...r?"],
		])(
			"should name the route of %j and %j that the router never reaches",
			(first, second, dead, covering) => {
				const module = new Module()
					.route("GET", first as "/a", ok("first"))
					.route("GET", second as "/b", ok("second"));

				expect(() => new Cudenix(module).compile()).toThrow(
					`duplicate route "GET ${dead}": "GET ${covering}" already matches it`,
				);
			},
		);

		it.each([
			[
				["/a/:id?", "/a", "/a/:id"],
				'"GET /a" and "GET /a/:id" already match it',
			],
			[
				["/f/...rest", "/f/:id", "/f/:id/...more"],
				'"GET /f/:id" and "GET /f/:id/...more" already match it',
			],
			[["/:id?", "/", "/:x"], '"GET /" and "GET /:x" already match it'],
			[
				["/:a?/b", "/b", "/:a/b", "/b/c", "/b/:x"],
				'"GET /b" and "GET /:a/b" already match it',
			],
			[
				["/a/:x?/:y?", "/a", "/a/:x", "/a/:x/:y"],
				'"GET /a", "GET /a/:x" and "GET /a/:x/:y" already match it',
			],
		])(
			"should reject the variable route of %j that earlier routes hide together",
			(paths, covering) => {
				let module: AnyModule = new Module();

				for (const path of paths) {
					module = module.route("GET", path as "/a", ok(path));
				}

				expect(() => new Cudenix(module).compile()).toThrow(
					`duplicate route "GET ${paths[0]}": ${covering}`,
				);
			},
		);

		it.each([
			["/f", "/f/...rest", "/f/...rest?"],
			["/s/...r?", "/s", "/s/", "/s/...t", "/s/:a/"],
			["/:id?", "/b"],
			["/a/:x?", "/a/b"],
		])(
			"should accept the routes of %j, which earlier ones only partly hide",
			async (...paths) => {
				let module: AnyModule = new Module();

				for (const path of paths) {
					module = module.route("GET", path as "/a", ok(path));
				}

				expect(() => new Cudenix(module).compile()).not.toThrow();
			},
		);

		it.each([
			["/x/:a", "/x/...r"],
			["/:a/b", "/:a/c"],
			["/a/...r", "/a/:x/...r"],
			["/a/:x?/:y?", "/a/...r?"],
			["/a/:x?", "/a/...r?"],
		])("should accept %j next to %j", (first, second) => {
			const module = new Module()
				.route("GET", first as "/a", ok("first"))
				.route("GET", second as "/b", ok("second"));

			expect(() => new Cudenix(module).compile()).not.toThrow();
		});

		it("should let the first segment decide between two routes whose languages only overlap", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/:b?/x/y", () => ok("optional"))
					.route("GET", "/:a/x/...r", () => ok("rest")),
			);

			expect(() => app.compile()).toThrow(
				'route "GET /:b?/x/y" cannot be reached as "/:b/x/y": "GET /:a/x/...r" matches it first',
			);

			const split = new Cudenix(
				new Module()
					.route("GET", "/x/y", () => ok("optional"))
					.route("GET", "/:a/x/...r", () => ok("rest")),
			);
			const overlap = await split.fetch(
				new Request("http://localhost/q/x/y"),
			);
			const own = await split.fetch(new Request("http://localhost/x/y"));

			expect(await overlap.text()).toBe("rest");
			expect(await own.text()).toBe("optional");
		});

		it("should type two duplicate static routes as never and throw when compiling them", () => {
			const module = new Module()
				.route("GET", "/a", () => ok("first"))
				.route("GET", "/a", () => ok("second"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toBeNever();
			expect(() => new Cudenix(module).compile()).toThrow(
				'duplicate route "GET /a": "GET /a" already matches it',
			);
		});

		it("should prefer a static route over a rest param regardless of registration order", async () => {
			await using wildFirst = serveApp(
				new Module()
					.route("GET", "/a/...r1", () => ok("wild"))
					.route("GET", "/a/b", () => ok("static")),
			);
			await using staticFirst = serveApp(
				new Module()
					.route("GET", "/a/b", () => ok("static"))
					.route("GET", "/a/...r1", () => ok("wild")),
			);

			const wildStatic = await wildFirst.fetch("/a/b");
			const staticStatic = await staticFirst.fetch("/a/b");
			const wildWild = await wildFirst.fetch("/a/c");

			expect(await wildStatic.text()).toBe("static");
			expect(await staticStatic.text()).toBe("static");
			expect(await wildWild.text()).toBe("wild");
		});

		it("should prefer a param route over a rest param for a single segment regardless of registration order", async () => {
			await using paramFirst = serveApp(
				new Module()
					.route("GET", "/a/:p1", () => ok("param"))
					.route("GET", "/a/...r1", () => ok("wild")),
			);
			await using wildFirst = serveApp(
				new Module()
					.route("GET", "/a/...r1", () => ok("wild"))
					.route("GET", "/a/:p1", () => ok("param")),
			);

			const paramParam = await paramFirst.fetch("/a/1");
			const wildParam = await wildFirst.fetch("/a/1");

			expect(await paramParam.text()).toBe("param");
			expect(await wildParam.text()).toBe("param");

			const multi = await paramFirst.fetch("/a/1/2");

			expect(multi.status).toBe(200);
			expect(await multi.text()).toBe("wild");
		});

		it("should prefer a static route over an earlier-registered param route identically through Bun's table and the regexp fallback", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a/:p1", () => ok("param"))
					.route("GET", "/a/b", () => ok("static")),
			);

			const served = await server.fetch("/a/b");
			const fallback = await server.app.fetch(
				new Request(server.url("/a/b")),
			);

			expect(await served.text()).toBe("static");
			expect(await fallback.text()).toBe("static");
		});

		it("should prefer a param route over an earlier-registered rest route identically through both dispatch paths", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a/...r1", () => ok("rest"))
					.route("GET", "/a/:p1", () => ok("param")),
			);

			const served = await server.fetch("/a/1");
			const fallback = await server.app.fetch(
				new Request(server.url("/a/1")),
			);

			expect(await served.text()).toBe("param");
			expect(await fallback.text()).toBe("param");
		});

		it("should order static, param, and rest routes by specificity through the regexp fallback", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a/...r1", () => ok("wild"))
					.route("GET", "/a/:p1", () => ok("param"))
					.route("GET", "/a/b", () => ok("static")),
			);

			const staticFallback = await server.app.fetch(
				new Request(server.url("/a/b")),
			);
			const paramFallback = await server.app.fetch(
				new Request(server.url("/a/1")),
			);
			const wildFallback = await server.app.fetch(
				new Request(server.url("/a/1/2")),
			);

			expect(await staticFallback.text()).toBe("static");
			expect(await paramFallback.text()).toBe("param");
			expect(await wildFallback.text()).toBe("wild");
		});
	});

	describe("prefixes", () => {
		it("should serve routes under the module prefix", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1" }).route("GET", "/a", () =>
					ok("v1"),
				),
			);

			const prefixed = await server.fetch("/v1/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should serve a root route at the prefix itself", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1" }).route("GET", "/", () => ok("v1")),
			);

			const exact = await server.fetch("/v1");
			const trailing = await server.fetch("/v1/");

			expect(exact.status).toBe(200);
			expect(await exact.text()).toBe("v1");
			expect(trailing.status).toBe(404);
		});
	});

	describe("capture layout", () => {
		it("should route every endpoint of a large mixed table to its own handler", async () => {
			let module = new Module();

			const expected: [string, string][] = [];

			for (let i = 0; i < 60; i++) {
				const shape = i % 4;

				if (shape === 0) {
					module = module.route("GET", `/s${i}/leaf`, () =>
						ok(`static-${i}`),
					) as typeof module;

					expected.push([`/s${i}/leaf`, `static-${i}`]);

					continue;
				}

				if (shape === 1) {
					module = module.route("GET", `/p${i}/:a/:b`, (context) =>
						ok(
							`param-${i}-${context.request.params.a}-${context.request.params.b}`,
						),
					) as typeof module;

					expected.push([`/p${i}/x/y`, `param-${i}-x-y`]);

					continue;
				}

				if (shape === 2) {
					module = module.route("GET", `/r${i}/...rest`, (context) =>
						ok(
							`rest-${i}-${(context.request.params.rest as string[]).join("|")}`,
						),
					) as typeof module;

					expected.push([`/r${i}/x/y/z`, `rest-${i}-x|y|z`]);

					continue;
				}

				module = module.route("GET", `/o${i}/:a?`, (context) =>
					ok(`optional-${i}-${context.request.params.a ?? "none"}`),
				) as typeof module;

				expected.push(
					[`/o${i}/v`, `optional-${i}-v`],
					[`/o${i}`, `optional-${i}-none`],
				);
			}

			await using server = serveApp(module);

			for (const [path, body] of expected) {
				const result = await server.fetch(path as `/${string}`);

				expect(result.status).toBe(200);
				expect(await result.text()).toBe(body);
			}

			const missing = await server.fetch("/wp-admin/setup-config.php");

			expect(missing.status).toBe(404);
		});

		it("should resolve params identically through Bun's table and the fallback", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/native/:a/:b", (context) =>
						ok(
							`${context.request.params.a}|${context.request.params.b}`,
						),
					)
					.route("GET", "/fallback/:a/...b", (context) =>
						ok(
							`${context.request.params.a}|${(context.request.params.b as string[]).join(",")}`,
						),
					),
			);

			const native = await server.fetch("/native/v1/v2");
			const fallback = await server.fetch("/fallback/v1/v2/v3");

			expect(await native.text()).toBe("v1|v2");
			expect(await fallback.text()).toBe("v1|v2,v3");
		});
	});

	describe("native eligibility", () => {
		it("should serve a static segment with a spread through the fallback", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a...b", ok("spread")),
			);

			expect(appState(server.app).routes["/a...b"]).toBeUndefined();
			expect(await fetchText(server, "/a...b")).toBe("spread");
			expect(server.fallbackCalls()).toBe(1);
		});

		it("should derive HEAD from GET for the paths a declared HEAD leaves out", async () => {
			await using server = serveApp(
				new Module()
					.route("HEAD", "/a", (context) => {
						context.response.headers.set("x-head", "own");

						return ok("own");
					})
					.route("GET", "/a", ok("a"))
					.route("GET", "/b", ok("b")),
			);

			const own = await server.fetch("/a", { method: "HEAD" });
			const derived = await server.fetch("/b", { method: "HEAD" });

			expect(own.headers.get("x-head")).toBe("own");
			expect(derived.status).toBe(200);
			expect(derived.headers.get("x-head")).toBeNull();
		});
	});
	describe("bodiless methods", () => {
		it.each(["GET", "HEAD", "TRACE"] as const)(
			"should reject a %s route behind a body validator",
			(method) => {
				expect(() =>
					compileRoute(
						declare(method, { body: schema<{ a: string }>() }),
					),
				).toThrow(
					new Error(
						`route "${method} /x" cannot follow a body validator: a ${method} request has no body`,
					),
				);
			},
		);

		it.each([
			[
				"its invalid path before its body validator",
				"/a/..",
				'route path "/a/.." has the dot segment "..", which a url never keeps',
			],
			[
				"its body validator when its path is valid",
				"/a",
				'route "GET /a" cannot follow a body validator: a GET request has no body',
			],
		])(
			"should reject a GET route with a body validator for %s",
			(_, path, message) => {
				const module = new Module()
					.validator({ request: { body: schema<{ a: string }>() } })
					.route("GET" as "POST", path as "/a", ok("x"));

				expect(() => new Cudenix(module).compile()).toThrow(
					new Error(message),
				);
			},
		);

		it("should compile a GET route behind a query validator and a POST route behind a body validator", () => {
			expect(() =>
				compileRoute(
					declare("GET", { query: schema<{ a: string }>() }),
				),
			).not.toThrow();
			expect(() =>
				compileRoute(
					declare("POST", { body: schema<{ a: string }>() }),
				),
			).not.toThrow();
		});
	});

	describe("capture limit", () => {
		it("should throw when one RegExp would hold more capture groups than the engine allows", () => {
			let module: AnyModule = new Module();

			for (let i = 0; i < MAX_CAPTURES / 2 + 1; i++) {
				module = module.route("GET", `/:id?/r${i}` as "/:id", ok("v1"));
			}

			const app = new Cudenix(module);

			expect(() => app.compile()).toThrow(
				`too many GET routes: ${MAX_CAPTURES + 2} capture groups exceed the RegExp limit of ${MAX_CAPTURES}`,
			);
			expect(appState(app).methods).toEqual({});
		});

		it("should compile a table of exactly MAX_CAPTURES capture groups", async () => {
			let module: AnyModule = new Module();

			for (let i = 0; i < MAX_CAPTURES / 2; i++) {
				module = module.route("GET", `/:id?/r${i}` as "/:id", ok("v1"));
			}

			const app = new Cudenix(module);

			expect(() => app.compile()).not.toThrow();

			const response = await app.fetch(
				new Request(`http://localhost/7/r${MAX_CAPTURES / 2 - 1}`),
			);

			expect(await response.text()).toBe("v1");
		});

		it("should split a table that starts with a param instead of hitting the limit", async () => {
			let module: AnyModule = new Module();

			for (let i = 0; i < MAX_CAPTURES / 2 + 1; i++) {
				module = module.route("GET", `/:id/r${i}` as "/:id", ok("v1"));
			}

			const app = new Cudenix(module).compile();
			const response = await app.fetch(
				new Request(`http://localhost/7/r${MAX_CAPTURES / 2}`),
			);

			expect(appState(app).methods.GET!.buckets?.size).toBe(
				MAX_CAPTURES / 2 + 1,
			);
			expect(await response.text()).toBe("v1");
		});
	});

	describe("static responses", () => {
		it("should serve a static Response behind a chain with the same body on every request", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module()
					.middleware((_context, next) => {
						runs++;

						return next();
					})
					.route("GET", "/raw", ok(new Response("raw"))),
			);

			for (let i = 0; i < 2; i++) {
				const served = await server.fetch("/raw");
				const direct = await server.app.fetch(
					new Request(server.url("/raw")),
				);

				expect(await served.text()).toBe("raw");
				expect(await direct.text()).toBe("raw");
			}

			expect(runs).toBe(4);
		});

		it("should answer a static text or JSON route the same on every request whether it rebuilds or clones its body", async () => {
			const large = { items: "a".repeat(5000) };
			const wide = { items: "ñ".repeat(5000) };
			const app = new Cudenix(
				new Module()
					.route("GET", "/ascii", ok("pong"))
					.route("POST", "/created", ok("made", { status: 201 }))
					.route("GET", "/accent", ok("ñandú"))
					.route("GET", "/small", ok({ a: 1 }))
					.route("GET", "/large", ok(large))
					.route("POST", "/large", fail(large, { status: 409 }))
					.route("GET", "/wide", ok(wide))
					.route(
						"GET",
						"/bytes",
						ok(new TextEncoder().encode(large.items)),
					)
					.route("GET", "/files/...rest", ok("file"))
					.route("GET", "/accents/...rest", ok("ñandú")),
			).compile();
			const cases: [string, string, number, string, null | string][] = [
				["GET", "/ascii", 200, "pong", null],
				["POST", "/created", 201, "made", null],
				["GET", "/accent", 200, "ñandú", null],
				[
					"GET",
					"/small",
					200,
					'{"a":1}',
					"application/json;charset=utf-8",
				],
				[
					"GET",
					"/large",
					200,
					JSON.stringify(large),
					"application/json;charset=utf-8",
				],
				[
					"POST",
					"/large",
					409,
					JSON.stringify(large),
					"application/json;charset=utf-8",
				],
				[
					"GET",
					"/wide",
					200,
					JSON.stringify(wide),
					"application/json;charset=utf-8",
				],
				["GET", "/bytes", 200, large.items, "application/octet-stream"],
				["GET", "/files/a/b", 200, "file", null],
				["GET", "/accents/a/b", 200, "ñandú", null],
			];

			for (let round = 0; round < 2; round++) {
				for (const [method, path, status, body, type] of cases) {
					const response = await app.fetch(
						new Request(`http://localhost${path}`, { method }),
					);

					expect(response.status).toBe(status);
					expect(response.headers.get("content-type")).toBe(type);
					expect(await response.text()).toBe(body);
				}
			}

			for (const path of ["/files/%2e%2e", "/accents/%2e%2e"]) {
				const traversal = await app.fetch(
					new Request(`http://localhost${path}`),
				);

				expect(traversal.status).toBe(404);
				expect(traversal).not.toBe(
					await app.fetch(new Request(`http://localhost${path}`)),
				);
			}
		});

		it("should answer a static JSON route with the body compile() serialized, even after its content changes", async () => {
			const large = { items: "a".repeat(5000) };
			const small = { items: "a" };
			const compiledLarge = JSON.stringify(large);
			const app = new Cudenix(
				new Module()
					.route("GET", "/large", ok(large))
					.route("GET", "/small", ok(small))
					.route("GET", "/text/:id", ok("a".repeat(5000))),
			).compile();

			large.items = "b";
			small.items = "b";

			for (let round = 0; round < 2; round++) {
				const [largeBody, smallBody, textBody] = await Promise.all(
					["/large", "/small", "/text/1"].map(async (path) => {
						const response = await app.fetch(
							new Request(`http://localhost${path}`),
						);

						return response.text();
					}),
				);

				expect(largeBody).toBe(compiledLarge);
				expect(smallBody).toBe('{"items":"a"}');
				expect(textBody).toBe("a".repeat(5000));
			}
		});
	});

	describe("response schemas", () => {
		it("should precompute a static route with its validated content", async () => {
			const compiled = compiledOf(
				new Module().route("GET", "/a", ok("v1"), {
					validator: { response: { 200: uppercase() } },
				}),
			);

			expect(compiled.run).toBeUndefined();
			expect(compiled.content).toBe("V1");
			expect(await compiled.response!.text()).toBe("V1");
		});

		it("should compose a static route behind a chain with its validated reply", async () => {
			const compiled = compiledOf(
				new Module()
					.middleware((_context, next) => next())
					.route("GET", "/a", ok("v1"), {
						validator: { response: { 200: uppercase() } },
					}),
			);
			const app = new Cudenix(
				new Module()
					.middleware((_context, next) => next())
					.route("GET", "/a", ok("v1"), {
						validator: { response: { 200: uppercase() } },
					}),
			);

			const result = await app.fetch(new Request("http://x/a"));

			expect(compiled.run).toBeInstanceOf(Function);
			expect(compiled.response).toBeUndefined();
			expect(await result.text()).toBe("V1");
		});

		it("should clone a static Response behind a chain on every request despite its schemas", async () => {
			const check = schema({ check: () => false });

			await using server = serveApp(
				new Module()
					.middleware((_context, next) => next())
					.route("GET", "/raw", ok(new Response("raw")), {
						validator: { response: { 200: check } },
					}),
			);

			for (let i = 0; i < 2; i++) {
				const served = await server.fetch("/raw");

				expect(await served.text()).toBe("raw");
			}

			expect(check.inputs).toEqual([]);
		});

		it("should leave a pending static route to the request", () => {
			const compiled = compiledOf(
				new Module().route("GET", "/a", ok("v1"), {
					validator: {
						response: {
							200: schema<string>({ async: "suspended" }),
						},
					},
				}),
			);

			expect(compiled.run).toBeInstanceOf(Function);
			expect(compiled.content).toBeUndefined();
			expect(compiled.response).toBeUndefined();
		});

		it("should throw on invalid response schemas when the route is declared", () => {
			expect(() =>
				new Module().route("GET", "/a", () => ok("v1"), {
					validator: { response: { 700: schema() } as never },
				}),
			).toThrow(
				'response schema status "700" must be between 200 and 599',
			);
		});

		it("should compose a route whose validator only declares response schemas without a validator link", () => {
			const compiled = compiledOf(
				new Module().route("GET", "/a", () => ok("v1"), {
					validator: { response: { 200: schema<string>() } },
				}),
			);

			expect(compiled.chain).toEqual([]);
			expect(compiled.route.validator!.keys).toEqual([]);
			expect(compiled.route.validator!.responses![200]).toBeDefined();
		});

		it("should compose an event stream route with response schemas", () => {
			const route = compiledOf(
				new Module().sse(
					"GET",
					"/events",
					async function* () {
						yield { data: "x" };

						return ok("end");
					},
					{ validator: { response: { 200: schema() } } },
				),
			);

			expect(route.run).toBeFunction();
			expect(route.response).toBeUndefined();
		});
	});

	describe("websockets", () => {
		it("should share the GET endpoints between memory and served tables without websocket routes", () => {
			const app = new Cudenix(
				new Module().route("GET", "/a/:id?", ok("a")),
			).compile();
			const state = appState(app);

			state.serve!();

			expect(state.serverMethods.GET!.endpoints).toBe(
				state.methods.GET!.endpoints,
			);
			expect(state.websocket).toBeUndefined();
		});

		it("should give websocket routes served GET entries of their own and the shared handlers", () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/a/:id?", ok("a"))
					.ws("/live/:id?", {}),
			).compile();
			const state = appState(app);

			state.serve!();

			expect(state.serverMethods.GET!.endpoints).not.toBe(
				state.methods.GET!.endpoints,
			);
			expect(state.serverMethods.GET!.endpoints).toHaveLength(2);
			expect(Object.keys(state.websocket!).toSorted()).toEqual([
				"close",
				"drain",
				"message",
				"open",
			]);
		});

		it("should take a GET with the same path out of the router as the socket fallback", () => {
			const app = new Cudenix(
				new Module()
					.ws("/chat/:room", {})
					.route("GET", "/chat/:room", ok("history"))
					.route("GET", "/other", ok("other")),
			).compile();
			const { methods } = appState(app);

			expect(methods.GET!.endpoints.map(({ path }) => path)).toEqual([
				"/other",
				"/chat/:room",
			]);
			expect(methods.GET!.endpoints[1]!.route.socket).toBeDefined();
		});
	});

	describe("served tables", () => {
		it("should build the served tables and the native routes only when serving", () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/a", () => ok("a"))
					.route("POST", "/b/:id", () => ok("b")),
			).compile();
			const state = appState(app);
			const { serve } = state;

			expect(state.routes).toEqual({});
			expect(state.serverMethods).toEqual({});
			expect(state.paths).toEqual(new Map());

			serve!();

			expect(state.paths).toEqual(
				new Map<string, HttpMethod[]>([
					["/a", ["GET"]],
					["/b/:id", ["POST"]],
				]),
			);
			expect(state.serve).toBeUndefined();
			expect(Object.keys(state.routes).toSorted()).toEqual([
				"/a",
				"/b/:id",
			]);
			expect(Object.keys(state.serverMethods).toSorted()).toEqual([
				"GET",
				"HEAD",
				"OPTIONS",
				"POST",
			]);
		});

		it("should register HEAD after the other methods whatever the declaration order", () => {
			const app = new Cudenix(
				new Module()
					.route("HEAD", "/h", ok(null))
					.route("GET", "/h", ok("h"))
					.route("GET", "/g", ok("g")),
			).compile();
			const state = appState(app);

			state.serve!();

			const head = (path: string): Response =>
				(
					state.routes[path]!.HEAD as unknown as (
						request: Request,
					) => Response
				)(new Request(`http://localhost${path}`, { method: "HEAD" }));

			expect(state.routes["/g"]!.GET).toBeInstanceOf(Response);
			expect(head("/g").headers.get("etag")).toStartWith('"');
			expect(head("/h").headers.get("etag")).toBeNull();
		});
	});

	describe("idempotence", () => {
		it("should compile once and keep the same tables on a second compile", () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("v1")));

			app.compile();

			const { methods, routes } = appState(app);
			const get = methods.GET;

			app.compile();

			expect(appState(app).methods.GET).toBe(get);
			expect(appState(app).routes).toBe(routes);
		});
	});
});
