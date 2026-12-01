const ASTERISK = 42;
const COMMA = 44;
const QUOTE = 34;
const WEAK_PREFIX = "W/";

const isWhitespace = (charCode: number): boolean =>
	charCode === 32 || charCode === 9;

const skipLeading = (value: string, start: number, end: number): number => {
	while (start < end && isWhitespace(value.charCodeAt(start))) {
		start++;
	}

	return start;
};

const skipTrailing = (value: string, start: number, end: number): number => {
	while (end > start && isWhitespace(value.charCodeAt(end - 1))) {
		end--;
	}

	return end;
};

const opaqueOf = (value: string, start: number, end: number): string => {
	const first = skipLeading(value, start, end);
	const last = skipTrailing(value, first, end);

	if (
		last - first > 1 &&
		value.charCodeAt(first) === QUOTE &&
		value.charCodeAt(last - 1) === QUOTE
	) {
		return value.slice(first + 1, last - 1);
	}

	return value.slice(first, last);
};

const isWildcard = (field: string): boolean => {
	const start = skipLeading(field, 0, field.length);

	return (
		field.charCodeAt(start) === ASTERISK &&
		skipTrailing(field, start, field.length) === start + 1
	);
};

const matchesMember = (
	field: string,
	start: number,
	end: number,
	opaque: string,
	isWeak: boolean,
): boolean => {
	let first = skipLeading(field, start, end);

	if (field.startsWith(WEAK_PREFIX, first)) {
		if (!isWeak) {
			return false;
		}

		first += WEAK_PREFIX.length;
	}

	first = skipLeading(field, first, end);

	let last = skipTrailing(field, first, end);

	if (
		last - first > 1 &&
		field.charCodeAt(first) === QUOTE &&
		field.charCodeAt(last - 1) === QUOTE
	) {
		first++;
		last--;
	}

	return last - first === opaque.length && field.startsWith(opaque, first);
};

export const matchesEntityTag = (
	field: string,
	etag: string | undefined,
	isWeak: boolean,
): boolean => {
	// a client sends back the tag it got; a comma or a leading space would make it parse otherwise
	if (
		field === etag &&
		!isWhitespace(etag.charCodeAt(0)) &&
		!etag.includes(",")
	) {
		return isWeak || !etag.startsWith(WEAK_PREFIX);
	}

	if (isWildcard(field)) {
		return true;
	}

	if (etag === undefined) {
		return false;
	}

	const isWeakTag = etag.startsWith(WEAK_PREFIX);

	if (isWeakTag && !isWeak) {
		return false;
	}

	const opaque = opaqueOf(
		etag,
		isWeakTag ? WEAK_PREFIX.length : 0,
		etag.length,
	);

	let start = 0;
	let isQuoted = false;

	for (let i = 0; i < field.length; i++) {
		const charCode = field.charCodeAt(i);

		if (charCode === QUOTE) {
			isQuoted = !isQuoted;
		} else if (charCode === COMMA && !isQuoted) {
			if (matchesMember(field, start, i, opaque, isWeak)) {
				return true;
			}

			start = i + 1;
		}
	}

	return matchesMember(field, start, field.length, opaque, isWeak);
};
