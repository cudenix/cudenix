import { compose, type Run } from "@/core/chain";
import { createAllow, deferMisses, type Misses } from "@/core/compile/allow";
import { compareRoutes, rejectDuplicates } from "@/core/compile/duplicates";
import {
	type DeclaredRoute,
	type EndpointChain,
	flatten,
} from "@/core/compile/flatten";
import { deriveHeadRoutes, toHead } from "@/core/compile/head";
import {
	BUN_ROUTE_METHODS,
	degradeShadowedNatives,
	isNativePath,
	registerNativeRoute,
} from "@/core/compile/native";
import { addAutomaticOptions } from "@/core/compile/options";
import {
	createEndpoint,
	createMethodData,
	dispatch,
	type Endpoint,
	type MethodData,
	type NotFound,
	type RouterEntry,
} from "@/core/compile/router";
import {
	handle,
	handleHead,
	handleUpgrade,
	parseParams,
	upgradeRequired,
} from "@/core/handle";
import type { AnyModule, ModuleState } from "@/core/module";
import type { AnyFail, AnyOk } from "@/core/reply";
import { classifyContent, CONTENT_JSON, response } from "@/core/response";
import {
	type ResponseStandards,
	validateStaticReply,
} from "@/core/response-validator";
import type { AnyRoute } from "@/core/route";
import {
	bindSocket,
	SOCKET_HANDLERS,
	type SocketHandlers,
	type SocketRoute,
} from "@/core/socket";
import { bindChain } from "@/core/validator";
import { isPathFile } from "@/utils/files/is-path-file";
import { stampDate } from "@/utils/headers/stamp-date";
import {
	compilePathPattern,
	toStrictPattern,
} from "@/utils/paths/compile-path-pattern";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export interface AppState {
	methods: Methods;
	miss: MethodData["miss"];
	module: AnyModule | undefined;
	paths: Map<string, HttpMethod[]>;
	routes: Record<string, Bun.Serve.Routes<unknown, string>>;
	serve: ((withoutPaths?: boolean) => void) | undefined;
	servedHead: () => MethodData | undefined;
	serverMethods: Methods;
	serverMiss: MethodData["miss"];
	streams: boolean;
	websocket: SocketHandlers | undefined;
}

export interface CompiledRoute {
	bare: string;
	chain: EndpointChain;
	content: unknown;
	first: string;
	native: boolean;
	paramFlags: number[];
	paramKeys: string[];
	path: string;
	pattern: string;
	ranks: number[];
	response: Response | undefined;
	route: AnyRoute;
	run: Run | undefined;
	socket: CompiledSocket | undefined;
	synthetic: boolean;
}

interface CompiledSocket {
	fallback: CompiledRoute | undefined;
	readonly route: SocketRoute;
}

type EntryKind = "head" | "memory" | "served" | "served head";

type Methods = Partial<Record<HttpMethod, MethodData>>;

interface PendingMethod {
	readonly compiled: CompiledRoute[];
	readonly fullEntries: RouterEntry[];
	readonly hasServed: boolean;
	readonly method: HttpMethod;
	readonly methodData: MethodData;
	readonly nativeCount: number;
	readonly servedEntries: RouterEntry[];
	readonly strict: () => MethodData;
}

const composeStatic = (
	chain: EndpointChain,
	route: AnyRoute,
	responses: ResponseStandards,
	name: string,
): Run => {
	const reply = route.handler(undefined as never) as AnyFail | AnyOk;
	const validated = validateStaticReply(reply, responses, name);

	if (validated === undefined) {
		return compose({ chain, route }, responses);
	}

	return compose({
		chain,
		route:
			validated === reply
				? route
				: { ...route, handler: (): AnyFail | AnyOk => validated },
	});
};

const composeResponses = (
	chain: EndpointChain,
	route: AnyRoute,
	path: string,
	reply: AnyFail | AnyOk | undefined,
	responses: ResponseStandards,
): { reply: AnyFail | AnyOk | undefined; run: Run | undefined } => {
	const name = `${route.method} ${path}`;

	if (reply === undefined) {
		return {
			reply,
			run: route.static
				? composeStatic(chain, route, responses, name)
				: compose({ chain, route }, responses),
		};
	}

	const validated = validateStaticReply(reply, responses, name);

	return {
		reply: validated,
		run:
			validated === undefined
				? compose({ chain, route }, responses)
				: undefined,
	};
};

export const compileRoute = ({
	chain,
	path,
	route,
}: DeclaredRoute): CompiledRoute => {
	const { method } = route;

	const { bare, first, paramFlags, paramKeys, pattern, ranks } =
		compilePathPattern(path);
	const boundChain = bindChain(
		chain,
		paramKeys,
		route.socket === undefined
			? method === "GET" || method === "HEAD" || method === "TRACE"
				? `route "${method} ${path}" cannot follow a body validator: a ${method} request has no body`
				: undefined
			: `websocket route "GET ${path}" cannot follow a body validator: a handshake has no body`,
	);
	const responses = route.validator?.responses;

	let reply =
		route.static && boundChain.length === 0
			? (route.handler(undefined as never) as AnyFail | AnyOk)
			: undefined;
	let run: Run | undefined;

	if (responses === undefined) {
		run =
			reply === undefined
				? compose({ chain: boundChain, route })
				: undefined;
	} else {
		({ reply, run } = composeResponses(
			boundChain,
			route,
			path,
			reply,
			responses,
		));
	}

	// Bun opens a file on each request, so the router runs its route per request instead of freezing what compile() saw
	if (run === undefined && isPathFile(reply!.content)) {
		const file = reply!;

		run = compose({
			chain: boundChain,
			route: { ...route, handler: () => file },
		});
	}

	return {
		bare,
		chain: boundChain,
		content: reply?.content,
		first,
		native: BUN_ROUTE_METHODS.has(method) && isNativePath(path),
		paramFlags,
		paramKeys,
		path,
		pattern,
		ranks,
		response: reply === undefined ? undefined : response(reply),
		route,
		run,
		socket:
			route.socket === undefined
				? undefined
				: {
						fallback: undefined,
						route: bindSocket(route.socket, `GET ${path}`),
					},
		synthetic: false,
	};
};

const attachSocketFallbacks = (routes: CompiledRoute[]): boolean => {
	let patterns: Map<string, string> | undefined;
	let sockets: Map<string, CompiledSocket> | undefined;

	for (let i = 0; i < routes.length; i++) {
		const { path, pattern, socket } = routes[i]!;

		if (socket !== undefined && sockets?.has(path) !== true) {
			(sockets ??= new Map()).set(path, socket);
			(patterns ??= new Map()).set(pattern, path);
		}
	}

	if (sockets === undefined) {
		return false;
	}

	keepSocketFallbacks(routes, sockets, patterns!);

	return true;
};

// apart from attachSocketFallbacks, so an app without websockets never compiles it
const keepSocketFallbacks = (
	routes: CompiledRoute[],
	sockets: Map<string, CompiledSocket>,
	patterns: Map<string, string>,
): void => {
	let kept = 0;

	for (let i = 0; i < routes.length; i++) {
		const route = routes[i]!;
		const socket = sockets.get(route.path);
		const named = patterns.get(route.pattern);

		if (named !== undefined && named !== route.path) {
			throw new Error(
				`route "GET ${route.path}" and websocket "${named}" share a path, so they must name its params the same`,
			);
		}

		if (
			route.socket === undefined &&
			socket !== undefined &&
			socket.fallback === undefined
		) {
			socket.fallback = route;

			continue;
		}

		routes[kept++] = route;
	}

	routes.length = kept;
};

const replaceSocketHeads = (heads: CompiledRoute[]): void => {
	for (let i = 0; i < heads.length; i++) {
		const route = heads[i]!;
		const { socket } = route;

		if (socket === undefined) {
			continue;
		}

		heads[i] =
			socket.fallback === undefined
				? {
						...route,
						content: undefined,
						response: upgradeRequired(),
						run: undefined,
						socket: undefined,
					}
				: { ...socket.fallback, synthetic: true };
	}
};

const createSocketEntry = (
	route: CompiledRoute,
	socket: CompiledSocket,
	served: boolean,
	notFound: NotFound,
): RouterEntry => {
	const run = route.run!;
	const fallback =
		socket.fallback === undefined
			? undefined
			: createEntry(socket.fallback, "memory", notFound);

	return {
		chain: route.chain,
		createDispatch: (endpoint): Endpoint["dispatch"] => {
			const fallbackDispatch = fallback?.createDispatch!({
				...endpoint,
				chain: fallback.chain,
				response: fallback.response,
				route: fallback.route,
			});

			// only served tables upgrade, and Bun accepts undefined from a handler that upgraded
			return ((request, server, match) =>
				handleUpgrade(
					endpoint,
					run,
					socket.route,
					fallbackDispatch,
					served,
					request,
					server,
					match,
				)) as Endpoint["dispatch"];
		},
		notFound,
		paramFlags: route.paramFlags,
		paramKeys: route.paramKeys,
		path: route.path,
		pattern: route.pattern,
		response: undefined,
		route: route.route,
	};
};

const cloneStatic =
	(endpoint: Endpoint): Endpoint["dispatch"] =>
	(): Response =>
		endpoint.response!.clone();

const cloneParamStatic =
	(endpoint: Endpoint): Endpoint["dispatch"] =>
	(request, server, match): MaybePromise<Response> =>
		parseParams(endpoint, request, match) === undefined
			? endpoint.notFound(request, server)
			: endpoint.response!.clone();

const JSON_HEADERS = new Headers({
	"content-type": "application/json;charset=utf-8",
});

const MIN_REBUILT_JSON = 4096;

const isAscii = (text: string): boolean =>
	Buffer.byteLength(text) === text.length;

// Bun copies an ASCII string body on clone() and keeps other text encoded, so only ASCII text and large ASCII JSON are built again
const rebuildStatic = (
	endpoint: Endpoint,
	content: unknown,
): Endpoint["dispatch"] | undefined => {
	const { status } = endpoint.response!;

	let rebuild: () => Response;

	if (typeof content === "string") {
		if (!isAscii(content)) {
			return undefined;
		}

		const init = { status };

		rebuild =
			status === 200
				? (): Response => new Response(content)
				: (): Response => new Response(content, init);
	} else {
		if (
			content === null ||
			content === undefined ||
			classifyContent(content) !== CONTENT_JSON
		) {
			return undefined;
		}

		const serialized: unknown = Bun.peek(endpoint.response!.clone().text());

		if (
			typeof serialized !== "string" ||
			serialized.length < MIN_REBUILT_JSON ||
			!isAscii(serialized)
		) {
			return undefined;
		}

		const init = { headers: JSON_HEADERS, status };

		rebuild = (): Response => new Response(serialized, init);
	}

	return endpoint.paramKeys.length > 0
		? (request, server, match): MaybePromise<Response> =>
				parseParams(endpoint, request, match) === undefined
					? endpoint.notFound(request, server)
					: rebuild()
		: rebuild;
};

// the first request reads the body, so compile() never scans one that no request asks for
const deferStatic =
	(content: unknown) =>
	(endpoint: Endpoint): Endpoint["dispatch"] => {
		let chosen: Endpoint["dispatch"] | undefined;

		return (request, server, match): MaybePromise<Response> => {
			if (chosen === undefined) {
				chosen =
					rebuildStatic(endpoint, content) ??
					(endpoint.paramKeys.length > 0
						? cloneParamStatic(endpoint)
						: cloneStatic(endpoint));
				endpoint.dispatch = chosen;
			}

			return chosen(request, server, match);
		};
	};

const cloneStaticHead =
	(endpoint: Endpoint): Endpoint["dispatch"] =>
	(): Response =>
		stampDate(endpoint.response!.clone());

const cloneParamStaticHead =
	(endpoint: Endpoint): Endpoint["dispatch"] =>
	(request, server, match): MaybePromise<Response> =>
		parseParams(endpoint, request, match) === undefined
			? endpoint.notFound(request, server, true)
			: stampDate(endpoint.response!.clone());

const createEntry = (
	route: CompiledRoute,
	kind: EntryKind,
	notFound: NotFound,
): RouterEntry => {
	const { run, socket } = route;

	if (socket !== undefined) {
		return createSocketEntry(route, socket, kind === "served", notFound);
	}

	const served = kind === "served head";

	let createDispatch: RouterEntry["createDispatch"];
	let staticResponse = route.response;

	if (run === undefined) {
		if (kind === "memory") {
			createDispatch = deferStatic(route.content);
		} else if (route.paramKeys.length > 0) {
			createDispatch = served ? cloneParamStaticHead : cloneParamStatic;
		} else {
			createDispatch = served ? cloneStaticHead : cloneStatic;
		}
	} else if (kind === "memory") {
		createDispatch =
			(endpoint): Endpoint["dispatch"] =>
			(request, server, match): MaybePromise<Response> =>
				handle(endpoint, run, request, server, match);
	} else {
		createDispatch =
			(endpoint): Endpoint["dispatch"] =>
			(request, server, match): MaybePromise<Response> =>
				handleHead(endpoint, run, request, server, match, served);
	}

	if (
		staticResponse !== undefined &&
		run === undefined &&
		kind !== "memory"
	) {
		staticResponse = toHead(staticResponse.clone(), route.content, served);
	}

	return {
		chain: route.chain,
		createDispatch,
		notFound,
		paramFlags: route.paramFlags,
		paramKeys: route.paramKeys,
		path: route.path,
		pattern: route.pattern,
		response: staticResponse,
		route: route.route,
	};
};

// rests that refuse in the RegExp what decodeRestParam rejects, so the routes after a refusing one get its url
const createStrictTable = (
	method: HttpMethod,
	entries: readonly RouterEntry[],
	miss: MethodData["miss"],
	notFound: NotFound,
): (() => MethodData) => {
	let strict: MethodData | undefined;

	return () =>
		(strict ??= createMethodData(
			method,
			entries.map((entry) => ({
				...entry,
				notFound,
				pattern: toStrictPattern(entry.pattern),
			})),
			miss,
		));
};

// the strict table matches no route before the refusing one, and its own refusals end in the plain notFound
const retryStrict =
	(strict: () => MethodData): NotFound =>
	(request, server) =>
		dispatch(strict(), request, server);

const assembleMethod = (
	built: Methods,
	method: HttpMethod,
	compiled: CompiledRoute[],
	{ miss, notFound, sharedMiss }: Misses,
): PendingMethod => {
	compiled.sort(compareRoutes);

	degradeShadowedNatives(compiled);

	const isHead = method === "HEAD";
	const memoryEntries: RouterEntry[] = [];
	const fullEntries: RouterEntry[] = [];
	const servedEntries: RouterEntry[] = [];
	const strict = createStrictTable(method, memoryEntries, miss, notFound);
	const memoryRetry = retryStrict(strict);
	const servedRetry = retryStrict(
		createStrictTable(method, fullEntries, sharedMiss, notFound),
	);

	let hasServed = isHead;
	let nativeCount = 0;

	for (let i = 0; i < compiled.length; i++) {
		const route = compiled[i]!;
		const memory = createEntry(
			route,
			isHead ? "head" : "memory",
			memoryRetry,
		);

		let full = memory;

		if (isHead) {
			full = createEntry(route, "served head", servedRetry);
		} else if (route.socket !== undefined) {
			full = createEntry(route, "served", servedRetry);
			hasServed = true;
		}

		memoryEntries.push(memory);
		fullEntries.push(full);

		if (route.native) {
			nativeCount++;

			servedEntries.push({
				...full,
				createDispatch: undefined,
				pattern: route.bare,
			});
		} else {
			servedEntries.push(full);
		}
	}

	const methodData = createMethodData(method, memoryEntries, miss);

	built[method] = methodData;

	return {
		compiled,
		fullEntries,
		hasServed,
		method,
		methodData,
		nativeCount,
		servedEntries,
		strict,
	};
};

// Bun answers a HEAD from the GET under the same key, past a declared HEAD that shadows the derived one
const passShadowedHeads = (
	routes: AppState["routes"],
	heads: readonly CompiledRoute[],
	fallback: (
		request: Request,
		server: Bun.Server<unknown>,
	) => MaybePromise<Response>,
): void => {
	for (let i = 0; i < heads.length; i++) {
		const route = heads[i]!;
		const keyed = route.native ? undefined : routes[route.path];

		if (keyed?.GET !== undefined && keyed.HEAD === undefined) {
			keyed.HEAD = fallback;
		}
	}
};

const serveMethod = (
	app: AppState,
	{
		compiled,
		fullEntries,
		hasServed,
		method,
		methodData,
		nativeCount,
		servedEntries,
	}: PendingMethod,
	miss: MethodData["miss"],
	tables: MethodData[],
): void => {
	const fullData = hasServed
		? createMethodData(method, fullEntries, miss)
		: { ...methodData, miss };
	const servedData =
		nativeCount === 0
			? fullData
			: createMethodData(method, servedEntries, miss, fullData);

	tables.push(fullData, servedData);

	const fallback = (
		request: Request,
		server: Bun.Server<unknown>,
	): MaybePromise<Response> => dispatch(servedData, request, server);

	for (let i = 0; i < compiled.length; i++) {
		const route = compiled[i]!;

		if (route.native) {
			registerNativeRoute(
				app.routes,
				method,
				createEndpoint(fullEntries[i]!, 1),
				fallback,
				route.content,
			);
		}
	}

	if (method === "HEAD" && nativeCount < compiled.length) {
		passShadowedHeads(app.routes, compiled, fallback);
	}

	app.serverMethods[method] = servedData;
};

const collectPaths = (
	paths: AppState["paths"],
	methods: readonly HttpMethod[],
	compiled: Partial<Record<HttpMethod, CompiledRoute[]>>,
): void => {
	for (let i = 0; i < methods.length; i++) {
		const method = methods[i]!;
		const routes = compiled[method]!;

		for (let j = 0; j < routes.length; j++) {
			const { path, route, synthetic } = routes[j]!;

			// synthetic OPTIONS and a HEAD derived from GET never add a path of their own
			if (synthetic || route.method !== method) {
				continue;
			}

			const declared = paths.get(path);

			if (declared === undefined) {
				paths.set(path, [method]);
			} else {
				declared.push(method);
			}
		}
	}
};

export const compile = (app: AppState, module: AnyModule): void => {
	const compiled: Partial<Record<HttpMethod, CompiledRoute[]>> = {};
	const modules: ModuleState[] = [];
	const declared = flatten(module, modules);

	let streams = false;

	for (let i = 0; i < declared.length; i++) {
		const route = compileRoute(declared[i]!);

		streams ||= route.route.sse;
		(compiled[route.route.method] ??= []).push(route);
	}

	const bareByMethod = new Map<HttpMethod, string[]>();
	const hasSockets =
		compiled.GET !== undefined && attachSocketFallbacks(compiled.GET);
	const declaredMethods = Object.keys(compiled) as HttpMethod[];

	for (let i = 0; i < declaredMethods.length; i++) {
		rejectDuplicates(declaredMethods[i]!, compiled[declaredMethods[i]!]!);
	}

	deriveHeadRoutes(compiled);

	if (hasSockets) {
		replaceSocketHeads(compiled.HEAD!);
	}

	for (const [method, routes] of Object.entries(compiled)) {
		const bares: string[] = [];

		for (let i = 0; i < routes.length; i++) {
			bares.push(routes[i]!.bare);
		}

		bareByMethod.set(method as HttpMethod, bares);
	}

	const allow = createAllow(bareByMethod, {
		get: (method) => compiled[method]?.map((route) => route.path),
	});

	const tables = new Map<string, MethodData>();
	const strictTables = new Map<string, () => MethodData>();
	const servedTables: MethodData[] = [];

	let strictOptions: (() => MethodData) | undefined;

	const misses = deferMisses(
		app,
		allow,
		compiled,
		module as unknown as ModuleState,
		servedTables,
		() => strictOptions!(),
	);

	addAutomaticOptions(compiled, allow, tables, declared, strictTables);

	const built: Methods = {};
	const pending: PendingMethod[] = [];
	const methods = Object.keys(compiled) as HttpMethod[];
	const head = methods.indexOf("HEAD");

	if (head !== -1) {
		methods.splice(head, 1);
		methods.push("HEAD");
	}

	let headEntries: PendingMethod["fullEntries"] | undefined;

	for (let i = 0; i < methods.length; i++) {
		const assembled = assembleMethod(
			built,
			methods[i]!,
			compiled[methods[i]!]!,
			misses,
		);

		pending.push(assembled);

		if (assembled.method === "HEAD") {
			headEntries = assembled.fullEntries;
		}

		if (assembled.method === "OPTIONS") {
			strictOptions = assembled.strict;
		} else {
			tables.set(assembled.method, assembled.methodData);
			strictTables.set(assembled.method, assembled.strict);
		}
	}

	// only listen routes need the declared paths, so a listen without them leaves the collection for a later one
	const servePaths = (withoutPaths?: boolean): void => {
		if (withoutPaths !== true) {
			app.serve = undefined;

			collectPaths(app.paths, methods, compiled);
		}
	};

	Object.assign(app.methods, built);

	app.miss = misses.miss;
	app.serve = (withoutPaths): void => {
		app.serve = servePaths;

		for (let i = 0; i < pending.length; i++) {
			serveMethod(app, pending[i]!, app.serverMiss, servedTables);
		}

		servePaths(withoutPaths);
	};
	app.serverMiss = misses.sharedMiss;

	if (headEntries !== undefined) {
		const fullEntries = headEntries;

		let servedHead: MethodData | undefined;

		// only an app.fetch that Bun serves needs the served HEAD table, so it is built on its first HEAD
		app.servedHead = (): MethodData => {
			if (servedHead === undefined) {
				servedHead = createMethodData(
					"HEAD",
					fullEntries,
					app.serverMiss,
				);
				servedTables.push(servedHead);
			}

			return servedHead;
		};
	}

	app.streams = streams;
	app.websocket = hasSockets ? SOCKET_HANDLERS : undefined;

	for (let i = 0; i < modules.length; i++) {
		Object.freeze(modules[i]!.chain);
	}
};
