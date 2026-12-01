import { describe, expect, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { type Fail, fail, type Ok, ok } from "@/core/reply";
import type { SSEStream } from "@/core/route";

import { schema } from "../helpers/schema";

declare const allowed: boolean;
declare const anyRow: any;

const auth = new Module()
	.validator({ request: { headers: schema<{ authorization: string }>() } })
	.store(({ request }) =>
		request.headers.authorization === "secret"
			? { user: { id: "u1" } }
			: fail("unauthorized", { status: 401 }),
	);

type FrameOf<Response> =
	StreamOf<Response> extends SSEStream<infer Frame, infer _> ? Frame : never;

type ResultOf<Response> =
	StreamOf<Response> extends SSEStream<infer _, infer Result>
		? Result
		: never;

type StreamOf<Response> =
	Extract<Response, { status: 200; success: true }> extends Ok<infer Stream>
		? Stream
		: never;

describe("core/sse types", () => {
	describe("frames", () => {
		it("should infer a union of frames without as const, narrowed by event", () => {
			const module = new Module().sse("GET", "/a", async function* () {
				yield { data: 1 };
				yield { data: "x", event: "tick" };
				yield { data: { a: [1] }, event: "obj", id: "1", retry: 1 };
			});

			type Frame = FrameOf<
				NonNullable<(typeof module)["~routes"]>["a"]["get"]["response"]
			>;

			expectTypeOf<
				Extract<Frame, { event: "tick" }>["data"]
			>().toEqualTypeOf<"x">();
			expectTypeOf<
				Extract<Frame, { event: "obj" }>["data"]
			>().toEqualTypeOf<{ readonly a: readonly [1] }>();
			expectTypeOf<
				Extract<Frame, { event?: undefined }>["data"]
			>().toEqualTypeOf<1>();
		});

		it("should type the context like a route", () => {
			new Module({ prefix: "/rooms" }).use(auth).sse(
				"GET",
				"/:room",
				async function* ({ request, store }) {
					expectTypeOf(request.params).toEqualTypeOf<{
						room: string;
					}>();
					expectTypeOf(request.query).toEqualTypeOf<{
						since: number;
					}>();
					expectTypeOf(request.headers).toEqualTypeOf<{
						authorization: string;
					}>();
					expectTypeOf(store.user).toEqualTypeOf<{ id: string }>();

					yield { data: 1 };
				},
				{
					validator: {
						request: {
							query: schema<
								{ since: number },
								{ since: string }
							>(),
						},
					},
				},
			);
		});
	});

	describe("responses", () => {
		it("should list the stream, the early fails, the store fail and the validator 422", () => {
			const module = new Module({ prefix: "/rooms" }).use(auth).sse(
				"GET",
				"/:room",
				async function* ({ request }) {
					if (request.params.room === "closed") {
						return fail("closed", { status: 404 });
					}

					yield { data: 1 };

					return ok("done");
				},
				{
					validator: {
						request: {
							query: schema<
								{ since: number },
								{ since: string }
							>(),
						},
					},
				},
			);

			type Response = NonNullable<
				(typeof module)["~routes"]
			>["rooms"][":room"]["get"]["response"];

			expectTypeOf<Exclude<Response, { status: 422 }>>().toEqualTypeOf<
				| Fail<"closed", 404>
				| Fail<"unauthorized", 401>
				| Ok<
						SSEStream<
							{ readonly data: 1 },
							Fail<"closed", 404> | Ok<"done">
						>
				  >
			>();
			expectTypeOf<
				Extract<Response, { status: 422 }>["success"]
			>().toEqualTypeOf<false>();
		});

		it("should add undefined to the return value only when the generator can end without one", () => {
			const module = new Module()
				.sse("GET", "/always", async function* () {
					yield { data: 1 };

					return ok("done");
				})
				.sse("GET", "/maybe", async function* () {
					yield { data: 1 };

					if (allowed) {
						return ok("done");
					}
				})
				.sse("GET", "/never", async function* () {
					yield { data: 1 };
				});

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				ResultOf<Routes["always"]["get"]["response"]>
			>().toEqualTypeOf<Ok<"done">>();
			expectTypeOf<
				ResultOf<Routes["maybe"]["get"]["response"]>
			>().toEqualTypeOf<Ok<"done"> | undefined>();
			expectTypeOf<
				ResultOf<Routes["never"]["get"]["response"]>
			>().toEqualTypeOf<undefined>();
		});

		it("should type the return value and the early fail by their response schemas", () => {
			const module = new Module().sse(
				"GET",
				"/a",
				async function* () {
					if (allowed) {
						return fail({ code: 1 }, { status: 404 });
					}

					yield { data: 1 };

					return ok({ seen: new Date(0) });
				},
				{
					validator: {
						response: {
							200: schema<{ seen: string }, { seen: Date }>(),
							404: schema<{ reason: string }, { code: number }>(),
						},
					},
				},
			);

			type Response = NonNullable<
				(typeof module)["~routes"]
			>["a"]["get"]["response"];

			expectTypeOf<Exclude<Response, { status: 200 }>>().toEqualTypeOf<
				Fail<{ reason: string }, 404>
			>();
			expectTypeOf<ResultOf<Response>>().toEqualTypeOf<
				Fail<{ reason: string }, 404> | Ok<{ seen: string }>
			>();
		});

		it("should validate each declared status of a return value or an early fail whose status is a union", () => {
			const module = new Module().sse(
				"GET",
				"/a",
				async function* () {
					if (allowed) {
						return fail(
							{ code: 1, reason: "gone" },
							{ status: allowed ? 404 : 409 },
						);
					}

					yield { data: 1 };

					return ok(allowed ? { secret: "s", seen: "x" } : undefined);
				},
				{
					validator: {
						response: {
							200: schema<
								{ seen: string },
								{ secret: string; seen: string }
							>(),
							404: schema<
								{ reason: string },
								{ code: number; reason: string }
							>(),
						},
					},
				},
			);
			const mismatch = new Module().sse(
				"GET",
				"/b",
				async function* () {
					yield { data: 1 };

					return ok(allowed ? { seen: 1 } : undefined);
				},
				{
					validator: {
						response: { 200: schema<{ seen: string }>() },
					},
				},
			);

			type Response = NonNullable<
				(typeof module)["~routes"]
			>["a"]["get"]["response"];

			expectTypeOf<ResultOf<Response>>().toEqualTypeOf<
				| Fail<{ readonly code: 1; readonly reason: "gone" }, 409>
				| Fail<{ reason: string }, 404>
				| Ok<{ seen: string }>
				| Ok<undefined, 204>
			>();
			expectTypeOf(mismatch).toHaveProperty(
				"a handler reply does not match its response schema",
			);
		});

		it("should reach the routes of a group and of a used module with a prefix", () => {
			const events = new Module().sse(
				"GET",
				"/events",
				async function* () {
					yield { data: 1 };
				},
			);
			const module = new Module()
				.group((group) =>
					group.sse("GET", "/feed", async function* () {
						yield { data: "f" };
					}),
				)
				.use(new Module({ prefix: "/v1" }).use(events));

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				FrameOf<Routes["feed"]["get"]["response"]>
			>().toEqualTypeOf<{ readonly data: "f" }>();
			expectTypeOf<
				FrameOf<Routes["v1"]["events"]["get"]["response"]>
			>().toEqualTypeOf<{ readonly data: 1 }>();
		});
	});

	describe("errors", () => {
		it("should reject a sync generator, a generator in route and a backslash", () => {
			// @ts-expect-error - a sync generator is not an event stream
			new Module().sse("GET", "/s", function* () {
				yield { data: 1 };
			});

			// @ts-expect-error - route no longer takes generators
			new Module().route("GET", "/g", async function* () {
				yield { data: 1 };
			});

			const backslash = new Module().sse(
				"GET",
				"/a\\b",
				async function* () {
					yield { data: 1 };
				},
			);

			expectTypeOf(backslash).toEqualTypeOf<{
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": "/a\\b";
			}>();
		});

		it("should reject a return value that does not match its schema", () => {
			const mismatch = new Module().sse(
				"GET",
				"/a",
				async function* () {
					yield { data: 1 };

					return ok({ seen: "no" });
				},
				{
					validator: {
						response: { 200: schema<{ seen: number }>() },
					},
				},
			);

			// @ts-expect-error - a return value that does not match its schema
			void new Cudenix(mismatch);
		});

		it("should reject an empty, return or wide event name", () => {
			const eventError =
				"an event name cannot be empty, return or a wide string";

			expectTypeOf(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1, event: "" as const };
				}),
			).toEqualTypeOf<{ [eventError]: { event: ""; path: "/a" } }>();
			expectTypeOf(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1, event: "return" as const };
				}),
			).toEqualTypeOf<{
				[eventError]: { event: "return"; path: "/a" };
			}>();
			expectTypeOf(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1, event: String(allowed) };
				}),
			).toEqualTypeOf<{ [eventError]: { event: string; path: "/a" } }>();
			expectTypeOf(
				new Module().sse("GET", "/a", async function* () {
					yield { data: 1, event: "tick" as const };
					yield { data: 2 };
				}),
			).not.toHaveProperty(eventError);
		});

		it("should reject a frame whose data carries a bigint or a promise, at any depth", () => {
			const bigintError =
				"a bigint is not JSON; convert it with String() or Number() before yielding";
			const promiseError = "await the data before yielding";

			expectTypeOf(
				new Module().sse("GET", "/big", async function* () {
					yield { data: { total: 10n } };
				}),
			).toHaveProperty(bigintError);
			expectTypeOf(
				new Module().sse("GET", "/big", async function* () {
					yield { data: 1 };
					yield { data: [{ id: 1n }], event: "page" as const };
				}),
			).toHaveProperty(bigintError);
			expectTypeOf(
				new Module().sse("GET", "/late", async function* () {
					yield { data: Promise.resolve(1) };
				}),
			)
				.toHaveProperty(promiseError)
				.toHaveProperty("path")
				.toEqualTypeOf<"/late">();
			expectTypeOf(
				new Module().sse("GET", "/fine", async function* () {
					yield { data: { at: new Date(), total: 10 } };
				}),
			).not.toHaveProperty(bigintError);
			expectTypeOf(
				new Module().sse("GET", "/any", async function* () {
					yield { data: JSON.parse("1") as unknown };
				}),
			).not.toHaveProperty(bigintError);
			expectTypeOf(
				new Module().sse("GET", "/row", async function* () {
					// oxlint-disable-next-line typescript/no-unsafe-assignment -- an untyped row is the subject
					yield { data: { row: anyRow } };
				}),
			).not.toHaveProperty(bigintError);
		});

		it("should reject a HEAD event stream, which has no body", () => {
			expect(() =>
				// @ts-expect-error - a HEAD response has no body to stream
				new Module().sse("HEAD", "/a", async function* () {
					yield { data: 1 };
				}),
			).toThrow("cannot use HEAD");
		});
	});
});
