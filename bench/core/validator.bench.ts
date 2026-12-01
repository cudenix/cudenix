import { existsSync } from "node:fs";
import path from "node:path";

import type { AnyModule } from "@/core/module";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import {
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	importRoot,
	patchedRoot,
	type Replacement,
	runBench,
	sortedHeaders,
} from "../harness";

type Api = typeof import("@/index");

interface App {
	fetch: Handler;
	listen: (options: { hostname: string; port: number }) => unknown;
	plugins?: (plugins: readonly unknown[]) => App;
}

interface Built {
	readonly fallback: NativeHandler;
	readonly fetch: Handler;
}

interface Captured {
	fetch?: NativeHandler | undefined;
	routes?: Readonly<Record<string, unknown>> | undefined;
}

type Handler = (request: Request) => Promise<Response> | Response;

interface LegacyPlugins {
	initializeStandardSchema: () => unknown;
}

type NativeHandler = (
	request: Request,
	server: Bun.Server<unknown>,
) => Promise<Response> | Response;

interface Normalized {
	readonly body: string;
	readonly headers: readonly (readonly [string, string])[];
	readonly status: number;
}

type Result<Key extends string> = StandardSchemaV1.Result<Record<Key, string>>;

interface Scenario extends BenchScenario<Request> {
	readonly body?: string;
	readonly expected: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly method: string;
	readonly path: string;
	readonly responses?: boolean;
	readonly status: number;
	readonly statusOnly?: boolean;
}

interface Subject {
	readonly api: Api;
	readonly plugins?: LegacyPlugins;
	readonly responses: boolean;
}

type Timing = "resolved" | "suspended" | "sync";

const BATCH = 256;
const ORIGIN = "http://localhost";
const PLUGIN = "src/ecosystem/plugins/standard-schema/index.ts";
const RESPONSES = "src/core/response-validator.ts";
const VALIDATOR = "src/core/validator.ts";
const CORE_MODES = ["fetch", "served"] as const;
const NEW_MODES = ["fetch (new paths)", "served (new paths)"] as const;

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

const SLOT_HEADERS = { cookie: "session=s1; theme=dark", "x-token": "t1" };

const built = new WeakMap<Subject, Built>();

const createRequest = (scenario: Scenario): Request => {
	const headers: Record<string, string> = { ...scenario.headers };

	if (scenario.body !== undefined) {
		headers["content-type"] = "application/json";
	}

	return new Request(`${ORIGIN}${scenario.path}`, {
		body: scenario.body,
		headers,
		method: scenario.method,
	});
};

const defineScenario = (
	name: string,
	options: Omit<Scenario, "inputs" | "name">,
): Scenario => {
	const created: Scenario = {
		...options,
		inputs: () =>
			Array.from({ length: BATCH }, () => createRequest(created)),
		name,
	};

	return created;
};

const SCENARIOS: readonly Scenario[] = [
	defineScenario("query sync", {
		expected: "abc",
		method: "GET",
		modes: CORE_MODES,
		path: "/query?q=abc&page=2",
		status: 200,
	}),
	defineScenario("three slots sync", {
		expected: "t1",
		headers: SLOT_HEADERS,
		method: "GET",
		modes: CORE_MODES,
		path: "/slots?q=abc&page=2",
		status: 200,
	}),
	defineScenario("json body sync", {
		body: JSON.stringify({ count: 1, name: "v1" }),
		expected: "v1",
		method: "POST",
		modes: CORE_MODES,
		path: "/body",
		status: 200,
	}),
	defineScenario("params sync", {
		expected: "abc",
		method: "GET",
		modes: CORE_MODES,
		path: "/params/abc",
		status: 200,
	}),
	defineScenario("query async resolved", {
		expected: "abc",
		method: "GET",
		modes: CORE_MODES,
		path: "/resolved?q=abc&page=2",
		status: 200,
	}),
	defineScenario("query async suspended", {
		expected: "abc",
		method: "GET",
		modes: CORE_MODES,
		path: "/suspended?q=abc&page=2",
		status: 200,
	}),
	defineScenario("module + route validators", {
		expected: "t1",
		headers: SLOT_HEADERS,
		method: "GET",
		modes: CORE_MODES,
		path: "/module/query?q=abc&page=2",
		status: 200,
	}),
	defineScenario("invalid query 422", {
		expected: "q must be a string",
		method: "GET",
		modes: CORE_MODES,
		path: "/query?page=2",
		status: 422,
		statusOnly: true,
	}),
	defineScenario("same slot module + route", {
		expected: "abc",
		method: "GET",
		modes: NEW_MODES,
		path: "/same/query?q=abc&page=2",
		status: 200,
	}),
	defineScenario("malformed json body 400", {
		body: "{",
		expected: "malformed request body",
		method: "POST",
		modes: NEW_MODES,
		path: "/body",
		responses: true,
		status: 400,
	}),
	defineScenario("response sync", {
		expected: "v1",
		method: "GET",
		modes: NEW_MODES,
		path: "/response/sync",
		responses: true,
		status: 200,
	}),
	defineScenario("response async resolved", {
		expected: "v1",
		method: "GET",
		modes: NEW_MODES,
		path: "/response/async",
		responses: true,
		status: 200,
	}),
	defineScenario("response other status", {
		expected: "no",
		method: "GET",
		modes: NEW_MODES,
		path: "/response/other",
		responses: true,
		status: 404,
	}),
	defineScenario("response control", {
		expected: "v1",
		method: "GET",
		modes: CORE_MODES,
		path: "/response/control",
		status: 200,
	}),
];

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

const check = <Key extends string>(key: Key, value: unknown): Result<Key> =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Record<string, unknown>)[key] === "string"
		? { value: value as Record<Key, string> }
		: { issues: [{ message: `${key} must be a string` }] };

const createSchema = <Key extends string>(
	key: Key,
	timing: Timing = "sync",
): StandardSchemaV1<unknown, Record<Key, string>> => {
	let validate: StandardSchemaV1.Props<
		unknown,
		Record<Key, string>
	>["validate"] = (value) => check(key, value);

	if (timing === "resolved") {
		validate = (value) => Promise.resolve(check(key, value));
	} else if (timing === "suspended") {
		validate = async (value) => {
			await Promise.resolve();

			return check(key, value);
		};
	}

	return { "~standard": { validate, vendor: "bench", version: 1 } };
};

const createApp = (subject: Subject): App => {
	const { Cudenix, fail, Module, ok } = subject.api;
	const guarded = new Module()
		.validator({ request: { headers: createSchema("x-token") } })
		.route(
			"GET",
			"/module/query/:x?",
			(context) =>
				ok({
					q: context.request.query.q,
					token: context.request.headers["x-token"],
				}),
			{ validator: { request: { query: createSchema("q") } } },
		);
	const same = (module: AnyModule): AnyModule =>
		module
			.validator({ request: { query: createSchema("q") } })
			.route(
				"GET",
				"/same/query/:x?",
				(context) =>
					ok({
						q: (context.request.query as Record<string, string>).q,
					}),
				{ validator: { request: { query: createSchema("page") } } },
			);
	const responses = (
		schema: StandardSchemaV1,
	): { validator: { response: { 200: StandardSchemaV1 } } } | undefined =>
		subject.responses
			? { validator: { response: { 200: schema } } }
			: undefined;
	const answers = new Module()
		.route(
			"GET",
			"/response/sync/:x?",
			() => ok({ a: "v1", secret: "s" }),
			responses(createResponseSchema()) as never,
		)
		.route(
			"GET",
			"/response/async/:x?",
			() => ok({ a: "v1", secret: "s" }),
			responses(createResponseSchema(true)) as never,
		)
		.route(
			"GET",
			"/response/other/:x?",
			() => fail("no", { status: 404 }),
			responses(createResponseSchema()) as never,
		)
		.route("GET", "/response/control/:x?", () =>
			ok({ a: "v1", secret: "s" }),
		);
	const routes = new Module()
		.route(
			"GET",
			"/query/:x?",
			(context) => ok({ q: context.request.query.q }),
			{ validator: { request: { query: createSchema("q") } } },
		)
		.route(
			"GET",
			"/slots/:x?",
			(context) =>
				ok({
					q: context.request.query.q,
					session: context.request.cookies.session,
					token: context.request.headers["x-token"],
				}),
			{
				validator: {
					request: {
						cookies: createSchema("session"),
						headers: createSchema("x-token"),
						query: createSchema("q"),
					},
				},
			},
		)
		.route(
			"POST",
			"/body/:x?",
			(context) => ok({ name: context.request.body.name }),
			{ validator: { request: { body: createSchema("name") } } },
		)
		.route(
			"GET",
			"/params/:id/:x?",
			(context) => ok({ id: context.request.params.id }),
			{ validator: { request: { params: createSchema("id") } } },
		)
		.route(
			"GET",
			"/resolved/:x?",
			(context) => ok({ q: context.request.query.q }),
			{
				validator: {
					request: { query: createSchema("q", "resolved") },
				},
			},
		)
		.route(
			"GET",
			"/suspended/:x?",
			(context) => ok({ q: context.request.query.q }),
			{
				validator: {
					request: { query: createSchema("q", "suspended") },
				},
			},
		)
		.use(answers)
		.group(same)
		.use(guarded);
	const app = new Cudenix(routes) as unknown as App;

	return subject.plugins === undefined
		? app
		: app.plugins!([subject.plugins.initializeStandardSchema()]);
};

const build = (subject: Subject): Built => {
	const cached = built.get(subject);

	if (cached !== undefined) {
		return cached;
	}

	const app = createApp(subject);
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

	if (Object.keys(captured.routes ?? {}).length > 0) {
		throw new Error("every validator route must reach the served fallback");
	}

	const result: Built = { fallback, fetch: (request) => app.fetch(request) };

	built.set(subject, result);

	return result;
};

const loadSubject = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const responses = existsSync(path.join(root, RESPONSES));

	return existsSync(path.join(root, PLUGIN))
		? {
				api,
				plugins: await importRoot<LegacyPlugins>(root, PLUGIN, copy),
				responses,
			}
		: { api, responses };
};

const variant = (
	name: string,
	replacements: readonly Replacement[],
): BenchVariant<Subject> => ({
	decided: true,
	load: loadSubject,
	name,
	root: () => patchedRoot(currentRoot, VALIDATOR, replacements),
});

const REPARSED_MERGE = [
	[
		`			request[key] = parsed;
			(request as RawHolder)[raw] = parsed;`,
		`			request[key] = parsed;
			if (key === "params") {
				(request as RawHolder)[raw] = parsed;
			}`,
	],
	[
		`): ValidatorSlot => ({
	key,
	run: (request): MaybePromise<Result> => {
		const result = standard.validate((request as RawHolder)[raw]);`,
		`): ValidatorSlot => {
	const parse = key === "body" || key === "params" ? undefined : PARSERS[key];

	return {
	key,
	run: parse === undefined ? (request): MaybePromise<Result> => {
		const result = standard.validate((request as RawHolder)[raw]);

		return result instanceof Promise
			? result.then((settled) => mergeResult(request, key, settled))
			: mergeResult(request, key, result);
	} : (request): MaybePromise<Result> => {
		const result = standard.validate(parse(request.raw));`,
	],
	[
		`			: mergeResult(request, key, result);
	},
});`,
		`			: mergeResult(request, key, result);
	},
};
};`,
	],
] as const satisfies readonly Replacement[];

const WEAK_MAP = [
	[
		"((request as RawHolder)[raw] ??= request[key])",
		"(raw.has(request) ? raw.get(request) : (raw.set(request, request[key]), request[key]))",
	],
	["(request as RawHolder)[raw] = body;", "raw.set(request, body);"],
	["(request as RawHolder)[raw] = parsed;", "raw.set(request, parsed);"],
	[
		"standard.validate((request as RawHolder)[raw])",
		"standard.validate(raw.get(request))",
	],
	["shared[key] ??= Symbol(key);", "shared[key] ??= new WeakMap();"],
] as const satisfies readonly Replacement[];

const NO_BODY_CHECK = [
	[
		`	if (raw.bodyUsed) {
		const parsed = (request as RawHolder)[PARSED_BODY];

		if (parsed !== undefined) {
			return parsed as Promise<unknown>;
		}

		throw new Error(
			"request body was already read; clone the request before reading it",
		);
	}

	const parsed = parseBody(raw);

	(request as RawHolder)[PARSED_BODY] = parsed;

	return parsed;`,
		"	return parseBody(raw);",
	],
] as const satisfies readonly Replacement[];

const OLD_ROUTER_PARAMS = [
	[
		`		const input = Symbol(key);

		// the router's params stay the input of a second next(), not the output the first run left
		return {
			key,
			run: (request): MaybePromise<Result> =>
				standard.validate(
					((request as RawHolder)[input] ??= request[key]),
				),
		};`,
		`		return {
			key,
			run: (request): MaybePromise<Result> =>
				standard.validate(request[key]),
		};`,
	],
	[
		`			run: (request): MaybePromise<Result> =>
				standard.validate(
					((request as RawHolder)[raw] ??= request[key]),
				),`,
		`			run: (request): MaybePromise<Result> => {
				(request as RawHolder)[raw] = request[key];

				return standard.validate(request[key]);
			},`,
	],
] as const satisfies readonly Replacement[];

const OLD_BODY_READ = [
	[
		`	if (raw.bodyUsed) {
		const parsed = (request as RawHolder)[PARSED_BODY];

		if (parsed !== undefined) {
			return parsed as Promise<unknown>;
		}

`,
		`	if (raw.bodyUsed) {
`,
	],
	[
		`	const parsed = parseBody(raw);

	(request as RawHolder)[PARSED_BODY] = parsed;

	return parsed;`,
		"	return parseBody(raw);",
	],
] as const satisfies readonly Replacement[];

const VARIANTS: BenchVariant<Subject>[] = [
	{ load: loadSubject, name: "current" },
	variant("no body check", NO_BODY_CHECK),
	variant("weak map", WEAK_MAP),
	variant("reparsed merge", REPARSED_MERGE),
	variant("x router params input", OLD_ROUTER_PARAMS),
	variant("x parsed body cache", OLD_BODY_READ),
];

const messagesOf = (body: string): string =>
	[...body.matchAll(/"message":"(?<message>[^"]*)"/gu)]
		.map((match) => match.groups?.message)
		.join("|");

await runBench<Subject, Request>({
	async: true,
	check: (output, target) => {
		const { body, status } = output as Normalized;
		const expected = target as Scenario;

		return status === expected.status && body.includes(expected.expected)
			? undefined
			: `answered ${status} ${JSON.stringify(body.slice(0, 80))}`;
	},
	modes: [...CORE_MODES, ...NEW_MODES],
	normalize: async (output, scenario) => {
		const response = output as Response;

		if ((scenario as Scenario).statusOnly === true) {
			return {
				body: messagesOf(await response.text()),
				headers: [],
				status: response.status,
			} satisfies Normalized;
		}

		return {
			body: await response.text(),
			headers: sortedHeaders(response.headers),
			status: response.status,
		} satisfies Normalized;
	},
	scenarios: SCENARIOS,
	target: (subject, target, mode) => {
		if ((target as Scenario).responses === true && !subject.responses) {
			return undefined;
		}

		const app = build(subject);

		if (mode.startsWith("fetch")) {
			return app.fetch;
		}

		return (request): Promise<Response> | Response =>
			app.fallback(request, FAKE_SERVER);
	},
	time: 300,
	title: "cudenix validators",
	variants: VARIANTS,
});
