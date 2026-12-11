import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
	argument,
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	flag,
	importRoot,
	listenAddress,
	type ListenAddress,
	patchedRoot,
	type Replacement,
	runBench,
	socketUrl,
} from "../../harness";

interface App {
	fetch: (request: Request) => Promise<Response> | Response;
	listen: (options: ListenAddress) => unknown;
	readonly server: Bun.Server<unknown> | undefined;
}

interface CallArguments {
	body?: unknown;
	cookies?: Record<string, string>;
	headers?: Record<string, string>;
	params?: Record<string, string>;
	query?: Record<string, unknown>;
	signal?: AbortSignal;
}

interface ClientModule {
	client: (target: unknown, init?: unknown) => ClientNode;
}

interface ClientNode {
	readonly [segment: string]: ClientNode;
	(options?: CallArguments): unknown;
}

interface CoreModule {
	Cudenix: new (module: ServerModule) => App;
	Module: new () => ServerModule;
	ok: (content: unknown, options?: { status: number }) => unknown;
}

interface EchoDefinition {
	message?: (socket: { send: (message: unknown) => unknown }, message: unknown) => void;
	open?: (socket: { close: (code?: number, reason?: string) => void }) => void;
}

type FeedHandler = () => AsyncGenerator<Frame, unknown>;

interface Frame {
	readonly data: unknown;
	readonly event: string;
}

interface HandlerContext {
	readonly request: { readonly params: Readonly<Record<string, string>>; readonly raw: Request };
}

type Mode = "app" | "url";

interface ServerModule {
	route: (
		method: string,
		path: string,
		handler: (context: HandlerContext) => unknown,
	) => ServerModule;
	sse?: (method: string, path: string, handler: FeedHandler) => ServerModule;
	ws?: (path: string, definition: EchoDefinition) => ServerModule;
}

interface SocketLike {
	close: () => void;
	onclose: ((event: CloseEvent) => unknown) | null | undefined;
	onerror: ((event: never) => unknown) | null | undefined;
	onmessage: ((event: MessageEvent) => unknown) | null | undefined;
	onopen: ((event: Event) => unknown) | null | undefined;
}

interface StreamingModule extends ServerModule {
	sse: (method: string, path: string, handler: FeedHandler) => StreamingModule;
	ws: (path: string, definition: EchoDefinition) => StreamingModule;
}

interface Subject {
	cold: () => Promise<Readonly<Record<string, number>>>;
	create: (mode: Mode, init?: unknown) => ClientNode;
	fingerprint: () => Promise<unknown>;
	readonly modern: boolean;
	readonly network: boolean;
	readonly raw: boolean;
	readonly server: Bun.Server<unknown>;
}

type Target = (input: number) => unknown;

const BATCH = 64;
const CLIENT = "src/ecosystem/client/client.ts";
const CLIENT_ENTRY = "src/ecosystem/client/index.ts";
const REPLY = "src/ecosystem/client/reply.ts";
const TRANSPORT = "src/ecosystem/client/transport.ts";
const FRAMES = 16;
const MESSAGES = 64;
const MODERN = "src/ecosystem/client/transport.ts";
const RAW = "bun raw";
const REPLY_KEYS = ["content", "status", "success"];
const HANDSHAKE_ITERATIONS = 24;
const HANDSHAKE_WARMUP_ITERATIONS = 4;
const NORMAL_CLOSURE = 1000;
const BYE = "bye";
const GLOBAL_INIT = { headers: { authorization: "t1", "x-trace": "1" } };
const initFunction = (): typeof GLOBAL_INIT => GLOBAL_INIT;
const LIVE_SIGNAL = new AbortController().signal;

const nativeFetch = globalThis.fetch;
const memoryApps = new Map<string, App>();

const routedFetch = Object.assign(
	async (input: Request | string | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(String(input), init);
		const app = memoryApps.get(new URL(request.url).host);

		return app === undefined ? nativeFetch(request) : app.fetch(request);
	},
	{ preconnect: nativeFetch.preconnect },
);

const sockets: SocketLike[] = [];

const isStreaming = (module: ServerModule): module is StreamingModule =>
	typeof module.sse === "function" && typeof module.ws === "function";

const buildApp = async (root: string, copy: string): Promise<App> => {
	const core = await importRoot<CoreModule>(root, "src/index.ts", copy);

	let module = new core.Module()
		.route("GET", "/users/:id/posts", ({ request }) =>
			core.ok({ id: request.params.id, posts: [1, 2, 3] }),
		)
		.route("POST", "/users", async ({ request }) =>
			core.ok(await request.raw.json(), { status: 201 }),
		)
		.route("GET", "/search", ({ request }) =>
			core.ok([...new Set(new URL(request.raw.url).searchParams.keys())]),
		)
		.route("GET", "/moved", () =>
			core.ok(
				new Response(undefined, { headers: { location: "/users/1/posts" }, status: 302 }),
			),
		);

	if (isStreaming(module)) {
		module = module
			.sse("GET", "/feed", async function* () {
				for (let i = 0; i < FRAMES; i++) {
					yield { data: { i }, event: "tick" };
				}

				return core.ok({ total: FRAMES });
			})
			.ws("/chat", {
				message(socket, message) {
					socket.send(message);
				},
			})
			.ws("/bye", {
				open(socket) {
					socket.close(NORMAL_CLOSURE, BYE);
				},
			});
	}

	const app = new core.Cudenix(module);

	app.listen(listenAddress());

	app.server!.unref();

	return app;
};

const speaksUnix = (root: string): boolean =>
	readFileSync(path.join(root, TRANSPORT), "utf8").includes('"unix"');

const warmSubject = async (root: string, copy: string, raw: boolean): Promise<Subject> => {
	const app = await buildApp(root, copy);
	const server = app.server!;
	const modern = existsSync(path.join(root, MODERN));
	const unix = server.port === undefined ? server.url.pathname : undefined;
	const origin = unix === undefined ? server.url.origin : "http://localhost";
	const memoryHost = `memory-${copy.toLowerCase().replaceAll(/[^a-z0-9]/gu, "")}`;

	memoryApps.set(memoryHost, app);

	const create = (module: ClientModule, mode: Mode, init?: unknown): ClientNode => {
		if (modern) {
			if (mode === "app") {
				return init === undefined ? module.client(app) : module.client(app, init);
			}

			return unix === undefined && init === undefined
				? module.client(origin)
				: module.client(origin, { ...(init as object), unix });
		}

		if (mode === "url") {
			return module.client({ url: origin });
		}

		if (globalThis.fetch !== routedFetch) {
			globalThis.fetch = routedFetch;
		}

		return module.client({ url: `http://${memoryHost}` });
	};
	const loaded = await importRoot<ClientModule>(root, CLIENT_ENTRY, copy);

	return {
		cold: (): never => {
			throw new Error("the cold mode loads a cold subject");
		},
		create: (mode, init) => create(loaded, mode, init),
		fingerprint: async () =>
			normalize(
				await create(loaded, "app").users![":id"]!.posts!.get!({ params: { id: "1" } }),
				"get param",
			),
		modern,
		network: unix === undefined || speaksUnix(root),
		raw,
		server,
	};
};

const coldSubject = (root: string, copy: string, raw: boolean): Subject => {
	let first: unknown;

	return {
		cold: async (): Promise<Readonly<Record<string, number>>> => {
			if (raw) {
				return {};
			}

			const start = Bun.nanoseconds();

			await importRoot<ClientModule>(root, CLIENT_ENTRY, copy);

			const imported = Bun.nanoseconds();
			// the app imports the core afterwards so the shared modules load inside the timed import
			const subject = await warmSubject(root, copy, raw);
			const ready = Bun.nanoseconds();

			first = await subject.create("app").users![":id"]!.posts!.get!({ params: { id: "1" } });

			const called = Bun.nanoseconds();

			return {
				import: (imported - start) / 1e6,
				"import and first call": (imported - start + called - ready) / 1e6,
			};
		},
		create: (): never => {
			throw new Error("the client is not loaded in cold mode");
		},
		fingerprint: async () => normalize(first, "get param"),
		modern: existsSync(path.join(root, MODERN)),
		network: false,
		raw,
		server: undefined as unknown as Bun.Server<unknown>,
	};
};

const loadSubject = async (root: string, copy: string, raw = false): Promise<Subject> => {
	if (flag("cold")) {
		return coldSubject(root, copy, raw);
	}

	return warmSubject(root, copy, raw);
};

const drain = async (stream: AsyncIterable<unknown>): Promise<unknown[]> => {
	const frames: unknown[] = [];

	for await (const frame of stream) {
		frames.push(frame);
	}

	return frames;
};

const lazy = (open: () => Promise<Target>): Target => {
	let ready: Target | undefined;

	const start = async (input: number): Promise<unknown> => {
		ready = await open();

		return ready(input);
	};

	return (input) => (ready === undefined ? start(input) : ready(input));
};

const conversation = async (
	socket: SocketLike,
	send: (index: number) => void,
	decode: (data: unknown) => unknown,
): Promise<Target> => {
	const opened = Promise.withResolvers<void>();

	let echoes: unknown[] = [];
	let finish: ((value: unknown[]) => void) | undefined;
	let abort: ((error: Error) => void) | undefined;

	const failed = (error: Error): void => {
		opened.reject(error);
		abort?.(error);
	};

	sockets.push(socket);
	socket.onopen = (): void => {
		opened.resolve();
	};
	socket.onmessage = (event): void => {
		echoes.push(decode(event.data));

		if (echoes.length === MESSAGES) {
			finish!(echoes);
		} else {
			send(echoes.length);
		}
	};
	socket.onclose = (event): void => {
		failed(new Error(`echo socket closed with ${String(event.code)}`));
	};
	socket.onerror = (): void => {
		failed(new Error("echo socket failed"));
	};
	await opened.promise;

	return async () => {
		const { promise, reject, resolve } = Promise.withResolvers<unknown[]>();

		echoes = [];
		finish = resolve;
		abort = reject;
		send(0);

		return promise;
	};
};

const handshake = async (socket: SocketLike): Promise<unknown> => {
	const { promise, reject, resolve } = Promise.withResolvers<unknown>();

	socket.onclose = (event): void => {
		resolve({ code: event.code, reason: event.reason });
	};
	socket.onerror = (): void => {
		reject(new Error("handshake socket failed"));
	};

	return promise;
};

const rawSocket = (server: Bun.Server<unknown>, pathname: string): WebSocket =>
	new WebSocket(socketUrl(server, pathname));

const rawEcho = (server: Bun.Server<unknown>): Target =>
	lazy(async () => {
		const socket = rawSocket(server, "/chat");

		return conversation(
			socket,
			(index) => {
				socket.send(JSON.stringify({ i: index }));
			},
			(data) => JSON.parse(data as string) as unknown,
		);
	});

const clientEcho = (api: ClientNode): Target =>
	lazy(async () => {
		const socket = api.chat!.ws!() as SocketLike & { send: (message: unknown) => void };

		return conversation(
			socket,
			(index) => {
				socket.send({ i: index });
			},
			(data) => data,
		);
	});

const targetFor = (subject: Subject, name: string, mode: string): Target | undefined => {
	if (subject.raw) {
		if (name === "echo 64") {
			return rawEcho(subject.server);
		}

		return name === "connect"
			? async () => handshake(rawSocket(subject.server, "/bye"))
			: undefined;
	}

	const created: Mode = mode === "app" || mode === "chain" ? "app" : "url";

	if (created === "url" && !subject.network) {
		return undefined;
	}

	const api = subject.create(created);

	switch (name) {
		case "cached chain": {
			return () => typeof api.users![":id"]!.posts!.get;
		}
		case "connect": {
			return subject.modern ? async () => handshake(api.bye!.ws!() as SocketLike) : undefined;
		}
		case "echo 64": {
			return subject.modern ? clientEcho(api) : undefined;
		}
		case "first call": {
			return async (i) =>
				subject.create(created).users![":id"]!.posts!.get!({ params: { id: String(i) } });
		}
		case "fresh chain": {
			return () => typeof subject.create("app").users![":id"]!.posts!.get;
		}
		case "get param": {
			return async (i) => api.users![":id"]!.posts!.get!({ params: { id: String(i) } });
		}
		case "get param signal": {
			return async (i) =>
				api.users![":id"]!.posts!.get!({ params: { id: String(i) }, signal: LIVE_SIGNAL });
		}
		case "get query": {
			return async (i) =>
				api.search!.get!({ query: { at: new Date(i), page: i, tags: ["a", "b"] } });
		}
		case "global headers": {
			const global = subject.create(created, GLOBAL_INIT);

			return async (i) => global.users![":id"]!.posts!.get!({ params: { id: String(i) } });
		}
		case "headers and cookies": {
			return async (i) =>
				api.users![":id"]!.posts!.get!({
					cookies: { session: "s1" },
					headers: { authorization: "t1", "x-trace": String(i) },
					params: { id: "1" },
				});
		}
		case "init function": {
			const global = subject.create(created, initFunction);

			return async (i) => global.users![":id"]!.posts!.get!({ params: { id: String(i) } });
		}
		case "post json": {
			return async (i) => api.users!.post!({ body: { i, name: "a" } });
		}
		case "redirect":
		case "redirect signal": {
			const options = name === "redirect" ? undefined : { signal: LIVE_SIGNAL };

			return async () => api.moved!.get!(options);
		}
		case "sse 16 frames": {
			return subject.modern
				? async () =>
						drain(
							((await api.feed!.get!()) as { content: AsyncIterable<unknown> })
								.content,
						)
				: undefined;
		}
		default: {
			return undefined;
		}
	}
};

const scenario = (
	name: string,
	modes: readonly string[],
	batch = BATCH,
): BenchScenario<number> => ({
	inputs: () => Array.from({ length: batch }, (_, i) => i),
	modes,
	name,
});

const isReply = (value: unknown): value is { content: unknown } =>
	typeof value === "object" && value !== null && REPLY_KEYS.every((key) => key in value);

const normalizeFrame = (frame: unknown): unknown => {
	const { data, event } = frame as Frame;

	return { data, event };
};

const normalize = (output: unknown, name: string): unknown => {
	if (name === "sse 16 frames") {
		return (output as unknown[]).map((frame) => normalizeFrame(frame));
	}

	const content = isReply(output) ? output.content : output;

	return content === "" ? undefined : content;
};

const variant = (
	name: string,
	replacements: readonly Replacement[],
	file = CLIENT,
): BenchVariant<Subject> => ({
	decided: true,
	load: async (root, copy) => loadSubject(root, copy),
	name,
	root: () => patchedRoot(currentRoot, file, replacements),
});

const MAP_CACHE: readonly Replacement[] = [
	[
		"children = Object.create(null) as Record<string, unknown>;",
		"children = new Map() as unknown as Record<string, unknown>;",
	],
	[
		"let child = children[key];",
		"let child = (children as unknown as Map<string, unknown>).get(key);",
	],
	["children[key] = child;", "(children as unknown as Map<string, unknown>).set(key, child);"],
];

const EAGER_PATH: readonly Replacement[] = [
	[
		'const CONVERSIONS = new Set(["toJSON", "toString", "valueOf"]);',
		'const CONVERSIONS = new Set(["toJSON", "toString", "valueOf"]);\nconst EAGER_METHODS = new Set(["delete", "get", "head", "options", "patch", "post", "put", "query", "ws"]);',
	],
	[
		"node.path = undefined;",
		"node.path = parent !== undefined && EAGER_METHODS.has(key) ? compileClientPath(routePath(node)) : undefined;",
	],
];

const ALWAYS_AWAIT_INIT: readonly Replacement[] = [
	["const send = (", "const send = async ("],
	[
		`	try {
		if (typeof init !== "function") {
			return request(state, node, method, options, init);
		}

		const resolved = init();

		return resolved instanceof Promise
			? resolved.then(async (value) =>
					request(state, node, method, options, value),
				)
			: request(state, node, method, options, resolved);
	} catch (error) {`,
		`	const value = await (typeof init === "function" ? init() : init);

	try {
		return request(state, node, method, options, value);
	} catch (error) {`,
	],
];

const SPREAD_REQUEST_INIT: readonly Replacement[] = [
	[
		`		init === undefined
			? { ...options, body, headers, method, signal }
			: { ...init, ...options, body, headers, method, signal }`,
		"{ ...init, ...options, body, headers, method, signal }",
	],
];

const EAGER_SSE: readonly Replacement[] = [
	[
		`import type {
	ClientSSEStream,
	readEventStream as ReadEventStream,
	StreamOwner,
} from "@/ecosystem/client/sse";`,
		`import {
	type ClientSSEStream,
	readEventStream as ReadEventStream,
	type StreamOwner,
} from "@/ecosystem/client/sse";`,
	],
	[
		"let readStream: typeof ReadEventStream | undefined;",
		"let readStream: typeof ReadEventStream | undefined = ReadEventStream;",
	],
];

const EAGER_ABORT_CONTROLLER: readonly Replacement[] = [
	["\t\t\t: new OwnedRequest(url, requestInit);", "\t\t\t: eagerOwner(url, requestInit);"],
	[
		"const rebuildWith =",
		`const eagerOwner = (url: string, init: BunFetchRequestInit): OwnedRequest => {
	const controller = new AbortController();
	const user = init.signal ?? undefined;

	init.signal =
		user === undefined
			? controller.signal
			: AbortSignal.any([user, controller.signal]);

	const owned = new Request(url, init) as unknown as { abort(): void };

	init.signal = user;
	owned.abort = () => {
		controller.abort();
	};

	return owned as unknown as OwnedRequest;
};

const rebuildWith =`,
	],
];

const NO_MEMORY_MARK: readonly Replacement[] = [["	IN_MEMORY_REQUESTS.add(request);\n", ""]];

const COPY_GLOBAL_HEADERS: readonly Replacement[] = [
	[
		`	if (
		options?.headers === undefined &&
		options?.cookies === undefined &&
		options?.body === undefined
	) {
		return init?.headers;
	}`,
		`	if (
		init?.headers === undefined &&
		options?.headers === undefined &&
		options?.cookies === undefined &&
		options?.body === undefined
	) {
		return undefined;
	}

	if (options === undefined) {
		return new Headers(init?.headers);
	}`,
	],
];

const NO_BODY_GUARD: readonly Replacement[] = [
	["signal.aborted ? response : guardBody(response, signal)", "response"],
];

const APP_TYPE_BASIC: readonly Replacement[] = [
	[
		"const decode = (response: Response): Response => {",
		`const BASIC = { value: "basic" };

const markBasic = (response: Response): Response => {
	Object.defineProperty(response, "type", BASIC);

	return response;
};

const decode = (response: Response): Response => markBasic(decodeCoding(response));

const decodeCoding = (response: Response): Response => {`,
	],
	[
		`		markRedirected(guarded, url);
	}

	return guarded;`,
		`		markRedirected(guarded, url);
	}

	return markBasic(guarded);`,
	],
];

const TYPE_ALWAYS_DEFINED: readonly Replacement[] = [
	[
		`	const { type } = response;

	// a rebuilt Response reads "default", and a fetch response a hop or a handler returns keeps its own
	if (type !== "default") {
		Object.defineProperty(guarded, "type", { value: type });
	}
`,
		`	Object.defineProperty(guarded, "type", { value: response.type });
`,
	],
];

const TYPE_ONLY_WHEN_REDIRECTED: readonly Replacement[] = [
	[
		`	const { type } = response;

	// a rebuilt Response reads "default", and a fetch response a hop or a handler returns keeps its own
	if (type !== "default") {
		Object.defineProperty(guarded, "type", { value: type });
	}

	if (redirected) {
		markRedirected(guarded, url);`,
		`	if (redirected) {
		const { type } = response;

		if (type !== "default") {
			Object.defineProperty(guarded, "type", { value: type });
		}

		markRedirected(guarded, url);`,
	],
];

const RACE_CONTENT: readonly Replacement[] = [
	[
		`	return content instanceof Promise
		? content.then((parsed) => reply(parsed, response, status))
		: reply(content, response, status);`,
		`	if (!(content instanceof Promise)) {
		return reply(content, response, status);
	}

	const signal = init.signal ?? undefined;

	return (signal === undefined ? content : raceAbort(content, signal)).then(
		(parsed) => reply(parsed, response, status),
	);`,
	],
	[
		"export const readReply = (",
		`const raceAbort = (
	pending: Promise<unknown>,
	signal: AbortSignal,
): Promise<unknown> => {
	const { promise, reject } = Promise.withResolvers<never>();
	const abort = (): void => {
		reject(signal.reason as Error);
	};

	signal.addEventListener("abort", abort, { once: true });

	return Promise.race([
		pending.finally(() => {
			signal.removeEventListener("abort", abort);
		}),
		promise,
	]);
};

export const readReply = (`,
	],
];

const raceContent: BenchVariant<Subject> = {
	decided: true,
	load: async (root, copy) => loadSubject(root, copy),
	name: "race content",
	root: () =>
		patchedRoot(patchedRoot(currentRoot, TRANSPORT, NO_BODY_GUARD), REPLY, RACE_CONTENT),
};

const isHandshake = argument("mode") === "handshake";

try {
	await runBench<Subject, number>({
		async: true,
		check: (output) => (output === undefined ? "no content" : undefined),
		cold: async (load) => {
			const subject = await load();

			return subject.cold();
		},
		coldFingerprint: async (subject) => subject.fingerprint(),
		iterations: isHandshake ? HANDSHAKE_ITERATIONS : undefined,
		modes: ["app", "url", "chain", "socket", "handshake", "cold"],
		network: { modes: ["url", "socket", "handshake"] },
		normalize: (output, target) => normalize(output, target.name),
		scenarios: [
			scenario("get param", ["app", "url"]),
			scenario("post json", ["app", "url"]),
			scenario("global headers", ["app", "url"]),
			scenario("get param signal", ["app"]),
			scenario("get query", ["app"]),
			scenario("headers and cookies", ["app"]),
			scenario("init function", ["app"]),
			scenario("first call", ["app"]),
			scenario("redirect", ["app"]),
			scenario("redirect signal", ["app"]),
			scenario("sse 16 frames", ["app", "url"]),
			scenario("cached chain", ["chain"]),
			scenario("fresh chain", ["chain"]),
			scenario("echo 64", ["socket"], 1),
			scenario("connect", ["handshake"], 1),
		],
		target: (subject, target, mode) => targetFor(subject, target.name, mode),
		// each handshake leaves a TIME_WAIT for 30 s, so the mode runs a fixed handful of them
		time: isHandshake ? 0 : undefined,
		title: "client",
		variants: [
			{ load: async (root, copy) => loadSubject(root, copy), name: "current" },
			{ load: async (root, copy) => loadSubject(root, copy, true), name: RAW },
			variant("map cache", MAP_CACHE),
			variant("eager path", EAGER_PATH),
			variant("always await init", ALWAYS_AWAIT_INIT),
			variant("spread request init", SPREAD_REQUEST_INIT),
			variant("eager sse", EAGER_SSE, REPLY),
			{ ...variant("eager abort controller", EAGER_ABORT_CONTROLLER), decided: false },
			variant("no memory mark", NO_MEMORY_MARK, TRANSPORT),
			variant("copy global headers", COPY_GLOBAL_HEADERS),
			variant("no body guard", NO_BODY_GUARD, TRANSPORT),
			variant("app type basic", APP_TYPE_BASIC, TRANSPORT),
			{ ...variant("type always defined", TYPE_ALWAYS_DEFINED, TRANSPORT), decided: false },
			{
				...variant("type only when redirected", TYPE_ONLY_WHEN_REDIRECTED, TRANSPORT),
				decided: false,
			},
			raceContent,
		],
		warmupIterations: isHandshake ? HANDSHAKE_WARMUP_ITERATIONS : undefined,
		warmupTime: isHandshake ? 0 : undefined,
	});
} finally {
	for (const socket of sockets) {
		socket.close();
	}
}
