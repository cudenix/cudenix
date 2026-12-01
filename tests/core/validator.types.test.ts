import { describe, expect, expectTypeOf, it } from "bun:test";

import { type AnyModule, Module } from "@/core/module";
import { ok, type Reply } from "@/core/reply";
import type { ValidationFail, ValidatorRequest } from "@/core/validator";
import type { ValidationIssue } from "@/utils/schemas/normalize-issues";

import { schema } from "../helpers/schema";

interface Issues {
	body?: ValidationIssue[];
	cookies?: ValidationIssue[];
	headers?: ValidationIssue[];
	params?: ValidationIssue[];
	query?: ValidationIssue[];
}

type Json = { [key: string]: Json } | boolean | Json[] | null | number | string;

describe("core/validator types", () => {
	describe("body", () => {
		it("should type an unknown body schema as unknown in the handler and the input", () => {
			const module = new Module().route(
				"POST",
				"/a",
				({ request }) => {
					expectTypeOf(request.body).toBeUnknown();

					return ok(null);
				},
				{ validator: { request: { body: schema<unknown>() } } },
			);

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["a"]["post"]["request"]["body"]
			>().toBeUnknown();
		});
	});

	describe("errors", () => {
		it("should type the 422 as normalized issues per declared slot", () => {
			const module = new Module().route("GET", "/a", () => ok("a"), {
				validator: {
					request: {
						headers: schema<{ "x-a": string }>(),
						query: schema<{ q: string }>(),
					},
				},
			});

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>().toEqualTypeOf<Reply<"a"> | Reply<Issues, 422, false>>();
		});

		it("should give every 422 the same content, with a key per validator slot", () => {
			type Unprocessable<T extends object> = Extract<
				ValidationFail<T>,
				{ status: 422 }
			>["content"];

			expectTypeOf<Unprocessable<{ query: unknown }>>().toEqualTypeOf<
				Unprocessable<{ body: unknown }>
			>();
			expectTypeOf<
				keyof Unprocessable<{ query: unknown }>
			>().toEqualTypeOf<keyof ValidatorRequest>();
		});

		it("should add the 400 of a malformed body to a module body validator", () => {
			const module = new Module()
				.validator({ request: { body: schema<{ a: string }>() } })
				.route("POST", "/a", () => ok("a"));

			expectTypeOf<
				NonNullable<(typeof module)["~routes"]>["a"]["post"]["response"]
			>().toEqualTypeOf<
				| Reply<"a">
				| Reply<{ body: ValidationIssue[] }, 400, false>
				| Reply<Issues, 422, false>
			>();
		});
	});

	describe("bodiless methods", () => {
		it("should reject a body validator on a GET, HEAD or TRACE route, its own, inherited or through use", () => {
			const body = schema<{ name: string }>();
			const withBody = () =>
				new Module().validator({ request: { body } });

			// @ts-expect-error - a GET request has no body to validate
			const own: AnyModule = new Module().route(
				"GET",
				"/own",
				ok("own"),
				{ validator: { request: { body } } },
			);
			// @ts-expect-error - a HEAD request has no body to validate
			const inherited: AnyModule = withBody().route(
				"HEAD",
				"/inherited",
				ok("inherited"),
			);
			// @ts-expect-error - a TRACE request has no body to validate
			const traced: AnyModule = withBody().route(
				"TRACE",
				"/traced",
				ok("traced"),
			);
			// @ts-expect-error - a GET route cannot follow a body validator
			const used: AnyModule = withBody().use(
				new Module().route("GET", "/used", ok("used")),
			);
			// @ts-expect-error - a GET event stream has no body to validate
			const feed: AnyModule = withBody().sse(
				"GET",
				"/feed",
				async function* () {
					yield { data: 1 };
				},
			);

			expectTypeOf([own, inherited, traced, used, feed]).toBeArray();
			withBody()
				.route("POST", "/a", ok("a"))
				.route("PUT", "/a", ok("a"))
				.route("PATCH", "/a", ok("a"))
				.route("DELETE", "/a", ok("a"))
				.route("OPTIONS", "/a", ok("a"));
		});
	});

	describe("same slot", () => {
		it("should ask the client for both inputs and hand the handler the merged outputs", () => {
			const module = new Module()
				.validator({
					request: {
						query: schema<
							{ page: number; tenant: string },
							{ tenant: string }
						>(),
					},
				})
				.route(
					"GET",
					"/a",
					({ request }) => {
						expectTypeOf(
							request.query.page,
						).toEqualTypeOf<string>();
						expectTypeOf(
							request.query.tenant,
						).toEqualTypeOf<string>();
						expectTypeOf<
							keyof typeof request.query
						>().toEqualTypeOf<"page" | "tenant">();

						return ok("a");
					},
					{
						validator: {
							request: {
								query: schema<
									{ page: string },
									{ page: string }
								>(),
							},
						},
					},
				);

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["a"]["get"]["request"]["query"]
			>().toEqualTypeOf<{ page: string } & { tenant: string }>();
		});

		it("should let the later output win when one side is not an object", () => {
			const module = new Module()
				.validator({ request: { body: schema<string[]>() } })
				.route(
					"POST",
					"/a",
					({ request }) => {
						expectTypeOf(request.body).toEqualTypeOf<number[]>();

						return ok("a");
					},
					{ validator: { request: { body: schema<number[]>() } } },
				);

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["a"]["post"]["request"]["body"]
			>().toEqualTypeOf<number[] & string[]>();
		});
	});

	describe("standard schema", () => {
		it("should reject a value that is not a Standard Schema", () => {
			expect(() =>
				// @ts-expect-error - a validator takes Standard Schemas only
				new Module().validator({ request: { body: { v: "" } } }),
			).toThrow('validator "body" must be a Standard Schema');

			expect(() =>
				new Module().route("POST", "/a", () => ok(null), {
					// @ts-expect-error - a route validator takes Standard Schemas only
					validator: { request: { body: { v: "" } } },
				}),
			).toThrow('validator "body" must be a Standard Schema');
		});
	});

	describe("wire guard", () => {
		it("should reject header names that are not lowercase", () => {
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.headers),
				{
					validator: {
						request: {
							// @ts-expect-error - header names must be lowercase
							headers: schema<{ Authorization: string }>(),
						},
					},
				},
			);
			new Module().validator({
				request: {
					// @ts-expect-error - header names must be lowercase
					headers: schema<{ "X-Trace": string }>(),
				},
			});
		});

		it("should reject header values that never arrive as strings", () => {
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.headers),
				{
					validator: {
						request: {
							// @ts-expect-error - header values arrive as strings
							headers: schema<{ "x-count": number }>(),
						},
					},
				},
			);
		});

		it("should reject cookie values that never arrive as strings", () => {
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.cookies),
				{
					validator: {
						request: {
							// @ts-expect-error - cookie values arrive as strings
							cookies: schema<{ session: number }>(),
						},
					},
				},
			);
			new Module().validator({
				request: {
					// @ts-expect-error - cookie values arrive as strings
					cookies: schema<{ session: boolean }>(),
				},
			});
		});

		it("should reject params values that never arrive as strings", () => {
			new Module().route(
				"GET",
				"/u/:id",
				({ request }) => ok(request.params),
				{
					validator: {
						request: {
							// @ts-expect-error - params values arrive as strings
							params: schema<{ id: number }>(),
						},
					},
				},
			);
			new Module().validator({
				request: {
					// @ts-expect-error - params values arrive as strings
					params: schema<{ id: number }>(),
				},
			});
		});

		it("should reject params that the path does not declare", () => {
			new Module().route(
				"GET",
				"/u/:userId",
				({ request }) => ok(request.params),
				{
					validator: {
						request: {
							// @ts-expect-error - params must be declared in the path
							params: schema<{ id: string }>(),
						},
					},
				},
			);
		});

		it("should reject query values that are neither strings nor objects", () => {
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.query),
				{
					validator: {
						request: {
							// @ts-expect-error - query values arrive as strings, string arrays or JSON objects
							query: schema<{ page: number }>(),
						},
					},
				},
			);
			new Module().validator({
				request: {
					// @ts-expect-error - query values arrive as strings, string arrays or JSON objects
					query: schema<{ dry: boolean }>(),
				},
			});
		});

		it("should accept schemas whose input can come off the wire", () => {
			const module = new Module()
				.validator({
					request: {
						cookies: schema<{ session?: string }>(),
						headers: schema<{
							authorization: string;
							"x-n": unknown;
						}>(),
					},
				})
				.route(
					"GET",
					"/u/:id/:tab?",
					({ request }) => {
						expectTypeOf(request.query).toEqualTypeOf<{
							filter: { a: string };
							page: number;
							sort: "asc" | "desc";
							tags: string[];
						}>();
						expectTypeOf(request.params).toEqualTypeOf<{
							id: "1" | "2";
							tab?: string;
						}>();

						return ok(request.query.page);
					},
					{
						validator: {
							request: {
								params: schema<{
									id: "1" | "2";
									tab?: string;
								}>(),
								query: schema<
									{
										filter: { a: string };
										page: number;
										sort: "asc" | "desc";
										tags: string[];
									},
									{
										filter: { a: string };
										page: unknown;
										sort: "asc" | "desc";
										tags: string[];
									}
								>(),
							},
						},
					},
				)
				.route(
					"GET",
					"/f/...path",
					({ request }) => ok(request.params.path),
					{
						validator: {
							request: {
								params: schema<{ path: string[] }>(),
								query: schema<
									{ page: number },
									{ page: string }
								>(),
							},
						},
					},
				);

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["u"][":id"][":tab?"]["get"]["request"]["query"]["page"]
			>().toBeUnknown();
		});

		it("should reject body values that never arrive as JSON or files", () => {
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ at: Date }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ tags: Set<string> }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<Date>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ f: () => void }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ n: bigint }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ s: symbol }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - multipart fields beside a file arrive as strings, files or arrays of them
						body: schema<{ count: number; file: File }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						body: schema<{
							file: File;
							name: string;
							tags: string[];
						}>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						body: schema<
							{ count: number; file: File },
							{ count: unknown; file: File }
						>(),
					},
				},
			});
		});

		it("should accept an ArrayBuffer body and reject the binary shapes that never arrive", () => {
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - a binary body arrives as an ArrayBuffer
						body: schema<Blob>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - a binary body arrives as an ArrayBuffer
						body: schema<File>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - a binary body arrives as an ArrayBuffer
						body: schema<Uint8Array>(),
					},
				},
			});
		});

		it("should reject a value that never arrives at any depth of a JSON body", () => {
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<Blob[]>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<Date[]>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ meta: { at: Date } }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ meta: { file: File } }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - body values arrive as JSON or files
						body: schema<{ items: { at: Date }[] }>(),
					},
				},
			});
		});

		it("should accept the bodies that arrive", () => {
			new Module().route("POST", "/a", () => ok(null), {
				validator: { request: { body: schema<ArrayBuffer>() } },
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: { body: schema<ArrayBuffer | undefined>() },
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: { body: schema<{ a: string; n: number[] }>() },
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: { request: { body: schema<{ a: string }[]>() } },
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: { request: { body: schema<{ data: Json }>() } },
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: { body: schema<Record<string, unknown>>() },
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: { body: schema<{ at: Date | string }>() },
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						body: schema<{ meta: { at: Date | string } }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						body: schema<{ a: { b: { c: { d: number[] } } } }>(),
					},
				},
			});
		});

		it("should reject a query object whose values never arrive as JSON", () => {
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.query),
				{
					validator: {
						request: {
							// @ts-expect-error - query values arrive as strings, string arrays or JSON objects
							query: schema<{ f: { at: Date } }>(),
						},
					},
				},
			);
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.query),
				{
					validator: {
						request: {
							query: schema<{
								f: { at: Date | string; n: number };
							}>(),
						},
					},
				},
			);
		});

		it("should accept headers and params schemas with an index signature", () => {
			new Module()
				.validator({
					request: {
						headers: schema<{
							[key: string]: unknown;
							authorization: string;
						}>(),
					},
				})
				.route("GET", "/u/:id", ({ request }) => ok(request.params), {
					validator: {
						request: {
							headers: schema<Record<string, string>>(),
							params: schema<{
								[key: string]: string;
								id: string;
							}>(),
						},
					},
				})
				.route("GET", "/p/:id", ({ request }) => ok(request.params), {
					validator: {
						request: { params: schema<Record<string, string>>() },
					},
				});
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.headers),
				{
					validator: {
						request: {
							// @ts-expect-error - header names must be lowercase
							headers: schema<Record<"Authorization", string>>(),
						},
					},
				},
			);
			new Module().route(
				"GET",
				"/a",
				({ request }) => ok(request.headers),
				{
					validator: {
						request: {
							// @ts-expect-error - header values arrive as strings
							headers: schema<Record<string, number>>(),
						},
					},
				},
			);
		});
		it("should reject a required null that the query string and multipart never carry", () => {
			new Module().route("GET", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - query values arrive as strings, string arrays or JSON objects
						query: schema<{ cursor: null | string }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						// @ts-expect-error - multipart fields beside a file arrive as strings, files or arrays of them
						body: schema<{ avatar: File; note: null | string }>(),
					},
				},
			});
			new Module().route("POST", "/a", () => ok(null), {
				validator: {
					request: {
						body: schema<{ avatar: File; note?: string }>(),
						query: schema<{ cursor?: null | string }>(),
					},
				},
			});
		});

		it("should accept untyped headers and params schemas", () => {
			new Module()
				.validator({ request: { headers: schema<any>() } })
				.route("GET", "/u/:id", () => ok(null), {
					validator: {
						request: {
							headers: schema<any>(),
							params: schema<any>(),
						},
					},
				});
		});
	});

	describe("keys", () => {
		it("should reject a key that is not a validator slot", () => {
			expect(() =>
				new Module().validator({
					request: {
						// @ts-expect-error - validator keys are body, cookies, headers, params and query
						querry: schema<{ page: string }>(),
					},
				}),
			).toThrow('validator key "querry" must be one of');
			expect(() =>
				new Module().route("GET", "/a/:id", () => ok(null), {
					validator: {
						request: {
							// @ts-expect-error - validator keys are body, cookies, headers, params and query
							param: schema<{ id: string }>(),
						},
					},
				}),
			).toThrow('validator key "param" must be one of');
		});

		it("should type an optional schema as possibly undefined and its slot as optional", () => {
			const query =
				Math.random() > 0.5 ? schema<{ page: string }>() : undefined;
			const module = new Module().route(
				"GET",
				"/a",
				({ request }) => {
					expectTypeOf(request.query).toEqualTypeOf<
						{ page: string } | undefined
					>();

					return ok(null);
				},
				{ validator: { request: { query } } },
			);
			const bare = new Module().route("GET", "/b", () => ok(null), {
				validator: { request: { query: undefined } },
			});

			expectTypeOf<
				NonNullable<
					(typeof module)["~routes"]
				>["a"]["get"]["request"]["query"]
			>().toEqualTypeOf<{ page: string } | undefined>();
			expectTypeOf<
				NonNullable<
					(typeof bare)["~routes"]
				>["b"]["get"]["request"]["query"]
			>().toEqualTypeOf<undefined>();
		});
	});
});
