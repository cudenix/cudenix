import { encodePathLiteral } from "@/utils/paths/encode-path-literal";

const PERCENT_ESCAPE = /%[\dA-F]{2}/gu;

const coverSegment = (segment: string): string[] => {
	if (segment.startsWith(":")) {
		return [`/${segment.endsWith("?") ? segment.slice(0, -1) : segment}`];
	}

	const upper = `/${encodePathLiteral(segment)}`;
	const lower = upper.replaceAll(PERCENT_ESCAPE, (escape) =>
		escape.toLowerCase(),
	);

	return upper === lower ? [upper] : [upper, lower];
};

export const isPatternSegment = (segment: string): boolean =>
	segment.startsWith("*") || segment.indexOf(":") > 0;

export const coverKeys = (path: string): string[] => {
	const segments = path.split("/");

	let keys = [""];

	for (let i = 1; i < segments.length; i++) {
		const segment = segments[i]!;
		const isOptional = segment.endsWith("?");

		// Bun reads a ":" inside a segment as a param and a leading "*" as a wildcard, so the cover closes there and catches more, never less
		if (segment.startsWith("...") || isPatternSegment(segment)) {
			const wildcards = keys.map((key) => `${key}/*`);

			return isOptional
				? [...keys.map((key) => key || "/"), ...wildcards]
				: wildcards;
		}

		const pieces = coverSegment(segment);
		const next = keys.flatMap((key) => pieces.map((piece) => key + piece));

		keys = isOptional ? [...keys, ...next] : next;
	}

	return keys.map((key) => key || "/");
};
