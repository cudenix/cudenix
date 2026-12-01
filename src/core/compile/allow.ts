import { compose, type Run } from "@/core/chain";
import type { AppState, CompiledRoute } from "@/core/compile/compile";
import type { EndpointChain } from "@/core/compile/flatten";
import {
	createPrefixRuns,
	optionsRoute,
	prefixLength,
} from "@/core/compile/options";
import {
	createAnchoredRegExp,
	type Endpoint,
	find,
	findDepth,
	keyOf,
	type MethodData,
	type NotFound,
	pathStart,
} from "@/core/compile/router";
import type { ContextRequest } from "@/core/context";
import { handle, handleHead } from "@/core/handle";
import type { ModuleState } from "@/core/module";
import { fail } from "@/core/reply";
import { NOT_FOUND } from "@/core/response";
import { stampDate } from "@/utils/headers/stamp-date";
import {
	compilePathPattern,
	PARAM_FLAG_REST,
} from "@/utils/paths/compile-path-pattern";
import { joinPath } from "@/utils/paths/join-path";
import { isKeyableSegment } from "@/utils/paths/segment-kind";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export interface Allow {
	list: (this: void, url: string, exists?: boolean) => string;
	miss: (this: void, request: Request) => Response;
	sharedMiss: (this: void, request: Request) => Response;
}

export interface Misses {
	miss: Miss;
	notFound: NotFound;
	sharedMiss: Miss;
}

type Miss = MethodData["miss"];

type PathsByMethod = Pick<PatternsByMethod, "get">;

type PatternsByMethod = ReadonlyMap<HttpMethod, readonly string[]>;

const MIN_SPLIT_ALTERNATIVES = 1536;

const MIN_SPLIT_SOURCE = 262_144;

// one RegExp answers faster than a split below the point where the JIT gives up, about 2 000 alternatives or a few hundred KiB, and a longer url makes a split slower
const isPartitioned = (alternatives: number, source: number): boolean =>
	alternatives >= MIN_SPLIT_ALTERNATIVES || source >= MIN_SPLIT_SOURCE;

const NO_CONTENT_INIT = { status: 204 };

const NOT_ALLOWED_INIT = { status: 405 } as const;

// a header set on the built Response costs a third less than a headers object in its init
const answer = (request: Request, allow: string): Response => {
	const answered = new Response(
		undefined,
		request.method === "OPTIONS" ? NO_CONTENT_INIT : NOT_ALLOWED_INIT,
	);

	answered.headers.set("allow", allow);

	return answered;
};

const createMethodRegExps = (
	names: readonly HttpMethod[],
	bareByMethod: PatternsByMethod,
): RegExp[] => {
	const regexps: RegExp[] = [];

	for (let i = 0; i < names.length; i++) {
		regexps.push(
			createAnchoredRegExp(bareByMethod.get(names[i]!)!.join("|")),
		);
	}

	return regexps;
};

const createList = (
	methods: readonly HttpMethod[],
	bareByMethod: PatternsByMethod,
	isWhole?: true,
): Allow["list"] | undefined => {
	const names: HttpMethod[] = [];
	const every = new Set<string>();

	for (let i = 0; i < methods.length; i++) {
		const patterns = bareByMethod.get(methods[i]!);

		if (patterns !== undefined) {
			// every allow ends in OPTIONS, and a path that declares only OPTIONS still exists for the other methods
			if (methods[i] !== "OPTIONS") {
				names.push(methods[i]!);
			}

			for (let j = 0; j < patterns.length; j++) {
				every.add(patterns[j]!);
			}
		}
	}

	const alternatives = [...every].join("|");

	if (isWhole !== true && isPartitioned(every.size, alternatives.length)) {
		return undefined;
	}

	const any =
		every.size === 0 ? undefined : createAnchoredRegExp(alternatives);

	let regexps: RegExp[] | undefined;

	const list = (url: string, exists?: boolean): string => {
		if (exists !== true && (any === undefined || !any.test(url))) {
			return "";
		}

		// a miss never reads the per-method RegExps, so the first 405 or OPTIONS parses them
		regexps ??= createMethodRegExps(names, bareByMethod);

		let allow = "";

		for (let i = 0; i < names.length; i++) {
			if (regexps[i]!.test(url)) {
				allow += `${names[i]!}, `;
			}
		}

		return `${allow}OPTIONS`;
	};

	return list;
};

const addPattern = (
	byMethod: Map<HttpMethod, string[]>,
	method: HttpMethod,
	pattern: string,
): void => {
	const patterns = byMethod.get(method);

	if (patterns === undefined) {
		byMethod.set(method, [pattern]);
	} else {
		patterns.push(pattern);
	}
};

const partitionList = (
	methods: readonly HttpMethod[],
	bareByMethod: PatternsByMethod,
	pathsByMethod: PathsByMethod,
): Allow["list"] => {
	const segmented: string[][] = [];

	for (let i = 0; i < methods.length; i++) {
		const paths = pathsByMethod.get(methods[i]!)!;

		for (let j = 0; j < paths.length; j++) {
			segmented.push(
				paths[j]!.split("/").filter((segment) => segment !== ""),
			);
		}
	}

	const depth = findDepth(segmented);
	const everywhere = new Map<HttpMethod, string[]>();
	const keyed = new Map<string, Map<HttpMethod, string[]>>();

	let index = 0;

	for (let i = 0; i < methods.length; i++) {
		const method = methods[i]!;
		const bares = bareByMethod.get(method)!;

		for (let j = 0; j < bares.length; j++) {
			const segment = segmented[index++]![depth];

			if (!isKeyableSegment(segment)) {
				addPattern(everywhere, method, bares[j]!);

				continue;
			}

			const key = segment ?? "";
			let group = keyed.get(key);

			if (group === undefined) {
				group = new Map();
				keyed.set(key, group);
			}

			addPattern(group, method, bares[j]!);
		}
	}

	const lists = new Map<string, Allow["list"]>();

	for (const [key, group] of keyed) {
		for (const [method, bares] of everywhere) {
			for (let i = 0; i < bares.length; i++) {
				addPattern(group, method, bares[i]!);
			}
		}

		lists.set(key, createList(methods, group, true)!);
	}

	const fallback =
		everywhere.size === 0
			? undefined
			: createList(methods, everywhere, true);

	return (url) => {
		const list = lists.get(keyOf(url, pathStart(url), depth)) ?? fallback;

		return list === undefined ? "" : list(url);
	};
};

export const createAllow = (
	bareByMethod: PatternsByMethod,
	pathsByMethod: PathsByMethod,
): Allow => {
	const methods = [...bareByMethod.keys()].toSorted();
	const list =
		createList(methods, bareByMethod) ??
		partitionList(methods, bareByMethod, pathsByMethod);

	return {
		list,
		miss: (request): Response => {
			const allow = list(request.url);

			return allow === "" ? NOT_FOUND.clone() : answer(request, allow);
		},
		sharedMiss: (request): Response => {
			const allow = list(request.url);

			if (request.method === "HEAD") {
				return stampDate(
					allow === "" ? NOT_FOUND.clone() : answer(request, allow),
				);
			}

			return allow === "" ? NOT_FOUND : answer(request, allow);
		},
	};
};

export const EMPTY_ALLOW = createAllow(new Map(), new Map());

type Links = ModuleState["chain"];

const NOT_FOUND_INIT = { status: 404 } as const;

const notFoundShared: NotFound = (request, _server, served) => {
	if (served !== true) {
		return NOT_FOUND.clone();
	}

	return request.method === "HEAD" ? stampDate(NOT_FOUND.clone()) : NOT_FOUND;
};

const answerMiss = (
	request: Request,
	allow: string,
	served: boolean,
): Response =>
	served && request.method === "HEAD"
		? stampDate(answer(request, allow))
		: answer(request, allow);

const runMiss = (
	endpoint: Endpoint,
	run: Run,
	request: Request,
	server: Bun.Server<unknown> | undefined,
	served: boolean,
	match?: RegExpExecArray,
): MaybePromise<Response> =>
	request.method === "HEAD"
		? handleHead(endpoint, run, request, server, match, served)
		: handle(endpoint, run, request, server, match);

const declaresRoutes = (chain: Links): boolean =>
	chain.some(
		(link) =>
			link.type === "ROUTE" ||
			link.type === "GROUP" ||
			(link.type === "MODULE" && declaresRoutes(link.chain)),
	);

// every route runs the links the root declares before its first route, group or use of a module with routes, up to a validator
const collectRootPrefix = (chain: Links, prefix: EndpointChain): boolean => {
	for (let i = 0; i < chain.length; i++) {
		const link = chain[i]!;

		if (link.type === "MIDDLEWARE" || link.type === "STORE") {
			if (!prefix.includes(link)) {
				prefix.push(link);
			}
		} else if (
			link.type !== "MODULE" ||
			declaresRoutes(link.chain) ||
			!collectRootPrefix(link.chain, prefix)
		) {
			return false;
		}
	}

	return true;
};

const resolveMisses = (
	{ list, miss, sharedMiss }: Allow,
	compiled: Partial<Record<HttpMethod, CompiledRoute[]>>,
	root: ModuleState,
	options: MethodData | undefined,
	strictOptions: () => MethodData,
): Misses => {
	const prefix: EndpointChain = [];
	const routes = compiled.OPTIONS ?? [];
	const prefixed = new Set<string>();

	collectRootPrefix(root.chain, prefix);

	for (let i = 0; i < routes.length; i++) {
		if (prefixLength(routes[i]!.chain) > 0) {
			prefixed.add(routes[i]!.bare);
		}
	}

	if (prefix.length === 0 && prefixed.size === 0) {
		return { miss, notFound: notFoundShared, sharedMiss };
	}

	const others = new Set<string>();

	for (const methodRoutes of Object.values(compiled)) {
		for (let i = 0; i < methodRoutes.length; i++) {
			if (!prefixed.has(methodRoutes[i]!.bare)) {
				others.add(methodRoutes[i]!.bare);
			}
		}
	}

	const source = [`(?:${[...prefixed].join("|")})()`, ...others].join("|");
	// one RegExp tells a path no route declares from one whose 405 may run a prefix, unless a partitioned allow list needs its own
	const marker =
		prefixed.size === 0 ||
		isPartitioned(prefixed.size + others.size, source.length)
			? undefined
			: createAnchoredRegExp(source);
	const table = prefixed.size === 0 ? undefined : options;

	let missing = { paramKeys: [], path: "" } as unknown as Endpoint;
	let scope: RegExp | undefined;

	// the root links run on a 404 under a param prefix with its params, and on none outside it
	if (
		prefix.length > 0 &&
		(root.prefix.includes("/:") || root.prefix.includes("/..."))
	) {
		const { paramFlags, paramKeys, pattern } = compilePathPattern(
			joinPath(root.prefix, "/"),
		);

		scope = createAnchoredRegExp(`${pattern}(?:\\/[^?#]*)?`);
		missing = {
			matchOffset: 1,
			notFound: notFoundShared,
			paramFlags,
			paramKeys,
			path: "",
		} as unknown as Endpoint;
	}
	const notAllowedOf = createPrefixRuns((context) => {
		context.response.headers.set(
			"allow",
			list((context.request as ContextRequest).raw.url),
		);

		return fail(undefined, NOT_ALLOWED_INIT);
	});

	let notFoundRun: Run | undefined;

	const notFound: NotFound =
		prefix.length === 0
			? notFoundShared
			: (request, server, served) => {
					const match = scope?.exec(request.url);

					return match === null
						? notFoundShared(request, server, served)
						: runMiss(
								missing,
								(notFoundRun ??= compose({
									chain: prefix,
									route: optionsRoute(
										() => fail(undefined, NOT_FOUND_INIT),
										"",
									),
								})),
								request,
								server,
								served === true,
								match,
							);
				};
	const missOf =
		(served: boolean): Miss =>
		(request, server) => {
			const { url } = request;

			let allowed: string | undefined;
			let isMissing: boolean;

			if (marker === undefined) {
				allowed = list(url);
				isMissing = allowed === "";
			} else {
				const marked = marker.exec(url);

				isMissing = marked === null;

				if (!isMissing && marked![1] === undefined) {
					return answerMiss(request, list(url, true), served);
				}
			}

			if (isMissing) {
				if (prefix.length > 0) {
					return notFound(request, server, served);
				}

				if (!served) {
					return NOT_FOUND.clone();
				}

				return request.method === "HEAD"
					? stampDate(NOT_FOUND.clone())
					: NOT_FOUND;
			}

			if (table !== undefined) {
				const matched: RegExpExecArray[] = [];

				let endpoint = find(table, url, matched);

				// a rest may refuse the url, and then the prefix comes from the route after it
				if (endpoint?.paramFlags.includes(PARAM_FLAG_REST) === true) {
					matched.length = 0;
					endpoint = find(strictOptions(), url, matched);
				}

				if (
					endpoint !== undefined &&
					prefixLength(endpoint.chain) > 0
				) {
					return runMiss(
						endpoint,
						notAllowedOf(endpoint.chain),
						request,
						server,
						served,
						matched[0],
					);
				}
			}

			return answerMiss(request, allowed ?? list(url, true), served);
		};

	return { miss: missOf(false), notFound, sharedMiss: missOf(true) };
};

// compile() leaves to the first miss whether 404 and 405 run a prefix, and hands every table the answer then
export const deferMisses = (
	app: AppState,
	allow: Allow,
	compiled: Partial<Record<HttpMethod, CompiledRoute[]>>,
	root: ModuleState,
	served: MethodData[],
	strictOptions: () => MethodData,
): Misses => {
	let misses: Misses | undefined;

	const resolve = (): Misses => {
		if (misses === undefined) {
			misses = resolveMisses(
				allow,
				compiled,
				root,
				app.methods.OPTIONS,
				strictOptions,
			);
			app.miss = misses.miss;
			app.serverMiss = misses.sharedMiss;

			for (const methodData of Object.values(app.methods)) {
				methodData.miss = misses.miss;
			}

			for (let i = 0; i < served.length; i++) {
				served[i]!.miss = misses.sharedMiss;
			}
		}

		return misses;
	};

	return {
		miss: (request, server) => resolve().miss(request, server),
		notFound: (request, server, isServed) =>
			resolve().notFound(request, server, isServed),
		sharedMiss: (request, server) => resolve().sharedMiss(request, server),
	};
};
