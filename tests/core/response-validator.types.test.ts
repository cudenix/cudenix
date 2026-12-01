import { describe, expect, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok, type Reply } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import type { ErrorStatus } from "@/utils/types/http-status";

import { schema } from "../helpers/schema";

interface Row {
	createdAt: Date;
	id: string;
	passwordHash: string;
}

declare const row: Row;

declare const missing: boolean;

declare const errorStatus: ErrorStatus;

const publicUser = schema<
	{ createdAt: string; id: string },
	{ createdAt: Date; id: string }
>();

describe("core/response-validator types", () => {
	describe("validated replies", () => {
		it("should type a declared status with its schema output in routes and in the client", async () => {
			const module = new Module().route(
				"GET",
				"/users/:id",
				() =>
					missing
						? fail({ reason: "missing" as const }, { status: 404 })
						: ok(row),
				{
					validator: {
						response: {
							200: publicUser,
							404: schema<
								{ reason: string },
								{ reason: "missing" }
							>(),
						},
					},
				},
			);
			const api = client(new Cudenix(module));

			type Expected =
				| Reply<{ createdAt: string; id: string }>
				| Reply<{ reason: string }, 404, false>;

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["users"][":id"]["get"]["response"]
			>().toEqualTypeOf<Expected>();
			expectTypeOf<
				Awaited<
					ReturnType<(typeof api)["users"][":id"]["get"]>
				>["content"]
			>().toEqualTypeOf<
				| { createdAt: string; id: string }
				| { reason: string }
				| undefined
			>();
		});

		it("should leave a status without a schema and a raw Response untouched", () => {
			const module = new Module()
				.route(
					"POST",
					"/a",
					() => (missing ? ok(row) : ok(row, { status: 201 })),
					{ validator: { response: { 200: publicUser } } },
				)
				.route("GET", "/raw", () => ok(new Response("x")), {
					validator: { response: { 200: schema<string>() } },
				});

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["post"]["response"]
			>().toEqualTypeOf<
				Reply<{ createdAt: string; id: string }> | Reply<Row, 201>
			>();
			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["raw"]["get"]["response"]
			>().toEqualTypeOf<Reply<Response, number, boolean>>();
		});

		it("should type a status whose schema may be undefined as validated or left as the handler returned it", () => {
			const maybeUser = Math.random() > 0.5 ? publicUser : undefined;
			const module = new Module()
				.route("GET", "/maybe", () => ok(row), {
					validator: { response: { 200: maybeUser } },
				})
				.route("GET", "/unset", () => ok(row), {
					validator: { response: { 200: undefined } },
				});

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["maybe"]["get"]["response"]
			>().toEqualTypeOf<
				Reply<{ createdAt: string; id: string }> | Reply<Row>
			>();
			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["unset"]["get"]["response"]
			>().toEqualTypeOf<Reply<Row>>();
		});

		it("should keep the request types when a route declares response schemas only", () => {
			const module = new Module().route(
				"POST",
				"/a",
				({ request }) => ok({ id: request.body.name }),
				{
					validator: {
						request: { body: schema<{ name: string }>() },
						response: { 200: schema<{ id: string }>() },
					},
				},
			);
			const only = new Module().route(
				"GET",
				"/b",
				() => ok({ id: "1" }),
				{ validator: { response: { 200: schema<{ id: string }>() } } },
			);

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["a"]["post"]["request"]["body"]
			>().toEqualTypeOf<{ name: string }>();
			expectTypeOf<
				NonNullable<(typeof only)["~routes"]>["b"]["get"]["response"]
			>().toEqualTypeOf<Reply<{ id: string }>>();
		});

		it("should accept the readonly tuples that ok infers for an array input", () => {
			const module = new Module().route(
				"GET",
				"/a",
				() => ok([{ createdAt: new Date(0), id: "1" }]),
				{
					validator: {
						response: {
							200: schema<
								{ id: string }[],
								{ createdAt: Date; id: string }[]
							>(),
						},
					},
				},
			);

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Reply<{ id: string }[]>>();
		});
	});

	describe("status unions", () => {
		it("should validate each declared status of a reply whose status is a union", () => {
			const module = new Module()
				.route(
					"GET",
					"/maybe",
					() => ok(missing ? undefined : { id: "1", secret: "s" }),
					{
						validator: {
							response: {
								200: schema<
									{ id: string },
									{ id: string; secret: string }
								>(),
							},
						},
					},
				)
				.route(
					"GET",
					"/either",
					() =>
						fail(
							{ id: "1", secret: "s" },
							{ status: missing ? 404 : 409 },
						),
					{
						validator: {
							response: {
								404: schema<
									{ id: string },
									{ id: string; secret: string }
								>(),
							},
						},
					},
				);
			const api = client(new Cudenix(module));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<Routes["maybe"]["get"]["response"]>().toEqualTypeOf<
				Reply<{ id: string }> | Reply<undefined, 204>
			>();
			expectTypeOf<Routes["either"]["get"]["response"]>().toEqualTypeOf<
				| Reply<{ id: string }, 404, false>
				| Reply<{ readonly id: "1"; readonly secret: "s" }, 409, false>
			>();
			expectTypeOf<
				Extract<
					Awaited<ReturnType<(typeof api)["maybe"]["get"]>>,
					{ status: 200 }
				>["content"]
			>().toEqualTypeOf<{ id: string }>();
		});

		it("should reject a union status reply that does not match the schema of one of its statuses", () => {
			const broken = new Module().route(
				"GET",
				"/wrong",
				() => ok(missing ? undefined : { id: 1 }),
				{ validator: { response: { 200: schema<{ id: string }>() } } },
			);

			expectTypeOf(broken).toHaveProperty(
				"a handler reply does not match its response schema",
			);
			expectTypeOf(broken).not.toHaveProperty("route");
		});

		it("should validate the declared statuses of a wide status", () => {
			const module = new Module().route(
				"GET",
				"/item",
				() =>
					fail(
						{ internal: "x", message: "no" },
						{ status: errorStatus },
					),
				{
					validator: {
						response: {
							404: schema<
								{ message: string },
								{ internal: string; message: string }
							>(),
						},
					},
				},
			);
			const broken = new Module().route(
				"GET",
				"/item",
				() => fail({ code: 1 }, { status: errorStatus }),
				{
					validator: {
						response: { 404: schema<{ message: string }>() },
					},
				},
			);

			type Response = NonNullable<
				(typeof module)["~routes"]
			>["item"]["get"]["response"];

			expectTypeOf<
				Extract<Response, { status: 404 }>["content"]
			>().toEqualTypeOf<{ message: string }>();
			expectTypeOf<
				Extract<Response, { status: 500 }>["content"]
			>().toEqualTypeOf<{
				readonly internal: "x";
				readonly message: "no";
			}>();
			expectTypeOf(broken).toHaveProperty(
				"a handler reply does not match its response schema",
			);
		});
	});

	describe("mismatches", () => {
		it("should reject a handler whose reply does not match its schema", () => {
			const broken = new Module().route(
				"GET",
				"/a",
				() => ok({ id: 1 }),
				{ validator: { response: { 200: schema<{ id: string }>() } } },
			);

			expectTypeOf(broken).toEqualTypeOf<{
				"a handler reply does not match its response schema": {
					path: "/a";
					reply: Reply<{ readonly id: 1 }>;
				};
			}>();
			expectTypeOf(broken).not.toHaveProperty("route");
			// @ts-expect-error - a handler reply does not match its response schema
			void new Cudenix(broken);

			const maybeBroken = new Module().route(
				"GET",
				"/b",
				() => ok({ id: 1 }),
				{
					validator: {
						response: {
							200:
								Math.random() > 0.5
									? schema<{ id: string }>()
									: undefined,
						},
					},
				},
			);

			expectTypeOf(maybeBroken).not.toHaveProperty("route");
		});

		it("should reject a schema for a status the handler never returns", () => {
			const unused = new Module().route("POST", "/users", () => ok(row), {
				validator: { response: { 201: publicUser } },
			});

			expectTypeOf(unused).toEqualTypeOf<{
				"a response schema names a status the handler never returns": {
					path: "/users";
					status: 201;
				};
			}>();
			expectTypeOf(
				new Module().sse(
					"GET",
					"/events",
					async function* () {
						yield { data: 1 };
					},
					{ validator: { response: { 200: schema<string>() } } },
				),
			).toHaveProperty(
				"a response schema names a status the handler never returns",
			);
			expectTypeOf(
				new Module().route("GET", "/a", () => ok(row), {
					validator: {
						response: { 200: publicUser, 404: schema<string>() },
					},
				}),
			).toHaveProperty(
				"a response schema names a status the handler never returns",
			);
			expectTypeOf(
				new Module().route("GET", "/raw", () => ok(new Response("x")), {
					validator: { response: { 404: schema<string>() } },
				}),
			).toHaveProperty("route");
		});

		it("should reject a status outside 200–599", () => {
			expect(() =>
				new Module().route("GET", "/a", () => ok("a"), {
					validator: {
						// @ts-expect-error - a response schema status is an HTTP status
						response: { 199: schema<string>() },
					},
				}),
			).toThrow(
				'response schema status "199" must be between 200 and 599',
			);
			expect(() =>
				new Module().route("GET", "/a", () => ok("a"), {
					validator: {
						// @ts-expect-error - a response schema status is an HTTP status
						response: { 600: schema<string>() },
					},
				}),
			).toThrow(
				'response schema status "600" must be between 200 and 599',
			);
		});

		it("should reject response schemas on a module validator", () => {
			expect(() =>
				new Module().validator({
					request: {},
					// @ts-expect-error - a module validator takes request schemas only
					response: { 200: schema<string>() },
				}),
			).toThrow("a module validator takes request schemas only");
		});
	});
});
