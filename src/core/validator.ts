import type { Run } from "@/core/chain";
import type { EndpointChain } from "@/core/compile/flatten";
import type { AnyContext, ContextRequest } from "@/core/context";
import { type Fail, fail } from "@/core/reply";
import {
	readResponses,
	type ResponseSchemas,
	type ResponseStandards,
} from "@/core/response-validator";
import { parseBody } from "@/utils/bodies/parse-body";
import { parseCookies } from "@/utils/cookies/parse-cookies";
import {
	normalizeIssues,
	type ValidationIssue,
} from "@/utils/schemas/normalize-issues";
import { readStandard } from "@/utils/schemas/read-standard";
import type { ExtractUrlParams } from "@/utils/types/extract-url-params";
import type { HasFile } from "@/utils/types/has-file";
import type { IntersectOrMerge } from "@/utils/types/intersect-or-merge";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";
import { parseQuery } from "@/utils/urls/parse-query";

export type AnyValidator = Validator;

export type DeepInferValidatorInput<T extends object> = {
	[K in keyof T]: InferValidatorInput<T[K]>;
};

export type DeepInferValidatorOutput<T extends object> = {
	[K in keyof T]: InferValidatorOutput<T[K]>;
};

export type MergeValidatorInputs<
	T extends Record<PropertyKey, unknown>,
	U extends Record<PropertyKey, unknown>,
> = [keyof T | keyof U] extends [never]
	? NonNullable<unknown>
	: {
			[K in keyof T | keyof U]: K extends keyof U
				? K extends keyof T
					? T[K] & U[K]
					: U[K]
				: T[K & keyof T];
		};

export type MergeValidatorOutputs<
	T extends Record<PropertyKey, unknown>,
	U extends Record<PropertyKey, unknown>,
> = [keyof T | keyof U] extends [never]
	? NonNullable<unknown>
	: {
			[K in keyof T | keyof U]: K extends keyof U
				? K extends keyof T
					? MergeOutput<T[K], U[K]>
					: U[K]
				: T[K & keyof T];
		};

export interface RouteValidatorOptions<
	Request extends ValidatorSchemas,
	Path extends string = never,
	Response extends ResponseSchemas = never,
> {
	request?: (NoInfer<WireGuard<Request, Path>> & Request) | undefined;
	response?: Response | undefined;
}

export type ValidationFail<T extends object> =
	| ("body" extends keyof T ? MalformedBody : never)
	| Fail<ValidationIssues, 422>;

export interface ValidatorOptions<
	Request extends ValidatorSchemas,
	Path extends string = never,
> {
	request: NoInfer<WireGuard<Request, Path>> & Request;
}

export interface ValidatorRequest<
	Body = unknown,
	Cookies = unknown,
	Headers = unknown,
	Params = unknown,
	Query = unknown,
> {
	body: Body;
	cookies: Cookies;
	headers: Headers;
	params: Params;
	query: Query;
}

export type ValidatorSchemas = Partial<
	Record<keyof ValidatorRequest, StandardSchemaV1 | undefined>
>;

type BodyGuard<Input> = Input extends ArrayBuffer
	? unknown
	: Input extends ArrayBufferView | Blob
		? { body: "a binary body arrives as an ArrayBuffer" }
		: Input extends NotJson
			? { body: "body values arrive as JSON or files" }
			: Input extends readonly unknown[]
				? JsonGuard<Input>
				: Input extends object
					? HasFile<Input> extends false
						? JsonGuard<Input>
						: [
									UnsentValueKeys<
										Input,
										| Blob
										| readonly (Blob | string)[]
										| string
									>,
							  ] extends [never]
							? unknown
							: {
									body: "multipart fields beside a file arrive as strings, files or arrays of them";
								}
					: unknown;

type ContainsUnrepresentable<
	Value,
	Depth extends unknown[],
> = Value extends readonly unknown[]
	? HasUnrepresentable<Value[number], [...Depth, unknown]>
	: Value extends object
		? true extends {
				[K in keyof Value]-?: HasUnrepresentable<
					Value[K],
					[...Depth, unknown]
				>;
			}[keyof Value]
			? true
			: false
		: false;

type DeclaredKeys<Keys> = Keys extends symbol
	? never
	: string extends Keys
		? never
		: number extends Keys
			? never
			: Keys;

type HasUnrepresentable<
	Value,
	Depth extends unknown[] = [],
> = Depth["length"] extends 8
	? false
	: unknown extends Value
		? false
		: [Exclude<Value, Unrepresentable>] extends [never]
			? true
			: ContainsUnrepresentable<Exclude<Value, Unrepresentable>, Depth>;

type InferValidatorInput<Type> = Type extends StandardSchemaV1
	? StandardSchemaV1.InferInput<Type>
	: undefined;

type InferValidatorOutput<Type> = Type extends StandardSchemaV1
	? StandardSchemaV1.InferOutput<Type>
	: undefined;

type InvalidValueKeys<Input, Accepted> =
	Input extends Partial<Record<string, Accepted>>
		? never
		: {
				[K in keyof Input]-?: unknown extends Input[K]
					? never
					: [Extract<Input[K], Accepted>] extends [never]
						? K
						: never;
			}[keyof Input];

type JsonGuard<Input> =
	true extends HasUnrepresentable<Input>
		? { body: "body values arrive as JSON or files" }
		: unknown;

type MalformedBody = Fail<MalformedBodyContent>;

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS4023)
type MalformedBodyContent = { body: ValidationIssue[] };

type MergeOutput<Left, Right> = [Left, Right] extends [
	infer LeftObject extends Record<PropertyKey, unknown>,
	infer RightObject extends Record<PropertyKey, unknown>,
]
	? IntersectOrMerge<LeftObject, RightObject>
	: Right;

type NonJsonKeys<Input, Accepted> = {
	[K in keyof Input]-?: unknown extends Input[K]
		? never
		: [Exclude<Extract<Input[K], Accepted>, NotJson>] extends [never]
			? K
			: never;
}[keyof Input];

type NotJson =
	| ((...args: never[]) => unknown)
	| bigint
	| Date
	| ReadonlyMap<unknown, unknown>
	| ReadonlySet<unknown>
	| symbol;

type RawHolder = ContextRequest & Record<symbol, unknown>;

type RequiredNullKeys<Input> = Exclude<
	{
		[K in keyof Input]: unknown extends Input[K]
			? never
			: null extends Input[K]
				? undefined extends Input[K]
					? never
					: K
				: never;
	}[keyof Input],
	undefined
>;

type Result = StandardSchemaV1.Result<unknown>;

type Shared = Partial<Record<keyof ValidatorRequest, symbol>>;

type Standard = StandardSchemaV1.Props;

type Unrepresentable = ArrayBuffer | ArrayBufferView | Blob | NotJson;

type UnsentValueKeys<Input, Accepted> = {
	[K in keyof Input]-?: unknown extends Input[K]
		? never
		: [Exclude<Input[K], Accepted | undefined>] extends [never]
			? never
			: K;
}[keyof Input];

type ValidationIssues = Partial<
	Record<
		"body" | "cookies" | "headers" | "params" | "query",
		ValidationIssue[]
	>
>;

interface Validator {
	keys: (keyof ValidatorRequest)[];
	responses: ResponseStandards | undefined;
	slots?: ValidatorSlot[];
	standards: Partial<Record<keyof ValidatorRequest, Standard>>;
	type: "VALIDATOR";
}

interface ValidatorSlot {
	key: keyof ValidatorRequest;
	run: (this: void, request: ContextRequest) => MaybePromise<Result>;
}

type WireGuard<Request, Path extends string> = ([Path] extends [never]
	? unknown
	: string extends Path
		? unknown
		: Request extends { params: infer Schema }
			? [
					Exclude<
						DeclaredKeys<keyof InferValidatorInput<Schema>>,
						keyof ExtractUrlParams<Path>
					>,
				] extends [never]
				? unknown
				: { params: "params must be declared in the path" }
			: unknown) &
	(keyof Request extends keyof ValidatorRequest
		? unknown
		: Record<
				Exclude<keyof Request, keyof ValidatorRequest>,
				"validator keys are body, cookies, headers, params and query"
			>) &
	(Request extends { body: infer Schema }
		? [InferValidatorInput<Schema>] extends [never]
			? unknown
			: BodyGuard<InferValidatorInput<Schema>>
		: unknown) &
	(Request extends { cookies: infer Schema }
		? [InvalidValueKeys<InferValidatorInput<Schema>, string>] extends [
				never,
			]
			? unknown
			: { cookies: "cookie values arrive as strings" }
		: unknown) &
	(Request extends { headers: infer Schema }
		? [
				Exclude<
					DeclaredKeys<keyof InferValidatorInput<Schema>>,
					Lowercase<string>
				>,
			] extends [never]
			? [InvalidValueKeys<InferValidatorInput<Schema>, string>] extends [
					never,
				]
				? unknown
				: { headers: "header values arrive as strings" }
			: { headers: "header names must be lowercase" }
		: unknown) &
	(Request extends { params: infer Schema }
		? [
				InvalidValueKeys<
					InferValidatorInput<Schema>,
					readonly string[] | string
				>,
			] extends [never]
			? unknown
			: { params: "params values arrive as strings" }
		: unknown) &
	(Request extends { query: infer Schema }
		? [
				| NonJsonKeys<InferValidatorInput<Schema>, object | string>
				| RequiredNullKeys<InferValidatorInput<Schema>>,
			] extends [never]
			? true extends ContainsUnrepresentable<
					Extract<
						Exclude<
							InferValidatorInput<Schema>[keyof InferValidatorInput<Schema>],
							Unrepresentable
						>,
						object
					>,
					[]
				>
				? {
						query: "query values arrive as strings, string arrays or JSON objects";
					}
				: unknown
			: {
					query: "query values arrive as strings, string arrays or JSON objects";
				}
		: unknown);

const MALFORMED: Result = { issues: [] };

const PARSERS = {
	cookies: (raw: Request): unknown =>
		parseCookies(raw.headers.get("cookie") ?? ""),
	headers: (raw: Request): unknown => raw.headers.toJSON(),
	params: (raw: Request): unknown => (raw as Bun.BunRequest).params ?? {},
	query: (raw: Request): unknown => parseQuery(raw.url),
};

const VALIDATOR_KEYS = new Set([
	"body",
	"cookies",
	"headers",
	"params",
	"query",
]);

const malformed = (): Result => MALFORMED;

const PARSED_BODY: unique symbol = Symbol("parsed body");

const readBody = (request: ContextRequest): Promise<unknown> => {
	const { raw } = request;

	if (raw.bodyUsed) {
		const parsed = (request as RawHolder)[PARSED_BODY];

		if (parsed !== undefined) {
			return parsed as Promise<unknown>;
		}

		throw new Error(
			"request body was already read; clone the request before reading it",
		);
	}

	const parsed = parseBody(raw);

	(request as RawHolder)[PARSED_BODY] = parsed;

	return parsed;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
	if (typeof value !== "object" || value === null) {
		return false;
	}

	const prototype: unknown = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
};

const createSlot = (
	key: keyof ValidatorRequest,
	standard: Standard,
	parses: boolean,
): ValidatorSlot => {
	if (!parses) {
		const input = Symbol(key);

		// the router's params stay the input of a second next(), not the output the first run left
		return {
			key,
			run: (request): MaybePromise<Result> =>
				standard.validate(
					((request as RawHolder)[input] ??= request[key]),
				),
		};
	}

	if (key === "body") {
		return {
			key,
			run: (request): Promise<Result> =>
				// oxlint-disable-next-line promise/prefer-catch -- a throw from the schema must stay an error, not become a 400
				readBody(request).then((body) => {
					request.body = body;

					return standard.validate(body);
				}, malformed),
		};
	}

	const parse = PARSERS[key];

	return {
		key,
		run: (request): MaybePromise<Result> => {
			request[key] = parse(request.raw);

			return standard.validate(request[key]);
		},
	};
};

const createFirstSlot = (
	key: keyof ValidatorRequest,
	standard: Standard,
	parses: boolean,
	raw: symbol,
): ValidatorSlot => {
	if (!parses) {
		return {
			key,
			run: (request): MaybePromise<Result> =>
				standard.validate(
					((request as RawHolder)[raw] ??= request[key]),
				),
		};
	}

	if (key === "body") {
		return {
			key,
			run: (request): Promise<Result> =>
				// oxlint-disable-next-line promise/prefer-catch -- a throw from the schema must stay an error, not become a 400
				readBody(request).then((body) => {
					request.body = body;
					(request as RawHolder)[raw] = body;

					return standard.validate(body);
				}, malformed),
		};
	}

	const parse = PARSERS[key];

	return {
		key,
		run: (request): MaybePromise<Result> => {
			const parsed = parse(request.raw);

			request[key] = parsed;
			(request as RawHolder)[raw] = parsed;

			return standard.validate(parsed);
		},
	};
};

const mergeResult = (
	request: ContextRequest,
	key: keyof ValidatorRequest,
	result: Result,
): Result => {
	if (result.issues !== undefined) {
		return result;
	}

	const previous = request[key];
	const { value } = result;

	return isPlainObject(previous) && isPlainObject(value)
		? { value: { ...previous, ...value } }
		: result;
};

const createMergedSlot = (
	key: keyof ValidatorRequest,
	standard: Standard,
	raw: symbol,
): ValidatorSlot => ({
	key,
	run: (request): MaybePromise<Result> => {
		const result = standard.validate((request as RawHolder)[raw]);

		return result instanceof Promise
			? result.then((settled) => mergeResult(request, key, settled))
			: mergeResult(request, key, result);
	},
});

const findShared = (chain: EndpointChain): Shared | undefined => {
	const seen = new Set<keyof ValidatorRequest>();

	let shared: Shared | undefined;

	for (let i = 0; i < chain.length; i++) {
		const link = chain[i]!;

		if (link.type !== "VALIDATOR") {
			continue;
		}

		for (let j = 0; j < link.keys.length; j++) {
			const key = link.keys[j]!;

			if (seen.has(key)) {
				shared ??= {};
				shared[key] ??= Symbol(key);
			} else {
				seen.add(key);
			}
		}
	}

	return shared;
};

const bindSharedChain = (
	chain: EndpointChain,
	paramKeys: string[],
	shared: Shared,
): EndpointChain => {
	const bound: EndpointChain = [];
	const parsed = new Set<keyof ValidatorRequest>(
		paramKeys.length === 0 ? [] : ["params"],
	);
	const started = new Set<keyof ValidatorRequest>();

	for (let i = 0; i < chain.length; i++) {
		const link = chain[i]!;

		bound.push(
			link.type === "VALIDATOR"
				? bindSharedValidator(link, parsed, shared, started)
				: link,
		);
	}

	return bound;
};

const bindValidator = (
	link: AnyValidator,
	parsed: Set<keyof ValidatorRequest>,
): AnyValidator => {
	const { standards } = link;
	const slots: ValidatorSlot[] = [];

	for (let i = 0; i < link.keys.length; i++) {
		const key = link.keys[i]!;

		slots.push(createSlot(key, standards[key]!, !parsed.has(key)));

		parsed.add(key);
	}

	return { ...link, slots };
};

const bindSharedValidator = (
	link: AnyValidator,
	parsed: Set<keyof ValidatorRequest>,
	shared: Shared,
	started: Set<keyof ValidatorRequest>,
): AnyValidator => {
	const { keys, standards } = link;
	const parses = keys.map((key) => !parsed.has(key));
	const bound = bindValidator(link, parsed);
	const slots = bound.slots!;

	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		const raw = shared[key];

		if (raw === undefined) {
			continue;
		}

		slots[i] = started.has(key)
			? createMergedSlot(key, standards[key]!, raw)
			: createFirstSlot(key, standards[key]!, parses[i]!, raw);

		started.add(key);
	}

	return bound;
};

export const bindChain = (
	chain: EndpointChain,
	paramKeys: string[],
	bodiless: string | undefined,
): EndpointChain => {
	const bound: EndpointChain = [];
	const parsed = new Set<keyof ValidatorRequest>(
		paramKeys.length === 0 ? [] : ["params"],
	);

	let declared = paramKeys.length === 0 ? 0 : 1;

	for (let i = 0; i < chain.length; i++) {
		const link = chain[i]!;

		if (link.type === "VALIDATOR") {
			if (bodiless !== undefined && link.keys.includes("body")) {
				throw new Error(bodiless);
			}

			declared += link.keys.length;
			bound.push(bindValidator(link, parsed));
		} else {
			bound.push(link);
		}
	}

	if (parsed.size === declared) {
		return bound;
	}

	const shared = findShared(chain);

	return shared === undefined
		? bound
		: bindSharedChain(chain, paramKeys, shared);
};

const collect = (
	request: ContextRequest,
	key: keyof ValidatorRequest,
	result: Result,
	errors: Record<PropertyKey, unknown> | undefined,
): Record<PropertyKey, unknown> | undefined => {
	if (result.issues === undefined) {
		request[key] = result.value;

		return errors;
	}

	const collected = errors ?? {};

	collected[key] =
		result === MALFORMED ? MALFORMED : normalizeIssues(result.issues);

	return collected;
};

const resume = (
	context: AnyContext,
	slots: ValidatorSlot[],
	next: Run,
	index: number,
	pending: Promise<Result>,
	errors: Record<PropertyKey, unknown> | undefined,
): Promise<void> =>
	pending.then((settled): MaybePromise<void> =>
		context.response.content === undefined
			? validate(
					context,
					slots,
					next,
					index + 1,
					collect(
						context.request as ContextRequest,
						slots[index]!.key,
						settled,
						errors,
					),
				)
			: undefined,
	);

export const checkValidatorOptions = (options: object): void => {
	const names = Object.keys(options);

	for (let i = 0; i < names.length; i++) {
		const name = names[i]!;

		if (
			name === "request" ||
			name === "response" ||
			(options as Record<string, unknown>)[name] === undefined
		) {
			continue;
		}

		throw new Error(
			VALIDATOR_KEYS.has(name)
				? `validator option "${name}" must be under validator.request`
				: `validator option "${name}" must be request or response`,
		);
	}
};

export const checkRouteOptions = (options: object): void => {
	const names = Object.keys(options);

	for (let i = 0; i < names.length; i++) {
		const name = names[i]!;
		const value = (options as Record<string, unknown>)[name];

		if (value === undefined) {
			continue;
		}

		if (name !== "validator") {
			throw new Error(`route option "${name}" must be validator`);
		}

		checkValidatorOptions(value as object);
	}
};

export const createValidator = (
	request: Record<string, unknown> | undefined,
	response?: Record<number, unknown>,
): AnyValidator | undefined => {
	if (request === undefined && response === undefined) {
		return undefined;
	}

	const keys: (keyof ValidatorRequest)[] = [];
	const standards: Partial<Record<keyof ValidatorRequest, Standard>> = {};

	if (request !== undefined) {
		const names = Object.keys(request);

		for (let i = 0; i < names.length; i++) {
			const name = names[i]!;
			const value = request[name];

			if (value === undefined) {
				continue;
			}

			if (!VALIDATOR_KEYS.has(name)) {
				throw new Error(
					`validator key "${name}" must be one of body, cookies, headers, params, query`,
				);
			}

			const standard = readStandard(value);

			if (standard === undefined) {
				throw new Error(
					`validator "${name}" must be a Standard Schema`,
				);
			}

			keys.push(name as keyof ValidatorRequest);
			standards[name as keyof ValidatorRequest] = standard;
		}
	}

	const responses = readResponses(response);

	return keys.length === 0 && responses === undefined
		? undefined
		: { keys, responses, standards, type: "VALIDATOR" };
};

export const validate = (
	context: AnyContext,
	slots: ValidatorSlot[],
	next: Run,
	start = 0,
	failed?: Record<PropertyKey, unknown>,
): MaybePromise<void> => {
	const request = context.request as ContextRequest;

	let errors = failed;

	for (let i = start; i < slots.length; i++) {
		const { key, run } = slots[i]!;

		let result = run(request);

		if (result instanceof Promise) {
			if (Bun.peek.status(result) !== "fulfilled") {
				return resume(context, slots, next, i, result, errors);
			}

			result = Bun.peek(result) as Result;
		}

		errors = collect(request, key, result, errors);
	}

	if (!errors) {
		return next(context);
	}

	context.response.content =
		errors.body === MALFORMED
			? fail(
					{ body: [{ message: "malformed request body", path: [] }] },
					{ status: 400 },
				)
			: fail(errors, { status: 422 });
};
