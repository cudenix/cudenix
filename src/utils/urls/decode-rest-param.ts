import { percentDecode } from "@/utils/encodings/percent-decode";
import { isDotSegment } from "@/utils/urls/is-dot-segment";

const UNSAFE_ESCAPE = /%(?:2f|5c|00)/iu;

export const decodeRestParam = (value: string): string[] | undefined => {
	const { length } = value;

	let hasEscape = false;
	let previous = 47;

	// Bun hands the raw target as the url when Host is missing or invalid, so a dot segment can arrive unnormalized
	for (let i = 0; i < length; i++) {
		const charCode = value.charCodeAt(i);

		if (charCode === 37) {
			hasEscape = true;
		} else if (charCode === 46 && previous === 47) {
			const next = i + 1 === length ? 47 : value.charCodeAt(i + 1);

			if (
				next === 47 ||
				(next === 46 &&
					(i + 2 === length || value.charCodeAt(i + 2) === 47))
			) {
				return undefined;
			}
		}

		previous = charCode;
	}

	const segments = value.split("/");

	if (!hasEscape) {
		return segments;
	}

	if (UNSAFE_ESCAPE.test(value)) {
		return undefined;
	}

	const decoded = segments.map((segment) => percentDecode(segment));

	for (let i = 0; i < decoded.length; i++) {
		if (isDotSegment(decoded[i]!)) {
			return undefined;
		}
	}

	return decoded;
};
