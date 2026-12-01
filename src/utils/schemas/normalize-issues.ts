import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

export interface ValidationIssue {
	message: string;
	path: (number | string)[];
}

const MAX_ISSUES = 64;

const MAX_LENGTH = 65_536;

export const normalizeIssues = (
	issues: readonly StandardSchemaV1.Issue[],
): ValidationIssue[] => {
	const normalized: ValidationIssue[] = [];
	const count = issues.length < MAX_ISSUES ? issues.length : MAX_ISSUES;

	let length = 0;

	for (let i = 0; i < count && length < MAX_LENGTH; i++) {
		const { message, path } = issues[i]!;
		const segments: (number | string)[] = [];

		length += message.length;

		if (path !== undefined) {
			for (let j = 0; j < path.length; j++) {
				const segment = path[j]!;
				const key = typeof segment === "object" ? segment.key : segment;

				if (typeof key === "string") {
					length += key.length;
					segments.push(key);
				} else {
					segments.push(typeof key === "symbol" ? String(key) : key);
				}
			}
		}

		normalized.push({ message, path: segments });
	}

	return normalized;
};
