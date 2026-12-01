import { describe, expect, expectTypeOf, it } from "bun:test";

import type { MiddlewareFn } from "@/core/middleware";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { cors, type CorsOptions } from "@/ecosystem/plugins/cors/cors";

type CorsOrigin = NonNullable<CorsOptions["origin"]>;

type Options = NonNullable<Parameters<typeof cors>[0]>;

describe("ecosystem/plugins/cors/cors types", () => {
	it("should return a middleware function", () => {
		expectTypeOf(cors()).toEqualTypeOf<MiddlewareFn>();
	});

	it("should not change the routes of the module it is added to", () => {
		const plain = new Module().route("GET", "/data", () => ok(1));
		const withCors = new Module()
			.middleware(cors({ origin: ["https://a.example"] }))
			.route("GET", "/data", () => ok(1));

		expectTypeOf(withCors["~routes"]).toEqualTypeOf(plain["~routes"]);
	});

	it("should hand a typed context to an origin function", () => {
		cors({
			origin: (origin, context) => {
				expectTypeOf(origin).toEqualTypeOf<string>();
				expectTypeOf(context.request.raw).toEqualTypeOf<Request>();
				expectTypeOf(context.request.raw).not.toBeAny();

				return true;
			},
		});
	});

	it("should hand the stores of the module to an origin function", () => {
		new Module()
			.store(async () => ({ origins: new Set(["https://a.example"]) }))
			.middleware(
				cors({
					origin: (origin, context) => {
						expectTypeOf(context.store.origins).toEqualTypeOf<
							Set<string>
						>();

						return context.store.origins.has(origin);
					},
				}),
			)
			.route("GET", "/data", () => ok(1));
	});

	it("should accept every origin form", () => {
		expectTypeOf<CorsOrigin>().toExtend<
			| ((origin: string, context: never) => boolean)
			| readonly string[]
			| RegExp
			| string
		>();
		expectTypeOf<readonly ["https://a.example"]>().toExtend<CorsOrigin>();
		expectTypeOf<RegExp>().toExtend<CorsOrigin>();
	});

	it("should demand an explicit origin with credentials", () => {
		const flag = process.env.CORS_CREDENTIALS === "1";
		const fromEnv = process.env.CORS_ORIGIN ?? "https://a.example";

		expect(() => {
			// @ts-expect-error - credentials need an explicit origin
			cors({ credentials: true });
		}).toThrow(TypeError);
		// @ts-expect-error - a boolean flag may be true, so it needs an origin too
		cors({ credentials: flag });
		cors({ credentials: true, origin: ["https://a.example"] });
		cors({ credentials: true, origin: fromEnv });
		cors({ credentials: true, origin: () => true });
		cors({ credentials: true, origin: /https:\/\/a\.example/u });
		cors({ credentials: flag, origin: ["https://a.example"] });
		cors({ credentials: false });
		cors({ origin: "*" });
		cors({});
		cors();
		expectTypeOf<{ credentials: true }>().not.toExtend<CorsOptions>();
		expectTypeOf<{
			credentials: boolean;
			origin: readonly string[];
		}>().toExtend<CorsOptions>();
	});

	it("should refuse the wildcard origin with credentials", () => {
		const star = "*";
		const annotated: CorsOptions = {
			credentials: true,
			origin: process.env.CORS_ORIGIN ?? "https://a.example",
		};

		expect(() => {
			// @ts-expect-error - credentials need an explicit origin, not "*"
			cors({ credentials: true, origin: "*" });
		}).toThrow(TypeError);
		expect(() => {
			// @ts-expect-error - a constant "*" is the wildcard too
			cors({ credentials: true, origin: star });
		}).toThrow(TypeError);
		cors(annotated);
		cors({ credentials: true, origin: "https://a.example" });
		expectTypeOf<{ credentials: true; origin: "*" }>().not.toExtend<
			CorsOptions<"*">
		>();
		expectTypeOf<{
			credentials: true;
			origin: string;
		}>().toExtend<CorsOptions>();
	});

	it("should reject loose option types", () => {
		expect(() => {
			// @ts-expect-error - a max age is a number of seconds
			cors({ maxAge: "10m" });
		}).toThrow(TypeError);
		// @ts-expect-error - GETT is not an HttpMethod
		cors({ allowMethods: ["GETT"] });
		// @ts-expect-error - an origin function answers with a boolean
		cors({ origin: (origin: string) => origin });
		expectTypeOf<{ allowMethods: string }>().not.toExtend<Options>();
		expectTypeOf<{ allowHeaders: string }>().not.toExtend<Options>();
		expectTypeOf<{ exposeHeaders: string }>().not.toExtend<Options>();
	});
});
