import type { LeafKey } from "@/core/route";
import type { SocketMessages } from "@/core/socket";
import { cookieHeader } from "@/ecosystem/client/cookie-header";
import {
	type AnyClientReply,
	type ClientReply,
	readReply,
	type Rebuild,
} from "@/ecosystem/client/reply";
import {
	ClientSocket,
	connectSocket,
	failSocket,
} from "@/ecosystem/client/socket";
import {
	type AnyCudenix,
	APP_ORIGIN,
	appTransport,
	OwnedRequest,
	type Transport,
	urlTransport,
} from "@/ecosystem/client/transport";
import { serializeBody } from "@/utils/bodies/serialize-body";
import {
	type ClientPath,
	compileClientPath,
} from "@/utils/paths/compile-client-path";
import type { HasFile } from "@/utils/types/has-file";
import type { MaybeFunction } from "@/utils/types/maybe-function";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { PartialOrUndefined } from "@/utils/types/partial-or-undefined";
import type { SocketContent } from "@/utils/types/socket-content";
import { serializeQuery } from "@/utils/urls/serialize-query";

export interface ClientCallInit
	extends
		BunFetchOptions,
		PartialOrUndefined<Omit<RequestInit, "body" | "headers" | "method">> {
	cookies?: Record<string, string> | undefined;
	headers?: Record<string, string> | undefined;
}

export type ClientCallOptions<Request> = ClientCallInit &
	QuerySlot<Request> &
	Slots<Request>;

export type ClientChain<Routes> = {
	[
		Key in keyof Routes as Key extends "then" ? never : Key
	]: Routes[Key] extends {
		method: infer Method extends string;
		request: infer Request;
		response: infer Response;
	}
		? keyof Routes[Key] extends LeafKey
			? RouteCall<Method, Request, Response>
			: ClientChain<Omit<Routes[Key], LeafKey>> &
					RouteCall<Method, Request, Response>
		: ClientChain<Routes[Key]>;
};

export type ClientInit = MaybeFunction<ClientRequestInit>;

export type ClientRequestInit = BunFetchOptions &
	PartialOrUndefined<Omit<RequestInit, "body" | "method">>;

export interface ClientSocketInit {
	cookies?: Record<string, string> | undefined;
	headers?: Record<string, string> | undefined;
	protocols?: string | string[] | undefined;
}

export type ClientSocketOptions<Request> = ClientSocketInit &
	QuerySlot<Request> &
	Slots<Request>;

type AppRoutes<App extends AnyCudenix> = NonNullable<
	NonNullable<App["~module"]>["~routes"]
>;

type AppServer = NonNullable<AnyCudenix["server"]>;

// without Bun types only these fields fall back to any, not the whole init
type BunFetchOptions = PartialOrUndefined<
	Pick<
		BunFetchRequestInit,
		"protocol" | "proxy" | "session" | "tls" | "unix" | "verbose"
	>
>;

interface CallArguments extends ClientCallInit {
	body?: unknown;
	params?: Record<string, unknown> | undefined;
	protocols?: string | string[] | undefined;
	query?: Record<string, unknown> | undefined;
}

interface ClientNode {
	children: Record<string, unknown> | undefined;
	readonly key: string;
	method: string | undefined;
	readonly parent: ClientNode | undefined;
	path: ClientPath | undefined;
	readonly state: ClientState;
}

interface ClientState {
	readonly app: AnyCudenix | undefined;
	readonly base: string;
	readonly init: ClientInit | undefined;
	readonly transport: Transport;
}

type FormBody<Body> = unknown extends Body
	? Body
	: HasFile<Body> extends true
		? {
				[Key in keyof Body]: unknown extends Body[Key]
					? Blob | readonly (Blob | string)[] | string
					: Body[Key];
			}
		: Body;

type HttpCall<Method, Request, Response> =
	NonNullable<unknown> extends ClientCallOptions<Request>
		? (
				options?: ClientCallOptions<Request> &
					RawBodySlot<Method, Request>,
			) => Promise<ClientReply<Response, Method>>
		: (
				options: ClientCallOptions<Request> &
					RawBodySlot<Method, Request>,
			) => Promise<ClientReply<Response, Method>>;

type OptionalSlot<Key, Value> = Key extends "cookies" | "headers"
	? true
	: NonNullable<unknown> extends Value
		? true
		: undefined extends Value
			? true
			: false;

type QuerySlot<Request> = "query" extends keyof Request
	? unknown
	: { query?: Record<string, unknown> | undefined };

type RawBody =
	| ArrayBuffer
	| ArrayBufferView
	| Blob
	| FormData
	| ReadableStream<Uint8Array>
	| string
	| URLSearchParams;

type RawBodySlot<Method, Request> = Method extends "GET" | "HEAD" | "TRACE"
	? unknown
	: "body" extends keyof Request
		? unknown
		: { body?: RawBody | undefined };

type RequiredSlots<Request> = {
	[Key in keyof Request]-?: OptionalSlot<Key, Request[Key]> extends true
		? never
		: Key;
}[keyof Request];

type RouteCall<Method, Request, Response> = Method extends "WS"
	? SocketCall<Request, Response>
	: HttpCall<Method, Request, Response>;

type RouteUrlArguments<Call> =
	NonNullable<unknown> extends RouteUrlOptions<Call>
		? [options?: RouteUrlOptions<Call>]
		: [options: RouteUrlOptions<Call>];

type RouteUrlOptions<Call> = Call extends (options: infer Options) => unknown
	? Pick<
			NonNullable<Options>,
			Extract<keyof NonNullable<Options>, "params" | "query">
		>
	: never;

type Slots<Request> = Request extends object
	? {
			[Key in keyof Request]?:
				| (Key extends "body" ? FormBody<Request[Key]> : Request[Key])
				| undefined;
		} & Pick<Request, RequiredSlots<Request>>
	: unknown;

type SocketCall<Request, Messages> =
	Messages extends SocketMessages<infer Send, infer Receive>
		? NonNullable<unknown> extends ClientSocketOptions<Request>
			? (
					options?: ClientSocketOptions<Request>,
				) => ClientSocket<Send, SocketContent<Receive>>
			: (
					options: ClientSocketOptions<Request>,
				) => ClientSocket<Send, SocketContent<Receive>>
		: never;

// Bun's new Request accepts a GET, HEAD or TRACE body that fetch rejects, so client(app) rejects like client(url)
const BODILESS_REQUEST =
	"fetch() request with GET/HEAD method cannot have body.";
const CONVERSIONS = new Set(["toJSON", "toString", "valueOf"]);
const HTTP_SCHEME = /^http/u;
const NODE = Symbol("node");
// the lookbehind tries only the first slash of each run, so an inner run of slashes stays linear
const TRAILING_SLASHES = /(?<!\/)\/+$/u;
const UNIX_UNSAFE = /[^\w./-]/u;

const baseOf = (url: string): string => {
	if (url.includes("?") || url.includes("#")) {
		throw new TypeError(
			`a client base url cannot carry a query or a fragment: ${url}`,
		);
	}

	return url.replace(TRAILING_SLASHES, "");
};

const routePath = (node: ClientNode): string => {
	let path = "";

	for (
		let current = node.parent;
		current?.parent !== undefined;
		current = current.parent
	) {
		path = `/${current.key}${path}`;
	}

	return path === "" ? "/" : path;
};

const target = (
	base: string,
	node: ClientNode,
	options: CallArguments | undefined,
): string => {
	const path = (node.path ??= compileClientPath(routePath(node)));

	return options?.query === undefined
		? `${base}${path(options?.params)}`
		: `${base}${path(options.params)}${serializeQuery(options.query)}`;
};

const mergeHeaders = (
	init: ClientRequestInit | undefined,
	options: CallArguments | undefined,
): RequestInit["headers"] => {
	if (
		options?.headers === undefined &&
		options?.cookies === undefined &&
		options?.body === undefined
	) {
		return init?.headers;
	}

	const headers = new Headers(init?.headers);
	const own = options.headers;

	if (own !== undefined) {
		const names = Object.keys(own);

		for (let i = 0; i < names.length; i++) {
			headers.set(names[i]!, own[names[i]!]!);
		}
	}

	const { cookies } = options;

	if (cookies !== undefined) {
		headers.set("cookie", cookieHeader(headers.get("cookie"), cookies));
	}

	return headers;
};

const combineSignals = (
	init: ClientRequestInit | undefined,
	options: CallArguments | undefined,
): AbortSignal | undefined => {
	const own = options?.signal ?? undefined;
	const global = init?.signal ?? undefined;

	if (own === undefined || global === undefined) {
		return own ?? global;
	}

	return AbortSignal.any([global, own]);
};

const prepare = (
	method: string,
	options: CallArguments | undefined,
	init: ClientRequestInit | undefined,
): BunFetchRequestInit => {
	const headers = mergeHeaders(init, options);
	const body =
		options?.body === undefined
			? undefined
			: serializeBody(options.body, headers as Headers);
	const signal = combineSignals(init, options);
	// bun-types leaves undefined out of the RequestInit fields, though fetch reads an undefined field as left out
	const requestInit = (
		init === undefined
			? { ...options, body, headers, method, signal }
			: { ...init, ...options, body, headers, method, signal }
	) as BunFetchRequestInit;

	if (init !== undefined && options !== undefined) {
		keepInit<ClientRequestInit>(requestInit, init, options);
	}

	if (body instanceof ReadableStream) {
		(requestInit as { duplex?: string }).duplex = "half";
	}

	return requestInit;
};

const keepInit = <Init extends object>(
	requestInit: Init,
	init: Init,
	options: Init,
): void => {
	for (const name in options) {
		if (
			options[name] === undefined &&
			name in init &&
			name !== "body" &&
			name !== "headers" &&
			name !== "method" &&
			name !== "signal"
		) {
			requestInit[name] = init[name];
		}
	}
};

const rebuildWith =
	(
		init: () => MaybePromise<ClientRequestInit | undefined>,
		method: string,
		options: CallArguments | undefined,
	): Rebuild =>
	() => {
		const resolved = init();

		return resolved instanceof Promise
			? resolved.then((value) => prepare(method, options, value))
			: prepare(method, options, resolved);
	};

const request = (
	state: ClientState,
	node: ClientNode,
	method: string,
	options: CallArguments | undefined,
	init: ClientRequestInit | undefined,
): Promise<AnyClientReply> => {
	if (
		options?.body !== undefined &&
		(method === "GET" || method === "HEAD" || method === "TRACE")
	) {
		return Promise.reject(new TypeError(BODILESS_REQUEST));
	}

	const url = target(state.base, node, options);
	const requestInit = prepare(method, options, init);
	const owner =
		state.app === undefined
			? undefined
			: new OwnedRequest(url, requestInit);
	const { transport } = state;
	const rebuild =
		typeof state.init === "function"
			? rebuildWith(state.init, method, options)
			: undefined;
	const response = transport(
		owner ?? new Request(url, requestInit),
		requestInit,
	);

	if (response instanceof Promise) {
		return response.then(async (resolved) =>
			readReply(resolved, url, requestInit, transport, owner, rebuild),
		);
	}

	const reply = readReply(
		response,
		url,
		requestInit,
		transport,
		owner,
		rebuild,
	);

	return reply instanceof Promise ? reply : Promise.resolve(reply);
};

const send = (
	node: ClientNode,
	method: string,
	options: CallArguments | undefined,
): Promise<AnyClientReply> => {
	const { state } = node;
	const { init } = state;

	try {
		if (typeof init !== "function") {
			return request(state, node, method, options, init);
		}

		const resolved = init();

		return resolved instanceof Promise
			? resolved.then(async (value) =>
					request(state, node, method, options, value),
				)
			: request(state, node, method, options, resolved);
	} catch (error) {
		// oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the call rejects with exactly what building the request threw
		return Promise.reject(error);
	}
};

const listeningServer = (state: ClientState): AppServer | undefined => {
	if (state.app === undefined) {
		return undefined;
	}

	const { server } = state.app;

	// Bun reports port 0 once a server stopped, and no port for a unix socket
	if (server === undefined || server.port === 0) {
		throw new Error("client(app) needs app.listen() for WebSockets");
	}

	return server;
};

// bun-types omits Server#address, the raw unix path that server.url percent-encodes and cuts at ? or #
const unixPathOf = (server: AppServer): string | undefined =>
	server.port === undefined
		? (server as unknown as { readonly address: string }).address
		: undefined;

const basePath = (base: string): string => {
	const { pathname } = new URL(base);

	return pathname === "/" ? "" : pathname;
};

const open = (
	node: ClientNode,
	options: CallArguments | undefined,
): ClientSocket<unknown, unknown> => {
	const { state } = node;
	const server = listeningServer(state);
	const path = target("", node, options);
	const socket = new ClientSocket();
	const connect = (init: ClientRequestInit | undefined): void => {
		const headers = mergeHeaders(init, options);
		const unix = server === undefined ? init?.unix : unixPathOf(server);
		const dial = (url: string): undefined | WebSocket => {
			connectSocket(socket, url, headers, options, init);

			return socket.raw;
		};

		if (unix === undefined) {
			dial(
				`${(server === undefined ? state.base : server.url.origin).replace(HTTP_SCHEME, "ws")}${path}`,
			);

			return;
		}

		const route = `:${server === undefined ? basePath(state.base) : ""}${path}`;

		if (!UNIX_UNSAFE.test(unix)) {
			dial(`ws+unix://${unix}${route}`);

			return;
		}

		// only a socket path that ws+unix:// cannot carry needs the link, so its code loads on that first connection
		import("@/ecosystem/client/socket-link")
			.then(({ connectLinked }) => {
				connectLinked(
					unix,
					(linked) => dial(`ws+unix://${linked}${route}`),
					UNIX_UNSAFE,
					TRAILING_SLASHES,
				);
			})
			.catch(fail);
	};
	const fail = (error: unknown): void => {
		failSocket(socket, error);
	};
	const { init } = state;

	try {
		const resolved = typeof init === "function" ? init() : init;

		if (resolved instanceof Promise) {
			resolved.then(connect).catch(fail);
		} else {
			connect(resolved);
		}
	} catch (error) {
		queueMicrotask(() => {
			fail(error);
		});
	}

	return socket;
};

const call = (
	node: ClientNode,
	options: CallArguments | undefined,
): unknown => {
	if (CONVERSIONS.has(node.key)) {
		return `[client ${routePath(node)}]`;
	}

	const method = (node.method ??= node.key.toUpperCase());

	return method === "WS" ? open(node, options) : send(node, method, options);
};

const NODE_HANDLER: ProxyHandler<ClientNode> = {
	get(parent, key) {
		if (typeof key !== "string") {
			return key === NODE ? parent : undefined;
		}

		if (key === "then") {
			return undefined;
		}

		let { children } = parent;

		if (children === undefined) {
			children = Object.create(null) as Record<string, unknown>;
			parent.children = children;
		}

		let child = children[key];

		if (child === undefined) {
			child = createNode(parent.state, parent, key);
			children[key] = child;
		}

		return child;
	},
};

const createNode = (
	state: ClientState,
	parent: ClientNode | undefined,
	key: string,
): unknown => {
	const node = ((options?: CallArguments): unknown =>
		call(node, options)) as unknown as ClientNode;

	(node as { state: ClientState }).state = state;
	(node as { parent: ClientNode | undefined }).parent = parent;
	(node as { key: string }).key = key;
	node.children = undefined;
	node.method = undefined;
	node.path = undefined;

	return new Proxy(node, NODE_HANDLER);
};

export interface Client {
	<const App extends AnyCudenix>(
		app: App,
		init?: ClientInit,
	): ClientChain<AppRoutes<App>>;
	<App extends AnyCudenix = never>(
		// oxlint-disable-next-line typescript/unified-signatures -- the url form needs its own generic default (never) so that client(url) without a type argument is unusable
		url: string,
		init?: ClientInit,
	): ClientChain<AppRoutes<App>>;
}

export const client: Client = (app: AnyCudenix | string, init?: ClientInit) =>
	createNode(
		typeof app === "string"
			? {
					app: undefined,
					base: baseOf(app),
					init,
					transport: urlTransport,
				}
			: { app, base: APP_ORIGIN, init, transport: appTransport(app) },
		undefined,
		"",
	) as never;

export const routeUrl = <Call extends (options: never) => unknown>(
	route: Call,
	...[options]: RouteUrlArguments<Call>
): string => {
	const node = (route as unknown as Record<symbol, ClientNode | undefined>)[
		NODE
	];

	if (node === undefined) {
		throw new TypeError("routeUrl takes a route of a client");
	}

	const { state } = node;
	const server = state.app?.server;
	const listening = server !== undefined && server.port !== 0;
	const socket = (node.method ??= node.key.toUpperCase()) === "WS";

	if (socket) {
		const unix = listening
			? unixPathOf(server)
			: state.app === undefined && typeof state.init === "object"
				? state.init.unix
				: undefined;

		if (unix !== undefined) {
			return `ws+unix://${unix}:${listening ? "" : basePath(state.base)}${target("", node, options)}`;
		}
	}

	const url = target(
		listening && server.port !== undefined ? server.url.origin : state.base,
		node,
		options,
	);

	return socket ? url.replace(HTTP_SCHEME, "ws") : url;
};
