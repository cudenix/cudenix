import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	spyOn,
} from "bun:test";

import type { StagedResponse } from "@/core/context";
import { Module } from "@/core/module";
import { fail, ok, Reply } from "@/core/reply";

import { serveApp } from "../helpers/serve-app";

describe("core/middleware", () => {
	describe("pass-through", () => {
		it("should run the middleware before the handler and keep the handler's reply", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						events.push("middleware");

						return next();
					})
					.route("GET", "/a", () => {
						events.push("handler");

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
			expect(events).toEqual(["middleware", "handler"]);
		});

		it("should pass through when the middleware returns its next call", async () => {
			await using server = serveApp(
				new Module()
					.middleware((_, next) => next())
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should resolve an asynchronous middleware before continuing the chain", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						await Promise.resolve();

						events.push("middleware:resumed");

						return next();
					})
					.route("GET", "/a", () => {
						events.push("handler");

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
			expect(events).toEqual(["middleware:resumed", "handler"]);
		});
	});

	describe("ordering", () => {
		it("should run middlewares in registration order around the handler", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						events.push("first:before");

						const done = await next();

						events.push("first:after");

						return done;
					})
					.middleware(async (_, next) => {
						events.push("second:before");

						const done = await next();

						events.push("second:after");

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
				"first:before",
				"second:before",
				"handler",
				"second:after",
				"first:after",
			]);
		});

		it("should run the downstream chain once per next call", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return next();
					})
					.route("GET", "/a", () => {
						runs++;

						return ok(`v${runs}`);
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v2");
			expect(runs).toBe(2);
		});
	});

	describe("short-circuiting", () => {
		it("should respond with the middleware fail and skip the handler", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.middleware(() => fail("blocked"))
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

		it("should respond with the middleware ok and skip the handler", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.middleware(() => ok("cached"))
					.route("GET", "/a", () => {
						ran = true;

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("cached");
			expect(ran).toBe(false);
		});

		it("should respond 204 when the middleware halts the chain without a reply", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					// @ts-expect-error
					.middleware(() => {
						events.push("middleware");
					})
					.route("GET", "/a", () => {
						events.push("handler");

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(204);
			expect(await result.text()).toBe("");
			expect(events).toEqual(["middleware"]);
		});

		it("should short-circuit with a fail resolved by an asynchronous middleware", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.middleware(async () => {
						await Promise.resolve();

						return fail("denied", { status: 401 });
					})
					.route("GET", "/a", () => {
						ran = true;

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(401);
			expect(await result.text()).toBe("denied");
			expect(ran).toBe(false);
		});

		it("should run the outer middleware's post-next code when an inner middleware short-circuits", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						events.push("outer:before");

						const done = await next();

						events.push("outer:after");

						return done;
					})
					.middleware(() => fail("blocked", { status: 403 }))
					.route("GET", "/a", () => {
						events.push("handler");

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(403);
			expect(await result.text()).toBe("blocked");
			expect(events).toEqual(["outer:before", "outer:after"]);
		});

		it("should respond with content assigned directly to the response when halting", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					// @ts-expect-error
					.middleware((context) => {
						(context.response as StagedResponse).content =
							ok("direct");
					})
					.route("GET", "/a", () => {
						ran = true;

						return ok("v1");
					}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("direct");
			expect(ran).toBe(false);
		});
	});

	describe("overriding", () => {
		it("should override the handler's reply when the middleware returns after next", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return ok("outer");
					})
					.route("GET", "/a", () => ok("inner")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("outer");
		});

		it("should replace a downstream fail when returning after next", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (context, next) => {
						const done = await next();

						const { content } = context.response;

						if (content instanceof Reply && !content.success) {
							return ok("recovered");
						}

						return done;
					})
					.route("GET", "/a", () => fail("inner", { status: 500 })),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("recovered");
		});

		it("should let the outermost middleware apply the final override after next", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return ok("outer");
					})
					.middleware(async (_, next) => {
						await next();

						return ok("middle");
					})
					.route("GET", "/a", () => ok("inner")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("outer");
		});

		it("should recover a downstream store short-circuit from a wrapping middleware after next", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (context, next) => {
						const done = await next();

						const { content } = context.response;

						if (content instanceof Reply && !content.success) {
							return ok("recovered");
						}

						return done;
					})
					.store(() => fail("blocked", { status: 403 }))
					.route("GET", "/a", () => ok("inner")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("recovered");
		});

		it("should not override a downstream fail when the middleware returns its next call", async () => {
			await using server = serveApp(
				new Module()
					.middleware((_, next) => next())
					.route("GET", "/a", () => fail("inner", { status: 500 })),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("inner");
		});

		it("should override the handler with an ok carrying a falsy payload after next", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						await next();

						return ok("");
					})
					.route("GET", "/a", () => ok("inner")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("");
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

		it("should surface a throw before next to the guard and skip the handler", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.middleware(() => {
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

		it("should surface a throw after next to the guard despite a downstream reply", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						await next();

						throw new Error("v1");
					})
					.route("GET", "/a", () => ok("v2")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(500);
			expect(await result.text()).toBe("");
			expect(consoleError).toHaveBeenCalledTimes(1);
			expect(consoleError).toHaveBeenCalledWith(new Error("v1"));
		});

		it("should let a boundary middleware turn a later throw into a typed fail", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						try {
							return await next();
						} catch {
							return fail("boom" as const, { status: 500 });
						}
					})
					.middleware(() => {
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
					.middleware((context, next) => {
						if (!context.request.raw.headers.get("authorization")) {
							return fail("unauthorized", { status: 401 });
						}

						return next();
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const denied = await server.fetch("/a");
			const allowed = await server.fetch("/a", {
				headers: { authorization: "token" },
			});

			expect(denied.status).toBe(401);
			expect(await denied.text()).toBe("unauthorized");
			expect(allowed.status).toBe(200);
			expect(await allowed.text()).toBe("v1");
		});

		it("should gate a static-value route through the middleware", async () => {
			await using server = serveApp(
				new Module()
					.middleware((context, next) => {
						if (!context.request.raw.headers.get("authorization")) {
							return fail("unauthorized", { status: 401 });
						}

						return next();
					})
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

	describe("stores", () => {
		it("should expose store values from earlier links to the middleware", async () => {
			await using server = serveApp(
				new Module()
					.store(() => ({ a: "v1" }))
					.middleware((context) => ok(context.store.a))
					.route("GET", "/a", () => ok("v2")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("v1");
		});

		it("should run a store declared after the middleware inside its next call", async () => {
			const events: string[] = [];

			await using server = serveApp(
				new Module()
					.middleware(async (_, next) => {
						events.push("middleware:before");

						const done = await next();

						events.push("middleware:after");

						return done;
					})
					.store(() => {
						events.push("store");

						return { a: "v1" };
					})
					.route("GET", "/a", (context) => ok(context.store.a)),
			);

			const result = await server.fetch("/a");

			expect(await result.text()).toBe("v1");
			expect(events).toEqual([
				"middleware:before",
				"store",
				"middleware:after",
			]);
		});
	});

	describe("scoping", () => {
		it("should not apply to routes declared before the middleware", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("v1"))
					.middleware(() => fail("blocked", { status: 403 }))
					.route("GET", "/b", () => ok("v2")),
			);

			const before = await server.fetch("/a");
			const after = await server.fetch("/b");

			expect(before.status).toBe(200);
			expect(await before.text()).toBe("v1");
			expect(after.status).toBe(403);
		});

		it("should run a root middleware declared before every route when no route matches", async () => {
			let ran = false;

			await using server = serveApp(
				new Module()
					.middleware((_, next) => {
						ran = true;

						return next();
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/b");

			expect(result.status).toBe(404);
			expect(ran).toBe(true);
		});

		it("should not run a middleware of a group when no route matches", async () => {
			let ran = false;

			await using server = serveApp(
				new Module().group(
					(module) =>
						module
							.middleware((_, next) => {
								ran = true;

								return next();
							})
							.route("GET", "/a", () => ok("v1")),
					{ prefix: "/g" },
				),
			);

			const result = await server.fetch("/b");

			expect(result.status).toBe(404);
			expect(ran).toBe(false);
		});
	});

	describe("per-request", () => {
		it("should run the middleware on every request", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module()
					.middleware((_, next) => {
						runs++;

						return next();
					})
					.route("GET", "/a", () => ok("v1")),
			);

			await server.fetch("/a");
			await server.fetch("/a");

			expect(runs).toBe(2);
		});
	});

	describe("response metadata", () => {
		it("should apply a response header set by a middleware", async () => {
			await using server = serveApp(
				new Module()
					.middleware((context, next) => {
						context.response.headers.set("x-a", "v1");

						return next();
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(result.headers.get("x-a")).toBe("v1");
		});

		it("should apply a response cookie set by a middleware as a Set-Cookie header", async () => {
			await using server = serveApp(
				new Module()
					.middleware((context, next) => {
						context.response.cookies.set("a", "v1");

						return next();
					})
					.route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(result.headers.get("set-cookie")).toContain("a=v1");
		});

		it("should carry cookie attributes onto the Set-Cookie header", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("sid", "abc", {
						httpOnly: true,
						maxAge: 3600,
						sameSite: "strict",
						secure: true,
					});

					return ok("v1");
				}),
			);

			const result = await server.fetch("/a");

			const setCookie = result.headers.get("set-cookie") ?? "";

			expect(setCookie).toContain("sid=abc");
			expect(setCookie).toContain("Max-Age=3600");
			expect(setCookie).toContain("HttpOnly");
			expect(setCookie).toContain("Secure");
			expect(setCookie).toContain("SameSite=Strict");
		});

		it("should emit one Set-Cookie header per cookie", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("a", "v1");
					context.response.cookies.set("b", "v2");

					return ok("v1");
				}),
			);

			const result = await server.fetch("/a");
			const setCookies = result.headers.getSetCookie();

			expect(setCookies).toHaveLength(2);
			expect(setCookies.some((cookie) => cookie.startsWith("a=v1"))).toBe(
				true,
			);
			expect(setCookies.some((cookie) => cookie.startsWith("b=v2"))).toBe(
				true,
			);
		});

		it("should expire a deleted cookie via Set-Cookie", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.delete("session");

					return ok("v1");
				}),
			);

			const result = await server.fetch("/a", {
				headers: { cookie: "session=abc" },
			});

			const setCookie = result.headers.get("set-cookie") ?? "";

			expect(setCookie).toContain("session=");
			expect(setCookie).toContain("Expires=");
		});

		it("should start the response cookie map empty when the request sends cookies", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) =>
					ok(
						`${context.response.cookies.get("session") ?? "none"} ${String(context.response.cookies.size)}`,
					),
				),
			);

			const result = await server.fetch("/a", {
				headers: { cookie: "session=abc" },
			});

			expect(await result.text()).toBe("none 0");
		});

		it("should not echo an untouched incoming cookie back as Set-Cookie", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a", {
				headers: { cookie: "session=abc" },
			});

			expect(result.headers.get("set-cookie")).toBeNull();
		});

		it("should leave Set-Cookie absent when no cookie is set", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const result = await server.fetch("/a");

			expect(result.headers.get("set-cookie")).toBeNull();
		});

		it("should emit exactly one Set-Cookie per cookie, never doubling", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("a", "v1");

					return ok("v1");
				}),
			);

			const result = await server.fetch("/a");

			expect(result.headers.getSetCookie()).toHaveLength(1);
		});

		it("should not double a cookie alongside a handler-returned raw Response", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("a", "v1");

					return ok(new Response("raw", { headers: { "x-y": "z" } }));
				}),
			);

			const result = await server.fetch("/a");

			expect(result.headers.getSetCookie()).toHaveLength(1);
			expect(result.headers.get("x-y")).toBe("z");
			expect(await result.text()).toBe("raw");
		});
	});

	describe("response cookies through the regexp fallback", () => {
		it("should serialize a cookie set on a plain app.fetch request", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("a", "v1");

					return ok("v1");
				}),
			);

			const result = await server.app.fetch(
				new Request(server.url("/a")),
			);

			expect(result.headers.getSetCookie()).toHaveLength(1);
			expect(result.headers.get("set-cookie")).toContain("a=v1");
		});

		it("should emit one Set-Cookie per cookie on a plain request", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.set("a", "v1");
					context.response.cookies.set("b", "v2");

					return ok("v1");
				}),
			);

			const result = await server.app.fetch(
				new Request(server.url("/a")),
			);

			expect(result.headers.getSetCookie()).toHaveLength(2);
		});

		it("should expire a deleted cookie on a plain request", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.cookies.delete("session");

					return ok("v1");
				}),
			);

			const result = await server.app.fetch(
				new Request(server.url("/a"), {
					headers: { cookie: "session=abc" },
				}),
			);

			const setCookie = result.headers.get("set-cookie") ?? "";

			expect(setCookie).toContain("session=");
			expect(setCookie).toContain("Expires=");
		});

		it("should start the response cookie map empty on a plain request that sends cookies", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) =>
					ok(context.response.cookies.get("session") ?? "none"),
				),
			);

			const result = await server.app.fetch(
				new Request(server.url("/a"), {
					headers: { cookie: "session=abc" },
				}),
			);

			expect(await result.text()).toBe("none");
		});

		it("should not echo an untouched incoming cookie on a plain request", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);

			const result = await server.app.fetch(
				new Request(server.url("/a"), {
					headers: { cookie: "session=abc" },
				}),
			);

			expect(result.headers.get("set-cookie")).toBeNull();
		});

		it("should serialize a cookie on a wildcard route served over the network", async () => {
			await using server = serveApp(
				new Module().route("GET", "/w/...rest", (context) => {
					context.response.cookies.set("a", "v1");

					return ok("v1");
				}),
			);

			const result = await server.fetch("/w/x/y");

			expect(result.status).toBe(200);
			expect(result.headers.getSetCookie()).toHaveLength(1);
			expect(result.headers.get("set-cookie")).toContain("a=v1");
		});
	});
});
