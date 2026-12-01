import type { Context } from "@/core/context";

import {
	type BenchScenario,
	type BenchVariant,
	importRoot,
	instantiate,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../../harness";

type Api = typeof import("@/index");

interface App {
	fetch: (request: Request) => Promise<Response> | Response;
}

type ContextClass = (typeof import("@/core/context"))["Context"];

type Input = Context | Request;

interface Normalized {
	readonly acao?: null | string;
	readonly body: string;
	readonly status: number;
}

interface Options {
	allowMethods?: unknown;
	credentials?: boolean;
	origin?: unknown;
}

interface Scenario extends BenchScenario<Input> {
	readonly direct?: boolean;
	readonly loose?: boolean;
	options?: (legacy: boolean) => Options;
	readonly plain?: boolean;
}

interface Subject {
	readonly api: Api;
	readonly Context: ContextClass;
	readonly copy: string;
	readonly legacy: boolean;
	readonly source: string | undefined;
}

const BATCH = 256;
const FILE = "src/ecosystem/plugins/cors/cors.ts";
const UPGRADE = "src/utils/websockets/is-websocket-upgrade.ts";
const LIST_MATCHER =
	"const set = new Set(origin.map((entry) => serialized(entry)));\n  return (requested) => set.has(requested);";
const ORIGIN = "http://localhost";
const ALLOWED = "https://b.example";
const DENIED = "https://evil.example";

const LIST_3 = ["https://a.example", ALLOWED, "https://c.example"];

const listOf = (size: number): string[] =>
	size === 1
		? [ALLOWED]
		: size === 3
			? LIST_3
			: [
					...Array.from(
						{ length: size - 1 },
						(_, i) => `https://${i}.example`,
					),
					ALLOWED,
				];

const listOptions =
	(list: readonly string[]) =>
	(legacy: boolean): Options =>
		legacy
			? {
					origin: (origin: string | undefined) =>
						origin !== undefined && list.includes(origin)
							? origin
							: undefined,
				}
			: { origin: list };

const requestFor = (method: string, headers: Record<string, string>): Request =>
	new Request(`${ORIGIN}/data`, { headers, method });

const loadContext = async (root: string): Promise<ContextClass> => {
	const loaded = await importRoot<typeof import("@/core/context")>(
		root,
		"src/core/context.ts",
	);

	return loaded.Context;
};

// one subject per process: its root's Context builds the inputs, so a base plugin never runs on the copy's response
let activeContext: ContextClass | undefined;

const PREFLIGHT_HEADERS = {
	"access-control-request-headers": "content-type",
	"access-control-request-method": "PUT",
};

const appScenario = (
	name: string,
	request: Request,
	extra: Omit<Scenario, "inputs" | "name"> = {},
): Scenario => {
	const inputs = Array.from({ length: BATCH }, () => request);

	return { ...extra, inputs: () => inputs, name };
};

const directScenario = (size: number, origin: string): Scenario => {
	const request = requestFor("GET", { origin });
	const list = listOf(size);

	return {
		direct: true,
		inputs: () => {
			const Active = activeContext!;

			return Array.from(
				{ length: BATCH },
				() => new Active(request, undefined, "/data", undefined),
			);
		},
		name: `matcher list ${size} ${origin === ALLOWED ? "allowed" : "denied"}`,
		options: () => ({ origin: list }),
	};
};

const SCENARIOS: readonly Scenario[] = [
	appScenario("* GET with Origin", requestFor("GET", { origin: ALLOWED }), {
		plain: true,
	}),
	appScenario("* GET without Origin", requestFor("GET", {}), { plain: true }),
	appScenario("allow-list allowed", requestFor("GET", { origin: ALLOWED }), {
		options: listOptions(LIST_3),
	}),
	appScenario("allow-list denied", requestFor("GET", { origin: DENIED }), {
		loose: true,
		options: listOptions(LIST_3),
	}),
	appScenario(
		"credentials allow-list allowed",
		requestFor("GET", { origin: ALLOWED }),
		{ options: () => ({ credentials: true, origin: LIST_3 }) },
	),
	appScenario("allow-list without Origin", requestFor("GET", {}), {
		options: listOptions(LIST_3),
	}),
	appScenario("regexp allowed", requestFor("GET", { origin: ALLOWED }), {
		options: () => ({ origin: /https:\/\/[a-c]\.example/u }),
	}),
	appScenario("regexp denied", requestFor("GET", { origin: DENIED }), {
		loose: true,
		options: () => ({ origin: /https:\/\/[a-c]\.example/u }),
	}),
	appScenario("function origin", requestFor("GET", { origin: ALLOWED }), {
		options: (legacy) => ({
			origin: legacy
				? (origin: string | undefined) =>
						origin !== undefined && LIST_3.includes(origin)
							? origin
							: undefined
				: (origin: string) => LIST_3.includes(origin),
		}),
	}),
	appScenario(
		"* preflight",
		requestFor("OPTIONS", { ...PREFLIGHT_HEADERS, origin: ALLOWED }),
	),
	appScenario(
		"allow-list preflight",
		requestFor("OPTIONS", { ...PREFLIGHT_HEADERS, origin: ALLOWED }),
		{ options: listOptions(LIST_3) },
	),
	directScenario(1, ALLOWED),
	directScenario(1, DENIED),
	directScenario(3, ALLOWED),
	directScenario(3, DENIED),
	directScenario(8, ALLOWED),
	directScenario(8, DENIED),
];

const next = (): undefined => undefined;

const plugins = new WeakMap<Subject, Map<string, unknown>>();

const optionsOf = (subject: Subject, scenario: Scenario): Options =>
	scenario.options === undefined ? {} : scenario.options(subject.legacy);

const instantiateCors = (
	source: string,
	label: string,
	api: Api,
): ((options?: Options) => unknown) =>
	instantiate(source, label, {
		fail: api.fail,
		Module: api.Module,
		ok: api.ok,
	}) as (options?: Options) => unknown;

const pluginFor = (subject: Subject, scenario: Scenario): unknown => {
	let byScenario = plugins.get(subject);

	if (byScenario === undefined) {
		byScenario = new Map();
		plugins.set(subject, byScenario);
	}

	if (!byScenario.has(scenario.name)) {
		byScenario.set(
			scenario.name,
			subject.source === undefined
				? undefined
				: instantiateCors(
						subject.source,
						`${subject.copy} ${scenario.name}`,
						subject.api,
					)(optionsOf(subject, scenario)),
		);
	}

	return byScenario.get(scenario.name);
};

const createApp = (subject: Subject, scenario: Scenario): App => {
	const { Cudenix, Module, ok } = subject.api;
	const plugin = pluginFor(subject, scenario);
	const empty = new Module() as unknown as {
		middleware: (fn: unknown) => unknown;
		use: (module: unknown) => unknown;
	};
	const withPlugin =
		plugin === undefined
			? empty
			: typeof plugin === "function"
				? empty.middleware(plugin)
				: empty.use(plugin);
	const module = (withPlugin as InstanceType<Api["Module"]>)
		.route("GET", "/data", () => ok({ hello: "world" }))
		.route("PUT", "/data", () => ok({ hello: "world" }));

	return new Cudenix(module).compile();
};

const callDirect = (
	middleware: unknown,
	label: string,
): ((input: Input) => Input) =>
	instantiate(
		"const { middleware, next } = dependencies;\nreturn (input) => { middleware(input, next); return input; };",
		label,
		{ middleware, next },
	) as (input: Input) => Input;

const load = async (
	root: string,
	copy: string,
	replacements: readonly Replacement[] = [],
): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const source = patch(
		sourceOf(root, [UPGRADE, FILE], "cors", ["fail", "Module", "ok"]),
		replacements,
	);

	return {
		api,
		Context: await loadContext(root),
		copy,
		legacy: typeof instantiateCors(source, copy, api)() !== "function",
		source,
	};
};

const variant = (
	name: string,
	replacements: readonly Replacement[],
): BenchVariant<Subject> => ({
	decided: true,
	load: (root, copy) => load(root, copy, replacements),
	name,
});

const matcherVariant = (name: string, body: string): BenchVariant<Subject> =>
	variant(name, [[LIST_MATCHER, body]]);

const DECIDED: readonly BenchVariant<Subject>[] = [
	variant("no websocket check", [
		[
			"if (!allowed && isWebSocketUpgrade(requestHeaders)) {\n      context.response.content = FORBIDDEN;\n      return ANSWERED;\n    }\n",
			"",
		],
	]),
	variant("vary per token", [
		[
			'if (preflightVary !== void 0)\n      stageVary(headers, preflightVary);\n    stage(headers, "access-control-allow-methods", allowMethodsValue ?? requestMethod);\n    if (allowHeadersValue === void 0) {\n      const requested = requestHeaders.get("access-control-request-headers");',
			'if (allowMethodsValue === void 0) {\n      stage(headers, "access-control-allow-methods", requestMethod);\n      stageVary(headers, "Access-Control-Request-Method");\n    } else\n      stage(headers, "access-control-allow-methods", allowMethodsValue);\n    if (allowHeadersValue === void 0) {\n      const requested = requestHeaders.get("access-control-request-headers");\n      stageVary(headers, "Access-Control-Request-Headers");',
		],
	]),
	variant("vary after next", [
		[
			"const isAllowed = createMatcher(origin);",
			'const VARY_ORIGIN = /(?:^|,)\\s*(?:origin|\\*)\\s*(?:,|$)/i;\n  const restoreVary = (headers) => {\n    const { fieldNames, fieldValues } = headers;\n    for (let i = 0;i < fieldNames.length; i++)\n      if (fieldNames[i] === "vary" && VARY_ORIGIN.test(fieldValues[i]))\n        return;\n    fieldNames.push("vary");\n    fieldValues.push("Origin");\n  };\n  const keepOrigin = (headers, downstream) => {\n    if (downstream instanceof Promise)\n      return downstream.then((settled) => {\n        restoreVary(headers);\n        return settled;\n      });\n    restoreVary(headers);\n    return downstream;\n  };\n  const isAllowed = createMatcher(origin);',
		],
		[
			"    if (requestOrigin === null)\n      return next();",
			"    if (requestOrigin === null)\n      return keepOrigin(headers, next());",
		],
		[
			'    if (raw.method !== "OPTIONS")\n      return next();\n    const requestMethod = requestHeaders.get("access-control-request-method");\n    if (requestMethod === null)\n      return next();',
			'    if (raw.method !== "OPTIONS")\n      return keepOrigin(headers, next());\n    const requestMethod = requestHeaders.get("access-control-request-method");\n    if (requestMethod === null)\n      return keepOrigin(headers, next());',
		],
	]),
	matcherVariant(
		"matcher ===",
		"if (origin.length === 1) { const [only] = origin; return (requested) => requested === only; } const list = [...origin]; return (requested) => { for (let i = 0; i < list.length; i++) { if (list[i] === requested) return true; } return false; };",
	),
	matcherVariant(
		"matcher includes",
		"const list = [...origin]; return (requested) => list.includes(requested);",
	),
	matcherVariant(
		"matcher by size",
		"if (origin.length === 1) { const [only] = origin; return (requested) => requested === only; } if (origin.length < 4) { const list = [...origin]; return (requested) => list.includes(requested); } const set = new Set(origin); return (requested) => set.has(requested);",
	),
];

const NONE: BenchVariant<Subject> = {
	load: async (root, copy) => ({
		api: await importRoot<Api>(root, "src/index.ts", copy),
		Context: await loadContext(root),
		copy,
		legacy: false,
		source: undefined,
	}),
	name: "none",
};

await runBench<Subject, Input>({
	async: true,
	normalize: async (output, target) => {
		const scenario = target as Scenario;

		if (scenario.direct === true) {
			const context = output as Context;

			return [...context.response.headers];
		}

		const response = output as Response;
		const normalized: Normalized = {
			body: await response.text(),
			status: response.status,
		};

		return scenario.plain === true || scenario.loose === true
			? normalized
			: {
					...normalized,
					acao: response.headers.get("access-control-allow-origin"),
				};
	},
	scenarios: SCENARIOS,
	target: (subject, target) => {
		const scenario = target as Scenario;

		if (scenario.direct === true) {
			const middleware = pluginFor(subject, scenario);

			activeContext = subject.Context;

			return typeof middleware === "function"
				? callDirect(middleware, `${subject.copy} ${scenario.name}`)
				: undefined;
		}

		if (subject.source === undefined && scenario.plain !== true) {
			return undefined;
		}

		const app = createApp(subject, scenario);

		return (input) => app.fetch(input as Request);
	},
	time: 200,
	title: "cors",
	variants: [
		{ load: (root, copy) => load(root, copy), name: "current" },
		NONE,
		...DECIDED,
	],
	warmupTime: 50,
});
