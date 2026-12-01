import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
	argument,
	currentRoot,
	importRoot,
	instantiate,
	listenAddress,
	patch,
	patchedRoot,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Api = typeof import("@/index");

interface AppLike {
	compile: () => unknown;
	listen: (options: unknown) => unknown;
	plugins?: (plugins: readonly unknown[]) => AppLike;
	serve?: (withoutPaths?: boolean) => void;
	readonly server?: { stop: (force: boolean) => Promise<void> };
}

interface AppState {
	serve?: (withoutPaths?: boolean) => void;
}

type Compile = (app: AppState, module: unknown) => void;

type CompressApi = typeof import("@/ecosystem/plugins/compress/index");

type CorsApi = typeof import("@/ecosystem/plugins/cors/index");

type Feature = (
	api: Api,
	module: LooseModule,
	index: number,
) => LooseModule | undefined;

interface LegacyPlugins {
	initializeStandardSchema: () => unknown;
}

interface LooseModule {
	middleware: (
		handler: (context: unknown, next: () => Promise<void>) => unknown,
	) => LooseModule;
	route: (
		method: string,
		path: string,
		handler: unknown,
		options?: unknown,
	) => LooseModule;
	sse?: (method: string, path: string, handler: unknown) => LooseModule;
	use: (module: LooseModule) => LooseModule;
	validator: (validator: unknown) => LooseModule;
	ws?: (path: string, definition: unknown) => LooseModule;
}

type Results = Record<string, number>;

interface Subject {
	readonly copy: string;
	readonly root: string;
}

const ALLOW = "src/core/compile/allow.ts";
const OPTIONS = "src/core/compile/options.ts";
const COMPILE = "src/core/compile/compile.ts";
const COMPRESS = "src/ecosystem/plugins/compress/index.ts";
const CORS = "src/ecosystem/plugins/cors/index.ts";
const FEATURE = "feature:";
const FEATURE_TOTAL = "feature total:";
const LARGE = "x".repeat(16_384);
const IMPORT =
	/^import\s*\{(?<names>[^}]*)\}\s*from\s*"@\/(?<specifier>[^"]+)";$/gmu;
const METHODS = ["GET", "POST", "PUT"] as const;
const PLUGIN = "src/ecosystem/plugins/standard-schema/index.ts";
const RESPONSE_VALIDATOR = "src/core/response-validator.ts";
const ROUTER = "src/core/compile/router.ts";
const SIZES = [10, 100, 1000] as const;
const VALIDATOR = "src/core/validator.ts";

const TIMED: Readonly<Record<string, string>> = {
	addAutomaticOptions: "synthetic options",
	bindChain: "bind chains",
	compilePathPattern: "path patterns",
	compose: "compose",
	createAllow: "allow",
	createMethodData: "method data",
	degradeShadowedNatives: "degrade natives",
	deriveHeadRoutes: "head",
	flatten: "flatten",
	registerNativeRoute: "natives",
	rejectDuplicates: "duplicates",
};

const EAGER_STATIC: readonly Replacement[] = [
	[
		`		let chosen: Endpoint["dispatch"] | undefined;

		return (request, server, match): MaybePromise<Response> => {`,
		`		return (
			rebuildStatic(endpoint, content) ??
			(endpoint.paramKeys.length > 0
				? cloneParamStatic(endpoint)
				: cloneStatic(endpoint))
		);

		let chosen: Endpoint["dispatch"] | undefined;

		return (request, server, match): MaybePromise<Response> => {`,
	],
];

const EAGER_BUCKET: readonly Replacement[] = [
	[
		`				regexp: undefined,
				source: \`(?:\${alternatives})(?![^?#])\`,`,
		`				regexp: new RegExp(\`(?:\${alternatives})(?![^?#])\`, "uy"),
				source: undefined,`,
	],
	[
		'(bucket.regexp ??= new RegExp(bucket.source!, "uy")).lastIndex = start;',
		"bucket.regexp!.lastIndex = start;",
	],
];

const OPTIONS_ROUTE_HELPER: readonly Replacement[] = [
	[
		`const route = {
			handler,
			method: "OPTIONS",
			path: first.path,
			sse: false,
			static: false,
			type: "ROUTE",
			validator: undefined,
		} as unknown as AnyRoute;`,
		"const route = optionsRoute(handler, first.path);",
	],
];

const UNCHECKED_REQUEST: readonly Replacement[] = [
	["if (!VALIDATOR_KEYS.has(name)) {", "if (false) {"],
	[
		"const standard = readStandard(value);\n\n\t\t\tif (standard === undefined) {",
		"const standard = readStandard(value);\n\n\t\t\tif (false) {",
	],
];

const UNCHECKED_RESPONSE: readonly Replacement[] = [
	["if (!STATUS.test(key)) {", "if (false) {"],
	[
		"const standard = readStandard(value);\n\n\t\tif (standard === undefined) {",
		"const standard = readStandard(value);\n\n\t\tif (false) {",
	],
];

const transpiler = new Bun.Transpiler({ loader: "ts", target: "bun" });

const createSchema = (): unknown => ({
	"~standard": {
		validate: (value: unknown): { value: unknown } => ({ value }),
		vendor: "bench",
		version: 1,
	},
});

const routePath = (index: number): string => {
	const kind = index % 4;

	if (kind === 0) {
		return `/s${index}/a`;
	}

	if (kind === 1) {
		return `/p${index}/:id`;
	}

	return kind === 2 ? `/o${index}/:id?` : `/r${index}/...path`;
};

const routeTail = (index: number): string => {
	const full = routePath(index);

	return full.slice(full.indexOf("/", 1));
};

const FEATURES: Readonly<Record<string, Feature>> = {
	"common prefix": (api, module, index) =>
		module.route(
			METHODS[index % METHODS.length]!,
			`/api/v1/res${index}${routeTail(index)}`,
			() => api.ok({ index }),
		),
	"listen routes": (api, module, index) =>
		module.route("GET", `/f${index}/a`, () => api.ok({ index })),
	plugins: (api, module, index) =>
		module.route("GET", `/f${index}/a`, () => api.ok({ index })),
	prefixed: (api, module, index) =>
		module.use(
			(
				new api.Module({
					prefix: `/f${index}`,
				}) as unknown as LooseModule
			).route("GET", "/a", () => api.ok({ index })),
		),
	"response validator": (api, module, index) =>
		module.route("GET", `/f${index}/a`, () => api.ok({ index }), {
			validator: { response: { 200: createSchema() } },
		}),
	sse: (_api, module, index) =>
		module.sse?.("GET", `/f${index}/a`, async function* () {
			yield { data: index };
		}),
	"static json": (api, module, index) =>
		module.route("GET", `/f${index}/a`, api.ok({ index })),
	"static large": (api, module, index) =>
		module.route("GET", `/f${index}/a`, api.ok(`${LARGE}${index}`)),
	websocket: (_api, module, index) =>
		module.ws?.(`/f${index}/a`, {
			message: (
				socket: { send: (value: unknown) => void },
				message: unknown,
			): void => {
				socket.send(message);
			},
		}),
};

const createModule = (api: Api, size: number): LooseModule => {
	const { Module, ok } = api;
	let routes = new Module() as unknown as LooseModule;

	for (let i = 0; i < size; i++) {
		routes = routes.route(METHODS[i % METHODS.length]!, routePath(i), () =>
			ok({ i }),
		);
	}

	return (new Module() as unknown as LooseModule)
		.middleware(async (_context, next) => next())
		.validator({ request: { query: createSchema() } })
		.use(routes);
};

const FINGERPRINT_REQUESTS = [
	["GET", "/s0/a"],
	["POST", "/p1/x"],
	["GET", "/p1/x"],
	["PUT", "/o2"],
	["GET", "/r3/a/b"],
	["OPTIONS", "/s0/a"],
	["GET", "/missing"],
] as const;

const fingerprint = async ({ copy, root }: Subject): Promise<unknown[]> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const app = new api.Cudenix(createModule(api, SIZES[0]) as never).compile();
	const answers: unknown[] = [];

	for (const [method, pathname] of FINGERPRINT_REQUESTS) {
		const response = await app.fetch(
			new Request(`http://localhost${pathname}`, { method }),
		);

		answers.push([
			method,
			pathname,
			response.status,
			response.headers.get("allow"),
			await response.text(),
		]);
	}

	return answers;
};

const measureCompile = async (
	{ copy, root }: Subject,
	size: number,
): Promise<Results> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const plugins = existsSync(path.join(root, PLUGIN))
		? await importRoot<LegacyPlugins>(root, PLUGIN, copy)
		: undefined;
	const declared = new api.Cudenix(
		createModule(api, size) as never,
	) as unknown as AppLike;
	const app =
		plugins === undefined
			? declared
			: declared.plugins!([plugins.initializeStandardSchema()]);
	const started = performance.now();

	app.compile();

	const compiled = performance.now();

	app.serve?.(true);

	const served = performance.now();

	return {
		[`compile + served tables ${size}`]: served - started,
		[`compile ${size}`]: compiled - started,
	};
};

const measureFeature = async (
	{ copy, root }: Subject,
	size: number,
	feature: string,
	collects: boolean,
): Promise<Results> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const declare = FEATURES[feature]!;
	const isPlugins = feature === "plugins";
	const cors = isPlugins
		? await importRoot<CorsApi>(root, CORS, copy)
		: undefined;
	const compress = isPlugins
		? await importRoot<CompressApi>(root, COMPRESS, copy)
		: undefined;
	const started = performance.now();

	const empty = new api.Module() as unknown as LooseModule;

	let module: LooseModule | undefined =
		cors === undefined || compress === undefined
			? empty
			: empty
					.middleware(cors.cors() as never)
					.middleware(compress.compress() as never);

	for (let i = 0; module !== undefined && i < size; i++) {
		module = declare(api, module, i);
	}

	if (module === undefined) {
		return {};
	}

	const app = new api.Cudenix(module as never) as unknown as AppLike;
	const declared = performance.now();

	// the garbage of one phase would be collected in the next one, so each phase starts from a collected heap; the total row never collects
	if (collects) {
		Bun.gc(true);
	}

	const compiling = performance.now();

	app.compile();

	const compiled = performance.now();

	if (collects) {
		Bun.gc(true);
	}

	const listening = performance.now();

	app.listen({
		...listenAddress("unix"),
		...(feature === "listen routes"
			? { routes: { [`/own${String(size)}`]: new Response("own") } }
			: {}),
	});

	const listened = performance.now();

	await app.server!.stop(true);

	if (!collects) {
		return { [`${feature}: total ${size}`]: listened - started };
	}

	return {
		[`${feature}: compile ${size}`]: compiled - compiling,
		[`${feature}: declare ${size}`]: declared - started,
		[`${feature}: listen ${size}`]: listened - listening,
	};
};

const loadDependencies = async (
	root: string,
	totals: Results,
): Promise<Record<string, unknown>> => {
	const source = transpiler.transformSync(
		readFileSync(path.join(root, COMPILE), "utf8"),
	);
	const timed =
		(label: string, fn: (...args: unknown[]) => unknown) =>
		(...args: unknown[]): unknown => {
			const started = performance.now();
			const result = fn(...args);

			totals[label] = (totals[label] ?? 0) + performance.now() - started;

			return result;
		};
	const dependencies: Record<string, unknown> = { timed };

	for (const match of source.matchAll(IMPORT)) {
		const { names, specifier } = match.groups!;
		const module = await importRoot<Record<string, unknown>>(
			root,
			`src/${specifier!}.ts`,
		);

		for (const name of names!.split(",")) {
			const [imported, local = imported] = name.trim().split(/\s+as\s+/u);

			if (imported === undefined || imported === "") {
				continue;
			}

			const value = module[imported] as (...args: unknown[]) => unknown;
			const label = TIMED[imported];

			dependencies[local!] =
				label === undefined ? value : timed(label, value);
		}
	}

	return dependencies;
};

const measureBreakdown = async (
	{ copy, root }: Subject,
	size: number,
): Promise<Results> => {
	const totals: Results = {};
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const dependencies = await loadDependencies(root, totals);
	const source = sourceOf(
		root,
		COMPILE,
		"compile",
		Object.keys(dependencies),
	);
	const compile = instantiate(
		source.includes("rejectDuplicates = (")
			? patch(source, [
					["rejectDuplicates = (", "rejectDuplicatesUntimed = ("],
					[
						"\nreturn compile;",
						'\nconst rejectDuplicates = timed("duplicates", rejectDuplicatesUntimed);\nreturn compile;',
					],
				])
			: source,
		`breakdown ${copy}`,
		dependencies,
	) as Compile;
	const module = createModule(api, size);
	const state: AppState = {
		methods: {},
		module: undefined,
		paths: new Map(),
		routes: {},
		serverMethods: {},
	} as AppState;
	const started = performance.now();

	compile(state, module);
	state.serve?.(true);

	const total = performance.now() - started;
	const results: Results = { [`compile parts total ${size}`]: total };

	let measured = 0;

	for (const label of Object.values(TIMED)) {
		const value = totals[label] ?? 0;

		results[`${label} ${size}`] = value;
		measured += value;
	}

	results[`other ${size}`] = total - measured;

	return results;
};

const spawnPart = (size: number, part: string): Results => {
	const child = Bun.spawnSync(
		[
			process.execPath,
			process.argv[1]!,
			...process.argv.slice(2),
			`--size=${size}`,
			`--part=${part}`,
		],
		{ env: { ...process.env }, stderr: "pipe", stdout: "pipe" },
	);

	if (child.exitCode !== 0) {
		throw new Error(
			`compile ${part} ${size} failed:\n${child.stderr.toString()}`,
		);
	}

	return (
		JSON.parse(child.stdout.toString().trim().split("\n").at(-1)!) as {
			results: Results;
		}
	).results;
};

const measureSizes = (subject: Subject): Results => {
	const hasParts = existsSync(path.join(subject.root, ALLOW));
	const results: Results = {};

	for (const size of SIZES) {
		Object.assign(results, spawnPart(size, "api"));

		if (hasParts) {
			Object.assign(results, spawnPart(size, "breakdown"));
		}

		for (const feature of Object.keys(FEATURES)) {
			Object.assign(results, spawnPart(size, `${FEATURE}${feature}`));
			Object.assign(
				results,
				spawnPart(size, `${FEATURE_TOTAL}${feature}`),
			);
		}
	}

	return results;
};

await runBench<Subject, never>({
	cold: async (load) => {
		const subject = await load();
		const size = argument("size");

		if (size === undefined) {
			return measureSizes(subject);
		}

		const part = argument("part")!;

		if (part.startsWith(FEATURE)) {
			return measureFeature(
				subject,
				Number(size),
				part.slice(FEATURE.length),
				true,
			);
		}

		if (part.startsWith(FEATURE_TOTAL)) {
			return measureFeature(
				subject,
				Number(size),
				part.slice(FEATURE_TOTAL.length),
				false,
			);
		}

		return part === "breakdown"
			? measureBreakdown(subject, Number(size))
			: measureCompile(subject, Number(size));
	},
	coldFingerprint: fingerprint,
	modes: ["cold"],
	scenarios: [],
	title: "compile() cold",
	variants: [
		{ load: (root, copy) => ({ copy, root }), name: "current" },
		{
			decided: true,
			load: (root, copy) => ({ copy, root }),
			name: "eager bucket regexp",
			root: () => patchedRoot(currentRoot, ROUTER, EAGER_BUCKET),
		},
		{
			decided: true,
			load: (root, copy) => ({ copy, root }),
			name: "x eager static rebuild",
			root: () => patchedRoot(currentRoot, COMPILE, EAGER_STATIC),
		},
		{
			decided: true,
			load: (root, copy) => ({ copy, root }),
			name: "options route helper",
			root: () => patchedRoot(currentRoot, OPTIONS, OPTIONS_ROUTE_HELPER),
		},
		{
			decided: true,
			load: (root, copy) => ({ copy, root }),
			name: "unchecked declare",
			root: () =>
				patchedRoot(
					patchedRoot(currentRoot, VALIDATOR, UNCHECKED_REQUEST),
					RESPONSE_VALIDATOR,
					UNCHECKED_RESPONSE,
				),
		},
	],
});
