import { compose, type Run } from "@/core/chain";
import type { Allow } from "@/core/compile/allow";
import type { CompiledRoute } from "@/core/compile/compile";
import type { DeclaredRoute, EndpointChain } from "@/core/compile/flatten";
import { isNativePath } from "@/core/compile/native";
import { find, type MethodData } from "@/core/compile/router";
import type { AnyContext, ContextRequest } from "@/core/context";
import type { AnyFail } from "@/core/reply";
import type { AnyRoute } from "@/core/route";
import { PARAM_FLAG_REST } from "@/utils/paths/compile-path-pattern";
import type { HttpMethod } from "@/utils/types/http-method";

const commonChain = (routes: readonly CompiledRoute[]): EndpointChain => {
	const first = routes[0]!.chain;
	const chain: EndpointChain = [];

	for (let i = 0; i < first.length; i++) {
		const link = first[i]!;

		if (link.type === "VALIDATOR") {
			return chain;
		}

		for (let j = 1; j < routes.length; j++) {
			if (routes[j]!.chain[i] !== link) {
				return chain;
			}
		}

		chain.push(link);
	}

	return chain;
};

export const prefixLength = (chain: EndpointChain): number => {
	let length = 0;

	while (length < chain.length && chain[length]!.type !== "VALIDATOR") {
		length++;
	}

	return length;
};

type PrefixHandler = (context: AnyContext) => AnyFail | undefined;

type PrefixRuns = (chain: EndpointChain) => Run;

const requestedMethod = (context: AnyContext): null | string =>
	(context.request as ContextRequest).raw.headers.get(
		"access-control-request-method",
	);

const isPrefixOf = (prefix: EndpointChain, chain: EndpointChain): boolean => {
	if (prefixLength(chain) !== prefix.length) {
		return false;
	}

	for (let i = 0; i < prefix.length; i++) {
		if (chain[i] !== prefix[i]) {
			return false;
		}
	}

	return true;
};

// a bound chain keeps the links before its first validator, and routes of one module share a declared chain
const hasOnePrefix = (declared: readonly DeclaredRoute[]): boolean => {
	const prefix = declared[0]!.chain;

	let length: number | undefined;
	let previous = prefix;

	for (let i = 1; i < declared.length; i++) {
		const { chain } = declared[i]!;

		if (chain === previous) {
			continue;
		}

		previous = chain;
		length ??= prefixLength(prefix);

		for (let j = 0; j < length; j++) {
			if (chain[j] !== prefix[j]) {
				return false;
			}
		}

		if (chain.length > length && chain[length]!.type !== "VALIDATOR") {
			return false;
		}
	}

	return true;
};

export const optionsRoute = (handler: PrefixHandler, path: string): AnyRoute =>
	({
		handler,
		method: "OPTIONS",
		path,
		sse: false,
		static: false,
		type: "ROUTE",
		validator: undefined,
	}) as unknown as AnyRoute;

// a preflight runs the prefix of the route that answers its requested method, and a 405 the prefix of its path
export const createPrefixRuns = (handler: PrefixHandler): PrefixRuns => {
	const route = optionsRoute(handler, "");
	const runs = new Map<EndpointChain, Run>();

	return (chain) => {
		let run = runs.get(chain);

		if (run === undefined) {
			run = compose({
				chain: chain.slice(0, prefixLength(chain)),
				route,
			});
			runs.set(chain, run);
		}

		return run;
	};
};

interface PreflightState {
	readonly flattened: readonly DeclaredRoute[];
	readonly handler: PrefixHandler;
	isUniform: boolean | undefined;
	prefixRuns: PrefixRuns | undefined;
	readonly strictTables: ReadonlyMap<string, () => MethodData>;
	readonly tables: ReadonlyMap<string, MethodData>;
}

// a static pattern finds the same route of each method for every url, so its first request settles whether the requested method matters
const resolveStatic = (
	prefix: EndpointChain,
	common: Run,
	tables: ReadonlyMap<string, MethodData>,
	prefixRuns: PrefixRuns,
	url: string,
): Run => {
	const chains = new Map<string, EndpointChain>();

	let isShared = true;

	for (const [method, table] of tables) {
		const chain = find(table, url)?.chain;

		if (chain !== undefined) {
			chains.set(method, chain);
			isShared &&= isPrefixOf(prefix, chain);
		}
	}

	if (isShared) {
		return common;
	}

	return (context) => {
		const requested = requestedMethod(context);
		const chain = requested === null ? undefined : chains.get(requested);

		return chain === undefined
			? common(context)
			: prefixRuns(chain)(context);
	};
};

const createPreflight =
	(
		common: Run,
		{ strictTables, tables }: PreflightState,
		prefixRuns: PrefixRuns,
	): Run =>
	(context) => {
		const requested = requestedMethod(context);
		const table = requested === null ? undefined : tables.get(requested);
		const { url } = (context.request as ContextRequest).raw;

		let endpoint = table === undefined ? undefined : find(table, url);

		// a rest may refuse the url, and then the route after it answers the request
		if (endpoint?.paramFlags.includes(PARAM_FLAG_REST) === true) {
			endpoint = find(strictTables.get(requested!)!(), url);
		}

		const chain = endpoint?.chain;

		return chain === undefined
			? common(context)
			: prefixRuns(chain)(context);
	};

const resolvePreflight = (
	state: PreflightState,
	isStatic: boolean,
	chain: EndpointChain,
	common: Run,
	url: string,
): Run => {
	state.isUniform ??= hasOnePrefix(state.flattened);

	if (state.isUniform) {
		return common;
	}

	state.prefixRuns ??= createPrefixRuns(state.handler);

	return isStatic
		? resolveStatic(chain, common, state.tables, state.prefixRuns, url)
		: createPreflight(common, state, state.prefixRuns);
};

// compile() leaves to the first OPTIONS whether a preflight must look up the route of its requested method
const createLazyPreflight = (
	state: PreflightState,
	isStatic: boolean,
	chain: EndpointChain,
	common: Run,
): Run => {
	let resolved: Run | undefined;

	return (context) => {
		resolved ??= resolvePreflight(
			state,
			isStatic,
			chain,
			common,
			(context.request as ContextRequest).raw.url,
		);

		return resolved(context);
	};
};

export const addAutomaticOptions = (
	compiled: Partial<Record<HttpMethod, CompiledRoute[]>>,
	allow: Allow,
	tables: ReadonlyMap<string, MethodData>,
	flattened: readonly DeclaredRoute[],
	strictTables: ReadonlyMap<string, () => MethodData>,
): void => {
	const declared = compiled.OPTIONS ?? [];
	const declaredPatterns = new Set<string>();
	const groups = new Map<string, CompiledRoute[]>();

	for (let i = 0; i < declared.length; i++) {
		declaredPatterns.add(declared[i]!.pattern);
	}

	for (const method in compiled) {
		if (method === "OPTIONS") {
			continue;
		}

		const routes = compiled[method as HttpMethod]!;

		for (let i = 0; i < routes.length; i++) {
			const route = routes[i]!;

			// the HEAD routes derived from GET follow the declared ones until assembleMethod sorts them, and share their GET's pattern
			if (route.route.method !== method) {
				break;
			}

			if (declaredPatterns.has(route.pattern)) {
				continue;
			}

			const group = groups.get(route.pattern);
			const fallback = route.socket?.fallback;

			if (group === undefined) {
				groups.set(
					route.pattern,
					fallback === undefined ? [route] : [route, fallback],
				);
			} else {
				group.push(route);

				if (fallback !== undefined) {
					group.push(fallback);
				}
			}
		}
	}

	if (groups.size === 0) {
		return;
	}

	const handler: PrefixHandler = (context) => {
		context.response.headers.set(
			"allow",
			allow.list((context.request as ContextRequest).raw.url),
		);
	};
	const isNative = declared.length === 0;
	const state: PreflightState = {
		flattened,
		handler,
		isUniform: undefined,
		prefixRuns: undefined,
		strictTables,
		tables,
	};

	for (const routes of groups.values()) {
		const first = routes[0]!;
		const route = {
			handler,
			method: "OPTIONS",
			path: first.path,
			sse: false,
			static: false,
			type: "ROUTE",
			validator: undefined,
		} as unknown as AnyRoute;
		const chain = commonChain(routes);
		const common = compose({ chain, route });

		declared.push({
			...first,
			chain,
			content: undefined,
			native: isNative && isNativePath(first.path),
			response: undefined,
			route,
			run: createLazyPreflight(
				state,
				first.paramKeys.length === 0,
				chain,
				common,
			),
			socket: undefined,
			synthetic: true,
		});
	}

	compiled.OPTIONS = declared;
};
