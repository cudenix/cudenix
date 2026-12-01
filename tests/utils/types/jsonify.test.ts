import { describe, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import type { Jsonify, JsonifyElement } from "@/utils/types/jsonify";

interface Account {
	balance: () => number;
	readonly id: string;
	opened: Date;
}

class HttpError extends Error {
	readonly code = "E_TAKEN";
}

describe("Jsonify", () => {
	it("should follow toJSON, as Date does", () => {
		expectTypeOf<Jsonify<Date>>().toEqualTypeOf<string>();
		expectTypeOf<Jsonify<{ toJSON: () => { a: Date } }>>().toEqualTypeOf<{
			a: string;
		}>();
	});

	it("should keep a toJSON that returns its own type", () => {
		interface Self {
			toJSON: () => Self;
		}

		expectTypeOf<Jsonify<Self>>().toEqualTypeOf<Self>();
	});

	it("should keep primitives and null", () => {
		expectTypeOf<Jsonify<"a">>().toEqualTypeOf<"a">();
		expectTypeOf<Jsonify<number>>().toEqualTypeOf<number>();
		expectTypeOf<Jsonify<boolean>>().toEqualTypeOf<boolean>();
		expectTypeOf<Jsonify<null>>().toEqualTypeOf<null>();
	});

	it("should turn array elements that JSON drops into null", () => {
		expectTypeOf<Jsonify<(Date | undefined)[]>>().toEqualTypeOf<
			(null | string)[]
		>();
		expectTypeOf<Jsonify<(() => void)[]>>().toEqualTypeOf<null[]>();
		expectTypeOf<Jsonify<symbol[]>>().toEqualTypeOf<null[]>();
	});

	it("should map tuples element by element and drop readonly", () => {
		expectTypeOf<Jsonify<readonly [1, Date, undefined]>>().toEqualTypeOf<
			[1, string, null]
		>();
	});

	it("should turn maps, sets and array buffers into empty objects", () => {
		expectTypeOf<Jsonify<Map<string, number>>>().toEqualTypeOf<
			Record<string, never>
		>();
		expectTypeOf<Jsonify<Set<string>>>().toEqualTypeOf<
			Record<string, never>
		>();
		expectTypeOf<Jsonify<ArrayBuffer>>().toEqualTypeOf<
			Record<string, never>
		>();
	});

	it("should turn typed arrays into index records", () => {
		expectTypeOf<Jsonify<Uint8Array>>().toEqualTypeOf<
			Record<string, number>
		>();
	});

	it("should make bigint, functions, symbols and undefined unrepresentable at the top level", () => {
		expectTypeOf<Jsonify<bigint>>().toBeNever();
		expectTypeOf<Jsonify<() => void>>().toBeNever();
		expectTypeOf<Jsonify<symbol>>().toBeNever();
		expectTypeOf<Jsonify<undefined>>().toBeNever();
	});

	it("should keep unknown and any as unknown", () => {
		expectTypeOf<Jsonify<unknown>>().toBeUnknown();
		expectTypeOf<Jsonify<any>>().toBeUnknown();
		expectTypeOf<Jsonify<{ a: unknown }>>().toEqualTypeOf<{ a: unknown }>();
	});

	it("should drop symbol keys and keys that can only hold dropped values", () => {
		const key = Symbol("key");

		expectTypeOf<
			Jsonify<{ a: 1; b: undefined; c: () => void; [key]: 1 }>
		>().toEqualTypeOf<{ a: 1 }>();
	});

	it("should keep a bigint key as never, since JSON.stringify throws on it", () => {
		expectTypeOf<Jsonify<{ a: 1; d: bigint }>>().toEqualTypeOf<{
			a: 1;
			d: never;
		}>();
		expectTypeOf<Jsonify<bigint[]>>().toEqualTypeOf<never[]>();
	});

	it("should keep a key that may hold a dropped value, with undefined in its value", () => {
		expectTypeOf<
			Jsonify<{ a: Date | undefined; b: (() => void) | number }>
		>().toEqualTypeOf<{ a: string | undefined; b: number | undefined }>();
	});

	it("should drop readonly and recurse into nested objects", () => {
		expectTypeOf<
			Jsonify<{ readonly a: { readonly at: Date }[] }>
		>().toEqualTypeOf<{ a: { at: string }[] }>();
	});

	it("should drop the methods of a class-like object", () => {
		expectTypeOf<Jsonify<Account>>().toEqualTypeOf<{
			id: string;
			opened: string;
		}>();
	});

	it("should type an Error as the own fields JSON keeps, which drops message, name and stack", () => {
		expectTypeOf<Jsonify<Error>>().toEqualTypeOf<NonNullable<unknown>>();
		expectTypeOf<Jsonify<TypeError>>().toEqualTypeOf<
			NonNullable<unknown>
		>();
		expectTypeOf<Jsonify<HttpError>>().toEqualTypeOf<{ code: "E_TAKEN" }>();
		expectTypeOf<Jsonify<{ last: Error }>>().toEqualTypeOf<{
			last: NonNullable<unknown>;
		}>();
	});

	it("should type a nested Blob or File as an empty object", () => {
		expectTypeOf<
			Jsonify<{ avatar: File; file: Blob; files: Blob[] }>
		>().toEqualTypeOf<{
			avatar: Record<string, never>;
			file: Record<string, never>;
			files: Record<string, never>[];
		}>();
	});

	it("should give the client the fields of a failed error reply", () => {
		const api = client(
			new Cudenix(
				new Module().route("GET", "/error", () =>
					fail(new HttpError("taken"), { status: 409 }),
				),
			),
		);

		expectTypeOf<
			Extract<
				Awaited<ReturnType<(typeof api)["error"]["get"]>>,
				{ status: 409 }
			>["content"]
		>().toEqualTypeOf<{ code: "E_TAKEN" }>();
	});

	it("should distribute over unions", () => {
		expectTypeOf<Jsonify<{ a: 1 } | Date>>().toEqualTypeOf<
			{ a: 1 } | string
		>();
	});
});

describe("JsonifyElement", () => {
	it("should turn dropped values into null and jsonify the rest", () => {
		expectTypeOf<JsonifyElement<undefined>>().toEqualTypeOf<null>();
		expectTypeOf<JsonifyElement<bigint>>().toBeNever();
		expectTypeOf<JsonifyElement<Date>>().toEqualTypeOf<string>();
	});
});
