import { EMPTY_ALLOW } from "@/core/compile/allow";
import { type AppState, compile } from "@/core/compile/compile";
import { dispatch } from "@/core/compile/router";
import { internalServerError } from "@/core/guard";
import { joinRoutes, type ServedFetch } from "@/core/listen-routes";
import type { AnyModule } from "@/core/module";
import { BUN_IDLE_TIMEOUT, LISTEN_SERVERS } from "@/core/servers";
import type { SocketServerOptions } from "@/core/socket";
import {
	UNSERVED,
	type UnservedRequest,
} from "@/utils/requests/in-memory-requests";
import type { HttpMethod } from "@/utils/types/http-method";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { PartialOrUndefined } from "@/utils/types/partial-or-undefined";
import type { XOR } from "@/utils/types/xor";

export interface Cudenix<App extends AnyModule> {
	readonly "~module"?: App;
	compile: () => this;
	fetch: (
		this: void,
		request: Request,
		server?: Bun.Server<unknown>,
	) => Promise<Response> | Response;
	listen: (options?: ListenOptions) => Bun.Server<unknown>;
	server: Bun.Server<unknown> | undefined;
}

export type ListenOptions = {
	idleTimeout?: number | undefined;
	routes?: Readonly<Record<string, Bun.Serve.BaseRouteValue>> | undefined;
	websocket?: SocketServerOptions | undefined;
} & PartialOrUndefined<
	XOR<
		Omit<
			Bun.Serve.HostnamePortServeOptions<unknown>,
			"error" | "idleTimeout"
		>,
		Omit<Bun.Serve.UnixServeOptions<unknown>, "error">
	>
>;

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS4023)
type CudenixConstructor = {
	new <const App extends AnyModule>(module: App): Cudenix<App>;
	prototype: Cudenix<AnyModule>;
};

type CudenixInstance = AppState & Cudenix<AnyModule>;

const MEBIBYTE = 1_048_576;

const NO_TABLE = (): undefined => undefined;

const UNIX_STREAM_IDLE_TIMEOUT = 5;

export const Cudenix = function (this: CudenixInstance, module: AnyModule) {
	const methods: AppState["methods"] = {};

	this.fetch = (request, explicit): MaybePromise<Response> => {
		const server = explicit ?? this.server;

		// a request the listening server never received cannot leave a file or an idle timeout to Bun
		if (explicit === undefined && server !== undefined) {
			(request as UnservedRequest)[UNSERVED] = true;
		}

		// Bun passes the server only when it serves app.fetch itself, which needs the HEAD with its length and Date
		const methodData =
			explicit !== undefined && request.method === "HEAD"
				? this.servedHead()
				: methods[request.method as HttpMethod];

		if (methodData === undefined) {
			if (this.module === undefined) {
				return explicit !== undefined && request.method === "HEAD"
					? this.serverMiss(request, server)
					: this.miss(request, server);
			}

			if (server === undefined) {
				this.compile();
			} else {
				try {
					this.compile();
				} catch (error) {
					return internalServerError(error);
				}
			}

			return this.fetch(request, explicit);
		}

		return dispatch(methodData, request, server);
	};
	this.methods = methods;
	this.miss = EMPTY_ALLOW.miss;
	this.module = module;
	this.paths = new Map();
	this.routes = {};
	this.serve = undefined;
	this.servedHead = NO_TABLE;
	this.server = undefined;
	this.serverMethods = {};
	this.serverMiss = EMPTY_ALLOW.sharedMiss;
	this.streams = false;
	this.websocket = undefined;
} as unknown as CudenixConstructor;

Cudenix.prototype.compile = function (this: CudenixInstance): CudenixInstance {
	if (this.module !== undefined) {
		compile(this, this.module);

		this.module = undefined;
	}

	return this;
};

Cudenix.prototype.listen = function (
	this: CudenixInstance,
	options?: ListenOptions,
): Bun.Server<unknown> {
	this.compile();

	const idleTimeout = options?.idleTimeout;

	if (
		this.streams &&
		options?.unix &&
		idleTimeout !== undefined &&
		idleTimeout > 0 &&
		idleTimeout < UNIX_STREAM_IDLE_TIMEOUT
	) {
		throw new Error(
			`listen idleTimeout ${idleTimeout} closes event streams on a unix socket, where Bun cuts any response after about 4 seconds: use 0 or at least ${UNIX_STREAM_IDLE_TIMEOUT}`,
		);
	}

	this.serve?.(options?.routes === undefined);

	const served = this.serverMethods;
	const fetch: ServedFetch = (request, server) => {
		const methodData = served[request.method as HttpMethod];

		if (methodData === undefined) {
			return this.serverMiss(request, server);
		}

		return dispatch(methodData, request, server);
	};
	const { websocket, ...rest } = options ?? {};
	const serveOptions = {
		...rest,
		// an option given as undefined, such as an unset environment variable, keeps the default instead of Bun's
		development: rest.development ?? false,
		error: internalServerError,
		fetch,
		maxRequestBodySize: rest.maxRequestBodySize ?? MEBIBYTE,
		routes:
			options?.routes === undefined
				? this.routes
				: joinRoutes(this.routes, options.routes, this.paths, fetch),
	};

	if (!serveOptions.unix) {
		// with development false Bun turns SO_REUSEPORT on, also for the TCP it serves on an empty unix path, so a second listen would share the port silently
		serveOptions.reusePort ??= false;
	}

	// bun-types leaves idleTimeout out of UnixServeOptions, though Bun applies it to a unix socket
	const server = Bun.serve<unknown, string>(
		(this.websocket === undefined
			? serveOptions
			: {
					...serveOptions,
					websocket: {
						...websocket,
						maxPayloadLength:
							websocket?.maxPayloadLength ?? MEBIBYTE,
						...this.websocket,
					},
				}) as Bun.Serve.Options<unknown>,
	);

	this.server = server;
	LISTEN_SERVERS.set(server, serveOptions.idleTimeout ?? BUN_IDLE_TIMEOUT);

	return server;
};
