import { describe, expectTypeOf, it } from "bun:test";

import type { AnyContext, Context } from "@/core/context";
import type { MiddlewareFn, Next } from "@/core/middleware";
import { Module } from "@/core/module";
import { fail, ok, Reply } from "@/core/reply";
import type { StagedHeaders } from "@/utils/headers/staged-headers";

import { schema } from "../helpers/schema";

const userAgent = (context: Context) =>
	context.request.raw.headers.get("user-agent");
const timing: MiddlewareFn = async (context, next) => {
	const done = await next();

	context.response.headers.set("server-timing", "app");

	return done;
};

describe("core/context types", () => {
	describe("response", () => {
		it("should type the staged content without any", () => {
			new Module().middleware(async (context, next) => {
				const done = await next();

				expectTypeOf(context.response.content).toEqualTypeOf<
					ReadableStream | Reply<unknown, number, boolean> | undefined
				>();

				expectTypeOf(context.response.content).not.toBeAny();
				expectTypeOf(context.response.content).not.toExtend<number>();

				return done;
			});
		});

		it("should replace the staged reply by returning one instead of mutating it", () => {
			new Module().middleware(async (context, next) => {
				const done = await next();

				if (context.response.content instanceof Reply) {
					// @ts-expect-error - a reply is read-only
					context.response.content.status = 500;

					return fail("internal", { status: 500 });
				}

				return done;
			});
		});

		it("should type the staged headers as StagedHeaders, not as a native Headers", () => {
			new Module().middleware((context, next) => {
				expectTypeOf(
					context.response.headers,
				).toEqualTypeOf<StagedHeaders>();
				expectTypeOf(
					context.response.headers,
				).not.toEqualTypeOf<Headers>();
				expectTypeOf<StagedHeaders["getAll"]>()
					.parameter(0)
					.toEqualTypeOf<"set-cookie" | "Set-Cookie">();

				return next();
			});
		});

		it("should accept the staged headers where a Headers is expected", () => {
			new Module().route("GET", "/", (context) => {
				expectTypeOf(context.response.headers).toExtend<Headers>();

				return ok(
					new Response(null, { headers: context.response.headers }),
				);
			});
		});

		it("should reject writing the content, headers or cookies", () => {
			new Module().middleware((context, next) => {
				// @ts-expect-error - a middleware answers by returning a reply
				context.response.content = fail("internal", { status: 500 });
				// @ts-expect-error - the staged headers are changed in place
				context.response.headers = new Headers();
				// @ts-expect-error - the staged cookies are changed in place
				context.response.cookies = new Bun.CookieMap();

				context.response.headers.set("x-a", "1");
				context.response.cookies.set("a", "1");

				return next();
			});
		});
	});

	describe("shape", () => {
		it("should expose the request, response, route, server, and store only", () => {
			expectTypeOf<keyof AnyContext>().toEqualTypeOf<
				"request" | "response" | "route" | "server" | "store"
			>();
		});

		it("should type the route as the declared path", () => {
			new Module().route("GET", "/users/:id", (context) => {
				expectTypeOf(context.route).toEqualTypeOf<string>();

				return ok(context.route);
			});
		});
	});

	describe("server", () => {
		it("should type the server as possibly missing", () => {
			new Module().middleware((context, next) => {
				expectTypeOf(context.server).toEqualTypeOf<
					Bun.Server<unknown> | undefined
				>();

				// @ts-expect-error - the server is missing under app.fetch
				context.server.requestIP(context.request.raw);

				context.server?.requestIP(context.request.raw);

				return next();
			});
		});
	});

	describe("defaults", () => {
		it("should name any context and any middleware without type arguments", () => {
			expectTypeOf(timing).returns.toEqualTypeOf<Next | Promise<Next>>();
			expectTypeOf(
				new Module()
					.store(() => ({ user: { id: "1" } }))
					.validator({
						request: { query: schema<{ page: string }>() },
					})
					.middleware(timing)
					.store((context) => ({ agent: userAgent(context) }))
					.route("GET", "/", ({ store }) =>
						ok({ agent: store.agent, id: store.user.id }),
					),
			).toHaveProperty("~routes");
		});
	});
});
