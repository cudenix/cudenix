import { compilePathPattern } from "@/utils/paths/compile-path-pattern";
import {
	encodePathLiteral,
	needsPathEncoding,
} from "@/utils/paths/encode-path-literal";

export type ClientPath = (params?: Readonly<Record<string, unknown>>) => string;

interface ClientPathParam {
	readonly name: string;
	readonly optional: boolean;
	readonly rest: boolean;
}

type Values = Readonly<Record<string, unknown>> | undefined;

const isUnsafeRestSegment = (segment: string): boolean => {
	for (let i = 0; i < segment.length; i++) {
		const charCode = segment.charCodeAt(i);

		if (charCode === 47 || charCode === 92 || charCode === 0) {
			return true;
		}
	}

	return false;
};

const encodeText = (name: string, segment: string): string => {
	if (segment.length <= 2 && (segment === "." || segment === "..")) {
		throw new Error(`path param "${name}" cannot be "." or ".."`);
	}

	return `/${encodeURIComponent(segment)}`;
};

const encodeSegment = (name: string, value: unknown): string =>
	encodeText(name, String(value));

const encodeRestSegment = (name: string, value: unknown): string => {
	const segment = String(value);

	if (segment === "" || value === undefined || value === null) {
		throw new Error(`rest param "${name}" cannot contain an empty segment`);
	}

	if (isUnsafeRestSegment(segment)) {
		throw new Error(`rest param "${name}" cannot contain "/", "\\" or NUL`);
	}

	return encodeText(name, segment);
};

const encodeRest = (param: ClientPathParam, value: unknown): string => {
	if (!Array.isArray(value)) {
		return encodeRestSegment(param.name, value);
	}

	if (value.length === 0 && !param.optional) {
		throw new Error(`path param "${param.name}" cannot be empty`);
	}

	let encoded = "";

	for (let i = 0; i < value.length; i++) {
		encoded += encodeRestSegment(param.name, value[i]);
	}

	return encoded;
};

const parseParam = (segment: string): ClientPathParam | undefined => {
	let start: number;

	if (segment.charCodeAt(0) === 58) {
		start = 1;
	} else if (segment.startsWith("...")) {
		start = 3;
	} else {
		return undefined;
	}

	const optional = segment.endsWith("?");

	return {
		name: segment.slice(start, optional ? -1 : segment.length),
		optional,
		rest: start === 3,
	};
};

const readParam = (values: Values, name: string): unknown =>
	values !== undefined && Object.hasOwn(values, name)
		? values[name]
		: undefined;

const encodedParam = (
	param: ClientPathParam,
	values: Values,
): string | undefined => {
	const value = readParam(values, param.name);

	if (value === undefined || value === null || value === "") {
		return undefined;
	}

	const encoded = param.rest
		? encodeRest(param, value)
		: encodeSegment(param.name, value);

	return encoded === "" ? undefined : encoded.slice(1);
};

const isAmbiguous = (params: readonly ClientPathParam[]): boolean => {
	let variable = 0;

	for (let i = 0; i < params.length; i++) {
		if (params[i]!.optional || params[i]!.rest) {
			variable++;
		}
	}

	// with one variable-length param the server has a single way to split the path
	return variable > 1;
};

export const compileClientPath = (path: string): ClientPath => {
	const segments = path.split("/");
	const literals: string[] = [];
	const params: ClientPathParam[] = [];

	let isEncoded = false;
	let isRejected = path.includes("\\");
	let literal = "";

	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i]!;
		const param = parseParam(segment);

		if (param === undefined) {
			isEncoded ||= needsPathEncoding(segment);
			isRejected ||= segment.endsWith("?") || segment === "*";
			literal += i === 0 ? segment : `/${segment}`;
		} else {
			literals.push(literal);
			params.push(param);

			literal = "";
		}
	}

	if (isRejected) {
		// the server grammar throws for each of these, and its message is the one to show
		compilePathPattern(path);
	}

	if (isEncoded) {
		literal = encodePathLiteral(literal);

		for (let i = 0; i < literals.length; i++) {
			literals[i] = encodePathLiteral(literals[i]!);
		}
	}

	if (params.length === 0) {
		const fixed = literal === "" ? "/" : literal;

		return () => fixed;
	}

	literals.push(literal);

	const build: ClientPath = (values) => {
		let built = literals[0]!;

		for (let i = 0; i < params.length; i++) {
			const param = params[i]!;
			const value =
				values !== undefined && Object.hasOwn(values, param.name)
					? values[param.name]
					: undefined;

			if (value === undefined || value === null || value === "") {
				if (!param.optional) {
					throw new Error(
						`path param "${param.name}" cannot be empty`,
					);
				}
			} else {
				built += param.rest
					? encodeRest(param, value)
					: encodeSegment(param.name, value);
			}

			built += literals[i + 1]!;
		}

		return built === "" ? "/" : built;
	};

	if (!isAmbiguous(params)) {
		return build;
	}

	const matcher = new RegExp(
		`^(?:${compilePathPattern(path).pattern}|/)$`,
		"u",
	);

	return (values) => {
		const built = build(values);
		const match = matcher.exec(built);

		let misrouted: string | undefined;

		for (let i = 0; i < params.length; i++) {
			const encoded = encodedParam(params[i]!, values);

			if (
				match?.[i + 1] !== encoded &&
				(encoded !== undefined || misrouted === undefined)
			) {
				misrouted = params[i]!.name;
			}
		}

		if (misrouted !== undefined) {
			throw new Error(
				`path param "${misrouted}" would reach the server as another param`,
			);
		}

		return built;
	};
};
