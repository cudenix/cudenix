import { describe, expect, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";

import { serveApp } from "../helpers/serve-app";

describe("core/group", () => {
	describe("prefixes", () => {
		it("should serve group routes at the parent's root when no prefix is given", async () => {
			await using server = serveApp(
				new Module().group((module) =>
					module.route("GET", "/a", () => ok("v1")),
				),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should treat a root group prefix the same as no prefix", async () => {
			await using server = serveApp(
				new Module().group(
					(module) => module.route("GET", "/a", () => ok("v1")),
					{ prefix: "/" },
				),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should serve group routes under the group prefix", async () => {
			await using server = serveApp(
				new Module().group(
					(module) => module.route("GET", "/a", () => ok("v1")),
					{ prefix: "/v1" },
				),
			);

			const prefixed = await server.fetch("/v1/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should serve routes under a multi-segment group prefix", async () => {
			await using server = serveApp(
				new Module().group(
					(module) => module.route("GET", "/a", () => ok("v1")),
					{ prefix: "/v1/v2" },
				),
			);

			const prefixed = await server.fetch("/v1/v2/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should serve a root route at the group prefix itself", async () => {
			await using server = serveApp(
				new Module().group(
					(module) => module.route("GET", "/", () => ok("v1")),
					{ prefix: "/v1" },
				),
			);

			const exact = await server.fetch("/v1");
			const trailing = await server.fetch("/v1/");

			expect(exact.status).toBe(200);
			expect(await exact.text()).toBe("v1");
			expect(trailing.status).toBe(404);
		});

		it("should match a param segment declared in the group prefix", async () => {
			await using server = serveApp(
				new Module().group(
					(module) => module.route("GET", "/a", () => ok("v1")),
					{ prefix: "/v1/:p1" },
				),
			);

			const hit = await server.fetch("/v1/1/a");
			const miss = await server.fetch("/v1/a");

			expect(hit.status).toBe(200);
			expect(await hit.text()).toBe("v1");
			expect(miss.status).toBe(404);
		});

		it("should compose the module prefix with the group prefix", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1" }).group(
					(module) => module.route("GET", "/a", () => ok("v1")),
					{ prefix: "/v2" },
				),
			);

			const result = await server.fetch("/v1/v2/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});
	});

	describe("uses", () => {
		it("should compose a used module's prefix with its group prefix", async () => {
			await using server = serveApp(
				new Module().use(
					new Module({ prefix: "/v1" }).group(
						(module) => module.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v2" },
					),
				),
			);

			const composed = await server.fetch("/v1/v2/a");
			const childOnly = await server.fetch("/v2/a");

			expect(composed.status).toBe(200);
			expect(await composed.text()).toBe("v1");
			expect(childOnly.status).toBe(404);
		});

		it("should nest a module used inside the group under the group prefix", async () => {
			await using server = serveApp(
				new Module().group(
					(module) =>
						module.use(
							new Module({ prefix: "/v2" }).route(
								"GET",
								"/a",
								() => ok("v1"),
							),
						),
					{ prefix: "/v1" },
				),
			);

			const composed = await server.fetch("/v1/v2/a");
			const childOnly = await server.fetch("/v2/a");

			expect(composed.status).toBe(200);
			expect(await composed.text()).toBe("v1");
			expect(childOnly.status).toBe(404);
		});

		it("should compose prefixes across a group, a used module, and a nested group", async () => {
			await using server = serveApp(
				new Module().group(
					(outer) =>
						outer.use(
							new Module({ prefix: "/v2" }).group(
								(inner) =>
									inner.route("GET", "/a", () => ok("v1")),
								{ prefix: "/v3" },
							),
						),
					{ prefix: "/v1" },
				),
			);

			const composed = await server.fetch("/v1/v2/v3/a");
			const partial = await server.fetch("/v2/v3/a");

			expect(composed.status).toBe(200);
			expect(await composed.text()).toBe("v1");
			expect(partial.status).toBe(404);
		});

		it("should keep a group declared after a prefixed use out of the used prefix", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module({ prefix: "/v1" }).route("GET", "/a", () =>
							ok("v1"),
						),
					)
					.group(
						(module) => module.route("GET", "/b", () => ok("v2")),
						{ prefix: "/v2" },
					),
			);

			const used = await server.fetch("/v1/a");
			const bare = await server.fetch("/v2/b");
			const nested = await server.fetch("/v1/v2/b");

			expect(await used.text()).toBe("v1");
			expect(await bare.text()).toBe("v2");
			expect(nested.status).toBe(404);
		});

		it("should apply a used module's middleware to a group declared after the use", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module().middleware(() =>
							fail("blocked", { status: 403 }),
						),
					)
					.group(
						(module) => module.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					),
			);

			const result = await server.fetch("/v1/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
		});

		it("should expose a used module's store to a group declared after the use", async () => {
			await using server = serveApp(
				new Module()
					.use(new Module().store(() => ({ a: "v1" })))
					.group(
						(module) =>
							module.route("GET", "/a", (context) =>
								ok(context.store.a),
							),
						{ prefix: "/v1" },
					),
			);

			const result = await server.fetch("/v1/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should apply the group's own middleware to a module used inside the group", async () => {
			await using server = serveApp(
				new Module().group(
					(module) =>
						module
							.middleware(() => fail("blocked", { status: 403 }))
							.use(
								new Module().route("GET", "/a", () => ok("v1")),
							),
					{ prefix: "/v1" },
				),
			);

			const result = await server.fetch("/v1/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
		});
	});

	describe("nesting", () => {
		it("should compose nested group prefixes", async () => {
			await using server = serveApp(
				new Module().group(
					(outer) =>
						outer.group(
							(inner) => inner.route("GET", "/a", () => ok("v1")),
							{ prefix: "/v2" },
						),
					{ prefix: "/v1" },
				),
			);

			const composed = await server.fetch("/v1/v2/a");
			const innerOnly = await server.fetch("/v2/a");

			expect(composed.status).toBe(200);
			expect(await composed.text()).toBe("v1");
			expect(innerOnly.status).toBe(404);
		});

		it("should apply an outer group middleware to inner group routes", async () => {
			await using server = serveApp(
				new Module().group(
					(outer) =>
						outer
							.middleware(() => fail("blocked", { status: 403 }))
							.group(
								(inner) =>
									inner.route("GET", "/a", () => ok("v1")),
								{ prefix: "/v2" },
							),
					{ prefix: "/v1" },
				),
			);

			const result = await server.fetch("/v1/v2/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
		});

		it("should keep an inner group middleware scoped to the inner group", async () => {
			await using server = serveApp(
				new Module().group(
					(outer) =>
						outer
							.group(
								(inner) =>
									inner
										.middleware(() =>
											fail("blocked", { status: 403 }),
										)
										.route("GET", "/a", () => ok("v1")),
								{ prefix: "/v2" },
							)
							.route("GET", "/b", () => ok("v2")),
					{ prefix: "/v1" },
				),
			);

			const nested = await server.fetch("/v1/v2/a");
			const sibling = await server.fetch("/v1/b");

			expect(nested.status).toBe(403);
			expect(sibling.status).toBe(200);
			expect(await sibling.text()).toBe("v2");
		});
	});

	describe("siblings", () => {
		it("should serve sibling groups under their own prefixes", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) => module.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.group(
						(module) => module.route("GET", "/a", () => ok("v2")),
						{ prefix: "/v2" },
					),
			);

			const first = await server.fetch("/v1/a");
			const second = await server.fetch("/v2/a");

			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v2");
		});

		it("should merge routes from sibling groups sharing a prefix", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) => module.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.group(
						(module) => module.route("GET", "/b", () => ok("v2")),
						{ prefix: "/v1" },
					),
			);

			const first = await server.fetch("/v1/a");
			const second = await server.fetch("/v1/b");

			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v2");
		});

		it("should keep one group's middleware from leaking to a sibling group sharing its prefix", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) =>
							module
								.middleware(() =>
									fail("blocked", { status: 403 }),
								)
								.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.group(
						(module) => module.route("GET", "/b", () => ok("v2")),
						{ prefix: "/v1" },
					),
			);

			const denied = await server.fetch("/v1/a");
			const allowed = await server.fetch("/v1/b");

			expect(denied.status).toBe(403);
			expect(allowed.status).toBe(200);
			expect(await allowed.text()).toBe("v2");
		});

		it("should keep one group's middleware from affecting a sibling group", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) =>
							module
								.middleware(() =>
									fail("blocked", { status: 403 }),
								)
								.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.group(
						(module) => module.route("GET", "/a", () => ok("v2")),
						{ prefix: "/v2" },
					),
			);

			const denied = await server.fetch("/v1/a");
			const allowed = await server.fetch("/v2/a");

			expect(denied.status).toBe(403);
			expect(allowed.status).toBe(200);
			expect(await allowed.text()).toBe("v2");
		});

		it("should keep a group middleware scoped to the group", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) =>
							module
								.middleware(() =>
									fail("blocked", { status: 403 }),
								)
								.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.route("GET", "/b", () => ok("v2")),
			);

			const grouped = await server.fetch("/v1/a");
			const sibling = await server.fetch("/b");

			expect(grouped.status).toBe(403);
			expect(sibling.status).toBe(200);
			expect(await sibling.text()).toBe("v2");
		});

		it("should not nest sibling routes declared after a prefixed group under its prefix", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) => module.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.route("GET", "/b", () => ok("v2")),
			);

			const grouped = await server.fetch("/v1/a");
			const sibling = await server.fetch("/b");
			const nested = await server.fetch("/v1/b");

			expect(await grouped.text()).toBe("v1");
			expect(await sibling.text()).toBe("v2");
			expect(nested.status).toBe(404);
		});
	});

	describe("duplicates", () => {
		it("should throw when a group route repeats a parent route in either order", () => {
			const parentFirst = new Cudenix(
				new Module()
					.route("GET", "/a", () => ok("parent"))
					.group((module) =>
						module.route("GET", "/a", () => ok("group")),
					),
			);
			const groupFirst = new Cudenix(
				new Module()
					.group((module) =>
						module.route("GET", "/a", () => ok("group")),
					)
					.route("GET", "/a", () => ok("parent")),
			);

			for (const app of [parentFirst, groupFirst]) {
				expect(() => app.compile()).toThrow(
					'duplicate route "GET /a": "GET /a" already matches it',
				);
			}
		});
	});

	describe("trailing slashes", () => {
		it("should collapse the trailing slash of a group prefix and keep the one of the route", async () => {
			await using server = serveApp(
				new Module().group(
					(module) =>
						module
							.route("GET", "/", (context) => ok(context.route))
							.route("GET", "/a", (context) => ok(context.route))
							.route("GET", "/b/", (context) =>
								ok(context.route),
							),
					{ prefix: "/v1/" },
				),
			);

			for (const [path, status, body] of [
				["/v1", 200, "/v1"],
				["/v1/", 404, ""],
				["/v1/a", 200, "/v1/a"],
				["/v1//a", 404, ""],
				["/v1/b/", 200, "/v1/b/"],
				["/v1/b", 404, ""],
			] as const) {
				const result = await server.fetch(path);

				expect(result.status).toBe(status);
				expect(await result.text()).toBe(body);
			}
		});
	});

	describe("scoping", () => {
		it("should leave a parent route declared before the group unaffected by group links", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("v1"))
					.group(
						(module) =>
							module
								.middleware(() =>
									fail("blocked", { status: 403 }),
								)
								.route("GET", "/b", () => ok("v2")),
						{ prefix: "/v1" },
					),
			);

			const before = await server.fetch("/a");
			const grouped = await server.fetch("/v1/b");

			expect(before.status).toBe(200);
			expect(await before.text()).toBe("v1");
			expect(grouped.status).toBe(403);
		});

		it("should wrap a group's middleware with a parent middleware declared before the group", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						events.push("parent:before");

						const done = await next();

						events.push("parent:after");

						return done;
					})
					.group(
						(module) =>
							module
								.middleware(async (_, next) => {
									events.push("group:before");

									const done = await next();

									events.push("group:after");

									return done;
								})
								.route("GET", "/a", () => {
									events.push("handler");

									return ok("v1");
								}),
						{ prefix: "/v1" },
					),
			);

			const result = await server.fetch("/v1/a");

			expect(result.status).toBe(200);
			expect(events).toEqual([
				"parent:before",
				"group:before",
				"handler",
				"group:after",
				"parent:after",
			]);
		});

		it("should not apply a parent middleware declared after the group to grouped routes", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) => module.route("GET", "/a", () => ok("v1")),
						{ prefix: "/v1" },
					)
					.middleware(() => fail("blocked", { status: 403 }))
					.route("GET", "/b", () => ok("v2")),
			);

			const grouped = await server.fetch("/v1/a");
			const after = await server.fetch("/b");

			expect(grouped.status).toBe(200);
			expect(await grouped.text()).toBe("v1");
			expect(after.status).toBe(403);
		});

		it("should merge a parent store with a group store on the grouped route", async () => {
			await using server = serveApp(
				new Module()
					.store((): { a: string } => ({ a: "v1" }))
					.group(
						(module) =>
							module
								.store((): { b: string } => ({ b: "v2" }))
								.route("GET", "/a", (context) => {
									expectTypeOf(
										context.store,
									).branded.toEqualTypeOf<{
										a: string;
										b: string;
									}>();

									return ok(
										`${context.store.a}:${context.store.b}`,
									);
								}),
						{ prefix: "/v1" },
					),
			);

			const result = await server.fetch("/v1/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1:v2");
		});

		it("should keep a group store scoped to the group", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.group(
						(module) =>
							module
								.store(() => {
									events.push("store");

									return { a: "v1" };
								})
								.route("GET", "/a", (context) =>
									ok(context.store.a),
								),
						{ prefix: "/v1" },
					)
					.route("GET", "/b", () => ok("v2")),
			);

			const grouped = await server.fetch("/v1/a");
			const sibling = await server.fetch("/b");

			expect(await grouped.text()).toBe("v1");
			expect(await sibling.text()).toBe("v2");
			expect(events).toEqual(["store"]);
		});

		it("should run a parent store declared before the group exactly once for a grouped route", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.store(() => {
						events.push("store");

						return { a: "v1" };
					})
					.group(
						(module) =>
							module.route("GET", "/a", (context) =>
								ok(context.store.a),
							),
						{ prefix: "/v1" },
					),
			);

			const result = await server.fetch("/v1/a");

			expect(await result.text()).toBe("v1");
			expect(events).toEqual(["store"]);
		});

		it("should keep a group store key off a parent route declared after the group", async () => {
			await using server = serveApp(
				new Module()
					.group(
						(module) =>
							module
								.store(() => ({ a: "v1" }))
								.route("GET", "/a", (context) =>
									ok(context.store.a),
								),
						{ prefix: "/v1" },
					)
					.route("GET", "/b", (context) =>
						ok("a" in context.store ? "present" : "absent"),
					),
			);

			const grouped = await server.fetch("/v1/a");
			const sibling = await server.fetch("/b");

			expect(await grouped.text()).toBe("v1");
			expect(await sibling.text()).toBe("absent");
		});
	});

	describe("compilation", () => {
		it("should invoke the group factory once at startup, not per request", async () => {
			let builds = 0;

			await using server = serveApp(
				new Module().group(
					(module) => {
						builds++;

						return module.route("GET", "/a", () => ok("v1"));
					},
					{ prefix: "/v1" },
				),
			);

			const first = await server.fetch("/v1/a");
			const second = await server.fetch("/v1/a");

			expect(first.status).toBe(200);
			expect(second.status).toBe(200);
			expect(builds).toBe(1);
		});

		it("should serve siblings normally when the group declares no routes", async () => {
			await using server = serveApp(
				new Module()
					.group((module) => module, { prefix: "/v1" })
					.route("GET", "/a", () => ok("v1")),
			);

			const sibling = await server.fetch("/a");
			const empty = await server.fetch("/v1");

			expect(sibling.status).toBe(200);
			expect(await sibling.text()).toBe("v1");
			expect(empty.status).toBe(404);
		});

		it("should serve a static-value route inside a group at the composed path", async () => {
			await using server = serveApp(
				new Module().group(
					(module) => module.route("GET", "/a", ok("v1")),
					{ prefix: "/v1" },
				),
			);

			const prefixed = await server.fetch("/v1/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should throw when the callback returns a module other than the one it receives", () => {
			const admin = new Module()
				.middleware(() => fail("forbidden", { status: 403 }))
				.route("GET", "/users", () => ok("users"));
			const app = new Cudenix(
				new Module().group(() => admin, { prefix: "/admin" }),
			);

			expect(() => app.compile()).toThrow(
				'group "/admin" callback must return the module it receives',
			);
		});

		it("should throw when the callback declares a statement and returns the module it received", () => {
			const guarded = new Module()
				.middleware(() => fail("forbidden", { status: 403 }))
				.group(
					(group) => {
						group.route("POST", "/logout", () => ok("bye"));

						return group;
					},
					{ prefix: "/admin" },
				);
			const app = new Cudenix(
				new Module()
					.use(guarded)
					.route("GET", "/users", () => ok("users")),
			);

			expect(() => app.compile()).toThrow(
				'group "/admin" callback must return the value the last call returned',
			);
		});

		it("should serve the routes of a callback that returns the value its last call returned", async () => {
			const app = new Cudenix(
				new Module().group(
					(group) => {
						const routed = group.route("GET", "/a", () => ok("a"));

						return routed.route("GET", "/b", () => ok("b"));
					},
					{ prefix: "/admin" },
				),
			);
			const first = await app.fetch(
				new Request("http://localhost/admin/a"),
			);
			const second = await app.fetch(
				new Request("http://localhost/admin/b"),
			);

			expect(await first.text()).toBe("a");
			expect(await second.text()).toBe("b");
		});

		it("should prefix a module the callback uses on the module it receives", async () => {
			const admin = new Module()
				.middleware(() => fail("forbidden", { status: 403 }))
				.route("GET", "/users", () => ok("users"));

			await using server = serveApp(
				new Module().group((group) => group.use(admin), {
					prefix: "/admin",
				}),
			);

			const result = await server.fetch("/admin/users");

			expect(result.status).toBe(403);
		});
	});
});
