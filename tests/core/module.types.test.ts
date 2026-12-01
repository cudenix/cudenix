import { describe, expectTypeOf, it } from "bun:test";

import type { Context } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok, type Reply } from "@/core/reply";
import type { SocketMessages } from "@/core/socket";
import { client } from "@/ecosystem/client/client";
import type { ValidationIssue } from "@/utils/schemas/normalize-issues";

import { schema } from "../helpers/schema";

declare const allowed: boolean;

const guard = () =>
	new Module().middleware(async (_context, next) => {
		try {
			return await next();
		} catch {
			return fail("internal", { status: 500 });
		}
	});

const withBody = () =>
	new Module().validator({ request: { body: schema<{ a: string }>() } });

const withUser = () => new Module().store(() => ({ user: { id: "u1" } }));

const withQuery = () =>
	new Module().validator({ request: { query: schema<{ q: string }>() } });

const plain = () => new Module();

type Internal = Reply<"internal", 500, false>;

interface Issues {
	body?: ValidationIssue[];
	cookies?: ValidationIssue[];
	headers?: ValidationIssue[];
	params?: ValidationIssue[];
	query?: ValidationIssue[];
}

const showUser = ({
	request,
	store,
}: Context<{ user: string }, { params: { id: string } }>) =>
	store.user === request.params.id
		? ok(store.user)
		: fail("forbidden", { status: 403 });
const roomFeed = async function* ({
	request,
}: Context<NonNullable<unknown>, { params: { room: string } }>) {
	yield { data: request.params.room };
};

describe("core/module types", () => {
	describe("next", () => {
		it("should reject a middleware that awaits next without returning it", () => {
			new Module().middleware(
				// @ts-expect-error - the value of next() must be returned
				async (_context, next) => {
					await next();
				},
			);
		});

		it("should reject a middleware that neither calls next nor replies", () => {
			// @ts-expect-error - returning undefined would answer 204 without the route
			new Module().middleware(() => undefined);
		});

		it("should accept returning next, its awaited value or a reply", () => {
			const module = new Module()
				.middleware((_context, next) => next())
				.middleware(async (_context, next) => {
					const done = await next();

					return done;
				})
				.middleware((_context, next) =>
					allowed ? next() : fail("forbidden", { status: 403 }),
				)
				.route("GET", "/a", () => ok("a"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Reply<"a"> | Reply<"forbidden", 403, false>>();
		});
	});

	describe("replies", () => {
		it("should keep the literal status of every reply the handler returns", () => {
			const module = new Module()
				.route("GET", "/a", () => fail("a", { status: 403 }))
				.route("GET", "/b", () =>
					allowed
						? ok("b", { status: 201 })
						: fail("b", { status: 409 }),
				)
				.route("GET", "/c", async () =>
					allowed ? ok("c") : fail("c", { status: 404 }),
				);

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<Routes["a"]["get"]["response"]>().toEqualTypeOf<
				Reply<"a", 403, false>
			>();
			expectTypeOf<Routes["b"]["get"]["response"]>().toEqualTypeOf<
				Reply<"b", 201> | Reply<"b", 409, false>
			>();
			expectTypeOf<Routes["c"]["get"]["response"]>().toEqualTypeOf<
				Reply<"c", 404, false> | Reply<"c">
			>();
		});

		it("should add the fail of an async middleware to the routes after it", () => {
			const module = guard().route("GET", "/a", () => ok("a"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Internal | Reply<"a">>();
		});

		it("should add the fail of an async middleware through use", () => {
			const module = new Module()
				.use(guard())
				.route("GET", "/a", () => ok("a"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Internal | Reply<"a">>();
		});

		it("should add the fail of an async middleware through group", () => {
			const module = new Module()
				.use(guard())
				.group((group) => group.route("GET", "/a", () => ok("a")));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Internal | Reply<"a">>();
		});

		it("should add the fail of a sync middleware and of a store", () => {
			const module = new Module()
				.middleware((_context, next) =>
					allowed ? next() : fail("forbidden", { status: 403 }),
				)
				.store(() =>
					allowed
						? { user: "u1" }
						: fail("unauthorized", { status: 401 }),
				)
				.route("GET", "/a", ({ store }) => ok(store.user));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<
				| Reply<"forbidden", 403, false>
				| Reply<"unauthorized", 401, false>
				| Reply<string>
			>();
		});

		it("should keep two fails with the same status and different content", () => {
			const module = new Module()
				.middleware((_context, next) =>
					allowed ? next() : fail("a", { status: 401 }),
				)
				.middleware((_context, next) =>
					allowed ? next() : fail("b", { status: 401 }),
				)
				.route("GET", "/a", () => ok(null));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<
				| Reply<"a", 401, false>
				| Reply<"b", 401, false>
				| Reply<null, 204>
			>();
		});

		it("should add a 422, and a 400 with a body, only when the route declares a validator", () => {
			const module = new Module()
				.route("POST", "/plain", () => ok("plain"))
				.route("POST", "/validated", () => ok("validated"), {
					validator: { request: { body: schema<{ a: string }>() } },
				})
				.route("GET", "/query", () => ok("query"), {
					validator: { request: { query: schema<{ q: string }>() } },
				});

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<Routes["plain"]["post"]["response"]>().toEqualTypeOf<
				Reply<"plain">
			>();
			expectTypeOf<
				Routes["validated"]["post"]["response"]
			>().toEqualTypeOf<
				| Reply<"validated">
				| Reply<{ body: ValidationIssue[] }, 400, false>
				| Reply<Issues, 422, false>
			>();
			expectTypeOf<Routes["query"]["get"]["response"]>().toEqualTypeOf<
				Reply<"query"> | Reply<Issues, 422, false>
			>();
		});
	});

	describe("routes", () => {
		it("should describe a leaf by its method, request, and response only", () => {
			const module = new Module().route("GET", "/a", () => ok("a"));

			type Leaf = NonNullable<(typeof module)["~routes"]>["a"]["get"];

			expectTypeOf<keyof Leaf>().toEqualTypeOf<
				"method" | "request" | "response"
			>();
			expectTypeOf<Leaf["method"]>().toEqualTypeOf<"GET">();
		});

		it("should describe a websocket leaf with the WS method and its messages", () => {
			const module = new Module().ws("/live", {
				incoming: schema<{ in: string }>(),
				outgoing: schema<{ out: number }>(),
			});

			type Leaf = NonNullable<(typeof module)["~routes"]>["live"]["ws"];

			expectTypeOf<keyof Leaf>().toEqualTypeOf<
				"method" | "request" | "response"
			>();
			expectTypeOf<Leaf["method"]>().toEqualTypeOf<"WS">();
			expectTypeOf<Leaf["response"]["incoming"]>().toEqualTypeOf<{
				in: string;
			}>();
			expectTypeOf<Leaf["response"]["outgoing"]>().toEqualTypeOf<{
				out: number;
			}>();
		});

		it("should keep the fails of the handshake chain out of a websocket leaf", () => {
			const module = guard()
				.validator({ request: { query: schema<{ token: string }>() } })
				.ws("/live", {});

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["live"]["ws"]["response"]
			>().toEqualTypeOf<SocketMessages<unknown, unknown>>();
			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["live"]["ws"]["request"]
			>().toEqualTypeOf<{ query: { token: string } }>();
		});

		it("should accept every uppercase method of HttpMethod", () => {
			const module = new Module()
				.route("PURGE", "/a", () => ok("a"))
				.route("M-SEARCH", "/b", () => ok("b"));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				Routes["a"]["purge"]["method"]
			>().toEqualTypeOf<"PURGE">();
			expectTypeOf<
				Routes["b"]["m-search"]["method"]
			>().toEqualTypeOf<"M-SEARCH">();
		});

		it("should keep the prefix of a used module out of what the parent declares after it", () => {
			const module = new Module()
				.use(
					new Module({ prefix: "/v1" }).route("GET", "/a", () =>
						ok("a"),
					),
				)
				.route("GET", "/health", () => ok("health"));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				Routes["v1"]["a"]["get"]["method"]
			>().toEqualTypeOf<"GET">();
			expectTypeOf<
				Routes["health"]["get"]["method"]
			>().toEqualTypeOf<"GET">();
			expectTypeOf<Routes["v1"]>().not.toHaveProperty("health");
		});

		it("should reject a lowercase or unknown method", () => {
			// @ts-expect-error - methods are uppercase
			new Module().route("get", "/a", () => ok("a"));
			// @ts-expect-error - FOO is not an HttpMethod
			new Module().route("FOO", "/a", () => ok("a"));
		});
	});

	describe("paths", () => {
		it("should turn a route with a backslash into an error the next call reports", () => {
			const module = new Module().route("GET", "/a\\b", () => ok("a"));

			expectTypeOf(module).toEqualTypeOf<{
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": "/a\\b";
			}>();
			expectTypeOf(module).not.toHaveProperty("route");
			// @ts-expect-error - a route path cannot contain a backslash
			void new Cudenix(module);
		});

		it("should turn a route under a prefix with a backslash into the same error", () => {
			const module = new Module({ prefix: "/v1\\x" }).route(
				"GET",
				"/a",
				() => ok("a"),
			);

			expectTypeOf(module).not.toHaveProperty("route");
			// @ts-expect-error - a route path cannot contain a backslash
			void new Cudenix(module);
		});

		it("should turn a * segment, a second rest param and an empty param name into the same error", () => {
			const star = new Module().route("GET", "/files/*", () => ok("a"));
			const rests = new Module().route("GET", "/a/...x/...y", () =>
				ok("a"),
			);
			const unnamed = new Module().route("GET", "/a/:", () => ok("a"));
			const unnamedRest = new Module().route("GET", "/a/...?/b", () =>
				ok("a"),
			);
			const prefixed = new Module({ prefix: "/api/*" }).route(
				"GET",
				"/a",
				() => ok("a"),
			);

			expectTypeOf(star).toEqualTypeOf<{
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": "/files/*";
			}>();
			expectTypeOf(rests).not.toHaveProperty("route");
			expectTypeOf(unnamed).not.toHaveProperty("route");
			expectTypeOf(unnamedRest).not.toHaveProperty("route");
			expectTypeOf(prefixed).not.toHaveProperty("route");
			expectTypeOf(
				new Module().sse("GET", "/live/*", async function* () {
					yield { data: 1 };
				}),
			).not.toHaveProperty("route");
			expectTypeOf(new Module().ws("/live/:", {})).not.toHaveProperty(
				"route",
			);
		});

		it("should turn a param name that is not an identifier into the same error", () => {
			expectTypeOf(
				new Module().route("GET", "/users/:user-id", () => ok("a")),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module().route("GET", "/files/:id.json", () => ok("b")),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module().route("GET", "/users/:id{[0-9]+}", () => ok("c")),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module().route("GET", "/range/:from-:to", () => ok("d")),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module().route("GET", "/n/:1st", () => ok("e")),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module({ prefix: "/orgs/:org-id" }).route("GET", "/a", () =>
					ok("f"),
				),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module().sse("GET", "/live/:id.json", async function* () {
					yield { data: 1 };
				}),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module().ws("/ws/:room-id", {}),
			).not.toHaveProperty("route");
		});

		it("should keep accepting identifier params, optional and rest params, and colons inside a segment", () => {
			const module = new Module()
				.route("GET", "/users/:user_id", () => ok("a"))
				.route("GET", "/files/:$id/:id2?", () => ok("b"))
				.route("GET", "/projects:batchGet", () => ok("c"))
				.route("GET", "/rest/...path?", () => ok("d"));

			expectTypeOf(module).toHaveProperty("route");
		});

		it("should nest a used module under a prefix with a trailing slash like its routes are served", () => {
			const users = new Module().route("GET", "/x", () => ok("x"));
			const module = new Module({ prefix: "/v1/" }).use(users);

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["v1"]["x"]["get"]["response"]
			>().toEqualTypeOf<Reply<"x">>();
			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["v1"]
			>().not.toHaveProperty("");
		});

		it("should key a route with a trailing slash under an empty segment", () => {
			const module = new Module()
				.route("GET", "/users", () => ok("list"))
				.route("GET", "/users/", () => ok("slash"));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<Routes["users"]["get"]["response"]>().toEqualTypeOf<
				Reply<"list">
			>();
			expectTypeOf<
				Routes["users"][""]["get"]["response"]
			>().toEqualTypeOf<Reply<"slash">>();
		});

		it("should turn a repeated param name, a dot segment or an optional static segment into the same error", () => {
			const repeated = new Module().route("GET", "/a/:id/b/:id", () =>
				ok("a"),
			);

			expectTypeOf(repeated).toEqualTypeOf<{
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": "/a/:id/b/:id";
			}>();
			expectTypeOf(
				new Module().route("GET", "/c/:id/...id", () => ok("a")),
			).not.toHaveProperty("route");
			expectTypeOf(
				new Module({ prefix: "/u/:id" }).route("GET", "/:id", () =>
					ok("a"),
				),
			).not.toHaveProperty("route");
			new Module().group(
				// @ts-expect-error - the group prefix already declares id
				(group) => group.route("GET", "/:id", () => ok("a")),
				{ prefix: "/g/:id" },
			);
			for (const module of [
				new Module().route("GET", "/a/./b", () => ok("a")),
				new Module().route("GET", "/a/..", () => ok("a")),
				new Module().route("GET", "/a/%2E%2e/b", () => ok("a")),
				new Module().route("GET", "/a/b?", () => ok("a")),
				new Module().route("GET", "/a/b?/:c", () => ok("a")),
			]) {
				expectTypeOf(module).not.toHaveProperty("route");
			}
			expectTypeOf(
				new Module().route("GET", "/a/:b?/...c?/.d/e.", () => ok("a")),
			).toHaveProperty("route");
		});
	});

	describe("stores", () => {
		it("should reject a store that only checks and returns no keys", () => {
			new Module().store(
				// @ts-expect-error - a store must return at least one key
				() => (allowed ? {} : fail("unauthorized", { status: 401 })),
			);
		});

		it("should name null or undefined when a store can return them", () => {
			const nullError =
				"a store returns an object or a fail, never null or undefined: return a fail or an object with optional keys";
			const module = new Module();

			expectTypeOf<
				Parameters<typeof module.store<{ a: number } | undefined>>[0]
			>().toExtend<typeof nullError>();
			expectTypeOf<
				Parameters<
					typeof module.store<Promise<{ a: number } | null>>
				>[0]
			>().toExtend<typeof nullError>();
			new Module().store(
				// @ts-expect-error - a store never returns undefined
				async () => (allowed ? { a: 1 } : undefined),
			);
		});

		it("should reject an interface or a class instance with a readable message", () => {
			interface Session {
				readonly userId: string;
			}

			class Account {
				constructor(readonly id: string) {}

				label(): string {
					return this.id;
				}
			}

			const session: Session = { userId: "u1" };

			new Module().store(
				// @ts-expect-error - a store returns a plain object type
				() => session,
			);
			new Module().store(
				// @ts-expect-error - a store returns a plain object type
				() => new Account("a"),
			);

			const spread = new Module()
				.store(() => ({ ...session }))
				.store(async ({ request }) =>
					request.raw.headers.has("x")
						? { account: "a" }
						: fail("unauthorized", { status: 401 }),
				)
				.route("GET", "/a", ({ store }) => ok(store.userId));

			expectTypeOf<
				NonNullable<(typeof spread)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<
				Reply<"unauthorized", 401, false> | Reply<string>
			>();
		});

		it("should report the readable message of a store typed with an interface", () => {
			interface Session {
				readonly userId: string;
			}

			const module = new Module();

			expectTypeOf<
				Parameters<typeof module.store<Session>>[0]
			>().toExtend<"a store returns a plain object type: spread an interface value ({ ...value }) or declare it with type">();
			expectTypeOf<
				Parameters<typeof module.store<{ userId: string }>>[0]
			>().not.toExtend<string>();
		});
	});

	describe("handlers", () => {
		it("should type a handler that only throws as never, leaving the chain fails", () => {
			const module = new Module()
				.route("GET", "/throws", () => {
					throw new Error("boom");
				})
				.use(
					new Module().use(guard()).route("GET", "/guarded", () => {
						throw new Error("boom");
					}),
				);

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<Routes["throws"]["get"]["response"]>().toBeNever();
			expectTypeOf<
				Routes["guarded"]["get"]["response"]
			>().toEqualTypeOf<Internal>();
		});

		it("should reject a promise of a reply as a static route", () => {
			// @ts-expect-error - a static route takes a reply, not a promise of one
			new Module().route("GET", "/p", Promise.resolve(ok(1)));
		});

		it("should accept a handler declared apart and annotated with Context, keeping the request from the path", () => {
			const module = new Module()
				.store(() => ({ user: "1" }))
				.route("GET", "/users/:id", showUser)
				.route("PUT", "/users/:id", showUser)
				.sse("GET", "/rooms/:room", roomFeed);

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				Routes["users"][":id"]["get"]["request"]
			>().toEqualTypeOf<{ params: { id: string } }>();
			expectTypeOf<
				Routes["users"][":id"]["put"]["request"]
			>().toEqualTypeOf<{ params: { id: string } }>();
			expectTypeOf<
				Routes["rooms"][":room"]["get"]["request"]
			>().toEqualTypeOf<{ params: { room: string } }>();
		});
	});

	describe("composition", () => {
		it("should give the routes of a used module the fails and inputs of the parent links", () => {
			const child = new Module().route("GET", "/items", () =>
				ok("items"),
			);
			const module = new Module()
				.middleware((_context, next) =>
					allowed ? next() : fail("forbidden", { status: 403 }),
				)
				.validator({ request: { query: schema<{ page: string }>() } })
				.use(child);

			type Leaf = NonNullable<(typeof module)["~routes"]>["items"]["get"];

			expectTypeOf<Leaf["request"]>().toEqualTypeOf<{
				query: { page: string };
			}>();
			expectTypeOf<
				Extract<Leaf["response"], { status: 403 }>
			>().toEqualTypeOf<Reply<"forbidden", 403, false>>();
			expectTypeOf<
				Extract<Leaf["response"], { status: 422 }>
			>().not.toBeNever();
			expectTypeOf<
				Extract<Leaf["response"], { status: 200 }>
			>().toEqualTypeOf<Reply<"items">>();
		});

		it("should require the params of a parent prefix for the routes of a used module", () => {
			const members = new Module().route("GET", "/members", () =>
				ok("members"),
			);
			const module = new Module()
				.use(new Module({ prefix: "/orgs/:org" }).use(members))
				.group((group) => group.use(members), {
					prefix: "/teams/:team",
				})
				.use(new Module({ prefix: "/files/:name?" }).use(members));
			const api = client(new Cudenix(module));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				Routes["orgs"][":org"]["members"]["get"]["request"]
			>().toEqualTypeOf<{ params: { org: string } }>();
			expectTypeOf<
				Parameters<
					(typeof api)["orgs"][":org"]["members"]["get"]
				>[0]["params"]
			>().toEqualTypeOf<{ org: string }>();
			expectTypeOf<
				Parameters<
					(typeof api)["teams"][":team"]["members"]["get"]
				>[0]["params"]
			>().toEqualTypeOf<{ team: string }>();
			expectTypeOf<
				NonNullable<
					Parameters<
						(typeof api)["files"][":name?"]["members"]["get"]
					>[0]
				>["params"]
			>().toEqualTypeOf<{ name?: string | undefined } | undefined>();
			expectTypeOf<[]>().toExtend<
				Parameters<(typeof api)["files"][":name?"]["members"]["get"]>
			>();
			expectTypeOf<[]>().not.toExtend<
				Parameters<(typeof api)["orgs"][":org"]["members"]["get"]>
			>();
		});

		it("should give the middleware, store and validator of a module and of a group the params of their prefix", () => {
			const child = new Module().route("GET", "/child", () => ok("c"));

			new Module({ prefix: "/orgs/:org" })
				.middleware(({ request }, next) => {
					expectTypeOf(request.params).toEqualTypeOf<{
						org: string;
					}>();

					return next();
				})
				.group(
					(teams) =>
						teams
							.middleware(({ request }, next) => {
								expectTypeOf(request.params).toEqualTypeOf<{
									org: string;
									team: string;
								}>();

								return next();
							})
							.use(child)
							.store(({ request }) => {
								expectTypeOf(request.params).toEqualTypeOf<{
									org: string;
									team: string;
								}>();

								return { team: request.params.team };
							})
							.group(
								(members) =>
									members
										.middleware(({ request }, next) => {
											expectTypeOf(
												request.params.member,
											).toEqualTypeOf<string>();

											return next();
										})
										.route("GET", "/:id", ({ request }) => {
											expectTypeOf(
												request.params.id,
											).toEqualTypeOf<string>();

											return ok(request.params.member);
										}),
								{ prefix: "/members/:member" },
							)
							.validator({
								request: {
									params: schema<
										{ team: number },
										{ team: string }
									>(),
								},
							})
							.middleware(({ request }, next) => {
								expectTypeOf(request.params).toEqualTypeOf<{
									team: number;
								}>();

								return next();
							})
							.route("GET", "/:id", ({ request, store }) => {
								expectTypeOf(request.params).toEqualTypeOf<{
									team: number;
								}>();

								return ok(store.team);
							}),
					{ prefix: "/teams/:team" },
				)
				.middleware(({ request }, next) => {
					expectTypeOf(request.params).toEqualTypeOf<{
						org: string;
					}>();

					return next();
				});
		});

		it("should add no key for a used module without routes", () => {
			const module = new Module()
				.route("GET", "/a", () => ok("a"))
				.use(new Module().middleware((_, next) => next()));

			expectTypeOf<
				keyof NonNullable<(typeof module)["~routes"]>
			>().toEqualTypeOf<"a">();
		});

		it("should refuse a used module without routes that takes a prefix", () => {
			const useError =
				"a module without routes cannot take a prefix: its links apply to the routes declared after it";

			expectTypeOf(
				new Module().use(
					new Module({ prefix: "/orgs/:org" }).middleware(
						({ request }, next) => {
							expectTypeOf(request.params).toEqualTypeOf<{
								org: string;
							}>();

							return next();
						},
					),
				),
			).toEqualTypeOf<{ [useError]: "/orgs/:org" }>();
			expectTypeOf(
				new Module().use(new Module({ prefix: "/admin" })),
			).toHaveProperty(useError);
			expectTypeOf(
				new Module().use(new Module({ prefix: "//" })),
			).toHaveProperty(useError);
			expectTypeOf(
				new Module().use(new Module({ prefix: "/" })),
			).not.toHaveProperty(useError);
		});

		it("should expose the routes only, under ~routes", () => {
			const module = new Module().route("GET", "/a", () => ok("a"));

			expectTypeOf(module).not.toHaveProperty("chain");
			expectTypeOf(module).not.toHaveProperty("prefix");
			expectTypeOf(module).not.toHaveProperty("type");
			expectTypeOf(module).not.toHaveProperty("routes");
			expectTypeOf(module).toHaveProperty("~routes");
		});
	});

	describe("scopes", () => {
		it("should keep the stores, validators and fails of a used module with routes off what the parent declares after it", () => {
			const users = new Module({ prefix: "/users" })
				.use(guard())
				.validator({ request: { headers: schema<{ a: string }>() } })
				.store(() => ({ user: "u1" }))
				.route("GET", "/me", ({ store }) => ok(store.user));
			const module = new Module()
				.use(users)
				.route("GET", "/posts", ({ store }) => {
					// @ts-expect-error - the store of a used module with routes stays in its scope
					void store.user;

					return ok("posts");
				});

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<Routes["posts"]["get"]["response"]>().toEqualTypeOf<
				Reply<"posts">
			>();
			expectTypeOf<Routes["posts"]["get"]["request"]>().toEqualTypeOf<
				NonNullable<unknown>
			>();
			expectTypeOf<
				Extract<
					Routes["users"]["me"]["get"]["response"],
					{ status: 500 }
				>
			>().toEqualTypeOf<Internal>();
		});

		it("should count a module whose only route is in a group or a websocket as one with routes", () => {
			const blocked = new Module().middleware(() =>
				fail("blocked", { status: 403 }),
			);
			const module = new Module()
				.use(
					new Module()
						.use(blocked)
						.group((group) => group.route("GET", "/g", ok("g")), {
							prefix: "/grp",
						}),
				)
				.use(new Module().use(blocked).ws("/socket", {}))
				.route("GET", "/s", ok("s"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["s"]["get"]["response"]
			>().toEqualTypeOf<Reply<"s">>();
		});

		it("should still merge a used module without routes into what follows", () => {
			const module = new Module()
				.use(guard())
				.use(new Module().store(() => ({ user: "u1" })))
				.route("GET", "/me", ({ store }) => ok(store.user));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["me"]["get"]["response"]
			>().toEqualTypeOf<Internal | Reply<string>>();
		});
	});

	describe("bodiless methods", () => {
		const bodyError = "a GET, HEAD or TRACE route cannot validate a body";
		const body = {
			validator: { request: { body: schema<{ a: string }>() } },
		};

		it("should reject a GET, HEAD or TRACE route that validates a body, its own or inherited", () => {
			expectTypeOf(
				new Module().route("GET", "/a", ok("a"), body),
			).toEqualTypeOf<{ [bodyError]: "/a" }>();
			expectTypeOf(
				new Module().route("HEAD", "/a", ok("a"), body),
			).toHaveProperty(bodyError);
			expectTypeOf(withBody().route("GET", "/a", ok("a"))).toHaveProperty(
				bodyError,
			);
			expectTypeOf(
				new Module().route("TRACE", "/a", ok("a"), body),
			).toHaveProperty(bodyError);
			expectTypeOf(
				withBody().route("TRACE", "/a", ok("a")),
			).toHaveProperty(bodyError);
			expectTypeOf(
				withBody().group((group) => group, { prefix: "/g" }),
			).not.toHaveProperty(bodyError);
			expectTypeOf(
				new Module().sse(
					"GET",
					"/a",
					async function* () {
						yield { data: 1 };
					},
					body,
				),
			).toHaveProperty(bodyError);
			expectTypeOf(
				withBody().sse("GET", "/a", async function* () {
					yield { data: 1 };
				}),
			).toHaveProperty(bodyError);
		});

		it("should keep accepting a body on the other methods and a GET without one", () => {
			expectTypeOf(
				withBody().route("POST", "/a", ok("a")),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module().route("DELETE", "/a", ok("a"), body),
			).toHaveProperty("~routes");
			expectTypeOf(
				withBody().sse("POST", "/a", async function* () {
					yield { data: 1 };
				}),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module()
					.validator({ request: { query: schema<{ q: string }>() } })
					.route("GET", "/a", ok("a")),
			).toHaveProperty("~routes");
		});

		it("should reject a used module whose GET, HEAD, TRACE or websocket route follows a body validator", () => {
			const useError =
				"a GET, HEAD, TRACE or websocket route cannot follow a body validator";

			expectTypeOf(
				withBody().use(new Module().route("GET", "/a", ok("a"))),
			).toEqualTypeOf<{ [useError]: "a" }>();
			expectTypeOf(
				withBody().use(
					new Module({ prefix: "/x" })
						.route("POST", "/", ok("x"))
						.group((group) => group.route("HEAD", "/h", ok("h")), {
							prefix: "/g",
						}),
				),
			).toHaveProperty(useError);
			expectTypeOf(
				withBody().use(
					new Module()
						.route("POST", "/get", ok("a"))
						.route("GET", "/get/get", ok("b")),
				),
			).toHaveProperty(useError);
			expectTypeOf(
				withBody().use(new Module().route("TRACE", "/t", ok("t"))),
			).toHaveProperty(useError);
			expectTypeOf(
				withBody().use(
					new Module().route("POST", "/method/get", ok("a")),
				),
			).not.toHaveProperty(useError);
			expectTypeOf(
				withBody().use(new Module().route("POST", "/a", ok("a"))),
			).not.toHaveProperty(useError);
			expectTypeOf(
				new Module().use(new Module().route("GET", "/a", ok("a"))),
			).not.toHaveProperty(useError);
		});
	});

	describe("module params", () => {
		const paramsError =
			"a params validator of the module names a param that this path does not declare";
		const useError =
			"a params validator of the module names a param that a used route does not declare";
		const id = { request: { params: schema<{ id: string }>() } };

		it("should reject a route, an event stream or a websocket whose path lacks a param the module validates", () => {
			expectTypeOf(
				new Module().validator(id).route("GET", "/list", ok("a")),
			).toEqualTypeOf<{ [paramsError]: "/list" }>();
			expectTypeOf(
				new Module({ prefix: "/users" })
					.validator(id)
					.route("GET", "/", ok("a")),
			).toHaveProperty(paramsError);
			expectTypeOf(
				new Module()
					.validator(id)
					.sse("GET", "/events", async function* () {
						yield { data: 1 };
					}),
			).toHaveProperty(paramsError);
			expectTypeOf(
				new Module().validator(id).ws("/chat", {}),
			).toHaveProperty(paramsError);
		});

		it("should reject a used module with a route whose path lacks a param the module validates", () => {
			expectTypeOf(
				new Module()
					.validator(id)
					.use(new Module().route("GET", "/list", ok("a"))),
			).toEqualTypeOf<{ [useError]: "list" }>();
			expectTypeOf(
				new Module({ prefix: "/v" })
					.validator(id)
					.use(
						new Module({ prefix: "/a" })
							.route("GET", "/:id", ok("a"))
							.route("GET", "/b", ok("b")),
					),
			).toHaveProperty(useError);
		});

		it("should accept the param from the path, the prefix or a group prefix", () => {
			expectTypeOf(
				new Module().validator(id).route("GET", "/items/:id", ok("a")),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module({ prefix: "/users/:id" })
					.validator(id)
					.route("GET", "/", ok("a")),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module()
					.validator(id)
					.group((group) => group.route("GET", "/x", ok("a")), {
						prefix: "/g/:id",
					}),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module({ prefix: "/u/:id" })
					.validator(id)
					.use(new Module().route("GET", "/list", ok("a"))),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module()
					.validator(id)
					.use(
						new Module()
							.route("GET", "/:id", ok("a"))
							.ws("/w/:id", {}),
					),
			).toHaveProperty("~routes");
			expectTypeOf(
				new Module()
					.validator({
						request: { params: schema<Record<string, string>>() },
					})
					.route("GET", "/list", ok("a")),
			).toHaveProperty("~routes");
		});
	});

	describe("assignability", () => {
		it("should refuse a module with fewer stores or validated outputs where more are expected", () => {
			const addProfile = (module: ReturnType<typeof withUser>) =>
				module.route("GET", "/profile", ({ store }) =>
					ok(store.user.id),
				);
			const addSearch = (module: ReturnType<typeof withQuery>) =>
				module.route("GET", "/s", ({ request }) => ok(request.query.q));

			// @ts-expect-error - a module without the user store
			addProfile(new Module());
			// @ts-expect-error - a module without the user store
			addProfile(plain());
			// @ts-expect-error - a module without the validated query
			addSearch(plain());
			addProfile(withUser());
			addProfile(
				new Module().store(() => ({ extra: 1, user: { id: "u2" } })),
			);
			addSearch(withQuery());
		});

		it("should refuse a module with more fails, more required inputs or another prefix where fewer are expected", () => {
			const api = new Module({ prefix: "/api" });
			const addOpen = (module: ReturnType<typeof plain>) =>
				module.route("GET", "/open", ok("open"));
			const addGuarded = (module: ReturnType<typeof guard>) =>
				module.route("GET", "/open", ok("open"));
			const addApi = (module: typeof api) =>
				module.route("GET", "/x", ok("x"));
			const addSearch = (module: ReturnType<typeof withQuery>) =>
				module.route("GET", "/s", ({ request }) => ok(request.query.q));
			const withHeader = withQuery().validator({
				request: { headers: schema<{ a: string }>() },
			});

			// @ts-expect-error - its 500 would be missing from the routes
			addOpen(guard());
			// @ts-expect-error - its required header would be missing from the client
			addSearch(withHeader);
			// @ts-expect-error - its routes are served under /api
			addOpen(api);
			// @ts-expect-error - a module at the root is not one under /api
			addApi(new Module());
			addGuarded(plain());
			addApi(new Module({ prefix: "/api" }));
		});

		it("should carry the module check through the app", () => {
			const serve = (app: Cudenix<ReturnType<typeof withUser>>) => app;

			// @ts-expect-error - an app without the user store
			serve(new Cudenix(new Module()));
			serve(new Cudenix(withUser()));
		});
	});

	describe("store state", () => {
		it("should keep the state of a store mutable and widened", () => {
			new Module()
				.store(() => ({ count: 0, role: "guest" }))
				.route("GET", "/a", ({ store }) => {
					expectTypeOf(store.role).toEqualTypeOf<string>();
					expectTypeOf(store.count).toEqualTypeOf<number>();

					store.count += 1;
					store.role = "admin";

					return ok(store.count);
				});
		});
	});

	describe("scale", () => {
		it("should type one chain of 40 stores and 60 routes, and its client, below the instantiation depth limit", () => {
			const used0 = new Module().store(() => ({ u0: 0 }));
			const used1 = new Module().store(() => ({ u1: 1 }));
			const used2 = new Module().store(() => ({ u2: 2 }));
			const used3 = new Module().store(() => ({ u3: 3 }));
			const used4 = new Module().store(() => ({ u4: 4 }));
			const used5 = new Module().store(() => ({ u5: 5 }));
			const used6 = new Module().store(() => ({ u6: 6 }));
			const used7 = new Module().store(() => ({ u7: 7 }));
			const used8 = new Module().store(() => ({ u8: 8 }));
			const used9 = new Module().store(() => ({ u9: 9 }));
			const used10 = new Module().store(() => ({ u10: 10 }));
			const used11 = new Module().store(() => ({ u11: 11 }));
			const used12 = new Module().store(() => ({ u12: 12 }));
			const used13 = new Module().store(() => ({ u13: 13 }));
			const used14 = new Module().store(() => ({ u14: 14 }));
			const used15 = new Module().store(() => ({ u15: 15 }));
			const used16 = new Module().store(() => ({ u16: 16 }));
			const used17 = new Module().store(() => ({ u17: 17 }));
			const used18 = new Module().store(() => ({ u18: 18 }));
			const used19 = new Module().store(() => ({ u19: 19 }));
			const module = new Module({ prefix: "/api" })
				.store(() => ({ s0: 0 }))
				.store(() => ({ s1: 1 }))
				.store(() => ({ s2: 2 }))
				.store(() => ({ s3: 3 }))
				.store(() => ({ s4: 4 }))
				.store(() => ({ s5: 5 }))
				.store(() => ({ s6: 6 }))
				.store(() => ({ s7: 7 }))
				.store(() => ({ s8: 8 }))
				.store(() => ({ s9: 9 }))
				.store(() => ({ s10: 10 }))
				.store(() => ({ s11: 11 }))
				.store(() => ({ s12: 12 }))
				.store(() => ({ s13: 13 }))
				.store(() => ({ s14: 14 }))
				.store(() => ({ s15: 15 }))
				.store(() => ({ s16: 16 }))
				.store(() => ({ s17: 17 }))
				.store(() => ({ s18: 18 }))
				.store(() => ({ s19: 19 }))
				.use(used0)
				.use(used1)
				.use(used2)
				.use(used3)
				.use(used4)
				.use(used5)
				.use(used6)
				.use(used7)
				.use(used8)
				.use(used9)
				.use(used10)
				.use(used11)
				.use(used12)
				.use(used13)
				.use(used14)
				.use(used15)
				.use(used16)
				.use(used17)
				.use(used18)
				.use(used19)
				.route("GET", "/stores", ({ store }) =>
					ok({ first: store.s0, last: store.u19 }),
				)
				.route("GET", "/r0/:id", ({ request }) =>
					ok({ id: request.params.id, n: 0 as const }),
				)
				.route("GET", "/r1/:id", ({ request }) =>
					ok({ id: request.params.id, n: 1 as const }),
				)
				.route("GET", "/r2/:id", ({ request }) =>
					ok({ id: request.params.id, n: 2 as const }),
				)
				.route("GET", "/r3/:id", ({ request }) =>
					ok({ id: request.params.id, n: 3 as const }),
				)
				.route("GET", "/r4/:id", ({ request }) =>
					ok({ id: request.params.id, n: 4 as const }),
				)
				.route("GET", "/r5/:id", ({ request }) =>
					ok({ id: request.params.id, n: 5 as const }),
				)
				.route("GET", "/r6/:id", ({ request }) =>
					ok({ id: request.params.id, n: 6 as const }),
				)
				.route("GET", "/r7/:id", ({ request }) =>
					ok({ id: request.params.id, n: 7 as const }),
				)
				.route("GET", "/r8/:id", ({ request }) =>
					ok({ id: request.params.id, n: 8 as const }),
				)
				.route("GET", "/r9/:id", ({ request }) =>
					ok({ id: request.params.id, n: 9 as const }),
				)
				.route("GET", "/r10/:id", ({ request }) =>
					ok({ id: request.params.id, n: 10 as const }),
				)
				.route("GET", "/r11/:id", ({ request }) =>
					ok({ id: request.params.id, n: 11 as const }),
				)
				.route("GET", "/r12/:id", ({ request }) =>
					ok({ id: request.params.id, n: 12 as const }),
				)
				.route("GET", "/r13/:id", ({ request }) =>
					ok({ id: request.params.id, n: 13 as const }),
				)
				.route("GET", "/r14/:id", ({ request }) =>
					ok({ id: request.params.id, n: 14 as const }),
				)
				.route("GET", "/r15/:id", ({ request }) =>
					ok({ id: request.params.id, n: 15 as const }),
				)
				.route("GET", "/r16/:id", ({ request }) =>
					ok({ id: request.params.id, n: 16 as const }),
				)
				.route("GET", "/r17/:id", ({ request }) =>
					ok({ id: request.params.id, n: 17 as const }),
				)
				.route("GET", "/r18/:id", ({ request }) =>
					ok({ id: request.params.id, n: 18 as const }),
				)
				.route("GET", "/r19/:id", ({ request }) =>
					ok({ id: request.params.id, n: 19 as const }),
				)
				.route("GET", "/r20/:id", ({ request }) =>
					ok({ id: request.params.id, n: 20 as const }),
				)
				.route("GET", "/r21/:id", ({ request }) =>
					ok({ id: request.params.id, n: 21 as const }),
				)
				.route("GET", "/r22/:id", ({ request }) =>
					ok({ id: request.params.id, n: 22 as const }),
				)
				.route("GET", "/r23/:id", ({ request }) =>
					ok({ id: request.params.id, n: 23 as const }),
				)
				.route("GET", "/r24/:id", ({ request }) =>
					ok({ id: request.params.id, n: 24 as const }),
				)
				.route("GET", "/r25/:id", ({ request }) =>
					ok({ id: request.params.id, n: 25 as const }),
				)
				.route("GET", "/r26/:id", ({ request }) =>
					ok({ id: request.params.id, n: 26 as const }),
				)
				.route("GET", "/r27/:id", ({ request }) =>
					ok({ id: request.params.id, n: 27 as const }),
				)
				.route("GET", "/r28/:id", ({ request }) =>
					ok({ id: request.params.id, n: 28 as const }),
				)
				.route("GET", "/r29/:id", ({ request }) =>
					ok({ id: request.params.id, n: 29 as const }),
				)
				.route("GET", "/r30/:id", ({ request }) =>
					ok({ id: request.params.id, n: 30 as const }),
				)
				.route("GET", "/r31/:id", ({ request }) =>
					ok({ id: request.params.id, n: 31 as const }),
				)
				.route("GET", "/r32/:id", ({ request }) =>
					ok({ id: request.params.id, n: 32 as const }),
				)
				.route("GET", "/r33/:id", ({ request }) =>
					ok({ id: request.params.id, n: 33 as const }),
				)
				.route("GET", "/r34/:id", ({ request }) =>
					ok({ id: request.params.id, n: 34 as const }),
				)
				.route("GET", "/r35/:id", ({ request }) =>
					ok({ id: request.params.id, n: 35 as const }),
				)
				.route("GET", "/r36/:id", ({ request }) =>
					ok({ id: request.params.id, n: 36 as const }),
				)
				.route("GET", "/r37/:id", ({ request }) =>
					ok({ id: request.params.id, n: 37 as const }),
				)
				.route("GET", "/r38/:id", ({ request }) =>
					ok({ id: request.params.id, n: 38 as const }),
				)
				.route("GET", "/r39/:id", ({ request }) =>
					ok({ id: request.params.id, n: 39 as const }),
				)
				.route("GET", "/r40/:id", ({ request }) =>
					ok({ id: request.params.id, n: 40 as const }),
				)
				.route("GET", "/r41/:id", ({ request }) =>
					ok({ id: request.params.id, n: 41 as const }),
				)
				.route("GET", "/r42/:id", ({ request }) =>
					ok({ id: request.params.id, n: 42 as const }),
				)
				.route("GET", "/r43/:id", ({ request }) =>
					ok({ id: request.params.id, n: 43 as const }),
				)
				.route("GET", "/r44/:id", ({ request }) =>
					ok({ id: request.params.id, n: 44 as const }),
				)
				.route("GET", "/r45/:id", ({ request }) =>
					ok({ id: request.params.id, n: 45 as const }),
				)
				.route("GET", "/r46/:id", ({ request }) =>
					ok({ id: request.params.id, n: 46 as const }),
				)
				.route("GET", "/r47/:id", ({ request }) =>
					ok({ id: request.params.id, n: 47 as const }),
				)
				.route("GET", "/r48/:id", ({ request }) =>
					ok({ id: request.params.id, n: 48 as const }),
				)
				.route("GET", "/r49/:id", ({ request }) =>
					ok({ id: request.params.id, n: 49 as const }),
				)
				.route("GET", "/r50/:id", ({ request }) =>
					ok({ id: request.params.id, n: 50 as const }),
				)
				.route("GET", "/r51/:id", ({ request }) =>
					ok({ id: request.params.id, n: 51 as const }),
				)
				.route("GET", "/r52/:id", ({ request }) =>
					ok({ id: request.params.id, n: 52 as const }),
				)
				.route("GET", "/r53/:id", ({ request }) =>
					ok({ id: request.params.id, n: 53 as const }),
				)
				.route("GET", "/r54/:id", ({ request }) =>
					ok({ id: request.params.id, n: 54 as const }),
				)
				.route("GET", "/r55/:id", ({ request }) =>
					ok({ id: request.params.id, n: 55 as const }),
				)
				.route("GET", "/r56/:id", ({ request }) =>
					ok({ id: request.params.id, n: 56 as const }),
				)
				.route("GET", "/r57/:id", ({ request }) =>
					ok({ id: request.params.id, n: 57 as const }),
				)
				.route("GET", "/r58/:id", ({ request }) =>
					ok({ id: request.params.id, n: 58 as const }),
				)
				.route("GET", "/r59/:id", ({ request }) =>
					ok({ id: request.params.id, n: 59 as const }),
				);
			const api = client(new Cudenix(module));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				Routes["api"]["stores"]["get"]["response"]["content"]
			>().toEqualTypeOf<{
				readonly first: number;
				readonly last: number;
			}>();
			expectTypeOf<
				Parameters<(typeof api)["api"]["r0"][":id"]["get"]>[0]["params"]
			>().toEqualTypeOf<{ id: string }>();
			expectTypeOf<
				Routes["api"]["r59"][":id"]["get"]["response"]["content"]
			>().toEqualTypeOf<{ readonly id: string; readonly n: 59 }>();
		});
	});

	describe("prototype", () => {
		it("should keep the internal state out of the prototype", () => {
			expectTypeOf(Module.prototype.route).toEqualTypeOf<
				(this: never, ...args: never[]) => unknown
			>();
			expectTypeOf(Module.prototype).not.toHaveProperty("chain");
			expectTypeOf(Module.prototype).not.toHaveProperty("prefix");
			expectTypeOf(Module.prototype).not.toHaveProperty("type");
		});
	});
});
