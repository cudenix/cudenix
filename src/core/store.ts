import type { Context } from "@/core/context";

export type AnyStore = Store<any, any, any>;

export type AnyStoreFn = StoreFn<any, any, any>;

export type StoreFn<
	Return,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown>,
> = (context: Context<Stores, Validators>) => Return;

interface Store<
	Return,
	Stores extends Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown>,
> {
	handler: StoreFn<Return, Stores, Validators>;
	type: "STORE";
}
