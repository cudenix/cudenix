import { describe, expect, expectTypeOf, it } from "bun:test";

import { Module } from "@/core/module";
import { fail, ok, Reply } from "@/core/reply";

// oxlint-disable-next-line typescript/no-unsafe-assignment -- an untyped content is the subject
const anyValue: any = JSON.parse("1");

declare const flag: boolean;

const okMaybe = (maybe: null | string) => ok(maybe);
const failEither = () => fail("missing", { status: flag ? 409 : 404 });
const okEither = () => ok("x", { status: flag ? 201 : 202 });

describe("core/reply types", () => {
	describe("ok", () => {
		it("should default to 200 and keep the content literal", () => {
			expectTypeOf(ok({ id: 1 })).toEqualTypeOf<
				Reply<{ readonly id: 1 }>
			>();
		});

		it("should default an empty reply to 204", () => {
			expectTypeOf(ok(null)).toEqualTypeOf<Reply<null, 204>>();
			expectTypeOf(ok(undefined)).toEqualTypeOf<Reply<undefined, 204>>();
		});

		it("should type content that may be empty with both default statuses", () => {
			expectTypeOf(okMaybe).returns.toEqualTypeOf<
				Reply<null | string, 200 | 204>
			>();
		});

		it("should keep an explicit success status", () => {
			expectTypeOf(ok("x", { status: 201 })).toEqualTypeOf<
				Reply<"x", 201>
			>();
			expectTypeOf(ok(null, { status: 303 })).toEqualTypeOf<
				Reply<null, 303>
			>();
			expectTypeOf(ok(null, { status: 304 })).toEqualTypeOf<
				Reply<null, 304>
			>();
		});

		it("should take the status and success of a Response reply from the Response", () => {
			expectTypeOf(ok(new Response())).toEqualTypeOf<
				Reply<Response, number, boolean>
			>();
			expectTypeOf(ok(() => new Response()).status).toBeNumber();
			expectTypeOf(
				ok(async () => new Response()).success,
			).toEqualTypeOf<boolean>();
		});

		it("should resolve deferred content to what the factory returns", () => {
			expectTypeOf(ok(() => ({ id: 1 })).content).toEqualTypeOf<{
				id: number;
			}>();
			expectTypeOf(ok(async () => ({ id: 1 })).content).toEqualTypeOf<{
				id: number;
			}>();
		});

		it("should check the options of deferred content against what it produces", () => {
			expectTypeOf(
				ok(() => null, { status: 204 }).status,
			).toEqualTypeOf<204>();
			expectTypeOf(
				ok(async () => undefined, { status: 205 }).status,
			).toEqualTypeOf<205>();
			// @ts-expect-error - a deferred Response keeps the status of the Response
			ok(() => new Response("x", { status: 418 }), { status: 201 });
			// @ts-expect-error - deferred content on a 204 reply
			ok(() => ({ a: 1 }), { status: 204 });
		});

		it("should reject a status outside 2xx and 3xx", () => {
			// @ts-expect-error - 500 is an error status
			ok("x", { status: 500 });
			// @ts-expect-error - 1xx is not a reply status
			ok("x", { status: 101 });
			// @ts-expect-error - 2000 is not a status
			ok("x", { status: 2000 });
		});

		it("should reject content on a 204, 205 or 304 reply", () => {
			// @ts-expect-error - a 204 reply carries no content
			ok({ a: 1 }, { status: 204 });
			// @ts-expect-error - a 205 reply carries no content
			ok("x", { status: 205 });
			// @ts-expect-error - a 304 reply carries no content
			ok("x", { status: 304 });
		});

		it("should reject a promise as content", () => {
			// @ts-expect-error - the content must be awaited first
			ok(Promise.resolve(1));
		});

		it("should reject options on a Response reply", () => {
			// @ts-expect-error - a Response keeps its own status
			ok(new Response(), { status: 201 });
		});
	});

	describe("fail", () => {
		it("should reject a Response, whose own status decides success", () => {
			// @ts-expect-error - return a Response with ok()
			fail(new Response("x", { status: 404 }));
			// @ts-expect-error - return a Response with ok()
			fail(new Response("x"), { status: 404 });
			// @ts-expect-error - return a Response with ok()
			fail(async () => new Response("x"));
		});

		it("should accept content that only throws or is untyped", () => {
			expectTypeOf(
				fail(() => {
					throw new Error("x");
				}),
			).toEqualTypeOf<Reply<() => never, 400, false>>();
			expectTypeOf(
				fail(JSON.parse("1") as unknown).status,
			).toEqualTypeOf<400>();
		});

		it("should default to 400 and keep the content literal", () => {
			expectTypeOf(fail("bad")).toEqualTypeOf<Reply<"bad", 400, false>>();
		});

		it("should keep an explicit error status without content", () => {
			expectTypeOf(fail(undefined, { status: 401 })).toEqualTypeOf<
				Reply<undefined, 401, false>
			>();
		});

		it("should reject a success status", () => {
			// @ts-expect-error - 200 is a success status
			fail("x", { status: 200 });
		});

		it("should reject a promise as content", () => {
			// @ts-expect-error - the content must be awaited first
			fail(Promise.resolve(1));
		});
	});

	describe("conditional status", () => {
		it("should keep a conditional status narrow in a reply, a route and a store", () => {
			expectTypeOf(failEither).returns.toEqualTypeOf<
				Reply<"missing", 404 | 409, false>
			>();
			expectTypeOf(okEither).returns.toEqualTypeOf<
				Reply<"x", 201 | 202>
			>();

			const module = new Module()
				.store(() =>
					flag
						? { user: "u" }
						: fail("denied", { status: flag ? 401 : 403 }),
				)
				.route("GET", "/names/:name", () =>
					fail("missing", { status: flag ? 409 : 404 }),
				)
				.route("GET", "/user", ({ store }) =>
					flag
						? ok(store.user, { status: flag ? 200 : 203 })
						: fail("gone", { status: 410 }),
				);

			type Routes = NonNullable<(typeof module)["~routes"]>;

			expectTypeOf<
				Routes["names"][":name"]["get"]["response"]
			>().toEqualTypeOf<
				| Reply<"denied", 401 | 403, false>
				| Reply<"missing", 404 | 409, false>
			>();
			expectTypeOf<Routes["user"]["get"]["response"]>().toEqualTypeOf<
				| Reply<"denied", 401 | 403, false>
				| Reply<"gone", 410, false>
				| Reply<string, 200 | 203>
			>();
		});
	});

	describe("Reply", () => {
		it("should not be constructible, so success always follows status", () => {
			expectTypeOf<typeof Reply>().not.toExtend<
				new (...args: never[]) => unknown
			>();
			// @ts-expect-error - new Reply(...) does not compile; replies come from ok() and fail()
			expectTypeOf<InstanceType<typeof Reply>>();
		});

		it("should narrow an unknown value to a reply with instanceof", () => {
			const value: unknown = ok("x");

			if (value instanceof Reply) {
				expectTypeOf(value).toEqualTypeOf<
					Reply<unknown, number, boolean>
				>();
			}

			expect(value).toBeInstanceOf(Reply);
		});

		it("should narrow a staged value out of a union with instanceof", () => {
			const staged = ok("x") as ReadableStream | Reply<"x">;

			if (staged instanceof Reply) {
				expectTypeOf(staged).toEqualTypeOf<Reply<"x">>();
			} else {
				expectTypeOf(staged).toEqualTypeOf<ReadableStream>();
			}

			expectTypeOf(Reply.prototype).toEqualTypeOf<
				Reply<unknown, number, boolean>
			>();
		});

		it("should keep every field read-only", () => {
			const reply = ok("x");

			// @ts-expect-error - content is read-only
			reply.content = "y";
			// @ts-expect-error - status is read-only
			reply.status = 200;
			// @ts-expect-error - success is read-only
			reply.success = true;
		});
	});

	describe("loose content", () => {
		it("should accept a status for content typed any", () => {
			// oxlint-disable-next-line typescript/no-unsafe-argument -- an untyped content is the subject
			const created = ok(anyValue, { status: 201 });
			// oxlint-disable-next-line typescript/no-unsafe-argument -- an untyped content is the subject
			const teapot = fail(anyValue, { status: 418 });
			// oxlint-disable-next-line typescript/no-unsafe-argument -- an untyped content is the subject
			const empty = ok(anyValue, { status: 204 });

			expectTypeOf(created.status).toEqualTypeOf<201>();
			expectTypeOf(teapot.status).toEqualTypeOf<418>();
			expectTypeOf(empty.status).toEqualTypeOf<204>();
		});
	});

	describe("nested reply", () => {
		it("should reject a reply as the content of another reply", () => {
			// @ts-expect-error - a reply cannot be the content of another reply
			ok(fail("nope", { status: 404 }));
			// @ts-expect-error - a reply cannot be the content of another reply
			ok(() => fail("nope", { status: 404 }));
			// @ts-expect-error - a reply cannot be the content of another reply
			fail(ok("yes"), { status: 409 });
		});
	});

	describe("stream", () => {
		it("should reject a stream whose chunks are not strings or bytes", () => {
			// @ts-expect-error - a stream reply yields strings or bytes
			ok(new ReadableStream<{ a: number }>());
			// @ts-expect-error - a stream reply yields strings or bytes
			ok(() =>
				(async function* () {
					yield { a: 1 };
				})(),
			);
			// @ts-expect-error - a stream reply yields strings or bytes
			fail(new ReadableStream<number>(), { status: 500 });
		});

		it("should reject a sync iterator, which JSON sends as an empty object", () => {
			const generated = (function* () {
				yield "a";
			})();

			// @ts-expect-error - a sync iterator is not JSON
			ok(generated);
			// @ts-expect-error - a sync iterator is not JSON
			ok(new Map([["a", 1]]).values());
			// @ts-expect-error - a sync iterator is not JSON
			ok(() => [1, 2].values());
			// @ts-expect-error - a sync iterator is not JSON
			fail(new Set(["a"]).keys(), { status: 409 });
			expectTypeOf(ok([1, 2]).status).toEqualTypeOf<200>();
			expectTypeOf(ok(new Set(["a"])).status).toEqualTypeOf<200>();
			expectTypeOf(ok({ next: 1 }).status).toEqualTypeOf<200>();
		});

		it("should accept a stream of strings, bytes or untyped chunks", () => {
			ok(new ReadableStream<Uint8Array>());
			ok(new ReadableStream());
			ok(new ReadableStream<ArrayBuffer | string>());
			ok(
				(async function* () {
					yield "a";
				})(),
			);
			expectTypeOf(
				ok(
					(async function* () {
						yield new Uint8Array(1);
					})(),
				).status,
			).toEqualTypeOf<200>();
		});
	});

	describe("bigint", () => {
		it("should reject a bigint anywhere in the content, which JSON cannot carry", () => {
			const rows = [{ id: 1n, name: "a" }];

			// @ts-expect-error - a bigint is not JSON
			ok(1n);
			// @ts-expect-error - a bigint is not JSON
			ok({ id: 1n });
			// @ts-expect-error - a bigint is not JSON
			ok(rows);
			// @ts-expect-error - a bigint is not JSON
			ok({ page: { items: rows } });
			// @ts-expect-error - a bigint is not JSON
			fail({ id: 1n }, { status: 409 });
			// @ts-expect-error - a bigint is not JSON
			ok(() => ({ id: 1n }));
		});

		it("should accept JSON content, recursive types, dates, responses and bytes", () => {
			interface Tree {
				children: Tree[];
				name: string;
			}

			const tree: Tree = { children: [], name: "root" };

			expectTypeOf(ok(tree)).toEqualTypeOf<Reply<Tree>>();
			expectTypeOf(ok({ at: new Date(0) }).status).toEqualTypeOf<200>();
			expectTypeOf(ok(new Response("x")).status).toBeNumber();
			expectTypeOf(ok(new Uint8Array(1)).status).toEqualTypeOf<200>();
			expectTypeOf(ok({ id: String(1n) }).status).toEqualTypeOf<200>();
			expectTypeOf(ok(new BigInt64Array(2)).status).toEqualTypeOf<200>();
			expectTypeOf(
				ok({ n: 1n, toJSON: (): string => "1" }).status,
			).toEqualTypeOf<200>();
		});

		it("should accept any nested in the content, as rows from Bun.sql or JSON.parse", () => {
			// oxlint-disable-next-line typescript/no-unsafe-assignment -- an untyped row is the subject
			expectTypeOf(ok({ row: anyValue }).status).toEqualTypeOf<200>();
			expectTypeOf(ok([anyValue]).status).toEqualTypeOf<200>();
			expectTypeOf(
				fail({} as Record<string, any>, { status: 500 }).status,
			).toEqualTypeOf<500>();
		});
	});
});
