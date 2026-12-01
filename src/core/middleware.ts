import type { Context } from "@/core/context";
import type { AnyFail, AnyOk } from "@/core/reply";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export type AnyMiddleware = Middleware<any, any, any>;

export type AnyMiddlewareFn = MiddlewareFn<any, any, any>;

export type MiddlewareFn<
	Return extends MaybePromise<AnyFail | AnyOk | Next> = Next | Promise<Next>,
	Stores extends Record<PropertyKey, unknown> = Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown> = Record<
		PropertyKey,
		unknown
	>,
> = (
	context: Context<Stores, Validators>,
	next: () => Next | Promise<Next>,
) => Return;

interface Middleware<
	Return extends MaybePromise<AnyFail | AnyOk | Next>,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown>,
> {
	handler: MiddlewareFn<Return, Stores, Validators>;
	type: "MIDDLEWARE";
}

declare const NEXT: unique symbol;

export interface Next {
	readonly [NEXT]: true;
}
