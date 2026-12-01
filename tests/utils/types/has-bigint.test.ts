import { describe, expectTypeOf, it } from "bun:test";

import type { HasBigInt } from "@/utils/types/has-bigint";

interface Tree {
	children: Tree[];
	name: string;
}

describe("HasBigInt", () => {
	it("should find a bigint at the top, in a key, an array or deep inside", () => {
		expectTypeOf<HasBigInt<bigint>>().toEqualTypeOf<true>();
		expectTypeOf<HasBigInt<1n>>().toEqualTypeOf<true>();
		expectTypeOf<HasBigInt<{ id: bigint }>>().toEqualTypeOf<true>();
		expectTypeOf<HasBigInt<{ id?: bigint }>>().toEqualTypeOf<true>();
		expectTypeOf<HasBigInt<{ id: bigint }[]>>().toEqualTypeOf<true>();
		expectTypeOf<
			HasBigInt<{ page: { items: readonly { id: bigint }[] } }>
		>().toEqualTypeOf<true>();
		expectTypeOf<true>().toExtend<HasBigInt<[string, bigint]>>();
	});

	it("should leave JSON values, opaque values and recursion alone", () => {
		expectTypeOf<HasBigInt<string>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<{ at: Date }>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<Tree>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<Response>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<Uint8Array>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<() => bigint>>().toEqualTypeOf<false>();
		expectTypeOf<
			HasBigInt<{ toJSON: () => bigint }>
		>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<unknown>>().toEqualTypeOf<false>();
	});

	it("should not take any, at the top or nested, for a bigint", () => {
		expectTypeOf<HasBigInt<any>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<{ row: any }>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<any[]>>().toEqualTypeOf<false>();
		expectTypeOf<HasBigInt<Record<string, any>>>().toEqualTypeOf<false>();
	});

	it("should stop looking after eight levels", () => {
		expectTypeOf<
			HasBigInt<{ a: { b: { c: { d: { e: { f: { g: bigint } } } } } } }>
		>().toEqualTypeOf<true>();
		expectTypeOf<
			HasBigInt<{
				a: { b: { c: { d: { e: { f: { g: { h: bigint } } } } } } };
			}>
		>().toEqualTypeOf<false>();
	});
});
