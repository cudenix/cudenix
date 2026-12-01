import { describe, expectTypeOf, it } from "bun:test";

import type { HasFile } from "@/utils/types/has-file";

describe("HasFile", () => {
	it("should find a file or a list of files in any key, beside unknown values", () => {
		expectTypeOf<HasFile<{ file: File }>>().toEqualTypeOf<true>();
		expectTypeOf<HasFile<{ files?: Blob[] }>>().toEqualTypeOf<true>();
		expectTypeOf<
			HasFile<{ file: File; meta: unknown }>
		>().toEqualTypeOf<true>();
		expectTypeOf<
			HasFile<{ file: File | undefined; name: string }>
		>().toEqualTypeOf<true>();
	});

	it("should not find one in JSON values", () => {
		expectTypeOf<HasFile<{ meta: unknown }>>().toEqualTypeOf<false>();
		expectTypeOf<HasFile<{ name: string }>>().toEqualTypeOf<false>();
		expectTypeOf<HasFile<NonNullable<unknown>>>().toEqualTypeOf<false>();
	});
});
