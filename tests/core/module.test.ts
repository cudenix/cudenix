import { describe, expect, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module, type ModuleState } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { AnyRoute } from "@/core/route";

import { schema } from "../helpers/schema";
import { serveApp } from "../helpers/serve-app";

const scopedModules = () => {
	const runs = { store: 0 };
	const users = new Module({ prefix: "/users" })
		.middleware(({ request }, next) =>
			request.raw.headers.get("authorization") === null
				? fail("unauthorized", { status: 401 })
				: next(),
		)
		.store(() => {
			runs.store++;

			return { user: "u1" };
		})
		.route("GET", "/me", (context) => ok(context.store.user));
	const posts = new Module({ prefix: "/posts" }).route("GET", "/", () =>
		ok("posts"),
	);

	return { posts, runs, users };
};

const createGuard = () =>
	new Module().middleware((context, next) =>
		context.request.raw.headers.get("authorization") === "secret"
			? next()
			: fail("unauthorized", { status: 401 }),
	);
const listUsers = () => ok(["alice"]);
const bye = () => ok("bye");

describe("core/module", () => {
	describe("prefixes", () => {
		it("should nest used routes under the parent prefix when only the parent declares one", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1" }).use(
					new Module().route("GET", "/a", () => ok("v1")),
				),
			);

			const prefixed = await server.fetch("/v1/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should serve used routes under the used module's own prefix when the parent has none", async () => {
			await using server = serveApp(
				new Module().use(
					new Module({ prefix: "/v1" }).route("GET", "/a", () =>
						ok("v1"),
					),
				),
			);

			const prefixed = await server.fetch("/v1/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should compose the parent and used module prefixes", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1" }).use(
					new Module({ prefix: "/v2" }).route("GET", "/a", () =>
						ok("v1"),
					),
				),
			);

			const composed = await server.fetch("/v1/v2/a");
			const childOnly = await server.fetch("/v2/a");

			expect(composed.status).toBe(200);
			expect(await composed.text()).toBe("v1");
			expect(childOnly.status).toBe(404);
		});

		it("should treat a root used prefix the same as no prefix", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module({ prefix: "/" }).route("GET", "/a", () =>
							ok("v1"),
						),
					)
					.route("GET", "/b", () => ok("v2")),
			);

			const used = await server.fetch("/a");
			const sibling = await server.fetch("/b");

			expect(used.status).toBe(200);
			expect(await used.text()).toBe("v1");
			expect(await sibling.text()).toBe("v2");
		});

		it("should serve routes under a multi-segment used prefix", async () => {
			await using server = serveApp(
				new Module().use(
					new Module({ prefix: "/v1/v2" }).route("GET", "/a", () =>
						ok("v1"),
					),
				),
			);

			const prefixed = await server.fetch("/v1/v2/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should serve a root route at the used prefix itself", async () => {
			await using server = serveApp(
				new Module().use(
					new Module({ prefix: "/v1" }).route("GET", "/", () =>
						ok("v1"),
					),
				),
			);

			const exact = await server.fetch("/v1");
			const trailing = await server.fetch("/v1/");

			expect(exact.status).toBe(200);
			expect(await exact.text()).toBe("v1");
			expect(trailing.status).toBe(404);
		});

		it("should match a param segment declared in the used prefix", async () => {
			await using server = serveApp(
				new Module().use(
					new Module({ prefix: "/v1/:p1" }).route("GET", "/a", () =>
						ok("v1"),
					),
				),
			);

			const hit = await server.fetch("/v1/1/a");
			const miss = await server.fetch("/v1/a");

			expect(hit.status).toBe(200);
			expect(await hit.text()).toBe("v1");
			expect(miss.status).toBe(404);
		});
	});

	describe("prefix scope", () => {
		it("should not nest routes declared before the use under the used prefix", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("v1"))
					.use(
						new Module({ prefix: "/v1" }).route("GET", "/b", () =>
							ok("v2"),
						),
					),
			);

			const before = await server.fetch("/a");
			const used = await server.fetch("/v1/b");
			const nested = await server.fetch("/v1/a");

			expect(await before.text()).toBe("v1");
			expect(await used.text()).toBe("v2");
			expect(nested.status).toBe(404);
		});

		it("should keep sibling routes declared after an unprefixed use at the parent's root", async () => {
			await using server = serveApp(
				new Module()
					.use(new Module().route("GET", "/a", () => ok("v1")))
					.route("GET", "/b", () => ok("v2")),
			);

			const used = await server.fetch("/a");
			const sibling = await server.fetch("/b");

			expect(await used.text()).toBe("v1");
			expect(await sibling.text()).toBe("v2");
		});

		it("should keep each consecutive prefixed use under its own prefix", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module({ prefix: "/v1" }).route("GET", "/a", () =>
							ok("v1"),
						),
					)
					.use(
						new Module({ prefix: "/v2" }).route("GET", "/b", () =>
							ok("v2"),
						),
					),
			);

			const first = await server.fetch("/v1/a");
			const second = await server.fetch("/v2/b");
			const composed = await server.fetch("/v1/v2/b");

			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v2");
			expect(composed.status).toBe(404);
		});

		it("should keep sibling routes declared after a prefixed use at the parent's root", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module({ prefix: "/v1" }).route("GET", "/a", () =>
							ok("v1"),
						),
					)
					.route("GET", "/b", () => ok("v2")),
			);

			const used = await server.fetch("/v1/a");
			const sibling = await server.fetch("/b");
			const nested = await server.fetch("/v1/b");

			expect(await used.text()).toBe("v1");
			expect(await sibling.text()).toBe("v2");
			expect(nested.status).toBe(404);
		});

		it("should refuse at compile a used module without routes that takes a prefix", () => {
			const message = "a used module without routes cannot take a prefix";

			for (const module of [
				new Module().use(new Module({ prefix: "/v1" }) as never),
				new Module().use(
					new Module({ prefix: "/v1" })
						.use(new Module({ prefix: "/v2" }) as never)
						.route("GET", "/a", () => ok("a")) as never,
				),
				new Module()
					.use(
						new Module({ prefix: "//" }).middleware((_, next) =>
							next(),
						) as never,
					)
					.route("GET", "/a", () => ok("a")),
				new Module()
					.use(
						new Module({ prefix: "/v1/:p1" }).middleware(
							(_, next) => next(),
						) as never,
					)
					.route("GET", "/a", () => ok("a")),
				new Module().group((group) =>
					group
						.use(new Module({ prefix: "/admin" }) as never)
						.route("GET", "/a", () => ok("a")),
				),
			] as AnyModule[]) {
				expect(() => new Cudenix(module).compile()).toThrow(message);
			}

			expect(() =>
				new Cudenix(
					new Module()
						.use(new Module({ prefix: "/" }))
						.route("GET", "/a", () => ok("a")),
				).compile(),
			).not.toThrow();
		});

		it("should still apply the links of a used module to what the parent declares after it", async () => {
			await using server = serveApp(
				new Module()
					.use(new Module().store(() => ({ user: "u1" })))
					.route("GET", "/a", (context) => ok(context.store.user)),
			);

			const result = await server.fetch("/a");

			expect(await result.text()).toBe("u1");
		});
	});

	describe("nesting", () => {
		it("should compose prefixes across nested uses", async () => {
			await using server = serveApp(
				new Module({ prefix: "/v1" }).use(
					new Module({ prefix: "/v2" }).use(
						new Module({ prefix: "/v3" }).route("GET", "/a", () =>
							ok("v1"),
						),
					),
				),
			);

			const composed = await server.fetch("/v1/v2/v3/a");
			const partial = await server.fetch("/v2/v3/a");

			expect(composed.status).toBe(200);
			expect(await composed.text()).toBe("v1");
			expect(partial.status).toBe(404);
		});

		it("should apply a middleware declared in an outer used module to deeply used routes", async () => {
			await using server = serveApp(
				new Module().use(
					new Module()
						.middleware(() => fail("blocked", { status: 403 }))
						.use(new Module().route("GET", "/a", () => ok("v1"))),
				),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
		});
	});

	describe("middlewares", () => {
		it("should apply a used module's middleware to its own routes", async () => {
			await using server = serveApp(
				new Module().use(
					new Module()
						.middleware(() => fail("blocked", { status: 403 }))
						.route("GET", "/a", () => ok("v1")),
				),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
		});

		it("should run a parent middleware around the used module's middleware", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						events.push("parent:before");

						const done = await next();

						events.push("parent:after");

						return done;
					})
					.use(
						new Module()
							.middleware(async (_, next) => {
								events.push("used:before");

								const done = await next();

								events.push("used:after");

								return done;
							})
							.route("GET", "/a", () => {
								events.push("handler");

								return ok("v1");
							}),
					),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(events).toEqual([
				"parent:before",
				"used:before",
				"handler",
				"used:after",
				"parent:after",
			]);
		});

		it("should not apply a parent middleware declared after the use to used routes", async () => {
			await using server = serveApp(
				new Module()
					.use(new Module().route("GET", "/a", () => ok("v1")))
					.middleware(() => fail("blocked", { status: 403 }))
					.route("GET", "/b", () => ok("v2")),
			);

			const used = await server.fetch("/a");
			const after = await server.fetch("/b");

			expect(used.status).toBe(200);
			expect(await used.text()).toBe("v1");
			expect(after.status).toBe(403);
		});

		it("should apply a used module's middleware to sibling routes declared after the use", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("v1"))
					.use(
						new Module().middleware(() =>
							fail("blocked", { status: 403 }),
						),
					)
					.route("GET", "/b", () => ok("v2")),
			);

			const before = await server.fetch("/a");
			const after = await server.fetch("/b");

			expect(before.status).toBe(200);
			expect(await before.text()).toBe("v1");
			expect(after.status).toBe(403);
		});

		it("should apply one used module's middleware to a sibling use declared after it", async () => {
			await using server = serveApp(
				new Module()
					.use(
						new Module().middleware(() =>
							fail("blocked", { status: 403 }),
						),
					)
					.use(new Module().route("GET", "/a", () => ok("v1"))),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
		});

		it("should run a bubbled use middleware around a parent middleware declared after the use", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.use(
						new Module().middleware(async (_, next) => {
							events.push("use:before");

							const done = await next();

							events.push("use:after");

							return done;
						}),
					)
					.middleware(async (_, next) => {
						events.push("after:before");

						const done = await next();

						events.push("after:after");

						return done;
					})
					.route("GET", "/a", () => {
						events.push("handler");

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(events).toEqual([
				"use:before",
				"after:before",
				"handler",
				"after:after",
				"use:after",
			]);
		});
	});

	describe("stores", () => {
		it("should expose a used module's store to its own routes", async () => {
			await using server = serveApp(
				new Module().use(
					new Module()
						.store(() => ({ a: "v1" }))
						.route("GET", "/a", (context) => ok(context.store.a)),
				),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should apply a parent store declared before the use to used routes", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.store(() => {
						events.push("store");

						return { a: "v1" };
					})
					.use(new Module().route("GET", "/a", () => ok("v2"))),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v2");
			expect(events).toEqual(["store"]);
		});

		it("should merge a parent store with a used module's store on a route declared after the use", async () => {
			await using server = serveApp(
				new Module()
					.store((): { a: string } => ({ a: "v1" }))
					.use(new Module().store((): { b: string } => ({ b: "v2" })))
					.route("GET", "/a", (context) => {
						expectTypeOf(context.store).branded.toEqualTypeOf<{
							a: string;
							b: string;
						}>();

						return ok(`${context.store.a}:${context.store.b}`);
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1:v2");
		});

		it("should let a used module's store overwrite a parent store key", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.use(new Module().store(() => ({ a: "v2" })))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v2");
		});

		it("should expose a used module's store only to routes declared after the use", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.route("GET", "/a", (context) => {
						expectTypeOf(context.store).toEqualTypeOf<
							NonNullable<unknown>
						>();

						return ok("a" in context.store ? "present" : "absent");
					})
					.use(
						new Module().store(() => {
							events.push("store");

							return { a: "v1" };
						}),
					)
					.route("GET", "/b", (context) => ok(context.store.a)),
			);

			const before = await server.fetch("/a");
			const after = await server.fetch("/b");

			expect(await before.text()).toBe("absent");
			expect(after.status).toBe(200);
			expect(await after.text()).toBe("v1");
			expect(events).toEqual(["store"]);
		});
	});

	describe("scopes", () => {
		it("should keep the middleware and the store of a used module with routes off the siblings after it", async () => {
			const { posts, runs, users } = scopedModules();

			await using server = serveApp(
				new Module()
					.use(users)
					.use(posts)
					.route("GET", "/health", () => ok("health")),
			);

			const post = await server.fetch("/posts");
			const health = await server.fetch("/health");
			const me = await server.fetch("/users/me");

			expect(post.status).toBe(200);
			expect(await post.text()).toBe("posts");
			expect(health.status).toBe(200);
			expect(me.status).toBe(401);
			expect(runs.store).toBe(0);
		});

		it("should serve the siblings the same whatever the order of the uses", async () => {
			for (const order of ["users first", "posts first"]) {
				const { posts, runs, users } = scopedModules();
				const root =
					order === "users first"
						? new Module().use(users).use(posts)
						: new Module().use(posts).use(users);

				await using server = serveApp(root);

				const post = await server.fetch("/posts");
				const me = await server.fetch("/users/me", {
					headers: { authorization: "a" },
				});

				expect(post.status).toBe(200);
				expect(await me.text()).toBe("u1");
				expect(runs.store).toBe(1);
			}
		});

		it("should keep a middleware declared after the routes of a used module off its siblings", async () => {
			const runs: string[] = [];

			await using server = serveApp(
				new Module()
					.use(
						new Module({ prefix: "/r" })
							.route("GET", "/", () => ok("r"))
							.middleware((context, next) => {
								runs.push(context.route);

								return next();
							}),
					)
					.route("GET", "/s", () => ok("s")),
			);

			const sibling = await server.fetch("/s");

			expect(await sibling.text()).toBe("s");
			expect(runs).toEqual([]);
		});

		it("should scope a used module whose only route is in a group or is a websocket", async () => {
			const blocked = new Module().middleware(() =>
				fail("blocked", { status: 403 }),
			);

			await using server = serveApp(
				new Module()
					.use(
						new Module()
							.use(blocked)
							.group(
								(group) => group.route("GET", "/g", ok("g")),
								{ prefix: "/grp" },
							),
					)
					.use(new Module().use(blocked).ws("/socket", {}))
					.route("GET", "/s", () => ok("s")),
			);

			const grouped = await server.fetch("/grp/g");
			const sibling = await server.fetch("/s");

			expect(grouped.status).toBe(403);
			expect(sibling.status).toBe(200);
		});

		it("should leave unprotected a sibling of a guard module that also declares routes", async () => {
			const admin = new Module()
				.middleware(() => fail("forbidden", { status: 403 }))
				.route("GET", "/admin/stats", () => ok("stats"));

			await using server = serveApp(
				new Module()
					.use(admin)
					.route("GET", "/admin/users", () => ok("users"))
					.use(
						new Module().middleware(() =>
							fail("forbidden", { status: 403 }),
						),
					)
					.route("GET", "/admin/audit", () => ok("audit")),
			);

			const stats = await server.fetch("/admin/stats");
			const users = await server.fetch("/admin/users");
			const audit = await server.fetch("/admin/audit");

			expect(stats.status).toBe(403);
			expect(users.status).toBe(200);
			expect(audit.status).toBe(403);
		});
	});

	describe("stale handles", () => {
		const EXTENDED =
			"module already extended: a Module is built by chaining, so call each method on the value the previous call returned";
		const USE_EXTENDED =
			"use() got a module that was extended afterwards: pass the value its last call returned";
		const USED_EXTENDED =
			"a used module was extended afterwards: pass the value its last call returned";
		const ROOT_EXTENDED =
			"the module passed to new Cudenix was extended afterwards: pass the value its last call returned";
		const GROUP_EXTENDED =
			'group "/admin" callback must return the value the last call returned';

		it.each([
			[
				"F1 a statement after the chain",
				() => {
					const guard = createGuard();

					guard.route("POST", "/logout", bye);

					return new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				USE_EXTENDED,
			],
			[
				"F2 a helper that drops what it returns",
				() => {
					const guard = createGuard();
					const addLogout = (module: typeof guard): void => {
						module.route("POST", "/logout", bye);
					};

					addLogout(guard);

					return new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				USE_EXTENDED,
			],
			[
				"F3 a fork whose two branches are used",
				() => {
					const guard = createGuard();
					const session = guard.route("POST", "/logout", bye);

					return new Cudenix(
						new Module()
							.use(session)
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				USE_EXTENDED,
			],
			[
				"F3b a fork whose bare branch is used",
				() => {
					const guard = createGuard();

					guard.route("POST", "/logout", bye);

					return new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				USE_EXTENDED,
			],
			[
				"F4 a declaration after the use",
				() => {
					const guard = createGuard();
					const app = new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);

					guard.route("POST", "/logout", bye);

					return app;
				},
				USED_EXTENDED,
			],
			[
				"F5 a declaration on the root after new Cudenix",
				() => {
					const root = new Module()
						.use(createGuard())
						.route("GET", "/admin/users", listUsers);
					const app = new Cudenix(root);

					root.route("GET", "/extra", bye);

					return app;
				},
				ROOT_EXTENDED,
			],
			[
				"F6 a statement inside a chained group",
				() => {
					const guard = createGuard().group(
						(group) => {
							group.route("POST", "/logout", bye);

							return group;
						},
						{ prefix: "/admin" },
					);

					return new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				GROUP_EXTENDED,
			],
			[
				"F7 a statement use of a module with routes",
				() => {
					const guard = createGuard();

					guard.use(new Module().route("POST", "/logout", bye));

					return new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				USE_EXTENDED,
			],
			[
				"F8 every declaration as a statement",
				() => {
					const guard = new Module();

					guard.middleware((_context, next) => next());
					guard.route("POST", "/logout", bye);

					return new Cudenix(
						new Module()
							.use(guard)
							.route("GET", "/admin/users", listUsers),
					);
				},
				EXTENDED,
			],
			[
				"F9 a statement on the root before new Cudenix",
				() => {
					const root = new Module().route(
						"GET",
						"/admin/users",
						listUsers,
					);

					root.route("GET", "/extra", bye);

					return new Cudenix(root);
				},
				ROOT_EXTENDED,
			],
		] as const)(
			"should throw on %s instead of serving what the types do not say",
			(_, build, message) => {
				expect(() => build().compile()).toThrow(message);
			},
		);

		it("should throw from every declaration method on a handle a later call replaced", () => {
			const module = new Module();

			module.route("GET", "/a", () => ok("a"));

			const declarations: (() => unknown)[] = [
				() => module.group((group) => group),
				() => module.middleware((_context, next) => next()),
				() => module.route("GET", "/b", () => ok("b")),
				() =>
					module.sse("GET", "/c", async function* () {
						yield { data: 1 };
					}),
				() => module.store(() => ({ a: 1 })),
				() => module.use(new Module()),
				() => module.validator({ request: { query: schema() } }),
				() => module.ws("/d", {}),
			];

			for (const declare of declarations) {
				expect(declare).toThrow(EXTENDED);
			}
		});

		it("should keep serving what a chain declares, also when a variable takes each returned value", async () => {
			let dynamic: AnyModule = new Module().use(createGuard());

			for (const path of ["/a", "/b"] as const) {
				dynamic = dynamic.route("GET", path, () => ok(path));
			}

			const app = new Cudenix(
				new Module()
					.use(createGuard())
					.route("GET", "/admin/users", listUsers)
					.use(new Module({ prefix: "/v1" }).use(dynamic)),
			);
			const denied = await app.fetch(
				new Request("http://localhost/admin/users"),
			);
			const allowed = await app.fetch(
				new Request("http://localhost/admin/users", {
					headers: { authorization: "secret" },
				}),
			);
			const looped = await app.fetch(
				new Request("http://localhost/v1/b", {
					headers: { authorization: "secret" },
				}),
			);

			expect(denied.status).toBe(401);
			expect(await allowed.json()).toEqual(["alice"]);
			expect(await looped.text()).toBe("/b");
		});

		it("should reuse a base through a factory and run its store once per request", async () => {
			const runs = { store: 0 };
			const auth = new Module().store(() => {
				runs.store++;

				return { user: "u1" };
			});
			const authed = () => new Module().use(auth);
			const app = new Cudenix(
				new Module()
					.use(auth)
					.use(
						authed().route("GET", "/a", ({ store }) =>
							ok(store.user),
						),
					)
					.use(
						authed().route("GET", "/b", ({ store }) =>
							ok(store.user),
						),
					),
			);
			const first = await app.fetch(new Request("http://localhost/a"));
			const second = await app.fetch(new Request("http://localhost/b"));

			expect(await first.text()).toBe("u1");
			expect(await second.text()).toBe("u1");
			expect(runs.store).toBe(2);
		});
	});

	describe("duplicates", () => {
		it("should throw when a used route repeats a parent route in either order", () => {
			const parentFirst = new Cudenix(
				new Module()
					.route("GET", "/a", () => ok("parent"))
					.use(new Module().route("GET", "/a", () => ok("used"))),
			);
			const usedFirst = new Cudenix(
				new Module()
					.use(new Module().route("GET", "/a", () => ok("used")))
					.route("GET", "/a", () => ok("parent")),
			);

			for (const app of [parentFirst, usedFirst]) {
				expect(() => app.compile()).toThrow(
					'duplicate route "GET /a": "GET /a" already matches it',
				);
			}
		});

		it("should throw when the same module is used twice under the same prefix", () => {
			const users = new Module().route("GET", "/users", ok("users"));

			expect(() =>
				new Cudenix(new Module().use(users).use(users)).compile(),
			).toThrow(
				'duplicate route "GET /users": "GET /users" already matches it',
			);
		});
	});

	describe("websockets", () => {
		it("should push a GET route link that carries the socket definition", () => {
			const definition = { message: () => undefined };
			const query = schema<{ a: string }>();
			const module = new Module().ws("/live", definition, {
				validator: { request: { query } },
			});
			const link = (module as unknown as ModuleState)
				.chain[0] as AnyRoute;

			const { handler, ...rest } = link;

			expect(handler(undefined as never)).toBeUndefined();
			expect(rest).toEqual({
				method: "GET",
				path: "/live",
				socket: definition,
				sse: false,
				static: false,
				type: "ROUTE",
				validator: {
					keys: ["query"],
					responses: undefined,
					standards: { query: query["~standard"] },
					type: "VALIDATOR",
				},
			});
			expect(
				(
					(new Module().ws("/plain", {}) as unknown as ModuleState)
						.chain[0] as AnyRoute
				).validator,
			).toBeUndefined();
		});

		it("should throw on a body schema or response schemas", () => {
			const body = { body: schema<string>() };

			expect(() =>
				// @ts-expect-error - a handshake has no body to validate
				new Module().ws("/a", {}, { validator: { request: body } }),
			).toThrow("a websocket handshake has no body to validate");
			expect(() =>
				new Module().ws("/a", {}, {
					validator: { response: { 200: schema<string>() } },
				} as never),
			).toThrow("a websocket route takes request schemas only");
		});
	});

	describe("trailing slashes", () => {
		it("should collapse the trailing slash of a module prefix and keep the one of the route", async () => {
			await using server = serveApp(
				new Module({ prefix: "/users/" })
					.route("GET", "/", (context) => ok(context.route))
					.route("GET", "/:id/", (context) => ok(context.route))
					.route("GET", "/me", (context) => ok(context.route)),
			);

			for (const [path, status, body] of [
				["/users", 200, "/users"],
				["/users/", 404, ""],
				["/users/me", 200, "/users/me"],
				["/users/7/", 200, "/users/:id/"],
				["/users/7", 404, ""],
			] as const) {
				const result = await server.fetch(path);

				expect(result.status).toBe(status);
				expect(await result.text()).toBe(body);
			}
		});

		it("should serve a declared trailing slash apart from the path without it", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("bare"))
					.route("GET", "/a/", () => ok("slash")),
			);

			for (const [path, body] of [
				["/a", "bare"],
				["/a/", "slash"],
			] as const) {
				const served = await server.fetch(path);
				const direct = await server.app.fetch(
					new Request(server.url(path)),
				);

				expect(await served.text()).toBe(body);
				expect(await direct.text()).toBe(body);
			}
		});
	});

	describe("compilation", () => {
		it("should serve siblings normally when the used module declares no links", async () => {
			await using server = serveApp(
				new Module()
					.use(new Module())
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should serve a static-value route inside a used module at the composed path", async () => {
			await using server = serveApp(
				new Module().use(
					new Module({ prefix: "/v1" }).route("GET", "/a", ok("v1")),
				),
			);

			const prefixed = await server.fetch("/v1/a");
			const bare = await server.fetch("/a");

			expect(prefixed.status).toBe(200);
			expect(await prefixed.text()).toBe("v1");
			expect(bare.status).toBe(404);
		});

		it("should throw from every declaration method once the module is compiled", () => {
			const module = new Module().route("GET", "/a", () => ok("a"));
			const message =
				"module already compiled: declare routes before compile(), listen() or the first fetch";

			new Cudenix(module).compile();

			const declarations: (() => unknown)[] = [
				() => module.group((group) => group),
				() => module.middleware((_context, next) => next()),
				() => module.route("GET", "/b", () => ok("b")),
				() =>
					module.sse("GET", "/c", async function* () {
						yield { data: 1 };
					}),
				() => module.store(() => ({ a: 1 })),
				() => module.use(new Module()),
				() => module.validator({ request: { query: schema() } }),
				() => module.ws("/d", {}),
			];

			for (const declare of declarations) {
				expect(declare).toThrow(message);
			}

			expect((module as unknown as ModuleState).chain).toHaveLength(1);
		});

		it("should freeze the chain of a group module after compile", () => {
			let stashed: ModuleState | undefined;

			new Cudenix(
				new Module().group((group) => {
					const routed = group.route("GET", "/a", () => ok("a"));

					stashed = routed as unknown as ModuleState;

					return routed;
				}),
			).compile();

			expect(stashed!.chain).toHaveLength(1);
			expect(Object.isFrozen(stashed!.chain)).toBe(true);
		});
	});

	describe("event streams", () => {
		it("should throw on a HEAD event stream route", () => {
			expect(() =>
				new Module().sse(
					"HEAD" as "GET",
					"/events",
					async function* () {
						yield { data: 1 };
					},
				),
			).toThrow(
				'SSE route "/events" cannot use HEAD: a HEAD response has no body to stream',
			);
		});
	});
});
