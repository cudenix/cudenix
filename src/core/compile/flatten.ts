import type { AnyGroup } from "@/core/group";
import type { AnyMiddleware } from "@/core/middleware";
import { type AnyModule, Module, type ModuleState } from "@/core/module";
import type { AnyRoute } from "@/core/route";
import { STALE } from "@/core/stale";
import type { AnyStore } from "@/core/store";
import type { AnyValidator } from "@/core/validator";
import { joinPath } from "@/utils/paths/join-path";

export interface DeclaredRoute {
	chain: EndpointChain;
	path: string;
	route: AnyRoute;
}

export type EndpointChain = (AnyMiddleware | AnyStore | AnyValidator)[];

const throwStale = (subject: string): never => {
	throw new Error(`${subject}: pass the value its last call returned`);
};

// apart from flattenModuleTree, so an app without groups never compiles it
const flattenGroup = (
	declared: DeclaredRoute[],
	modules: ModuleState[],
	link: AnyGroup,
	chain: EndpointChain,
	prefix: string,
): void => {
	const groupPrefix = joinPath(prefix, link.prefix as string);
	const groupModule = new Module({
		prefix: groupPrefix as `/${string}`,
	}) as unknown as ModuleState;
	const groupChain = [...chain];

	groupModule.chain = groupChain;

	const returned = link.handler(groupModule) as ModuleState | undefined;

	if (returned?.chain !== groupChain) {
		throw new Error(
			returned?.chain === STALE
				? `group "${groupPrefix}" callback must return the value the last call returned`
				: `group "${groupPrefix}" callback must return the module it receives`,
		);
	}

	flattenModuleTree(declared, modules, returned, [], "");
};

const flattenModuleTree = (
	declared: DeclaredRoute[],
	modules: ModuleState[],
	module: ModuleState,
	chain: EndpointChain,
	inheritedPath: string,
): void => {
	const moduleChain = module.chain;

	if (moduleChain === STALE) {
		throwStale("a used module was extended afterwards");
	}

	const prefix = joinPath(inheritedPath, module.prefix);

	modules.push(module);

	let sharedChain: EndpointChain | undefined;

	for (let i = 0; i < moduleChain.length; i++) {
		const link = moduleChain[i]!;
		const { type } = link;

		if (type === "GROUP") {
			flattenGroup(declared, modules, link, chain, prefix);

			continue;
		}

		if (type === "MIDDLEWARE" || type === "STORE" || type === "VALIDATOR") {
			if (!chain.includes(link)) {
				chain.push(link);

				sharedChain = undefined;
			}

			continue;
		}

		if (type === "MODULE") {
			const beforeLength = chain.length;
			const beforeDeclared = declared.length;

			flattenModuleTree(declared, modules, link, chain, prefix);

			if (declared.length !== beforeDeclared) {
				chain.length = beforeLength;
			} else if (link.prefix !== "" && link.prefix !== "/") {
				throw new Error(
					`a used module without routes cannot take a prefix ("${link.prefix}"): its links apply to the routes declared after it`,
				);
			} else if (chain.length !== beforeLength) {
				sharedChain = undefined;
			}

			continue;
		}

		let routeChain: EndpointChain;

		if (link.validator !== undefined && link.validator.keys.length > 0) {
			routeChain = [...chain, link.validator];
		} else {
			sharedChain ??= [...chain];

			routeChain = sharedChain;
		}

		declared.push({
			chain: routeChain,
			path: joinPath(prefix, link.path as string),
			route: link,
		});
	}
};

export const flatten = (
	module: AnyModule,
	modules: ModuleState[],
): DeclaredRoute[] => {
	const root = module as unknown as ModuleState;

	if (root.chain === STALE) {
		throwStale("the module passed to new Cudenix was extended afterwards");
	}

	const declared: DeclaredRoute[] = [];

	flattenModuleTree(declared, modules, root, [], "");

	return declared;
};
