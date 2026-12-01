import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

export const readStandard = (
	value: unknown,
): StandardSchemaV1.Props | undefined => {
	if (
		(typeof value !== "object" && typeof value !== "function") ||
		value === null
	) {
		return undefined;
	}

	const standard = (value as Partial<StandardSchemaV1>)["~standard"];

	return typeof standard?.validate === "function" ? standard : undefined;
};
