import { describe, expectTypeOf, it } from "bun:test";

import type { IntersectOrMerge } from "@/utils/types/intersect-or-merge";
import type { Merge } from "@/utils/types/merge";

declare const marker: unique symbol;

describe("IntersectOrMerge", () => {
	it("should intersect two operands whose string keys are disjoint", () => {
		expectTypeOf<
			IntersectOrMerge<{ a: 1; b?: 2 }, { readonly c: 3 }>
		>().toEqualTypeOf<{ a: 1; b?: 2 } & { readonly c: 3 }>();
	});

	it("should return the other operand when one has no keys", () => {
		expectTypeOf<
			IntersectOrMerge<NonNullable<unknown>, { a: 1 }>
		>().toEqualTypeOf<{ a: 1 }>();
	});

	it("should merge when a key repeats, letting the second operand win", () => {
		expectTypeOf<
			IntersectOrMerge<{ a: 1; b: 2 }, { a: "a" }>
		>().toEqualTypeOf<Merge<{ a: 1; b: 2 }, { a: "a" }>>();
		expectTypeOf<
			IntersectOrMerge<{ a: 1; b: 2 }, { a: "a" }>["a"]
		>().toEqualTypeOf<"a">();
	});

	it("should merge when a key is a number or a symbol", () => {
		expectTypeOf<IntersectOrMerge<{ 1: "one" }, { a: 1 }>>().toEqualTypeOf<
			Merge<{ 1: "one" }, { a: 1 }>
		>();
		expectTypeOf<
			IntersectOrMerge<{ a: 1 }, { [marker]: 1 }>
		>().toEqualTypeOf<Merge<{ a: 1 }, { [marker]: 1 }>>();
	});

	it("should distribute a union operand like Merge", () => {
		expectTypeOf<
			IntersectOrMerge<{ a: 1 }, { b: 2 } | { c: 3 }>
		>().toEqualTypeOf<({ a: 1 } & { b: 2 }) | ({ a: 1 } & { c: 3 })>();
	});
});
