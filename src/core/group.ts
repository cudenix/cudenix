import type { AnyModule } from "@/core/module";

export type AnyGroup = Group<any, any, any>;

export type AnyGroupFn = GroupFn<any, any>;

export type AnyGroupOptions = GroupOptions<any>;

export type GroupFn<Module extends AnyModule, Return extends AnyModule> = (
	module: Module,
) => Return;

export interface GroupOptions<Prefix extends `/${string}`> {
	prefix?: Prefix | undefined;
}

interface Group<
	Module extends AnyModule,
	Prefix extends `/${string}`,
	Return extends AnyModule,
> {
	handler: GroupFn<Module, Return>;
	prefix: Prefix;
	type: "GROUP";
}
