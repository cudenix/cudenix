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
import { timingSafeEqual } from "node:crypto";

import { Module } from "@/core/module";
import { fail, ok, type Reply } from "@/core/reply";

import { serveApp } from "../helpers/serve-app";

describe("core/store", () => {
	describe("providing", () => {
		it("should expose the store value to the route handler", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should expose multiple keys returned by a single store", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1", b: "v2" }))
					.route("GET", "/a", (context) =>
						ok(`${context.store.a}:${context.store.b}`),
					),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1:v2");
		});

		it("should await an asynchronous store", async () => {
			await using server = serveApp(
				new Module()
					.store(async () => {
						await Promise.resolve();

						return { a: "v1" };
					})
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});
	});

	describe("merging", () => {
		it("should merge values from consecutive stores", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.store(() => ({ b: "v2" }))
					.route("GET", "/a", (context) =>
						ok(`${context.store.a}:${context.store.b}`),
					),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1:v2");
		});

		it("should let a later store overwrite an earlier key", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.store(() => ({ a: "v2" }))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v2");
		});

		it("should replace a nested object wholesale instead of deep-merging it", async () => {
			await using server = serveApp(
				new Module()
					.store((): { a: { b: string; c: string } } => ({
						a: { b: "v1", c: "v2" },
					}))
					.store((): { a: { b: string } } => ({ a: { b: "v3" } }))
					.route("GET", "/a", (context) => {
						expectTypeOf(context.store.a).branded.toEqualTypeOf<{
							b: string;
						}>();

						return ok(context.store.a);
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.json()).toEqual({ b: "v3" });
		});

		it("should expose earlier store values to a later store", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.store((context) => ({ b: `${context.store.a}:v2` }))
					.route("GET", "/a", (context) => ok(context.store.b)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1:v2");
		});

		it("should merge a store value whose `success` key is false but lacks the reply shape", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1", success: false }))
					.route("GET", "/a", (context) =>
						ok(`${context.store.success}:${context.store.a}`),
					),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("false:v1");
		});

		it("should merge an ok-shaped store return instead of short-circuiting", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({
						content: "v1",
						status: 200,
						success: true,
					}))
					.route("GET", "/a", (context) => ok(context.store.content)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should leave the store unchanged when a store returns an empty object", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					// @ts-expect-error - a store must return at least one key
					.store(() => ({}))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});
	});

	describe("ordering", () => {
		it("should run stores in registration order before the handler", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.store(() => {
						events.push("first");

						return { a: "v1" };
					})
					.store(() => {
						events.push("second");

						return { b: "v2" };
					})
					.route("GET", "/a", () => {
						events.push("handler");

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(events).toEqual(["first", "second", "handler"]);
		});
	});

	describe("short-circuiting", () => {
		it("should respond with the store fail and skip the handler", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.store(() => fail("blocked"))
					.route("GET", "/a", () => {
						ran = true;

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(400);
			expect(await result.text()).toBe("blocked");
			expect(ran).toBe(false);
		});

		it("should respond with a fail resolved by an asynchronous store", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.store(async () => {
						await Promise.resolve();

						return fail("blocked");
					})
					.route("GET", "/a", () => {
						ran = true;

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(400);
			expect(await result.text()).toBe("blocked");
			expect(ran).toBe(false);
		});

		it("should skip later stores when an earlier store fails", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.store(() => {
						events.push("first");

						return fail("blocked");
					})
					.store(() => {
						events.push("second");

						return { a: "v1" };
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(400);
			expect(events).toEqual(["first"]);
		});

		it("should keep the status of a fail with null content and skip the handler", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.store(() => fail(null, { status: 401 }))
					.route("GET", "/a", () => {
						ran = true;

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(401);
			expect(await result.text()).toBe("");
			expect(ran).toBe(false);
		});
	});

	describe("thrown errors", () => {
		let consoleError: Mock<typeof console.error>;

		beforeEach(() => {
			consoleError = spyOn(console, "error").mockReturnValue(undefined);
		});

		afterEach(() => {
			consoleError.mockRestore();
		});

		it("should surface a store throw to the guard and skip the handler", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.store(() => {
						throw new Error("v1");
					})
					.route("GET", "/a", () => {
						ran = true;

						return ok("v2");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("");
			expect(consoleError).toHaveBeenCalledTimes(1);
			expect(consoleError).toHaveBeenCalledWith(new Error("v1"));
			expect(ran).toBe(false);
		});

		it("should surface an asynchronous store rejection to the guard", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.store(async () => {
						await Promise.resolve();

						throw new Error("v1");
					})
					.route("GET", "/a", () => {
						ran = true;

						return ok("v2");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("");
			expect(consoleError).toHaveBeenCalledTimes(1);
			expect(consoleError).toHaveBeenCalledWith(new Error("v1"));
			expect(ran).toBe(false);
		});

		it("should let a boundary middleware turn a store throw into a typed fail", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						try {
							return await next();
						} catch {
							return fail("boom" as const, { status: 500 });
						}
					})
					.store(async () => {
						await Promise.resolve();

						throw new Error("v1");
					})
					.route("GET", "/a", () => ok("v2")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("boom");
			expect(consoleError).not.toHaveBeenCalled();
		});
	});

	describe("request gating", () => {
		it("should gate the handler on a request header", async () => {
			await using server = serveApp(
				new Module()
					.store((context) => {
						const a =
							context.request.raw.headers.get("authorization");

						return a
							? { a }
							: fail("unauthorized", { status: 401 });
					})
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const denied = await server.fetch("/a");
			const allowed = await server.fetch("/a", {
				headers: { authorization: "token" },
			});

			expect(denied.status).toBe(401);
			expect(await denied.text()).toBe("unauthorized");
			expect(allowed.status).toBe(200);
			expect(await allowed.text()).toBe("token");
		});

		it("should gate a static-value route through the store", async () => {
			await using server = serveApp(
				new Module()
					.store((context) =>
						context.request.raw.headers.get("authorization")
							? { a: "v1" }
							: fail("unauthorized", { status: 401 }),
					)
					.route("GET", "/a", ok("v1")),
			);

			const denied = await server.fetch("/a");
			const allowed = await server.fetch("/a", {
				headers: { authorization: "token" },
			});

			expect(denied.status).toBe(401);
			expect(allowed.status).toBe(200);
			expect(await allowed.text()).toBe("v1");
		});
	});

	describe("scoping", () => {
		it("should not run for routes declared before the store", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("v1"))
					.store(() => {
						events.push("store");

						return { a: "v2" };
					})
					.route("GET", "/b", (context) => ok(context.store.a)),
			);

			const before = await server.fetch("/a");
			const after = await server.fetch("/b");

			expect(await before.text()).toBe("v1");
			expect(await after.text()).toBe("v2");
			expect(events).toEqual(["store"]);
		});

		it("should run a root store declared before every route for an unmatched path", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module()
					.store(() => {
						runs++;

						return { a: "v1" };
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const miss = await server.fetch("/b");

			expect(miss.status).toBe(404);
			expect(runs).toBe(1);
		});

		it("should not run a store declared after the first route for an unmatched path", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("v1"))
					.store(() => {
						runs++;

						return { a: "v1" };
					})
					.route("GET", "/c", () => ok("v1")),
			);

			const miss = await server.fetch("/b");

			expect(miss.status).toBe(404);
			expect(runs).toBe(0);
		});
	});

	describe("per-request", () => {
		it("should run the store on every request", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module()
					.store(() => {
						runs++;

						return { a: "v1" };
					})
					.route("GET", "/a", () => ok("v1")),
			);

			await server.fetch("/a");
			await server.fetch("/a");

			expect(runs).toBe(2);
		});

		it("should compute store values per request", async () => {
			await using server = serveApp(
				new Module()
					.store((context) => ({
						a: context.request.raw.headers.get("x-a") ?? "v1",
					}))
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const first = await server.fetch("/a", {
				headers: { "x-a": "v2" },
			});
			const second = await server.fetch("/a");

			expect(await first.text()).toBe("v2");
			expect(await second.text()).toBe("v1");
		});

		it("should not leak store mutations into later requests", async () => {
			await using server = serveApp(
				new Module()
					.store((): { a: string } => ({ a: "v1" }))
					.route("GET", "/a", (context) => {
						const { a } = context.store;

						context.store.a = "v2";

						return ok(a);
					}),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v1");
		});

		it("should share a nested object returned by reference across requests", async () => {
			const shared = { nested: { a: "v1" } };

			await using server = serveApp(
				new Module()
					.store(() => shared)
					.route("GET", "/a", (context) => {
						const before = context.store.nested.a;

						context.store.nested.a = "v2";

						return ok(before);
					}),
			);

			const first = await server.fetch("/a");
			const second = await server.fetch("/a");

			expect(await first.text()).toBe("v1");
			expect(await second.text()).toBe("v2");
		});
	});

	describe("prototype", () => {
		it("should merge a parsed __proto__ key as an own key, without a prototype", async () => {
			await using server = serveApp(
				new Module()
					.store(
						() =>
							JSON.parse(
								'{"__proto__":{"admin":true}}',
							) as Record<string, unknown>,
					)
					.route("GET", "/a", ({ store }) =>
						ok({
							admin: "admin" in store,
							own: Object.hasOwn(store, "__proto__"),
							prototype: Object.getPrototypeOf(store) === null,
						}),
					),
			);

			const result = await server.fetch("/a");

			expect(await result.json()).toEqual({
				admin: false,
				own: true,
				prototype: true,
			});
		});
	});

	describe("signed cookies", () => {
		const SECRET = "test-secret";

		const sign = (value: string): string =>
			new Bun.CryptoHasher("sha256", SECRET).update(value).digest("hex");

		const verified = (cookie: null | string): string | undefined => {
			if (cookie === null) {
				return undefined;
			}

			const dot = cookie.lastIndexOf(".");
			const value = cookie.slice(0, dot);
			const expected = Buffer.from(sign(value));
			const actual = Buffer.from(cookie.slice(dot + 1));

			return dot > 0 &&
				expected.length === actual.length &&
				timingSafeEqual(expected, actual)
				? value
				: undefined;
		};

		const module = new Module()
			.store((context) => {
				const user = verified(
					new Bun.CookieMap(
						context.request.raw.headers.get("cookie") ?? undefined,
					).get("session"),
				);

				return user === undefined
					? fail("unauthorized" as const, { status: 401 })
					: { user };
			})
			.route("GET", "/me", (context) => ok(context.store.user));

		it("should accept a cookie signed with the secret", async () => {
			await using server = serveApp(module);

			const result = await server.fetch("/me", {
				headers: { cookie: `session=ana.${sign("ana")}` },
			});

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("ana");
		});

		it("should reject a tampered, truncated, or missing cookie with a typed 401", async () => {
			await using server = serveApp(module);

			const cases: Record<string, string>[] = [
				{ cookie: `session=eve.${sign("ana")}` },
				{ cookie: `session=ana.${sign("ana").slice(1)}` },
				{ cookie: "session=ana" },
				{},
			];

			for (const headers of cases) {
				const result = await server.fetch("/me", { headers });

				expect(result.status).toBe(401);
				expect(await result.text()).toBe("unauthorized");
			}

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["me"]["get"]["response"]
			>().toEqualTypeOf<
				Reply<"unauthorized", 401, false> | Reply<string>
			>();
		});
	});
});
