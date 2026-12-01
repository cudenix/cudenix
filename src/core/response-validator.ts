import type { AnyContext, ContextRequest } from "@/core/context";
import { discard } from "@/core/discard";
import { type AnyFail, type AnyOk, Reply, withContent } from "@/core/reply";
import { normalizeIssues } from "@/utils/schemas/normalize-issues";
import { readStandard } from "@/utils/schemas/read-standard";
import type {
	ErrorStatus,
	NullBodyStatus,
	SuccessStatus,
} from "@/utils/types/http-status";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

export type ResponseError<Return, Schemas, Path> = [Schemas] extends [never]
	? never
	: [ResponseMismatch<Return, Schemas>] extends [never]
		? [UnusedResponseStatus<Return, Schemas>] extends [never]
			? never
			: {
					"a response schema names a status the handler never returns": {
						path: Path;
						status: UnusedResponseStatus<Return, Schemas>;
					};
				}
		: {
				"a handler reply does not match its response schema": {
					path: Path;
					reply: ResponseMismatch<Return, Schemas>;
				};
			};

export type ResponseSchemas = Partial<
	Record<ErrorStatus | SuccessStatus, StandardSchemaV1 | undefined>
>;

export type ResponseStandards = Readonly<
	Partial<Record<number, StandardSchemaV1.Props>>
>;

export type ValidateResponse<Return, Schemas> = [Schemas] extends [never]
	? Return
	: Return extends AnyFail | AnyOk
		? [Return["status"]] extends [keyof Schemas]
			? ValidateStatus<Return, Return["status"], Schemas>
			: [Extract<Return["status"], keyof Schemas>] extends [never]
				? Return
				: ValidateStatus<Return, Return["status"], Schemas>
		: Return;

type AcceptReadonly<T> = T extends readonly (infer Item)[]
	? readonly AcceptReadonly<Item>[]
	: T extends Record<PropertyKey, unknown>
		? { readonly [K in keyof T]: AcceptReadonly<T[K]> }
		: T;

type ResponseMismatch<Return, Schemas> = [Schemas] extends [never]
	? never
	: Return extends AnyFail | AnyOk
		? StatusMismatch<Return, Return["status"], Schemas>
		: never;

type Result = StandardSchemaV1.Result<unknown>;

type SchemaStatus<Schemas, Status> = Status extends keyof Schemas
	? Schemas[Status] extends undefined
		? never
		: Status
	: never;

type StatusContent<Return extends AnyFail | AnyOk, Status> = [
	Return["status"],
] extends [Status]
	? Return["content"]
	: Status extends NullBodyStatus
		? Extract<Return["content"], null | undefined>
		: Exclude<Return["content"], null | undefined>;

type StatusMismatch<
	Return extends AnyFail | AnyOk,
	Status,
	Schemas,
> = Status extends keyof Schemas
	? Schemas[Status] extends undefined
		? never
		: StatusContent<Return, Status> extends
					| AcceptReadonly<
							StandardSchemaV1.InferInput<
								Extract<Schemas[Status], StandardSchemaV1>
							>
					  >
					| Response
			? never
			: Return
	: never;

type UnusedResponseStatus<Return, Schemas> = [
	ErrorStatus | SuccessStatus,
] extends [keyof Schemas]
	? never
	: [Return] extends [AnyFail | AnyOk]
		? number extends Return["status"]
			? never
			: SchemaStatus<Schemas, Exclude<keyof Schemas, Return["status"]>>
		: never;

type ValidateStatus<
	Return extends AnyFail | AnyOk,
	Status,
	Schemas,
> = Status extends keyof Schemas
	? Return["content"] extends Response
		? Reply<Return["content"], number & Status, Return["success"]>
		: Schemas[Status] extends StandardSchemaV1
			? Reply<
					StandardSchemaV1.InferOutput<Schemas[Status]>,
					number & Status,
					Return["success"]
				>
			: Schemas[Status] extends undefined
				? Reply<
						StatusContent<Return, Status>,
						number & Status,
						Return["success"]
					>
				: | Reply<
							StandardSchemaV1.InferOutput<
								Extract<Schemas[Status], StandardSchemaV1>
							>,
							number & Status,
							Return["success"]
					  >
					| Reply<
							StatusContent<Return, Status>,
							number & Status,
							Return["success"]
					  >
	: Reply<StatusContent<Return, Status>, number & Status, Return["success"]>;

const STATUS = /^[2-5]\d\d$/u;

const ignore = (): void => undefined;

export const readResponses = (
	schemas: Record<number, unknown> | undefined,
): ResponseStandards | undefined => {
	if (schemas === undefined) {
		return undefined;
	}

	const keys = Object.keys(schemas);

	let standards: Record<number, StandardSchemaV1.Props> | undefined;

	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		const value = (schemas as Record<string, unknown>)[key];

		if (value === undefined) {
			continue;
		}

		if (!STATUS.test(key)) {
			throw new Error(
				`response schema status "${key}" must be between 200 and 599`,
			);
		}

		const standard = readStandard(value);

		if (standard === undefined) {
			throw new Error(
				`response schema for status ${key} must be a Standard Schema`,
			);
		}

		standards ??= Object.create(null) as Record<
			number,
			StandardSchemaV1.Props
		>;
		standards[Number.parseInt(key, 10)] = standard;
	}

	return standards;
};

const settle = (
	context: AnyContext,
	reply: AnyFail | AnyOk,
	result: Result,
): void => {
	if (result.issues !== undefined) {
		context.response.content = undefined;
		discard(reply);

		throw new Error(
			`response ${reply.status} of "${(context.request as ContextRequest).raw.method} ${context.route}" does not match its schema`,
			{ cause: normalizeIssues(result.issues) },
		);
	}

	if (result.value !== reply.content) {
		context.response.content = withContent(reply, result.value);
	}
};

export const validateReply = (
	context: AnyContext,
	standards: ResponseStandards,
): MaybePromise<void> => {
	const reply = context.response.content;

	if (!(reply instanceof Reply)) {
		return;
	}

	const standard = standards[reply.status];

	if (standard === undefined || reply.content instanceof Response) {
		return;
	}

	const result = standard.validate(reply.content);

	if (!(result instanceof Promise)) {
		settle(context, reply, result);

		return;
	}

	if (Bun.peek.status(result) === "fulfilled") {
		settle(context, reply, Bun.peek(result) as Result);

		return;
	}

	return result.then((settled) => {
		if (context.response.content === reply) {
			settle(context, reply, settled);
		}
	});
};

export const validateStaticReply = (
	reply: AnyFail | AnyOk,
	standards: ResponseStandards,
	route: string,
): AnyFail | AnyOk | undefined => {
	const standard = standards[reply.status as number];

	if (standard === undefined || reply.content instanceof Response) {
		return reply;
	}

	let result = standard.validate(reply.content);

	if (result instanceof Promise) {
		if (Bun.peek.status(result) !== "fulfilled") {
			result.catch(ignore);

			return undefined;
		}

		result = Bun.peek(result) as Result;
	}

	if (result.issues !== undefined) {
		throw new Error(
			`static route "${route}" does not match its response schema for status ${reply.status}`,
			{ cause: normalizeIssues(result.issues) },
		);
	}

	return result.value === reply.content
		? reply
		: withContent(reply, result.value);
};
