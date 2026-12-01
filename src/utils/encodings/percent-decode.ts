import { HEX_VALUES } from "@/utils/encodings/hex-values";

// decodeURIComponent costs about 25 ns up front, more than the tolerant loop spends on a shorter tail
const NATIVE_DECODE_MIN_LENGTH = 18;
const NATIVE_DECODE_MIN_MIXED_LENGTH = 32;
const NATIVE_DECODE_MIN_TWO_BYTE_LENGTH = 28;
const NATIVE_DECODE_MIXED_ESCAPES = 6;
const NATIVE_DECODE_MIXED_PREFIX = 16;
const NATIVE_DECODE_MIXED_SUFFIX = 12;
const NATIVE_DECODE_MIXED_WINDOW = 32;
// ns model: decodeURIComponent pays a fixed cost up front, the tolerant loop pays per escape and per literal run
const NATIVE_FIXED_COST = 5;
const NON_ASCII_LEAD_NIBBLE = 8;
const THREE_BYTE_LEAD_NIBBLE = 14;
const TOLERANT_ESCAPE_COST = 5;
const TOLERANT_RUN_COST = 13;
const TWO_BYTE_LEAD_NIBBLE = 12;

const isDenseAtBothEnds = (
	value: string,
	firstPercentIndex: number,
	nextPercentIndex: number,
	leadEscapes: number,
): boolean => {
	const windowEnd = firstPercentIndex + NATIVE_DECODE_MIXED_WINDOW;

	let escapeCount = leadEscapes;
	let probeIndex = nextPercentIndex;

	while (probeIndex !== -1 && probeIndex < windowEnd) {
		escapeCount++;

		if (escapeCount >= NATIVE_DECODE_MIXED_ESCAPES) {
			const { length } = value;
			const lastPercentIndex = value.lastIndexOf("%");

			return (
				lastPercentIndex >= length - NATIVE_DECODE_MIXED_SUFFIX &&
				lastPercentIndex + 2 < length
			);
		}

		probeIndex = value.indexOf("%", probeIndex + 3);
	}

	return false;
};

// Bun.CookieMap takes the two bytes after "%" from the UTF-8 encoding, so the rest of a cut character decodes as lone bytes
const utf8ByteLength = (value: string, index: number): number => {
	const charCode = value.charCodeAt(index);

	if (charCode < 2048) {
		return 2;
	}

	if (charCode < 55_296 || charCode > 56_319 || index + 1 === value.length) {
		return 3;
	}

	const lowCharCode = value.charCodeAt(index + 1);

	return lowCharCode >= 56_320 && lowCharCode <= 57_343 ? 4 : 3;
};

export const percentDecode = (value: string): string => {
	const firstPercentIndex = value.indexOf("%");

	if (firstPercentIndex === -1) {
		return value;
	}

	const { length } = value;

	const tailLength = length - firstPercentIndex;

	let isNative = false;
	let probedFrom = -1;
	let probedIndex = -1;

	if (tailLength >= NATIVE_DECODE_MIN_LENGTH) {
		probedFrom = firstPercentIndex + 3;

		if (value.charCodeAt(probedFrom) === 37) {
			const leadCharCode = value.charCodeAt(firstPercentIndex + 1);
			const leadNibble =
				leadCharCode < 256 ? HEX_VALUES[leadCharCode]! : -1;

			probedIndex = probedFrom;

			if (
				leadNibble >=
					(tailLength >= NATIVE_DECODE_MIN_TWO_BYTE_LENGTH
						? NON_ASCII_LEAD_NIBBLE
						: THREE_BYTE_LEAD_NIBBLE) &&
				value.charCodeAt(firstPercentIndex + 6) === 37 &&
				// the last escape may sit up to four literal chars before the end
				(value.charCodeAt(length - 3) === 37 ||
					value.charCodeAt(length - 4) === 37 ||
					value.charCodeAt(length - 5) === 37 ||
					value.charCodeAt(length - 6) === 37 ||
					value.charCodeAt(length - 7) === 37)
			) {
				isNative = true;
			} else if (leadNibble >= TWO_BYTE_LEAD_NIBBLE) {
				// a multi-byte lead brings its continuation escapes, so the next unit starts after them
				probedFrom =
					firstPercentIndex +
					(leadNibble < THREE_BYTE_LEAD_NIBBLE
						? 6
						: leadNibble === THREE_BYTE_LEAD_NIBBLE
							? 9
							: 12);
				probedIndex =
					value.charCodeAt(probedFrom) === 37
						? probedFrom
						: value.indexOf("%", probedFrom);
			}
		} else {
			probedIndex = value.indexOf("%", probedFrom);
		}

		if (!isNative && probedIndex !== -1) {
			const gap = probedIndex - probedFrom;
			const rest = length - probedIndex - 3;

			isNative =
				rest >= 0 &&
				(gap > 0 ? TOLERANT_RUN_COST - gap : TOLERANT_ESCAPE_COST) +
					(rest > 0
						? TOLERANT_RUN_COST - rest
						: TOLERANT_ESCAPE_COST) >=
					NATIVE_FIXED_COST + firstPercentIndex;

			if (
				!isNative &&
				tailLength >= NATIVE_DECODE_MIN_MIXED_LENGTH &&
				firstPercentIndex < NATIVE_DECODE_MIXED_PREFIX
			) {
				isNative = isDenseAtBothEnds(
					value,
					firstPercentIndex,
					probedIndex,
					(probedFrom - firstPercentIndex) / 3,
				);
			}
		}
	}

	if (isNative) {
		try {
			return decodeURIComponent(value);
		} catch {
			// malformed escapes take the tolerant decoder below
		}
	}

	let decoded = value.slice(0, firstPercentIndex);
	let i = firstPercentIndex;

	while (i < length) {
		if (value.charCodeAt(i) !== 37) {
			const nextPercentIndex =
				i === probedFrom ? probedIndex : value.indexOf("%", i);
			const runEnd = nextPercentIndex === -1 ? length : nextPercentIndex;

			if (runEnd - i > 2) {
				decoded += value.slice(i, runEnd);
				i = runEnd;
			} else {
				while (i < runEnd) {
					decoded += value[i];
					i++;
				}
			}

			if (nextPercentIndex === -1) {
				break;
			}

			continue;
		}

		if (i + 2 >= length) {
			if (i + 1 === length || value.charCodeAt(i + 1) < 128) {
				decoded += "�";
				i++;

				continue;
			}

			decoded += "�".repeat(utf8ByteLength(value, i + 1) - 1);
			i += 2;

			continue;
		}

		// char codes above 255 are never hex digits
		const highCharCode = value.charCodeAt(i + 1);
		const highNibble = highCharCode < 256 ? HEX_VALUES[highCharCode]! : -1;
		const lowCharCode = value.charCodeAt(i + 2);
		const lowNibble = lowCharCode < 256 ? HEX_VALUES[lowCharCode]! : -1;

		if (highNibble === -1 || lowNibble === -1) {
			if (highCharCode < 128 && lowCharCode < 128) {
				decoded += "�";
				i += 3;

				continue;
			}

			const cutOffset = highCharCode > 127 ? 1 : 2;
			const byteLength = utf8ByteLength(value, i + cutOffset);

			decoded += "�".repeat(byteLength + cutOffset - 2);
			i += byteLength === 4 ? cutOffset + 2 : cutOffset + 1;

			continue;
		}

		i += 3;

		if (highNibble < 8) {
			decoded += String.fromCharCode(highNibble * 16 + lowNibble);

			continue;
		}

		let codePoint: number;
		let minimumCodePoint: number;
		let missing: number;

		if (highNibble === 12 || highNibble === 13) {
			codePoint = (highNibble - 12) * 16 + lowNibble;
			minimumCodePoint = 128;
			missing = 1;
		} else if (highNibble === 14) {
			codePoint = lowNibble;
			minimumCodePoint = 2048;
			missing = 2;
		} else if (highNibble === 15 && lowNibble < 8) {
			codePoint = lowNibble;
			minimumCodePoint = 65_536;
			missing = 3;
		} else {
			decoded += "�";

			continue;
		}

		while (missing > 0 && i + 2 < length && value.charCodeAt(i) === 37) {
			const continuationHighCharCode = value.charCodeAt(i + 1);
			const continuationHighNibble =
				continuationHighCharCode < 256
					? HEX_VALUES[continuationHighCharCode]!
					: -1;

			if (continuationHighNibble < 8 || continuationHighNibble > 11) {
				break;
			}

			const continuationLowCharCode = value.charCodeAt(i + 2);
			const continuationLowNibble =
				continuationLowCharCode < 256
					? HEX_VALUES[continuationLowCharCode]!
					: -1;

			if (continuationLowNibble === -1) {
				break;
			}

			codePoint =
				codePoint * 64 +
				(continuationHighNibble - 8) * 16 +
				continuationLowNibble;
			missing--;
			i += 3;
		}

		decoded +=
			missing !== 0 ||
			codePoint < minimumCodePoint ||
			codePoint > 1_114_111 ||
			(codePoint >= 55_296 && codePoint <= 57_343)
				? "�"
				: String.fromCodePoint(codePoint);
	}

	return decoded;
};
