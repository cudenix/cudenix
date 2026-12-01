import { describe, expectTypeOf, it } from "bun:test";

import type { SchemaInput, SchemaOutput } from "@/utils/types/schema-io";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

type Coerced = StandardSchemaV1<string, number>;

describe("SchemaInput", () => {
	it("should read the input type of a Standard Schema", () => {
		expectTypeOf<SchemaInput<Coerced>>().toEqualTypeOf<string>();
	});

	it("should fall back to unknown without a schema", () => {
		expectTypeOf<SchemaInput<undefined>>().toBeUnknown();
	});

	it("should distribute over a union of schemas", () => {
		expectTypeOf<
			SchemaInput<Coerced | StandardSchemaV1<boolean>>
		>().toEqualTypeOf<boolean | string>();
	});
});

describe("SchemaOutput", () => {
	it("should read the output type of a Standard Schema", () => {
		expectTypeOf<SchemaOutput<Coerced>>().toEqualTypeOf<number>();
	});

	it("should fall back to unknown without a schema", () => {
		expectTypeOf<SchemaOutput<undefined>>().toBeUnknown();
	});

	it("should distribute over a union of schemas", () => {
		expectTypeOf<
			SchemaOutput<Coerced | StandardSchemaV1<boolean>>
		>().toEqualTypeOf<boolean | number>();
	});
});
