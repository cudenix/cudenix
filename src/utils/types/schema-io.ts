import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

export type SchemaInput<Schema> = Schema extends StandardSchemaV1
	? StandardSchemaV1.InferInput<Schema>
	: unknown;

export type SchemaOutput<Schema> = Schema extends StandardSchemaV1
	? StandardSchemaV1.InferOutput<Schema>
	: unknown;
