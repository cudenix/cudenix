const isWhitespace = (charCode: number): boolean =>
	charCode === 32 || charCode === 9;

const toLowerCase = (charCode: number): number =>
	charCode >= 65 && charCode <= 90 ? charCode + 32 : charCode;

const parseQuality = (header: string, start: number, end: number): number => {
	if (end - start > 5 || start === end) {
		return -1;
	}

	const first = header.charCodeAt(start);

	if (first === 49) {
		for (let i = start + 1; i < end; i++) {
			const charCode = header.charCodeAt(i);

			if (charCode !== (i === start + 1 ? 46 : 48)) {
				return -1;
			}
		}

		return 1;
	}

	if (first !== 48) {
		return -1;
	}

	if (end === start + 1) {
		return 0;
	}

	if (header.charCodeAt(start + 1) !== 46) {
		return -1;
	}

	let value = 0;
	let divisor = 1;

	for (let i = start + 2; i < end; i++) {
		const digit = header.charCodeAt(i) - 48;

		if (digit < 0 || digit > 9) {
			return -1;
		}

		value = value * 10 + digit;
		divisor *= 10;
	}

	return value / divisor;
};

const matchCandidate = (
	header: string,
	start: number,
	end: number,
	candidates: readonly string[],
): number => {
	const length = end - start;

	for (let i = 0; i < candidates.length; i++) {
		const candidate = candidates[i]!;

		if (candidate.length !== length) {
			continue;
		}

		let j = 0;

		while (
			j < length &&
			toLowerCase(header.charCodeAt(start + j)) ===
				candidate.charCodeAt(j)
		) {
			j++;
		}

		if (j === length) {
			return i;
		}
	}

	return -1;
};

export const selectEncoding = <const Candidate extends string>(
	header: string,
	candidates: readonly Candidate[],
): Candidate | undefined => {
	const qualities: number[] = [];
	const { length } = header;

	let wildcard = -1;
	let position = 0;

	for (let i = 0; i < candidates.length; i++) {
		qualities.push(-1);
	}

	while (position < length) {
		while (
			position < length &&
			(isWhitespace(header.charCodeAt(position)) ||
				header.charCodeAt(position) === 44)
		) {
			position++;
		}

		const nameStart = position;

		while (position < length) {
			const charCode = header.charCodeAt(position);

			if (charCode === 44 || charCode === 59 || isWhitespace(charCode)) {
				break;
			}

			position++;
		}

		const nameEnd = position;

		let quality = 1;

		while (position < length && header.charCodeAt(position) !== 44) {
			if (
				header.charCodeAt(position) === 59 ||
				isWhitespace(header.charCodeAt(position))
			) {
				position++;

				continue;
			}

			const parameterStart = position;

			while (
				position < length &&
				header.charCodeAt(position) !== 44 &&
				header.charCodeAt(position) !== 59 &&
				!isWhitespace(header.charCodeAt(position))
			) {
				position++;
			}

			if (
				position - parameterStart >= 2 &&
				toLowerCase(header.charCodeAt(parameterStart)) === 113 &&
				header.charCodeAt(parameterStart + 1) === 61
			) {
				quality = parseQuality(header, parameterStart + 2, position);
			}
		}

		if (nameEnd === nameStart || quality < 0) {
			continue;
		}

		if (nameEnd - nameStart === 1 && header.charCodeAt(nameStart) === 42) {
			wildcard = quality;

			continue;
		}

		const index = matchCandidate(header, nameStart, nameEnd, candidates);

		if (index !== -1) {
			qualities[index] = quality;
		}
	}

	let best: Candidate | undefined;
	let bestQuality = 0;

	for (let i = 0; i < candidates.length; i++) {
		const quality = qualities[i] === -1 ? wildcard : qualities[i]!;

		if (quality > bestQuality) {
			best = candidates[i];
			bestQuality = quality;
		}
	}

	return best;
};
