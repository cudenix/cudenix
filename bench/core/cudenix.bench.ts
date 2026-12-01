import { existsSync } from "node:fs";
import path from "node:path";

import type { AnyModule } from "@/core/module";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import {
	argument,
	type BenchScenario,
	currentRoot,
	importRoot,
	listenAddress,
	patchedRoot,
	type Replacement,
	runBench,
	sortedHeaders,
} from "../harness";

type Api = typeof import("@/index");

interface App {
	compile: () => App;
	fetch: Handler;
	listen: (options: { hostname: string; port: number }) => unknown;
	plugins?: (plugins: readonly unknown[]) => App;
}

interface Built {
	readonly fallback: NativeHandler;
	readonly fetch: Handler;
	readonly routes: Readonly<Record<string, unknown>>;
}

interface Captured {
	fetch?: NativeHandler | undefined;
	routes?: Readonly<Record<string, unknown>> | undefined;
}

type Cors = typeof import("@/ecosystem/plugins/cors/index");

type Handler = (request: Request) => Promise<Response> | Response;

interface LegacyPlugins {
	initializeStandardSchema: () => unknown;
}

type MissApp = "linked" | "rooted" | "stored";

type NativeHandler = (
	request: Request,
	server: Bun.Server<unknown>,
) => Promise<Response> | Response;

interface Normalized {
	readonly body: string;
	readonly headers: readonly (readonly [string, string])[];
	readonly status: number;
}

interface Scenario extends BenchScenario<Request> {
	readonly allow?: string;
	readonly body?: string;
	readonly cookie?: string;
	readonly cors?: boolean;
	readonly expected: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly method: string;
	readonly miss?: MissApp;
	readonly params?: Readonly<Record<string, string>>;
	readonly path: string;
	readonly responses?: boolean;
	readonly restages?: boolean;
	readonly routing?: boolean;
	readonly status: number;
}

interface Subject {
	readonly api: Api;
	readonly cors?: Cors | undefined;
	readonly plugins?: LegacyPlugins;
	readonly responses: boolean;
	readonly restages?: boolean;
	readonly routing: boolean;
}

const BATCH = 256;
const ORIGIN = "http://localhost";
const CHAIN = "src/core/chain.ts";
const COMPILE = "src/core/compile/compile.ts";
const CUDENIX = "src/core/cudenix.ts";
const NATIVE = "src/core/compile/native.ts";
const FILE = path.join(currentRoot, "tests/fixtures/small.txt");
const STREAMED = new TextEncoder().encode("t1");
const RESPONSE = "src/core/response.ts";
const SERVERS = "src/core/servers.ts";
const MARKS = "src/utils/requests/in-memory-requests.ts";
const VALIDATOR = "src/core/validator.ts";
const CORS = "src/ecosystem/plugins/cors/index.ts";
const PLUGIN = "src/ecosystem/plugins/standard-schema/index.ts";
const ROUTING = "src/core/compile/allow.ts";
const RESPONSES = "src/core/response-validator.ts";
const PLAIN_ALLOW = "GET, HEAD, OPTIONS";

const FAKE_SERVER = {
	port: 4321,
	requestIP: (): undefined => undefined,
	stop: async (): Promise<void> => {
		await Promise.resolve();
	},
	timeout: (): undefined => undefined,
	upgrade: (): boolean => false,
	url: new URL("http://localhost:4321/"),
} as unknown as Bun.Server<unknown>;

const built = new WeakMap<Subject, Built>();

const missBuilt = new WeakMap<Subject, Map<MissApp, Built>>();

const entityTagOf = (text: string): string => {
	const view = new DataView(new ArrayBuffer(8));

	view.setBigUint64(0, Bun.hash.xxHash64(text));

	return `"${new Uint8Array(view.buffer).toHex()}"`;
};

const tick = async (): Promise<void> => {
	await Promise.resolve();
};

const createRequest = (scenario: Scenario, mode: string): Request => {
	const headers: Record<string, string> = { ...scenario.headers };

	if (scenario.body !== undefined) {
		headers["content-type"] = "application/json";
	}

	if (scenario.cookie !== undefined) {
		headers.cookie = scenario.cookie;
	}

	const request = new Request(`${ORIGIN}${scenario.path}`, {
		body: scenario.body,
		headers,
		method: scenario.method,
	});

	if (mode === "native") {
		Object.defineProperty(request, "params", {
			value: { ...scenario.params },
		});
	}

	return request;
};

const defineScenario = (
	name: string,
	options: Omit<Scenario, "inputs" | "name">,
): Scenario => {
	const created: Scenario = {
		...options,
		inputs: (mode) =>
			Array.from({ length: BATCH }, () => createRequest(created, mode)),
		name,
	};

	return created;
};

const SCENARIOS: readonly Scenario[] = [
	defineScenario("plain", {
		expected: "v1",
		method: "GET",
		path: "/plain",
		status: 200,
	}),
	defineScenario("static value", {
		expected: "s1",
		method: "GET",
		path: "/static",
		status: 200,
	}),
	defineScenario("raw response", {
		expected: "raw",
		method: "GET",
		path: "/raw",
		status: 200,
	}),
	defineScenario("params", {
		expected: "p2",
		method: "GET",
		params: { id: "p1", post: "p2" },
		path: "/users/p1/posts/p2",
		status: 200,
	}),
	defineScenario("response headers", {
		expected: "v1",
		method: "GET",
		path: "/headers",
		status: 200,
	}),
	defineScenario("sync chain", {
		expected: "u1",
		method: "GET",
		path: "/sync/chain",
		status: 200,
	}),
	defineScenario("async chain", {
		expected: "u1",
		method: "GET",
		path: "/async/chain",
		status: 200,
	}),
	defineScenario("query validator", {
		expected: "abc",
		method: "GET",
		path: "/search?q=abc&page=2",
		status: 200,
	}),
	defineScenario("async validator", {
		expected: "abc",
		method: "GET",
		path: "/async/search?q=abc&page=2",
		status: 200,
	}),
	defineScenario("body validator", {
		body: JSON.stringify({ count: 1, name: "v1" }),
		expected: "v1",
		method: "POST",
		path: "/items",
		status: 200,
	}),
	defineScenario("cookies", {
		cookie: "session=s1; theme=dark",
		expected: "s1",
		method: "GET",
		path: "/cookies",
		status: 200,
	}),
	defineScenario("rest", {
		expected: "c",
		method: "GET",
		path: "/files/a/b/c",
		status: 200,
	}),
	defineScenario("optional param", {
		expected: "f1",
		method: "GET",
		path: "/fallback/f1",
		status: 200,
	}),
	defineScenario("fallback plain", {
		expected: "v1",
		method: "GET",
		path: "/fb/plain",
		status: 200,
	}),
	defineScenario("fallback params", {
		expected: "p1",
		method: "GET",
		path: "/fb/users/p1",
		status: 200,
	}),
	defineScenario("fallback sync chain", {
		expected: "u1",
		method: "GET",
		path: "/fb/sync/chain",
		status: 200,
	}),
	defineScenario("fallback async chain", {
		expected: "u1",
		method: "GET",
		path: "/fb/async/chain",
		status: 200,
	}),
	defineScenario("fallback body validator", {
		body: JSON.stringify({ count: 1, name: "v1" }),
		expected: "v1",
		method: "POST",
		path: "/fb/items",
		status: 200,
	}),
	defineScenario("response validator", {
		expected: "v1",
		method: "GET",
		path: "/validated",
		responses: true,
		status: 200,
	}),
	defineScenario("response validator async", {
		expected: "v1",
		method: "GET",
		path: "/validated/async",
		responses: true,
		status: 200,
	}),
	defineScenario("response validator other status", {
		expected: "no",
		method: "GET",
		path: "/validated/missing",
		responses: true,
		status: 404,
	}),
	defineScenario("response control", {
		expected: "v1",
		method: "GET",
		path: "/validated/control",
		status: 200,
	}),
	defineScenario("boundary", {
		expected: "v1",
		method: "GET",
		path: "/boundary/plain",
		status: 200,
	}),
	defineScenario("boundary async", {
		expected: "v1",
		method: "GET",
		path: "/boundary/async",
		status: 200,
	}),
	defineScenario("fallback boundary async", {
		expected: "v1",
		method: "GET",
		path: "/fb/boundary/async",
		status: 200,
	}),
	defineScenario("cookie boundary async", {
		expected: "v1",
		method: "GET",
		path: "/cookie/boundary",
		status: 200,
	}),
	defineScenario("suspended handler", {
		expected: "v1",
		method: "GET",
		path: "/suspended",
		status: 200,
	}),
	defineScenario("fallback suspended handler", {
		expected: "v1",
		method: "GET",
		path: "/fb/suspended",
		status: 200,
	}),
	defineScenario("deferred content", {
		expected: "v1",
		method: "GET",
		path: "/deferred",
		status: 200,
	}),
	defineScenario("deferred async content", {
		expected: "v1",
		method: "GET",
		path: "/deferred/async",
		status: 200,
	}),
	defineScenario("boundary catches throw", {
		expected: "boom",
		method: "GET",
		path: "/boundary/throw",
		status: 500,
	}),
	defineScenario("boundary catches throw with staged headers", {
		expected: "boom",
		method: "GET",
		path: "/boundary/headers/throw",
		restages: true,
		status: 500,
	}),
	defineScenario("fallback boundary catches throw", {
		expected: "boom",
		method: "GET",
		path: "/fb/boundary/throw",
		status: 500,
	}),
	defineScenario("middleware denies", {
		expected: "denied",
		method: "GET",
		path: "/denied",
		status: 401,
	}),
	defineScenario("fallback middleware denies", {
		expected: "denied",
		method: "GET",
		path: "/fb/denied",
		status: 401,
	}),
	defineScenario("middleware returns", {
		expected: "v1",
		method: "GET",
		path: "/returns",
		status: 200,
	}),
	defineScenario("fallback middleware returns", {
		expected: "v1",
		method: "GET",
		path: "/fb/returns",
		status: 200,
	}),
	defineScenario("cors", {
		cors: true,
		expected: "v1",
		method: "GET",
		path: "/cors/plain",
		status: 200,
	}),
	defineScenario("cors headers", {
		cors: true,
		expected: "v1",
		method: "GET",
		path: "/cors/headers",
		status: 200,
	}),
	defineScenario("cors boundary async", {
		cors: true,
		expected: "v1",
		method: "GET",
		path: "/cors/boundary",
		status: 200,
	}),
	defineScenario("fallback cors boundary async", {
		cors: true,
		expected: "v1",
		method: "GET",
		path: "/fb/cors/boundary",
		status: 200,
	}),
	defineScenario("not found", {
		expected: "",
		method: "GET",
		path: "/nope",
		status: 404,
	}),
	defineScenario("method not allowed", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "DELETE",
		path: "/plain",
		routing: true,
		status: 405,
	}),
	defineScenario("method not allowed no table", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "PATCH",
		path: "/plain",
		routing: true,
		status: 405,
	}),
	defineScenario("linked not found", {
		expected: "",
		method: "GET",
		miss: "linked",
		path: "/nope",
		status: 404,
	}),
	defineScenario("linked method not allowed", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "DELETE",
		miss: "linked",
		path: "/users/1",
		routing: true,
		status: 405,
	}),
	defineScenario("linked method not allowed no table", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "PATCH",
		miss: "linked",
		path: "/users/1",
		routing: true,
		status: 405,
	}),
	defineScenario("rooted hit", {
		expected: "1",
		method: "GET",
		miss: "rooted",
		params: { id: "1" },
		path: "/users/1",
		status: 200,
	}),
	defineScenario("rooted not found", {
		expected: "",
		method: "GET",
		miss: "rooted",
		path: "/nope",
		status: 404,
	}),
	defineScenario("rooted method not allowed", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "DELETE",
		miss: "rooted",
		path: "/users/1",
		routing: true,
		status: 405,
	}),
	defineScenario("rooted method not allowed no table", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "PATCH",
		miss: "rooted",
		path: "/users/1",
		routing: true,
		status: 405,
	}),
	defineScenario("stored not found", {
		expected: "",
		method: "GET",
		miss: "stored",
		path: "/nope",
		status: 404,
	}),
	defineScenario("stored method not allowed", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "DELETE",
		miss: "stored",
		path: "/users/1",
		routing: true,
		status: 405,
	}),
	defineScenario("automatic options", {
		allow: PLAIN_ALLOW,
		expected: "",
		method: "OPTIONS",
		path: "/plain",
		routing: true,
		status: 204,
	}),
	defineScenario("preflight", {
		cors: true,
		expected: "",
		headers: {
			"access-control-request-method": "GET",
			origin: "http://example.com",
		},
		method: "OPTIONS",
		path: "/preflight",
		routing: true,
		status: 204,
	}),
	defineScenario("head", {
		expected: "",
		method: "HEAD",
		path: "/plain",
		routing: true,
		status: 200,
	}),
	defineScenario("head fallback", {
		expected: "",
		method: "HEAD",
		path: "/fb/plain",
		routing: true,
		status: 200,
	}),
	defineScenario("static head", {
		expected: "",
		method: "HEAD",
		path: "/static",
		routing: true,
		status: 200,
	}),
	defineScenario("static head 304", {
		expected: "",
		headers: { "if-none-match": entityTagOf("s1") },
		method: "HEAD",
		modes: ["native"],
		path: "/static",
		routing: true,
		status: 304,
	}),
	defineScenario("static head 412", {
		expected: "",
		headers: { "if-match": '"other"' },
		method: "HEAD",
		modes: ["native"],
		path: "/static",
		routing: true,
		status: 412,
	}),
	defineScenario("rest static", {
		expected: "a1",
		method: "GET",
		path: "/assets/a/b",
		status: 200,
	}),
	defineScenario("rest static head", {
		expected: "",
		method: "HEAD",
		path: "/assets/a/b",
		routing: true,
		status: 200,
	}),
	defineScenario("file", {
		expected: "small fixture",
		method: "GET",
		path: "/file",
		status: 200,
	}),
	defineScenario("blob", {
		expected: "b1",
		method: "GET",
		path: "/blob",
		status: 200,
	}),
	defineScenario("stream", {
		expected: "t1",
		method: "GET",
		path: "/stream",
		status: 200,
	}),
];

const check = <Key extends string>(
	key: Key,
	value: unknown,
): StandardSchemaV1.Result<Record<Key, string>> =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Record<string, unknown>)[key] === "string"
		? { value: value as Record<Key, string> }
		: { issues: [{ message: `${key} must be a string` }] };

const createSchema = <Key extends string>(
	key: Key,
	isAsync = false,
): StandardSchemaV1<unknown, Record<Key, string>> => ({
	"~standard": {
		validate: isAsync
			? (value): Promise<StandardSchemaV1.Result<Record<Key, string>>> =>
					Promise.resolve(check(key, value))
			: (value): StandardSchemaV1.Result<Record<Key, string>> =>
					check(key, value),
		vendor: "bench",
		version: 1,
	},
});

const publicOnly = (value: unknown): StandardSchemaV1.Result<{ a: string }> =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Record<string, unknown>).a === "string"
		? { value: { a: (value as Record<string, string>).a! } }
		: { issues: [{ message: "a must be a string" }] };

const createResponseSchema = (
	isAsync = false,
): StandardSchemaV1<unknown, { a: string }> => ({
	"~standard": {
		validate: isAsync
			? (value): Promise<StandardSchemaV1.Result<{ a: string }>> =>
					Promise.resolve(publicOnly(value))
			: publicOnly,
		vendor: "bench",
		version: 1,
	},
});

const createApp = (subject: Subject): App => {
	const { Cudenix, fail, Module, ok } = subject.api;
	const responses = (
		schema: StandardSchemaV1,
	): { validator: { response: { 200: StandardSchemaV1 } } } | undefined =>
		subject.responses
			? { validator: { response: { 200: schema } } }
			: undefined;
	const syncChain = new Module()
		.store(() => ({ user: "u1" }))
		.middleware((context, next) => {
			context.response.headers.set("x-a", "1");

			return next();
		})
		.route("GET", "/sync/chain", (context) =>
			ok({ user: context.store.user }),
		)
		.route("GET", "/fb/sync/chain/:x?", (context) =>
			ok({ user: context.store.user }),
		);
	const asyncChain = new Module()
		.store(() => Promise.resolve({ user: "u1" }))
		.middleware(async (context, next) => {
			context.response.headers.set("x-a", "1");

			return next();
		})
		.route("GET", "/async/chain", (context) =>
			Promise.resolve(ok({ user: context.store.user })),
		)
		.route("GET", "/fb/async/chain/:x?", (context) =>
			Promise.resolve(ok({ user: context.store.user })),
		);
	const routes = new Module()
		.route("GET", "/plain", () => ok({ a: "v1" }))
		.route("GET", "/fb/plain/:x?", () => ok({ a: "v1" }))
		.route("GET", "/static", ok("s1"))
		.route("GET", "/assets/...path", ok("a1"))
		.route("GET", "/file", () => ok(Bun.file(FILE)))
		.route("GET", "/blob", () => ok(new Blob(["b1"])))
		.route("GET", "/stream", () =>
			ok(
				new ReadableStream({
					start: (controller): void => {
						controller.enqueue(STREAMED);
						controller.close();
					},
				}),
			),
		)
		.route("GET", "/raw", () => ok(new Response("raw")))
		.route(
			"GET",
			"/cookies",
			(context) => {
				context.response.cookies.set("seen", "1");

				return ok({ session: context.request.cookies.session });
			},
			{ validator: { request: { cookies: createSchema("session") } } },
		)
		.route("GET", "/users/:id/posts/:post", (context) =>
			ok({
				id: context.request.params.id,
				post: context.request.params.post,
			}),
		)
		.route("GET", "/fb/users/:id/:x?", (context) =>
			ok({ id: context.request.params.id }),
		)
		.route("GET", "/files/...path", (context) =>
			ok({ last: context.request.params.path.at(-1) }),
		)
		.route("DELETE", "/items/:id", (context) =>
			ok({ id: context.request.params.id }),
		)
		.route("GET", "/headers", (context) => {
			context.response.headers.set("x-a", "1");

			return ok({ a: "v1" });
		})
		.route(
			"POST",
			"/items",
			(context) => ok({ name: context.request.body.name }),
			{ validator: { request: { body: createSchema("name") } } },
		)
		.route(
			"POST",
			"/fb/items/:x?",
			(context) => ok({ name: context.request.body.name }),
			{ validator: { request: { body: createSchema("name") } } },
		)
		.route(
			"GET",
			"/search",
			(context) => ok({ q: context.request.query.q }),
			{ validator: { request: { query: createSchema("q") } } },
		)
		.route(
			"GET",
			"/validated",
			() => ok({ a: "v1", secret: "s" }),
			responses(createResponseSchema()) as never,
		)
		.route(
			"GET",
			"/validated/async",
			() => ok({ a: "v1", secret: "s" }),
			responses(createResponseSchema(true)) as never,
		)
		.route(
			"GET",
			"/validated/missing",
			() => fail("no", { status: 404 }),
			responses(createResponseSchema()) as never,
		)
		.route("GET", "/validated/control", () => ok({ a: "v1", secret: "s" }))
		.route("GET", "/fallback/:id?", (context) =>
			ok({ id: context.request.params.id }),
		)
		.route("GET", "/suspended", async () => {
			await tick();

			return ok({ a: "v1" });
		})
		.route("GET", "/fb/suspended/:x?", async () => {
			await tick();

			return ok({ a: "v1" });
		})
		.route("GET", "/deferred", () => ok(() => ({ a: "v1" })))
		.route("GET", "/deferred/async", () =>
			ok(() => Promise.resolve({ a: "v1" })),
		)
		.route(
			"GET",
			"/async/search",
			(context) => ok({ q: context.request.query.q }),
			{ validator: { request: { query: createSchema("q", true) } } },
		);
	const boundary = async (
		_context: unknown,
		next: () => unknown,
	): Promise<unknown> => {
		try {
			return await next();
		} catch {
			return fail("boom", { status: 500 });
		}
	};
	const guarded = new Module()
		.middleware(boundary as never)
		.route("GET", "/boundary/plain", () => ok({ a: "v1" }))
		.route("GET", "/boundary/async", () => Promise.resolve(ok({ a: "v1" })))
		.route("GET", "/fb/boundary/async/:x?", () =>
			Promise.resolve(ok({ a: "v1" })),
		);
	const cookieGuarded = new Module()
		.middleware(((
			context: { response: { cookies: Bun.CookieMap } },
			next: () => unknown,
		) => {
			context.response.cookies.set("refresh", "r1");

			return next();
		}) as never)
		.middleware(boundary as never)
		.route("GET", "/cookie/boundary", () =>
			Promise.resolve(ok({ a: "v1" })),
		);
	const throwing = new Module()
		.middleware(boundary as never)
		.route("GET", "/boundary/throw", () => {
			throw new Error("boom");
		})
		.route("GET", "/boundary/headers/throw", (context) => {
			context.response.headers.set("content-type", "text/csv");

			throw new Error("boom");
		})
		.route("GET", "/fb/boundary/throw/:x?", () => {
			throw new Error("boom");
		});
	const denying = new Module()
		.middleware((() => fail("denied", { status: 401 })) as never)
		.route("GET", "/denied", () => ok({ a: "v1" }))
		.route("GET", "/fb/denied/:x?", () => ok({ a: "v1" }));
	const replacing = new Module()
		.middleware((async (_context: unknown, next: () => unknown) => {
			await next();

			return ok({ a: "v1" });
		}) as never)
		.route("GET", "/returns", () => ok({ a: "route" }))
		.route("GET", "/fb/returns/:x?", () => ok({ a: "route" }));
	const preflight = new Module()
		.middleware((subject.cors?.cors() ?? boundary) as never)
		.route("GET", "/preflight", () => ok({ a: "v1" }));
	const corsRoutes =
		subject.cors === undefined
			? undefined
			: new Module()
					.middleware(subject.cors.cors())
					.route("GET", "/cors/plain", () => ok({ a: "v1" }))
					.route("GET", "/cors/headers", (context) => {
						context.response.headers.set("x-a", "1");

						return ok({ a: "v1" });
					})
					.use(
						new Module()
							.middleware(boundary as never)
							.route("GET", "/cors/boundary", () =>
								Promise.resolve(ok({ a: "v1" })),
							)
							.route("GET", "/fb/cors/boundary/:x?", () =>
								Promise.resolve(ok({ a: "v1" })),
							),
					);
	const shared = routes
		.group((module) => module.use(throwing))
		.group((module) => module.use(denying))
		.group((module) => module.use(preflight))
		.group((module) => module.use(syncChain))
		.group((module) => module.use(asyncChain))
		.group((module) => module.use(guarded))
		.group((module) => module.use(cookieGuarded))
		.group((module) => module.use(replacing));
	const app = new Cudenix(
		corsRoutes === undefined
			? shared
			: shared.group((module) => module.use(corsRoutes)),
	) as unknown as App;

	return subject.plugins === undefined
		? app
		: app.plugins!([subject.plugins.initializeStandardSchema()]);
};

const tag = (
	context: { response: { headers: Headers } },
	next: () => unknown,
): unknown => {
	context.response.headers.set("x-tag", "t");

	return next();
};

// each miss row gets an app of its own, so the links of one never reach the misses of another
const createMissApp = (subject: Subject, kind: MissApp): App => {
	const { Cudenix, Module, ok } = subject.api;
	const routes = new Module()
		.route("GET", "/users/:id", (context) => ok(context.request.params.id))
		.route("POST", "/items", () => ok("created"));

	let module: AnyModule;

	if (kind === "linked") {
		module = new Module()
			.use(routes)
			.use(
				new Module()
					.middleware(tag as never)
					.route("GET", "/other", () => ok("other")),
			);
	} else if (kind === "rooted") {
		module = new Module().middleware(tag as never).use(routes);
	} else {
		module = new Module()
			.store((context) => ({
				id: context.request.raw.headers.get("x-request-id") ?? "r",
			}))
			.use(routes);
	}

	return new Cudenix(module);
};

const listenApp = (app: App): Built => {
	const captured: Captured = {};
	const { serve } = Bun;

	Bun.serve = ((options: Captured) => {
		captured.fetch = options.fetch;
		captured.routes = options.routes;

		return FAKE_SERVER;
	}) as unknown as typeof Bun.serve;

	try {
		app.listen({ hostname: "127.0.0.1", port: 0 });
	} finally {
		Bun.serve = serve;
	}

	const fallback = captured.fetch;

	if (fallback === undefined) {
		throw new Error("listen did not reach Bun.serve");
	}

	return {
		fallback,
		fetch: (request) => app.fetch(request),
		routes: captured.routes ?? {},
	};
};

const WEAKSET_IMPORT = [
	"\tUNSERVED,\n\ttype UnservedRequest,\n",
	"\tUNSERVED,\n\tUNSERVED_REQUESTS,\n\ttype UnservedRequest,\n",
] as const;

const weakSetMark = (): string => {
	let root = patchedRoot(currentRoot, MARKS, [
		[
			"export interface UnservedRequest",
			"export const UNSERVED_REQUESTS = new WeakSet<Request>();\n\nexport interface UnservedRequest",
		],
	]);

	root = patchedRoot(root, CUDENIX, [
		WEAKSET_IMPORT,
		[
			"(request as UnservedRequest)[UNSERVED] = true;",
			"UNSERVED_REQUESTS.add(request);",
		],
	]);
	root = patchedRoot(root, RESPONSE, [
		WEAKSET_IMPORT,
		[
			"(raw as UnservedRequest)[UNSERVED] !== true",
			"!UNSERVED_REQUESTS.has(raw)",
		],
	]);

	return patchedRoot(root, SERVERS, [
		WEAKSET_IMPORT,
		[
			"(raw as UnservedRequest)[UNSERVED] === true",
			"UNSERVED_REQUESTS.has(raw)",
		],
	]);
};

const build = (subject: Subject, kind?: MissApp): Built => {
	if (kind !== undefined) {
		let apps = missBuilt.get(subject);

		if (apps === undefined) {
			apps = new Map();
			missBuilt.set(subject, apps);
		}

		let app = apps.get(kind);

		if (app === undefined) {
			app = listenApp(createMissApp(subject, kind));
			apps.set(kind, app);
		}

		return app;
	}

	const cached = built.get(subject);

	if (cached !== undefined) {
		return cached;
	}

	const result = listenApp(createApp(subject));

	built.set(subject, result);

	return result;
};

const matchNative = (
	pattern: string,
	pathname: string,
): Record<string, string> | undefined => {
	const expected = pattern.split("/");
	const actual = pathname.split("/");
	const params: Record<string, string> = {};

	if (expected.length !== actual.length) {
		return undefined;
	}

	for (let i = 0; i < expected.length; i++) {
		const segment = expected[i]!;
		const value = actual[i]!;

		if (segment.startsWith(":")) {
			params[segment.slice(1)] = decodeURIComponent(value);
		} else if (segment !== value) {
			return undefined;
		}
	}

	return params;
};

const findNative = (
	routes: Readonly<Record<string, unknown>>,
	scenario: Scenario,
): unknown => {
	const pathname = scenario.path.split("?")[0]!;

	for (const [pattern, value] of Object.entries(routes)) {
		const params = matchNative(pattern, pathname);

		if (params === undefined) {
			continue;
		}

		const target =
			value instanceof Response || typeof value === "function"
				? value
				: (value as Record<string, unknown> | undefined)?.[
						scenario.method
					];

		if (target === undefined) {
			continue;
		}

		if (!Bun.deepEquals(params, { ...scenario.params })) {
			throw new Error(
				`${scenario.name}: native params ${JSON.stringify(params)} differ from the declared ones`,
			);
		}

		return target;
	}

	return undefined;
};

const loadSubject = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const cors = existsSync(path.join(root, CORS))
		? await importRoot<Cors>(root, CORS, copy)
		: undefined;
	const responses = existsSync(path.join(root, RESPONSES));
	const routing = existsSync(path.join(root, ROUTING));

	return existsSync(path.join(root, PLUGIN))
		? {
				api,
				cors,
				plugins: await importRoot<LegacyPlugins>(root, PLUGIN, copy),
				responses,
				routing,
			}
		: { api, cors, responses, routing };
};

const ADOPT_FLOATING_NEXT: readonly Replacement[] = [
	[
		"const mergeStore = (",
		`const adopt = (
	context: AnyContext,
	reply: AnyFail | AnyOk | undefined,
	downstream: Downstream,
	kept: Bun.CookieMap | undefined,
	mark: number,
	depth: number,
): MaybePromise<void> => {
	if (reply) {
		return restage(context, reply, downstream, kept, mark, depth);
	}

	if (
		downstream instanceof Promise &&
		Bun.peek.status(downstream) === "pending"
	) {
		return downstream;
	}
};

const mergeStore = (`,
	],
	[
		`								if (!reply) {
									return;
								}`,
		`								if (!reply) {
									return adopt(context, reply, downstream, kept, mark, depth);
								}`,
	],
	[
		`			if (returned) {
				return restage(
					context,
					returned,
					downstream,
					kept,
					mark,
					depth,
				);
			}`,
		"			return adopt(context, returned, downstream, kept, mark, depth);",
	],
];

const HEADER_SNAPSHOT: readonly Replacement[] = [
	[
		"const produce = (",
		`const keepHeaders = (
	headers: StagedResponse["stagedHeaders"],
): string[] | undefined => {
	if (headers === undefined) {
		return undefined;
	}

	const { fieldNames, fieldValues } = headers;

	let kept: string[] | undefined;

	for (let i = 0; i < fieldNames.length; i++) {
		if (DISCARDED_ON_FAILURE.has(fieldNames[i]!)) {
			(kept ??= []).push(fieldNames[i]!, fieldValues[i]!);
		}
	}

	return kept;
};

const produce = (`,
	],
	[
		`			let mark = 0;
			let returned`,
		`			let mark = 0;
			let snapshot: string[] | undefined;
			let returned`,
	],
	[
		`					kept = staged.stagedCookies;
					mark`,
		`					kept = staged.stagedCookies;
					snapshot = keepHeaders(staged.stagedHeaders);
					mark`,
	],
];

const DROP_AT_FAILURE: readonly Replacement[] = [
	[
		`export type Run = (context: AnyContext) => MaybePromise<void>;

type Downstream = MaybePromise<void> | typeof NOT_CALLED | typeof THROWN;

const NOT_CALLED: unique symbol = Symbol("not called");

const THROWN: unique symbol = Symbol("thrown");`,
		`export type Run = (
	context: AnyContext,
	enclosing?: Enclosing,
) => MaybePromise<void>;

type Enclosing = (signal?: typeof FAILED) => MaybePromise<void>;

type Downstream =
	| MaybePromise<void>
	| typeof DROPPED
	| typeof NOT_CALLED
	| typeof THROWN;

const NOT_CALLED: unique symbol = Symbol("not called");

const THROWN: unique symbol = Symbol("thrown");

const FAILED: unique symbol = Symbol("failed");

const DROPPED: unique symbol = Symbol("dropped");`,
	],
	[
		`): Promise<void> => {
	const unstage = (error: unknown): never => {
		if (context.response.content === reply) {
			context.response.content = undefined;`,
		`	enclosing: Enclosing | undefined,
): Promise<void> => {
	const unstage = (error: unknown): never => {
		if (context.response.content === reply) {
			context.response.content = undefined;
		}

		if (enclosing !== undefined) {
			void enclosing(FAILED);`,
	],
	[
		`	reply: AnyFail | AnyOk | undefined,
): MaybePromise<void> => {`,
		`	reply: AnyFail | AnyOk | undefined,
	enclosing?: Enclosing,
): MaybePromise<void> => {`,
	],
	[
		`		return stageLater(context, reply!, produced);`,
		`		return stageLater(context, reply!, produced, enclosing);`,
	],
	[
		`	depth: number,
): MaybePromise<void> => {`,
		`	depth: number,
	enclosing: Enclosing | undefined,
): MaybePromise<void> => {`,
	],
	[
		`	return stageReply(context, reply);
};

const mergeStore = (
	context: AnyContext,
	returned: unknown,
	next: Run,
): MaybePromise<void> => {
	if (returned instanceof Reply && !returned.success) {
		return stageReply(context, returned);`,
		`	return stageReply(context, reply, enclosing);
};

const mergeStore = (
	context: AnyContext,
	returned: unknown,
	next: Run,
	enclosing: Enclosing | undefined,
): MaybePromise<void> => {
	if (returned instanceof Reply && !returned.success) {
		return stageReply(context, returned, enclosing);`,
	],
	[`	return next(context);`, `	return next(context, enclosing);`],
	[
		`	return (context): MaybePromise<void> => {
		const returned = handler(context) as MaybePromise<AnyFail | AnyOk>;

		if (!(returned instanceof Promise)) {
			return stageReply(context, returned);
		}

		if (Bun.peek.status(returned) === "fulfilled") {
			return stageReply(context, Bun.peek(returned) as AnyFail | AnyOk);
		}

		return returned.then((reply): MaybePromise<void> => {
			if (context.response.content !== undefined) {
				discard(reply);

				return;
			}

			return stageReply(context, reply);
		});`,
		`	return (context, enclosing): MaybePromise<void> => {
		const returned = handler(context) as MaybePromise<AnyFail | AnyOk>;

		if (!(returned instanceof Promise)) {
			return stageReply(context, returned, enclosing);
		}

		if (Bun.peek.status(returned) === "fulfilled") {
			return stageReply(
				context,
				Bun.peek(returned) as AnyFail | AnyOk,
				enclosing,
			);
		}

		const staged = (reply: AnyFail | AnyOk): MaybePromise<void> => {
			if (context.response.content !== undefined) {
				discard(reply);

				return;
			}

			return stageReply(context, reply, enclosing);
		};

		return enclosing === undefined
			? returned.then(staged)
			: // oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
				returned.then(staged, (error: unknown): never => {
					void enclosing(FAILED);

					throw error;
				});`,
	],
	[
		`		return (context): MaybePromise<void> => {
			let downstream = NOT_CALLED as Downstream;
			let kept: Bun.CookieMap | undefined;
			let mark = 0;
			let returned = handler(context, ((): MaybePromise<void> => {
				if (abandoned !== 0 && isCut(context, depth + 1)) {
					return;
				}

				const staged = context.response;`,
		`		return (context, enclosing): MaybePromise<void> => {
			let downstream = NOT_CALLED as Downstream;
			let kept: Bun.CookieMap | undefined;
			let mark = 0;
			let passed = false;
			const forward: Enclosing = (signal) => {
				if (abandoned !== 0 && isCut(context, depth + 1)) {
					return;
				}

				const staged = context.response;

				if (signal === FAILED) {
					discard(staged.content);
					dropStaged(staged, kept, mark);
					downstream = DROPPED;

					if (passed && enclosing !== undefined) {
						void enclosing(FAILED);
					}

					return;
				}`,
	],
	[
		`				downstream = next(context);

				return downstream;
			}) as never) as MaybePromise<AnyFail | AnyOk | undefined>;

			if (returned instanceof Promise) {
				if (Bun.peek.status(returned) !== "fulfilled") {
					// a middleware that returns next() hands back the downstream run, which settles with no reply
					return returned === downstream
						? (returned as Promise<void>)
						: returned.then((reply): MaybePromise<void> => {
								if (!reply) {
									return;
								}

								if (abandoned !== 0 && isCut(context, depth)) {
									discard(reply);

									return;
								}

								return restage(
									context,
									reply,
									downstream,
									kept,
									mark,
									depth,
								);`,
		`
				try {
					downstream = next(context, forward);
				} catch (error) {
					if (downstream === THROWN) {
						discard(staged.content);
						dropStaged(staged, kept, mark);
						downstream = DROPPED;
					}

					throw error;
				}

				return downstream;
			};
			let returned = handler(context, forward as never) as MaybePromise<
				AnyFail | AnyOk | undefined
			>;

			if (returned instanceof Promise) {
				if (Bun.peek.status(returned) !== "fulfilled") {
					if (returned === downstream) {
						passed = true;

						return returned as Promise<void>;
					}

					const settle = (
						reply: AnyFail | AnyOk | undefined,
					): MaybePromise<void> => {
						if (!reply) {
							return;
						}

						if (abandoned !== 0 && isCut(context, depth)) {
							discard(reply);

							return;
						}

						return restage(
							context,
							reply,
							downstream,
							kept,
							mark,
							depth,
							enclosing,
						);
					};

					return enclosing === undefined
						? returned.then(settle)
						: // oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
							returned.then(settle, (error: unknown): never => {
								void enclosing(FAILED);

								throw error;`,
	],
	[
		`					depth,
				);`,
		`					depth,
					enclosing,
				);`,
	],
	[
		`		return (context): MaybePromise<void> => {
			let returned: unknown = handler(context);

			if (returned instanceof Promise) {
				if (Bun.peek.status(returned) !== "fulfilled") {
					return returned.then((values): MaybePromise<void> =>
						context.response.content === undefined
							? mergeStore(context, values, next)
							: undefined,
					);
				}

				returned = Bun.peek(returned);
			}

			return mergeStore(context, returned, next);
		};
	}

	const slots = link.slots!;

	return (context): MaybePromise<void> => validate(context, slots, next);`,
		`		return (context, enclosing): MaybePromise<void> => {
			let returned: unknown = handler(context);

			if (returned instanceof Promise) {
				if (Bun.peek.status(returned) !== "fulfilled") {
					const merged = (values: unknown): MaybePromise<void> =>
						context.response.content === undefined
							? mergeStore(context, values, next, enclosing)
							: undefined;

					return enclosing === undefined
						? returned.then(merged)
						: // oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
							returned.then(merged, (error: unknown): never => {
								void enclosing(FAILED);

								throw error;
							});
				}

				returned = Bun.peek(returned);
			}

			return mergeStore(context, returned, next, enclosing);
		};
	}

	const slots = link.slots!;

	return (context, enclosing): MaybePromise<void> =>
		validate(
			context,
			slots,
			enclosing === undefined
				? next
				: (inner): MaybePromise<void> => next(inner, enclosing),
		);`,
	],
];

const NEW_RESPONSE_PER_HEAD: readonly Replacement[] = [
	[
		"		return { etag, failed: undefined, head, unchanged: undefined };",
		"		return { body, etag, failed: undefined, head, headers, unchanged: undefined };",
	],
	[
		"	return {\n		etag,\n		failed: preconditionFailedOf(headers),\n		head,",
		"	return {\n		body,\n		etag,\n		failed: preconditionFailedOf(headers),\n		head,\n		headers,",
	],
	[
		"const { etag, failed, head, unchanged } = (built ??=\n			buildStaticHead(response));",
		"const { body, etag, failed, head, headers: prebuilt, unchanged } = (built ??= buildStaticHead(response));",
	],
	[
		"return stampDate(failed.clone());",
		"return stampDate(new Response(undefined, { headers: failed.headers, status: PRECONDITION_FAILED_STATUS }));",
	],
	[
		"return stampDate(unchanged.clone());",
		"return stampDate(new Response(undefined, { headers: unchanged.headers, status: NOT_MODIFIED_STATUS }));",
	],
	[
		"return stampDate(head.clone());",
		"return stampDate(prebuilt === undefined ? head.clone() : new Response(body, { headers: prebuilt, status: head.status, statusText: head.statusText }));",
	],
];

const coldRoutes = Number(argument("routes") ?? 300);

const COLD_MISSES = [
	["first 404", "GET", "/missing"],
	["first 405", "DELETE", "/p1/x"],
	["first OPTIONS", "OPTIONS", "/p1/x"],
] as const;

const coldApp = (subject: Subject): InstanceType<Api["Cudenix"]> => {
	const { Cudenix, Module, ok } = subject.api;
	let module: AnyModule = new Module();

	for (let i = 0; i < coldRoutes; i++) {
		const kind = i % 3;

		if (kind === 0) {
			module = module.route("GET", `/s${i}/a`, () => ok({ i }));
		} else if (kind === 1) {
			module = module.route("GET", `/p${i}/:id`, (context) =>
				ok((context.request.params as { id: string }).id),
			);
		} else {
			module = module.route("POST", `/o${i}/:id?`, () => ok({ i }));
		}
	}

	return new Cudenix(
		new Module().middleware(async (_context, next) => next()).use(module),
	);
};

await runBench<Subject, Request>({
	async: true,
	check: (output, target, mode) => {
		const { body, headers, status } = output as Normalized;
		const expected = target as Scenario;
		const allow = headers.find(([name]) => name === "allow")?.[1];
		const isEmpty =
			expected.expected !== "" ||
			(expected.method === "HEAD" && mode !== "fetch") ||
			body === "";

		return status === expected.status &&
			body.includes(expected.expected) &&
			isEmpty &&
			allow === expected.allow
			? undefined
			: `answered ${status} ${JSON.stringify(body.slice(0, 80))} allow ${String(allow)}`;
	},
	cold: async (load) => {
		const started = performance.now();
		const subject = await load();
		const imported = performance.now();
		const app = coldApp(subject);
		const declared = performance.now();
		const compiled = app.compile();
		const ready = performance.now();
		const response = await compiled.fetch(new Request(`${ORIGIN}/p1/x`));

		await response.text();

		const answered = performance.now();
		const firsts: Record<string, number> = {};

		for (const [label, method, pathname] of COLD_MISSES) {
			const before = performance.now();
			const missed = await compiled.fetch(
				new Request(`${ORIGIN}${pathname}`, { method }),
			);

			await missed.text();
			firsts[label] = performance.now() - before;
		}

		const missedAll = performance.now();

		compiled.listen(listenAddress("unix"));

		const listened = performance.now();

		await compiled.server!.stop(true);

		return {
			...firsts,
			build: declared - imported,
			compile: ready - declared,
			"first fetch": answered - ready,
			import: imported - started,
			listen: listened - missedAll,
			total: answered - started,
		};
	},
	coldFingerprint: async (subject) => {
		const compiled = coldApp(subject).compile();
		const answers: unknown[] = [];

		for (const [label, method, pathname] of [
			["first fetch", "GET", "/p1/x"],
			...COLD_MISSES,
		] as const) {
			const response = await compiled.fetch(
				new Request(`${ORIGIN}${pathname}`, { method }),
			);

			answers.push([
				label,
				response.status,
				response.headers.get("allow"),
				await response.text(),
			]);
		}

		return answers;
	},
	modes: ["fetch", "served", "native", "cold"],
	normalize: async (output) => {
		const response = output as Response;

		return {
			body: await response.text(),
			headers: sortedHeaders(response.headers),
			status: response.status,
		} satisfies Normalized;
	},
	scenarios: SCENARIOS,
	target: (subject, target, mode) => {
		if (
			((target as Scenario).routing === true && !subject.routing) ||
			((target as Scenario).responses === true && !subject.responses) ||
			((target as Scenario).cors === true &&
				subject.cors === undefined) ||
			((target as Scenario).restages === true &&
				subject.restages === false)
		) {
			return undefined;
		}

		const app = build(subject, (target as Scenario).miss);

		if (mode === "fetch") {
			return app.fetch;
		}

		const native = findNative(app.routes, target as Scenario);

		if (mode === "served") {
			return native === undefined
				? (request): Promise<Response> | Response =>
						app.fallback(request, FAKE_SERVER)
				: undefined;
		}

		return typeof native === "function"
			? (request): Promise<Response> | Response =>
					(native as NativeHandler)(request, FAKE_SERVER)
			: undefined;
	},
	time: 300,
	title: "cudenix dispatch",
	variants: [
		{ load: loadSubject, name: "current" },
		{
			decided: true,
			load: loadSubject,
			name: "then on a forwarded next",
			root: () =>
				patchedRoot(currentRoot, CHAIN, [
					[
						`					return returned === downstream
						? (returned as Promise<void>)
						: returned.then(`,
						"					return returned.then(",
					],
				]),
		},
		{
			decided: true,
			load: async (root, copy) => ({
				...(await loadSubject(root, copy)),
				restages: false,
			}),
			name: "untracked next",
			root: () =>
				patchedRoot(currentRoot, CHAIN, [
					[
						`				downstream = THROWN;
				downstream = next(context);

				return downstream;`,
						"				return next(context);",
					],
				]),
		},
		{
			decided: true,
			load: loadSubject,
			name: "chain-full",
			root: () => patchedRoot(currentRoot, CHAIN, ADOPT_FLOATING_NEXT),
		},
		{
			decided: true,
			load: loadSubject,
			name: "validator then",
			root: () =>
				patchedRoot(
					patchedRoot(currentRoot, VALIDATOR, [
						[
							"		return next(context);\n	}\n\n	context.response.content =",
							"		return true as never;\n	}\n\n	context.response.content =",
						],
						[
							"			: fail(errors, { status: 422 });\n};",
							"			: fail(errors, { status: 422 });\n\n	return false as never;\n};",
						],
					]),
					CHAIN,
					[
						[
							"	return (context): MaybePromise<void> => validate(context, slots, next);",
							`	return (context): MaybePromise<void> => {
		const passed = validate(context, slots, next) as unknown as MaybePromise<boolean>;

		if (passed instanceof Promise) {
			return passed.then((settled): MaybePromise<void> =>
				settled ? next(context) : undefined,
			);
		}

		if (passed) {
			return next(context);
		}
	};`,
						],
					],
				),
		},
		{
			decided: true,
			load: loadSubject,
			name: "new Response per HEAD",
			root: () => patchedRoot(currentRoot, NATIVE, NEW_RESPONSE_PER_HEAD),
		},
		{
			decided: true,
			load: loadSubject,
			name: "weakset unserved mark",
			root: weakSetMark,
		},
		{
			// 0.993 to 1.006 on the ten fetch and native rows: a tie, so the fetch without its own try stays
			decided: true,
			load: loadSubject,
			name: "guarded app.fetch",
			root: () =>
				patchedRoot(currentRoot, CUDENIX, [
					[
						"		return dispatch(methodData, request, server);\n\t};",
						`		try {
			return dispatch(methodData, request, server);
		} catch (error) {
			return internalServerError(error);
		}
	};`,
					],
				]),
		},
		{
			decided: true,
			load: async (root, copy) => ({
				...(await loadSubject(root, copy)),
				routing: false,
			}),
			name: "no automatic options",
			root: () =>
				patchedRoot(currentRoot, COMPILE, [
					[
						"\taddAutomaticOptions(compiled, allow, tables, declared, strictTables);\n",
						"",
					],
				]),
		},
		{
			decided: true,
			load: loadSubject,
			name: "unread unchecked",
			root: () =>
				patchedRoot(currentRoot, RESPONSE, [
					[
						"			assertUnread(inner as Response),\n			cookies,",
						"			inner as Response,\n			cookies,",
					],
				]),
		},
		{
			decided: true,
			load: loadSubject,
			name: "throw on a second next",
			root: () =>
				patchedRoot(currentRoot, CHAIN, [
					[
						`				} else {
					discard(staged.content);
					dropAttempt(staged, kept, mark);
				}`,
						`				} else {
					throw new Error("next() was called more than once");
				}`,
					],
				]),
		},
		{
			decided: true,
			load: loadSubject,
			name: "cookie snapshot",
			root: () =>
				patchedRoot(currentRoot, CHAIN, [
					[
						`			let mark = 0;
			let returned`,
						`			let mark = 0;
			let snapshot: string[] | undefined;
			let returned`,
					],
					[
						`					kept = staged.stagedCookies;
					mark`,
						`					kept = staged.stagedCookies;
					snapshot = kept?.toSetCookieHeaders();
					mark`,
					],
				]),
		},
		{
			decided: true,
			load: loadSubject,
			name: "header snapshot",
			root: () => patchedRoot(currentRoot, CHAIN, HEADER_SNAPSHOT),
		},
		{
			decided: true,
			load: loadSubject,
			name: "drop at failure",
			root: () => patchedRoot(currentRoot, CHAIN, DROP_AT_FAILURE),
		},
	],
});
