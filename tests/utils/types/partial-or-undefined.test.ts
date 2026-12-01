import { describe, expectTypeOf, it } from "bun:test";

import type { PartialOrUndefined } from "@/utils/types/partial-or-undefined";

interface Options {
	readonly port: number;
	reusePort?: boolean;
}

describe("PartialOrUndefined", () => {
	it("should make every key optional and accept undefined for each", () => {
		expectTypeOf<PartialOrUndefined<Options>>().toEqualTypeOf<{
			readonly port?: number | undefined;
			reusePort?: boolean | undefined;
		}>();
		expectTypeOf<{ port: undefined; reusePort: undefined }>().toExtend<
			PartialOrUndefined<Options>
		>();
		expectTypeOf<NonNullable<unknown>>().toExtend<
			PartialOrUndefined<Options>
		>();
	});

	it("should map each member of a union", () => {
		expectTypeOf<
			PartialOrUndefined<{ port: number } | { unix: string }>
		>().toEqualTypeOf<
			{ port?: number | undefined } | { unix?: string | undefined }
		>();
	});
});
