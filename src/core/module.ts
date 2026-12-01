import type {
	AnyGroup,
	AnyGroupFn,
	AnyGroupOptions,
	GroupFn,
	GroupOptions,
} from "@/core/group";
import type {
	AnyMiddleware,
	AnyMiddlewareFn,
	MiddlewareFn,
	Next,
} from "@/core/middleware";
import { type AnyFail, type AnyOk, type Ok, withContent } from "@/core/reply";
import { classifyContent, CONTENT_STREAM } from "@/core/response";
import type {
	ResponseError,
	ResponseSchemas,
	ValidateResponse,
} from "@/core/response-validator";
import type {
	AnyRoute,
	AnyRouteFn,
	AnyRouteHandler,
	AnyRouteOptions,
	LeafKey,
	MergeRoutes,
	ParseRoute,
	PathToObject,
	RouteHandler,
	RouteOptions,
	SSEGenerator,
	SSEHandler,
	SSEStream,
	ValidatorsWithParams,
} from "@/core/route";
import type {
	AnySocketDefinition,
	SocketDefinition,
	SocketMessages,
} from "@/core/socket";
import { STALE } from "@/core/stale";
import type { AnyStore, AnyStoreFn, StoreFn } from "@/core/store";
import {
	type AnyValidator,
	checkRouteOptions,
	checkValidatorOptions,
	createValidator,
	type DeepInferValidatorInput,
	type DeepInferValidatorOutput,
	type MergeValidatorInputs,
	type MergeValidatorOutputs,
	type RouteValidatorOptions,
	type ValidationFail,
	type ValidatorOptions,
	type ValidatorSchemas,
} from "@/core/validator";
import { readStandard } from "@/utils/schemas/read-standard";
import type { ExtractUrlParams } from "@/utils/types/extract-url-params";
import type { HasBigInt } from "@/utils/types/has-bigint";
import type { HttpMethod } from "@/utils/types/http-method";
import type { IntersectOrMerge } from "@/utils/types/intersect-or-merge";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { Merge } from "@/utils/types/merge";
import type { MergePaths, NormalizePrefix } from "@/utils/types/merge-paths";
import type { SchemaInput, SchemaOutput } from "@/utils/types/schema-io";
import type { SocketContent } from "@/utils/types/socket-content";
import type { AnySSEFrame, SSEEventName } from "@/utils/types/sse-frame";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

export type AnyModule = Module<any, any, any, any, any>;

export interface Module<
	Replies extends AnyFail | AnyOk,
	Prefix extends `/${string}`,
	Routes extends Record<PropertyKey, unknown>,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends ModuleValidatorsConstraint,
> {
	readonly "~inputs"?: (inputs: Validators["inputs"]) => void;
	readonly "~prefix"?: Prefix;
	readonly "~replies"?: Replies;
	readonly "~routes"?: Routes;
	group: <
		const GroupReturn extends AnyModule,
		const GroupPrefix extends `/${string}` = "/",
	>(
		handler: GroupFn<
			Module<
				Replies,
				MergePaths<Prefix, GroupPrefix>,
				NonNullable<unknown>,
				Stores,
				GroupValidators<Validators, MergePaths<Prefix, GroupPrefix>>
			>,
			GroupReturn
		>,
		options?: GroupOptions<GroupPrefix>,
	) => Module<
		Replies,
		Prefix,
		MergeRoutes<Routes, NonNullable<GroupReturn["~routes"]>>,
		Stores,
		Validators
	>;
	middleware: <
		const MiddlewareReturn extends MaybePromise<AnyFail | AnyOk | Next> =
			Next,
	>(
		handler: MiddlewareFn<
			MiddlewareReturn,
			Stores,
			ScopeOutputs<Validators>
		>,
	) => Module<
		Extract<Awaited<MiddlewareReturn>, AnyFail | AnyOk> | Replies,
		Prefix,
		Routes,
		Stores,
		Validators
	>;
	route: <
		const RouteMethod extends HttpMethod,
		const RoutePath extends `/${string}`,
		const RouteReturn extends MaybePromise<AnyFail | AnyOk>,
		const RouteValidatorRequest extends ValidatorSchemas =
			NonNullable<unknown>,
		const RouteValidatorResponse extends ResponseSchemas = never,
		MergedPath extends `/${string}` = MergePaths<Prefix, RoutePath>,
	>(
		method: RouteMethod,
		path: RoutePath,
		handler: RouteHandler<
			MergedPath,
			RouteReturn,
			Stores,
			MergeValidatorOutputs<
				Validators["outputs"],
				DeepInferValidatorOutput<RouteValidatorRequest>
			>
		>,
		options?: RouteOptions<
			RouteValidatorOptions<
				RouteValidatorRequest,
				MergedPath,
				RouteValidatorResponse
			>
		>,
	) => IsInvalidPath<MergedPath> extends true
		? {
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": MergedPath;
			}
		: UnservedParams<Validators["inputs"], MergedPath> extends true
			? {
					"a params validator of the module names a param that this path does not declare": MergedPath;
				}
			: BodilessBody<
						RouteMethod,
						Validators["outputs"],
						RouteValidatorRequest
				  > extends true
				? {
						"a GET, HEAD or TRACE route cannot validate a body": MergedPath;
					}
				: [
							ResponseError<
								Awaited<RouteReturn>,
								RouteValidatorResponse,
								MergedPath
							>,
					  ] extends [never]
					? AddRoute<
							Replies,
							Prefix,
							Routes,
							Stores,
							Validators,
							RouteMethod,
							MergedPath,
							RouteValidatorRequest,
							| Replies
							| ValidateResponse<
									Awaited<RouteReturn>,
									RouteValidatorResponse
							  >
						>
					: ResponseError<
							Awaited<RouteReturn>,
							RouteValidatorResponse,
							MergedPath
						>;
	sse: <
		const RouteMethod extends Exclude<HttpMethod, "HEAD">,
		const RoutePath extends `/${string}`,
		const RouteFrame extends AnySSEFrame = never,
		const RouteResult extends AnyFail | AnyOk | void = void,
		const RouteValidatorRequest extends ValidatorSchemas =
			NonNullable<unknown>,
		const RouteValidatorResponse extends ResponseSchemas = never,
		MergedPath extends `/${string}` = MergePaths<Prefix, RoutePath>,
	>(
		method: RouteMethod,
		path: RoutePath,
		handler: SSEHandler<
			MergedPath,
			SSEGenerator<RouteFrame, RouteResult>,
			Stores,
			MergeValidatorOutputs<
				Validators["outputs"],
				DeepInferValidatorOutput<RouteValidatorRequest>
			>
		>,
		options?: RouteOptions<
			RouteValidatorOptions<
				RouteValidatorRequest,
				MergedPath,
				RouteValidatorResponse
			>
		>,
	) => IsInvalidPath<MergedPath> extends true
		? {
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": MergedPath;
			}
		: UnservedParams<Validators["inputs"], MergedPath> extends true
			? {
					"a params validator of the module names a param that this path does not declare": MergedPath;
				}
			: BodilessBody<
						RouteMethod,
						Validators["outputs"],
						RouteValidatorRequest
				  > extends true
				? {
						"a GET, HEAD or TRACE route cannot validate a body": MergedPath;
					}
				: [FrameDataError<RouteFrame>] extends [never]
					? [
							Extract<"" | "return", SSEEventName<RouteFrame>>,
						] extends [never]
						? [
								ResponseError<
									Exclude<RouteResult, void>,
									RouteValidatorResponse,
									MergedPath
								>,
							] extends [never]
							? AddRoute<
									Replies,
									Prefix,
									Routes,
									Stores,
									Validators,
									RouteMethod,
									MergedPath,
									RouteValidatorRequest,
									| Ok<
											SSEStream<
												RouteFrame,
												| (undefined extends RouteResult
														? undefined
														: never)
												| ValidateResponse<
														Exclude<
															RouteResult,
															void
														>,
														RouteValidatorResponse
												  >
											>
									  >
									| Replies
									| ValidateResponse<
											Extract<RouteResult, AnyFail>,
											RouteValidatorResponse
									  >
								>
							: ResponseError<
									Exclude<RouteResult, void>,
									RouteValidatorResponse,
									MergedPath
								>
						: {
								"an event name cannot be empty, return or a wide string": {
									event: SSEEventName<RouteFrame>;
									path: MergedPath;
								};
							}
					: Record<
							FrameDataError<RouteFrame>,
							{ frame: RouteFrame; path: MergedPath }
						>;
	store: <StoreReturn>(
		handler: NoInfer<StoreCheck<Exclude<Awaited<StoreReturn>, AnyFail>>> &
			StoreFn<StoreReturn, Stores, ScopeOutputs<Validators>>,
	) => Awaited<StoreReturn> extends infer Resolved extends
		| AnyFail
		| Record<PropertyKey, unknown>
		? Module<
				Extract<Resolved, AnyFail> | Replies,
				Prefix,
				Routes,
				IntersectOrMerge<Stores, Exclude<Resolved, AnyFail>>,
				Validators
			>
		: never;
	use: <
		const ModuleReplies extends AnyFail | AnyOk,
		const ModulePrefix extends `/${string}`,
		const ModuleRoutes extends Record<PropertyKey, unknown>,
		const ModuleStores extends Record<PropertyKey, unknown>,
		const ModuleValidators extends ModuleValidatorsConstraint,
	>(
		module: Module<
			ModuleReplies,
			ModulePrefix,
			ModuleRoutes,
			ModuleStores,
			ModuleValidators
		>,
	) => [keyof ModuleRoutes] extends [never]
		? [ModulePrefix] extends ["/"]
			? Module<
					ModuleReplies | Replies,
					Prefix,
					Routes,
					IntersectOrMerge<Stores, ModuleStores>,
					[
						| keyof ModuleValidators["inputs"]
						| keyof ModuleValidators["outputs"],
					] extends [never]
						? Validators
						: KeepParams<
								Validators,
								{
									inputs: MergeValidatorInputs<
										Validators["inputs"],
										ModuleValidators["inputs"]
									>;
									outputs: MergeValidatorOutputs<
										Validators["outputs"],
										ModuleValidators["outputs"]
									>;
								}
							>
				>
			: {
					"a module without routes cannot take a prefix: its links apply to the routes declared after it": ModulePrefix;
				}
		: InheritedBodilessLeaf<
					Validators["outputs"],
					ModuleRoutes
			  > extends true
			? {
					"a GET, HEAD, TRACE or websocket route cannot follow a body validator": keyof ModuleRoutes;
				}
			: UnservedLeafParams<
						Validators["inputs"],
						Prefix,
						ModuleRoutes
				  > extends true
				? {
						"a params validator of the module names a param that a used route does not declare": keyof ModuleRoutes;
					}
				: Module<
						Replies,
						Prefix,
						MergeRoutes<
							Routes,
							Prefix extends "/"
								? LinkRoutes<
										ModuleRoutes,
										Replies,
										Validators["inputs"]
									>
								: NormalizePrefix<Prefix> extends `/${infer Rest}`
									? PathToObject<
											Rest,
											LinkRoutes<
												ModuleRoutes,
												Replies,
												PrefixInputs<
													Prefix,
													Validators["inputs"]
												>
											>
										>
									: LinkRoutes<
											ModuleRoutes,
											Replies,
											Validators["inputs"]
										>
						>,
						Stores,
						Validators
					>;
	validator: <const _ValidatorRequest extends ValidatorSchemas>(
		options: ValidatorOptions<_ValidatorRequest>,
	) => Module<
		Replies | ValidationFail<_ValidatorRequest>,
		Prefix,
		Routes,
		Stores,
		KeepParams<
			Validators,
			{
				inputs: MergeValidatorInputs<
					Validators["inputs"],
					DeepInferValidatorInput<_ValidatorRequest>
				>;
				outputs: MergeValidatorOutputs<
					Validators["outputs"],
					DeepInferValidatorOutput<_ValidatorRequest>
				>;
			}
		>
	>;
	ws: <
		const RoutePath extends `/${string}`,
		Incoming extends StandardSchemaV1 | undefined = undefined,
		Outgoing extends StandardSchemaV1 | undefined = undefined,
		const RouteValidatorRequest extends SocketValidatorSchemas =
			NonNullable<unknown>,
		MergedPath extends `/${string}` = MergePaths<Prefix, RoutePath>,
	>(
		path: RoutePath,
		definition: SocketDefinition<
			Incoming,
			Outgoing,
			Stores,
			NoInfer<
				ValidatorsWithParams<
					MergedPath,
					MergeValidatorOutputs<
						Validators["outputs"],
						DeepInferValidatorOutput<RouteValidatorRequest>
					>
				>
			>
		>,
		options?: RouteOptions<
			RouteValidatorOptions<RouteValidatorRequest, MergedPath>
		>,
	) => IsInvalidPath<MergedPath> extends true
		? {
				"a route path cannot contain a backslash, a * or dot segment, an optional static segment, a second rest param, a repeated param name or a param name that is not an identifier": MergedPath;
			}
		: UnservedParams<Validators["inputs"], MergedPath> extends true
			? {
					"a params validator of the module names a param that this path does not declare": MergedPath;
				}
			: InheritsBody<Validators["outputs"]> extends true
				? {
						"a websocket route cannot follow a body validator": MergedPath;
					}
				: [SocketContent<SchemaInput<Incoming>>] extends [
							SchemaInput<Incoming>,
					  ]
					? true extends HasBigInt<SchemaInput<Incoming>>
						? {
								"an incoming schema must accept the JSON or Uint8Array that a message arrives as": MergedPath;
							}
						: true extends HasBigInt<SchemaInput<Outgoing>>
							? {
									"an outgoing schema cannot carry a bigint: JSON has none": MergedPath;
								}
							: AddEndpoint<
									Replies,
									Prefix,
									Routes,
									Stores,
									Validators,
									"WS",
									MergedPath,
									RouteValidatorRequest,
									SocketMessages<
										SchemaInput<Incoming>,
										SchemaOutput<Outgoing>
									>
								>
					: {
							"an incoming schema must accept the JSON or Uint8Array that a message arrives as": MergedPath;
						};
}

export interface ModuleState {
	chain: ModuleChain;
	prefix: string;
	type: "MODULE";
}

type AddEndpoint<
	Replies extends AnyFail | AnyOk,
	Prefix extends `/${string}`,
	Routes extends Record<PropertyKey, unknown>,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends ModuleValidatorsConstraint,
	Method extends "WS" | HttpMethod,
	MergedPath extends `/${string}`,
	RouteValidatorRequest extends ValidatorSchemas,
	Response,
> =
	ExtractUrlParams<MergedPath> extends infer PathParams extends object
		? Module<
				Replies,
				Prefix,
				MergeRoutes<
					Routes,
					ParseRoute<
						Method,
						MergedPath,
						([
							PathParams extends unknown
								? keyof PathParams
								: never,
						] extends [never]
							? NonNullable<unknown>
							: {
									params: NonNullable<unknown> extends PathParams
										? PathParams | undefined
										: PathParams;
								}) &
							MergeValidatorInputs<
								Validators["inputs"],
								DeepInferValidatorInput<RouteValidatorRequest>
							>,
						Response
					>
				>,
				Stores,
				Validators
			>
		: never;

type AddRoute<
	Replies extends AnyFail | AnyOk,
	Prefix extends `/${string}`,
	Routes extends Record<PropertyKey, unknown>,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends ModuleValidatorsConstraint,
	RouteMethod extends HttpMethod,
	MergedPath extends `/${string}`,
	RouteValidatorRequest extends ValidatorSchemas,
	Response,
> = AddEndpoint<
	Replies,
	Prefix,
	Routes,
	Stores,
	Validators,
	RouteMethod,
	MergedPath,
	RouteValidatorRequest,
	| ([keyof RouteValidatorRequest] extends [never]
			? never
			: ValidationFail<RouteValidatorRequest>)
	| Response
>;

type BodilessBody<Method, Outputs, Request> = [Method] extends [
	"GET" | "HEAD" | "TRACE",
]
	? "body" extends keyof Request
		? true
		: InheritsBody<Outputs>
	: false;

type DotSegment = `${"." | "%2e" | "%2E"}${"." | "" | "%2e" | "%2E"}`;

type FrameData<Frame> = Frame extends AnySSEFrame ? Frame["data"] : never;

type FrameDataError<Frame> = [
	Extract<FrameData<Frame>, PromiseLike<unknown>>,
] extends [never]
	? true extends HasBigInt<FrameData<Frame>>
		? "a bigint is not JSON; convert it with String() or Number() before yielding"
		: never
	: "await the data before yielding";

type GroupValidators<
	Validators extends ModuleValidatorsConstraint,
	Path extends string,
> =
	ExtractUrlParams<Path> extends infer Params extends object
		? [Params extends unknown ? keyof Params : never] extends [never]
			? Validators
			: {
					inputs: Validators["inputs"];
					outputs: Validators["outputs"];
					params: Params;
				}
		: Validators;

type HasBodilessLeaf<
	Routes,
	Depth extends unknown[] = [],
> = Depth["length"] extends 16
	? false
	: true extends {
				[K in keyof Routes]: Routes[K] extends {
					method: infer Method extends string;
				}
					? Method extends "GET" | "HEAD" | "TRACE" | "WS"
						? true
						: HasBodilessLeaf<
								Omit<Routes[K], LeafKey>,
								[...Depth, unknown]
							>
					: HasBodilessLeaf<Routes[K], [...Depth, unknown]>;
		  }[keyof Routes]
		? true
		: false;

type HasOptionalStatic<Path extends string> =
	Path extends `${infer Head}?${infer Tail}`
		? Tail extends "" | `/${string}`
			? LastSegment<Head> extends `:${string}` | `...${string}`
				? HasOptionalStatic<Tail>
				: true
			: HasOptionalStatic<Tail>
		: false;

type InheritedBodilessLeaf<Outputs, Routes> =
	InheritsBody<Outputs> extends true ? HasBodilessLeaf<Routes> : false;

type InheritsBody<Outputs> = "body" extends keyof Outputs
	? string extends keyof Outputs
		? false
		: true
	: false;

type InvalidParamName =
	| `${"0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"}${string}`
	| `${string}${'"' | "-" | "," | ";" | ":" | "!" | "?" | "." | "'" | " " | "(" | ")" | "[" | "]" | "{" | "}" | "@" | "*" | "&" | "#" | "%" | "`" | "^" | "+" | "<" | "=" | ">" | "|" | "~"}${string}`;

type InvalidPath =
	| `${string}/...${string}/...${string}`
	| `${string}/*${"?" | ""}/${string}`
	| `${string}/*${"?" | ""}`
	| `${string}/${":" | "..."}${"?" | ""}/${string}`
	| `${string}/${":" | "..."}${"?" | ""}`
	| `${string}/${DotSegment}/${string}`
	| `${string}/${DotSegment}`
	| `${string}\\${string}`;

type IsInvalidPath<Path extends string> = Path extends InvalidPath
	? true
	: HasOptionalStatic<Path> extends true
		? true
		: [InvalidParamName & keyof ExtractUrlParams<Path>] extends [never]
			? false
			: true;

type KeepParams<Validators, Rebuilt> = Validators extends {
	params: infer Params;
}
	? { params: Params } & Rebuilt
	: Rebuilt;

type LastSegment<Path extends string> = Path extends `${string}/${infer Rest}`
	? LastSegment<Rest>
	: Path;

type LeafParams<Request> = Request extends { params?: infer Params }
	? NonNullable<Params>
	: NonNullable<unknown>;

type LinkRoutes<Routes, Replies, Inputs> = [Replies] extends [never]
	? [keyof Inputs] extends [never]
		? Routes
		: LinkTree<Routes, never, Inputs>
	: LinkTree<Routes, Replies, Inputs>;

type LinkTree<Routes, Replies, Inputs> = {
	[K in keyof Routes]: Routes[K] extends {
		method: infer Method extends string;
	}
		? ([Exclude<keyof Routes[K], LeafKey>] extends [never]
				? unknown
				: LinkTree<Omit<Routes[K], LeafKey>, Replies, Inputs>) & {
				method: Method;
				request: Inputs & Routes[K]["request" & keyof Routes[K]];
				response: Method extends "WS"
					? Routes[K]["response" & keyof Routes[K]]
					: Replies | Routes[K]["response" & keyof Routes[K]];
			}
		: LinkTree<Routes[K], Replies, Inputs>;
};

type ModuleChain = (
	| AnyGroup
	| AnyMiddleware
	| AnyRoute
	| AnyStore
	| AnyValidator
	| ModuleState
)[];

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS4023)
type ModuleConstructor = {
	new <const Prefix extends `/${string}` = "/">(options?: {
		prefix?: Prefix | undefined;
	}): Module<
		never,
		NoInfer<Prefix>,
		NonNullable<unknown>,
		NonNullable<unknown>,
		GroupValidators<
			{ inputs: NonNullable<unknown>; outputs: NonNullable<unknown> },
			NoInfer<Prefix>
		>
	>;
	prototype: Record<
		| "group"
		| "middleware"
		| "route"
		| "sse"
		| "store"
		| "use"
		| "validator"
		| "ws",
		(this: never, ...args: never[]) => unknown
	>;
};

interface ModuleValidatorsConstraint {
	inputs: Record<PropertyKey, unknown>;
	outputs: Record<PropertyKey, unknown>;
}

type ModuleValidatorShape = {
	response?: unknown;
} & ValidatorOptions<ValidatorSchemas>;

type PrefixInputs<Prefix extends string, Inputs> =
	ExtractUrlParams<Prefix> extends infer Params extends object
		? [Params extends unknown ? keyof Params : never] extends [never]
			? Inputs
			: { params: Params } & Inputs
		: Inputs;

type RouteValidatorShape = RouteValidatorOptions<
	ValidatorSchemas,
	string,
	ResponseSchemas
>;

type ScopeOutputs<Validators extends ModuleValidatorsConstraint> =
	Validators extends { params: infer Params extends object }
		? Merge<{ params: Params }, Validators["outputs"]>
		: Validators["outputs"];

type SocketValidatorSchemas = { body?: undefined } & Omit<
	ValidatorSchemas,
	"body"
>;

type StoreCheck<Value> = unknown extends Value
	? unknown
	: [keyof Value] extends [never]
		? [Extract<Value, null | undefined>] extends [never]
			? "a store must return at least one key; use middleware for checks"
			: "a store returns an object or a fail, never null or undefined: return a fail or an object with optional keys"
		: [Value] extends [Record<PropertyKey, unknown>]
			? unknown
			: "a store returns a plain object type: spread an interface value ({ ...value }) or declare it with type";

type UnservedLeaf<
	Missing extends string,
	Routes,
	Depth extends unknown[] = [],
> = Depth["length"] extends 16
	? false
	: true extends {
				[K in keyof Routes]: Routes[K] extends {
					request: infer Request;
				}
					? [Exclude<Missing, keyof LeafParams<Request>>] extends [
							never,
						]
						? UnservedLeaf<
								Missing,
								Omit<Routes[K], LeafKey>,
								[...Depth, unknown]
							>
						: true
					: UnservedLeaf<Missing, Routes[K], [...Depth, unknown]>;
		  }[keyof Routes]
		? true
		: false;

type UnservedLeafParams<
	Inputs,
	Prefix extends string,
	Routes,
> = Prefix extends `${string}/${":" | "..."}${string}`
	? false
	: Inputs extends { params: infer Params }
		? 0 extends 1 & Routes
			? false
			: ValidatedParamNames<Params> extends infer Missing extends string
				? [Missing] extends [never]
					? false
					: UnservedLeaf<Missing, Routes>
				: false
		: false;

type UnservedParams<Inputs, Path extends string> = Inputs extends {
	params: infer Params;
}
	? [
			Exclude<ValidatedParamNames<Params>, keyof ExtractUrlParams<Path>>,
		] extends [never]
		? false
		: true
	: false;

type ValidatedParamNames<Params> = Exclude<
	keyof Params & string,
	string extends keyof Params ? string : never
>;

export const Module = function (
	this: ModuleState,
	{ prefix = "" }: { prefix?: string } = {},
) {
	this.chain = [];
	this.prefix = prefix;
	this.type = "MODULE";
} as unknown as ModuleConstructor;

const extend = (
	module: ModuleState,
	link: ModuleChain[number] | undefined,
): ModuleState => {
	const { chain } = module;

	if (Object.isFrozen(chain)) {
		throw new Error(
			chain === STALE
				? "module already extended: a Module is built by chaining, so call each method on the value the previous call returned"
				: "module already compiled: declare routes before compile(), listen() or the first fetch",
		);
	}

	if (link !== undefined) {
		chain.push(link);
	}

	const next = Object.create(Module.prototype) as ModuleState;

	next.chain = chain;
	next.prefix = module.prefix;
	next.type = "MODULE";
	module.chain = STALE;

	return next;
};

const shareContent = (reply: AnyFail | AnyOk): unknown => {
	const content: unknown = reply.content;

	return classifyContent(content) === CONTENT_STREAM &&
		!(content instanceof Blob) &&
		!(content instanceof FormData)
		? new Response(content as Bun.BodyInit, {
				status: reply.status as number,
			})
		: content;
};

const checkSocketSchema = (
	schema: unknown,
	direction: string,
	path: string,
): void => {
	if (schema !== undefined && readStandard(schema) === undefined) {
		throw new Error(
			`${direction} schema of websocket route "${path}" must be a Standard Schema`,
		);
	}
};

Module.prototype.group = function (
	this: ModuleState,
	handler: AnyGroupFn,
	{ prefix = "" }: AnyGroupOptions = {},
): ModuleState {
	return extend(this, {
		handler,
		prefix: prefix as `/${string}`,
		type: "GROUP",
	});
};

Module.prototype.middleware = function (
	this: ModuleState,
	handler: AnyMiddlewareFn,
): ModuleState {
	return extend(this, { handler, type: "MIDDLEWARE" as const });
};

Module.prototype.use = function (
	this: ModuleState,
	module: ModuleState,
): ModuleState {
	if (module.chain === STALE) {
		throw new Error(
			"use() got a module that was extended afterwards: pass the value its last call returned",
		);
	}

	return extend(this, module);
};

Module.prototype.route = function (
	this: ModuleState,
	method: HttpMethod,
	path: `/${string}`,
	handler: AnyRouteHandler,
	options?: AnyRouteOptions,
): ModuleState {
	if (options !== undefined) {
		checkRouteOptions(options);
	}

	const isFn = typeof handler === "function";
	const reply = handler as AnyFail | AnyOk;
	const content: unknown = isFn ? undefined : shareContent(reply);
	const validator = options?.validator as RouteValidatorShape | undefined;

	return extend(this, {
		handler: isFn
			? (handler as AnyRouteFn)
			: content instanceof Response
				? (): AnyFail | AnyOk => withContent(reply, content.clone())
				: (): AnyFail | AnyOk => reply,
		method,
		path,
		sse: false,
		static: !isFn && typeof content !== "function",
		type: "ROUTE" as const,
		validator:
			validator === undefined
				? undefined
				: createValidator(validator.request, validator.response),
	});
};

Module.prototype.sse = function (
	this: ModuleState,
	method: HttpMethod,
	path: `/${string}`,
	handler: AnyRouteFn,
	options?: AnyRouteOptions,
): ModuleState {
	if (method === "HEAD") {
		throw new Error(
			`SSE route "${path}" cannot use HEAD: a HEAD response has no body to stream`,
		);
	}

	if (options !== undefined) {
		checkRouteOptions(options);
	}

	const validator = options?.validator as RouteValidatorShape | undefined;

	return extend(this, {
		handler,
		method,
		path,
		sse: true,
		static: false,
		type: "ROUTE" as const,
		validator:
			validator === undefined
				? undefined
				: createValidator(validator.request, validator.response),
	});
};

Module.prototype.store = function (
	this: ModuleState,
	handler: AnyStoreFn,
): ModuleState {
	return extend(this, { handler, type: "STORE" as const });
};

Module.prototype.validator = function (
	this: ModuleState,
	options: ModuleValidatorShape,
): ModuleState {
	checkValidatorOptions(options);

	const { request, response } = options;

	if (response !== undefined) {
		throw new Error(
			"a module validator takes request schemas only; declare response schemas on the route",
		);
	}

	return extend(this, createValidator(request));
};

Module.prototype.ws = function (
	this: ModuleState,
	path: `/${string}`,
	definition: AnySocketDefinition,
	routeOptions?: AnyRouteOptions,
): ModuleState {
	if (routeOptions !== undefined) {
		checkRouteOptions(routeOptions);
	}

	const options = routeOptions?.validator as RouteValidatorShape | undefined;
	const request = options?.request;

	if (request?.body !== undefined) {
		throw new Error("a websocket handshake has no body to validate");
	}

	if (options?.response !== undefined) {
		throw new Error("a websocket route takes request schemas only");
	}

	checkSocketSchema(definition.incoming, "incoming", path);
	checkSocketSchema(definition.outgoing, "outgoing", path);

	return extend(this, {
		handler: (): undefined => undefined,
		method: "GET",
		path,
		socket: definition,
		sse: false,
		static: false,
		type: "ROUTE" as const,
		validator: createValidator(request),
	});
};
