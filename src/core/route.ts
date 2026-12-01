import type { Context } from "@/core/context";
import type { AnyFail, AnyOk } from "@/core/reply";
import type { ResponseSchemas } from "@/core/response-validator";
import type { AnySocketDefinition } from "@/core/socket";
import type {
	AnyValidator,
	DeepInferValidatorOutput,
	MergeValidatorOutputs,
	RouteValidatorOptions,
	ValidatorSchemas,
} from "@/core/validator";
import type { ExtractUrlParams } from "@/utils/types/extract-url-params";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { Merge } from "@/utils/types/merge";
import type { AnySSEFrame } from "@/utils/types/sse-frame";

export type AnyRoute = Route<HttpMethod, any, any, any, any, any>;

export type AnyRouteFn = RouteFn<any, any, any, any>;

export type AnyRouteHandler = RouteHandler<any, any, any, any>;

export type AnyRouteOptions = RouteOptions<any>;

export type LeafKey = "method" | "request" | "response";

export type MergeRoutes<T extends object, U extends object> = U extends unknown
	? T & U
	: never;

export type ParseRoute<
	Method extends "WS" | HttpMethod,
	Path extends `/${string}`,
	Request,
	Response,
> = Path extends "/"
	? Record<
			Lowercase<Method>,
			{ method: Uppercase<Method>; request: Request; response: Response }
		>
	: PathToObject<
			Path extends `/${infer Rest}` ? Rest : Path,
			Record<
				Lowercase<Method>,
				{
					method: Uppercase<Method>;
					request: Request;
					response: Response;
				}
			>
		>;

export type PathToObject<
	Path extends string,
	Value,
> = Path extends `${infer First}/${infer Rest}`
	? Record<First, PathToObject<Rest, Value>>
	: Record<Path, Value>;

export type RouteHandler<
	Path extends `/${string}`,
	Return extends MaybePromise<AnyFail | AnyOk>,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown>,
> = ((AnyFail | AnyOk) & Return) | RouteFn<Path, Return, Stores, Validators>;

export interface RouteOptions<
	Options extends RouteValidatorOptions<
		ValidatorSchemas,
		string,
		ResponseSchemas
	>,
> {
	validator?: Options | undefined;
}

export type SSEGenerator<
	Frame extends AnySSEFrame = AnySSEFrame,
	Result extends AnyFail | AnyOk | void = AnyFail | AnyOk | void,
> = AsyncGenerator<Frame, Result, undefined>;

export type SSEHandler<
	Path extends `/${string}`,
	Return extends SSEGenerator,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown>,
> = RouteFn<Path, Return, Stores, Validators>;

export interface SSEStream<
	Frame extends AnySSEFrame,
	Result extends AnyFail | AnyOk | undefined,
> {
	readonly frame: Frame;
	readonly result: Result;
}

export type ValidatorsWithParams<
	Path extends string,
	Validators extends Record<PropertyKey, unknown>,
> =
	ExtractUrlParams<Path> extends infer Params
		? [Params] extends [never]
			? never
			: [Params extends unknown ? keyof Params : never] extends [never]
				? Validators
				: "params" extends keyof Validators
					? Merge<{ params: Params }, Validators>
					: { params: Params } & Validators
		: never;

interface Route<
	Method extends HttpMethod,
	Path extends `/${string}`,
	Return extends MaybePromise<AnyFail | AnyOk> | SSEGenerator,
	Stores extends Record<PropertyKey, unknown>,
	Options extends RouteValidatorOptions<
		ValidatorSchemas,
		string,
		ResponseSchemas
	>,
	Validators extends Record<PropertyKey, unknown>,
> {
	handler: RouteFn<
		Path,
		Return,
		Stores,
		MergeValidatorOutputs<
			Validators,
			DeepInferValidatorOutput<NonNullable<Options["request"]>>
		>
	>;
	method: Method;
	path: Path;
	socket?: AnySocketDefinition | undefined;
	sse: boolean;
	static: boolean;
	type: "ROUTE";
	validator?: AnyValidator | undefined;
}

type RouteFn<
	Path extends `/${string}`,
	Return extends MaybePromise<AnyFail | AnyOk> | SSEGenerator,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown>,
> = (
	context: NoInfer<Context<Stores, ValidatorsWithParams<Path, Validators>>>,
) => Return;
