export interface StagedHeaders {
	[Symbol.iterator]: () => ArrayIterator<[string, string]>;
	append: (name: string, value: string) => void;
	readonly count: number;
	delete: (name: string) => void;
	entries: () => ArrayIterator<[string, string]>;
	forEach: (
		callback: (value: string, name: string, parent: StagedHeaders) => void,
		thisArg?: unknown,
	) => void;
	get: (name: string) => null | string;
	getAll: (name: "set-cookie" | "Set-Cookie") => string[];
	getSetCookie: () => string[];
	has: (name: string) => boolean;
	keys: () => ArrayIterator<string>;
	set: (name: string, value: string) => void;
	toJSON: () => { "set-cookie"?: string[] } & Record<string, string>;
	values: () => ArrayIterator<string>;
}

export interface StagedHeadersInstance extends StagedHeaders {
	fieldNames: string[];
	fieldValues: string[];
}

interface StagedHeadersConstructor {
	new (): StagedHeadersInstance;
	prototype: StagedHeadersInstance;
}

const NAME_REGEXP = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

const LOWERCASE_NAME_REGEXP = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/u;

// oxlint-disable-next-line eslint/require-unicode-regexp -- with u the range must reach \u{10FFFF}, which tests 1.8x slower
const INVALID_VALUE_REGEXP = /[\0\n\r\u0100-\uFFFF]/;

const SET_COOKIE = "set-cookie";

const toName = (name: string): string => {
	const text = String(name);

	if (LOWERCASE_NAME_REGEXP.test(text)) {
		return text;
	}

	if (!NAME_REGEXP.test(text)) {
		throw new TypeError(`Invalid header name: '${text}'`);
	}

	return text.toLowerCase();
};

const isEdgeWhitespace = (code: number): boolean =>
	code === 32 || code === 9 || code === 10 || code === 13;

// a RegExp that strips both edges retries its trailing alternative from every char of an inner whitespace run, which is quadratic
const trimEdges = (text: string): string => {
	let start = 0;
	let end = text.length;

	while (start < end && isEdgeWhitespace(text.charCodeAt(start))) {
		start++;
	}

	while (end > start && isEdgeWhitespace(text.charCodeAt(end - 1))) {
		end--;
	}

	return text.slice(start, end);
};

const hasInvalidValueCode = (text: string): boolean => {
	if (text.length > 16) {
		return INVALID_VALUE_REGEXP.test(text);
	}

	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);

		if (code === 0 || code === 10 || code === 13 || code > 255) {
			return true;
		}
	}

	return false;
};

const toValue = (name: string, value: string): string => {
	let text = String(value);

	if (
		isEdgeWhitespace(text.charCodeAt(0)) ||
		isEdgeWhitespace(text.charCodeAt(text.length - 1))
	) {
		text = trimEdges(text);
	}

	if (hasInvalidValueCode(text)) {
		throw new TypeError(`Header '${name}' has invalid value`);
	}

	return text;
};

const removeName = (headers: StagedHeadersInstance, name: string): void => {
	const { fieldNames, fieldValues } = headers;

	for (let i = fieldNames.length - 1; i >= 0; i--) {
		if (fieldNames[i] === name) {
			fieldNames.splice(i, 1);
			fieldValues.splice(i, 1);
		}
	}
};

const byName = (a: [string, string], b: [string, string]): number =>
	a[0] < b[0] ? -1 : 1;

const sortedEntries = (headers: StagedHeadersInstance): [string, string][] => {
	const { fieldNames, fieldValues } = headers;
	const entries: [string, string][] = [];
	const cookies: [string, string][] = [];

	for (let i = 0; i < fieldNames.length; i++) {
		const name = fieldNames[i]!;

		if (name === SET_COOKIE) {
			cookies.push([name, fieldValues[i]!]);
		} else {
			entries.push([name, fieldValues[i]!]);
		}
	}

	entries.sort(byName);

	for (let i = 0; i < cookies.length; i++) {
		entries.push(cookies[i]!);
	}

	return entries;
};

export const StagedHeaders = function (this: StagedHeadersInstance) {
	this.fieldNames = [];
	this.fieldValues = [];
} as unknown as StagedHeadersConstructor;

StagedHeaders.prototype.set = function (
	this: StagedHeadersInstance,
	name: string,
	value: string,
): void {
	const key = toName(name);
	const text = toValue(name, value);
	const { fieldNames, fieldValues } = this;

	if (key === SET_COOKIE) {
		removeName(this, key);
	} else {
		for (let i = 0; i < fieldNames.length; i++) {
			if (fieldNames[i] === key) {
				fieldValues[i] = text;

				return;
			}
		}
	}

	fieldNames.push(key);
	fieldValues.push(text);
};

StagedHeaders.prototype.append = function (
	this: StagedHeadersInstance,
	name: string,
	value: string,
): void {
	const key = toName(name);
	const text = toValue(name, value);
	const { fieldNames, fieldValues } = this;

	if (key !== SET_COOKIE) {
		for (let i = 0; i < fieldNames.length; i++) {
			if (fieldNames[i] === key) {
				fieldValues[i] = `${fieldValues[i]!}, ${text}`;

				return;
			}
		}
	}

	fieldNames.push(key);
	fieldValues.push(text);
};

StagedHeaders.prototype.get = function (
	this: StagedHeadersInstance,
	name: string,
): null | string {
	const key = toName(name);
	const { fieldNames, fieldValues } = this;

	// oxlint-disable-next-line unicorn/no-null -- Headers#get answers null for a missing name
	let found: null | string = null;

	for (let i = 0; i < fieldNames.length; i++) {
		if (fieldNames[i] === key) {
			if (key !== SET_COOKIE) {
				return fieldValues[i]!;
			}

			found =
				found === null
					? fieldValues[i]!
					: `${found}, ${fieldValues[i]!}`;
		}
	}

	return found;
};

StagedHeaders.prototype.has = function (
	this: StagedHeadersInstance,
	name: string,
): boolean {
	return this.fieldNames.includes(toName(name));
};

StagedHeaders.prototype.delete = function (
	this: StagedHeadersInstance,
	name: string,
): void {
	removeName(this, toName(name));
};

StagedHeaders.prototype.getSetCookie = function (
	this: StagedHeadersInstance,
): string[] {
	const { fieldNames, fieldValues } = this;
	const cookies: string[] = [];

	for (let i = 0; i < fieldNames.length; i++) {
		if (fieldNames[i] === SET_COOKIE) {
			cookies.push(fieldValues[i]!);
		}
	}

	return cookies;
};

StagedHeaders.prototype.getAll = function (
	this: StagedHeadersInstance,
	name: string,
): string[] {
	if (String(name).toLowerCase() !== SET_COOKIE) {
		throw new TypeError('Only "set-cookie" is supported.');
	}

	return this.getSetCookie();
};

StagedHeaders.prototype.forEach = function (
	this: StagedHeadersInstance,
	callback: (value: string, name: string, parent: StagedHeaders) => void,
	thisArg?: unknown,
): void {
	const entries = sortedEntries(this);

	for (let i = 0; i < entries.length; i++) {
		const [name, value] = entries[i]!;

		callback.call(thisArg, value, name, this);
	}
};

const iterateEntries = function (
	this: StagedHeadersInstance,
): ArrayIterator<[string, string]> {
	return sortedEntries(this)[Symbol.iterator]();
};

StagedHeaders.prototype.entries = iterateEntries;

StagedHeaders.prototype[Symbol.iterator] = iterateEntries;

StagedHeaders.prototype.keys = function (
	this: StagedHeadersInstance,
): ArrayIterator<string> {
	const entries = sortedEntries(this);
	const names: string[] = [];

	for (let i = 0; i < entries.length; i++) {
		names.push(entries[i]![0]);
	}

	return names[Symbol.iterator]();
};

StagedHeaders.prototype.values = function (
	this: StagedHeadersInstance,
): ArrayIterator<string> {
	const entries = sortedEntries(this);
	const values: string[] = [];

	for (let i = 0; i < entries.length; i++) {
		values.push(entries[i]![1]);
	}

	return values[Symbol.iterator]();
};

StagedHeaders.prototype.toJSON = function (
	this: StagedHeadersInstance,
): { "set-cookie"?: string[] } & Record<string, string> {
	const { fieldNames, fieldValues } = this;
	const fields: [string, string | string[]][] = [];

	let cookies: string[] | undefined;

	for (let i = 0; i < fieldNames.length; i++) {
		const name = fieldNames[i]!;

		if (name === SET_COOKIE) {
			(cookies ??= []).push(fieldValues[i]!);
		} else {
			fields.push([name, fieldValues[i]!]);
		}
	}

	if (cookies !== undefined) {
		fields.push([SET_COOKIE, cookies]);
	}

	return Object.fromEntries(fields) as { "set-cookie"?: string[] } & Record<
		string,
		string
	>;
};

Object.defineProperties(StagedHeaders.prototype, {
	count: {
		get(this: StagedHeadersInstance): number {
			return this.fieldNames.length;
		},
	},
});
