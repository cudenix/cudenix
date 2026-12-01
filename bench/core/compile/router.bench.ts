import { existsSync } from "node:fs";

import {
	argument,
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	importRoot,
	instantiate,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type CompiledPath = ReturnType<PathModule["compilePathPattern"]>;

interface Entry {
	readonly chain: readonly never[];
	readonly createDispatch: ((endpoint: unknown) => () => string) | undefined;
	readonly paramFlags: number[];
	readonly paramKeys: string[];
	readonly path: string;
	readonly pattern: string;
	readonly response: undefined;
	readonly route: undefined;
}

type NativeModule = typeof import("@/core/compile/native");

type PathModule = typeof import("@/utils/paths/compile-path-pattern");

type Probe = Pick<Request, "url">;

interface Route {
	readonly compiled: CompiledPath;
	readonly native: boolean;
	readonly path: string;
}

interface Router {
	createMethodData: (
		method: string,
		entries: readonly Entry[],
		miss: (request: Probe) => string,
		full?: Table,
	) => Table;
	dispatch: (table: Table, request: Probe, server: undefined) => string;
}

interface Scenario extends BenchScenario<Probe> {
	readonly expected: string;
	readonly key: string;
}

type Shape = (typeof SHAPES)[number][0];

interface Subject {
	create: (label: string, key: string) => [Router, Table];
}

interface Table {
	readonly brand: "table";
}

const BATCH = 256;
const MISS = "miss";
const ORIGIN = "http://localhost";
const ROUTER = "src/core/compile/router.ts";
const SEGMENT_KIND = "src/utils/paths/segment-kind.ts";

const routerFiles = (root: string): string[] =>
	existsSync(`${root}/${SEGMENT_KIND}`) ? [SEGMENT_KIND, ROUTER] : [ROUTER];

const SHAPES = [
	["distinct", [10, 50, 100, 200]],
	["api", [10, 50, 100, 200]],
	["dynamic-first", [10, 50, 100, 200]],
	["served", [10, 50, 100, 200, 1000, 2000]],
	["param-prefix", [200, 1000, 2000]],
	["param-prefix-mixed", [200, 1000]],
	["served-native", [1000, 2000, 5000]],
] as const;

const RULE =
	"if (keyed.size === 0 || !isLarge && largest * 2 > total && total - largest < MIN_PARTITION_CAPTURES)";

const ANCHORED: readonly Replacement[] = [
	[
		"const partitioned = partition(method, entries, miss, full);",
		"const partitioned = void 0;",
	],
	[
		"const { url } = request, bucket = methodData.buckets === void 0 ? methodData : selectBucket(methodData, url);\n  if (bucket === void 0)\n    return methodData.miss(request, server);\n  const match = bucket.regexp.exec(url);",
		"const bucket = methodData, match = bucket.regexp.exec(request.url);",
	],
];

const EXEC_EMPTY_FALLBACK: readonly Replacement[] = [
	[
		"?? (methodData.endpoints.length === 0 ? void 0 : methodData);",
		"?? methodData;",
	],
];

const PARTITION: readonly Replacement[] = [
	["if (total < MIN_PARTITION_CAPTURES && !isLarge)\n    return;", ""],
	[RULE, "if (keyed.size === 0)"],
];

const HALF_ONLY: readonly Replacement[] = [
	[RULE, "if (keyed.size === 0 || !isLarge && largest * 2 > total)"],
];

const NO_HALF: readonly Replacement[] = [[RULE, "if (keyed.size === 0)"]];

const SAVES_24: readonly Replacement[] = [
	[RULE, "if (keyed.size === 0 || !isLarge && total - largest < 24)"],
];

const THREE_QUARTERS: readonly Replacement[] = [
	[RULE, "if (keyed.size === 0 || !isLarge && largest * 4 > total * 3)"],
];

const NO_PARAM_PREFIX: readonly Replacement[] = [
	["} else if (isRequiredParam(first)) {", "} else if (!1) {"],
];

const NO_SIZE: readonly Replacement[] = [
	["isLarge = source >= MIN_PARTITION_SOURCE", "isLarge = !1"],
];

const COUNT_NATIVES: readonly Replacement[] = [
	...NO_SIZE,
	[
		"countCaptures = (entry) => entry.createDispatch === void 0 ? 0 : 1 + entry.paramKeys.length",
		"countCaptures = (entry) => entry.createDispatch === void 0 ? 1 : 1 + entry.paramKeys.length",
	],
];

const EAGER_BUCKET: readonly Replacement[] = [
	[
		"return isSticky ? {\n    endpoints,\n    regexp: void 0,\n    source: `(?:${alternatives})(?![^?#])`\n  } : {",
		'return isSticky ? {\n    endpoints,\n    regexp: new RegExp(`(?:${alternatives})(?![^?#])`, "uy"),\n    source: void 0\n  } : {',
	],
	[
		'(bucket.regexp ??= new RegExp(bucket.source, "uy")).lastIndex = start;',
		"bucket.regexp.lastIndex = start;",
	],
];

const declare = (shape: Shape, size: number): string[] => {
	const paths: string[] = [];

	for (let k = 0; paths.length < size; k++) {
		if (shape === "api") {
			const base = `/api/v1/r${k}`;

			paths.push(
				base,
				`${base}/:id`,
				`${base}/:id/sub`,
				`${base}/search/:q?`,
				`${base}/files/...path`,
			);
		} else if (shape === "dynamic-first") {
			paths.push(k % 2 === 0 ? `/s${k}/items` : `/:org/r${k}/:id`);
		} else if (shape === "param-prefix") {
			paths.push(k % 2 === 0 ? `/:tenant/s${k}` : `/:tenant/s${k}/:id`);
		} else if (shape === "param-prefix-mixed") {
			paths.push(k === 0 ? "/health" : `/:locale/s${k}/:id`);
		} else if (shape === "served-native") {
			paths.push(`/api/v1/s${k}/:id`);
		} else {
			const kind = k % 10;

			if (kind < 5) {
				paths.push(`/s${k}/items`);
			} else if (kind < 8) {
				paths.push(`/p${k}/:id/posts/:post`);
			} else {
				paths.push(kind === 8 ? `/o${k}/:id?` : `/r${k}/...rest`);
			}
		}
	}

	return paths.slice(0, size);
};

const isServed = (shape: Shape): boolean =>
	shape === "served" || shape === "served-native";

const compareRanks = (left: Route, right: Route): number => {
	const a = left.compiled.ranks;
	const b = right.compiled.ranks;
	const length = Math.min(a.length, b.length);

	for (let i = 0; i < length; i++) {
		const difference = a[i]! - b[i]!;

		if (difference !== 0) {
			return difference;
		}
	}

	return a.length - b.length;
};

const ROUTES = new Map<string, Route[]>();

const routesOf = async (root: string, key: string): Promise<Route[]> => {
	const cacheKey = `${root} ${key}`;
	const cached = ROUTES.get(cacheKey);

	if (cached !== undefined) {
		return cached;
	}

	const { compilePathPattern } = await importRoot<PathModule>(
		root,
		"src/utils/paths/compile-path-pattern.ts",
	);
	const { degradeShadowedNatives, isNativePath } =
		await importRoot<NativeModule>(root, "src/core/compile/native.ts");
	const [shape, size] = SIZED.get(key)!;
	const routes = declare(shape, size)
		.map((path) => ({
			compiled: compilePathPattern(path),
			native: isServed(shape) && isNativePath(path),
			path,
		}))
		.toSorted(compareRanks);

	degradeShadowedNatives(routes as never);
	ROUTES.set(cacheKey, routes);

	return routes;
};

const toUrl = (path: string): string =>
	ORIGIN +
	path.replaceAll(/\/\.\.\.\w+\??/gu, "/a/b/c").replaceAll(/:\w+\??/gu, "v1");

const REFERENCE = new WeakMap<readonly Route[], RegExp[]>();

const reference = (routes: readonly Route[], url: string): string => {
	let regexps = REFERENCE.get(routes);

	if (regexps === undefined) {
		regexps = routes.map(
			(route) =>
				new RegExp(
					String.raw`^(?:https?:\/\/[^\s\/]+)?(?:${route.compiled.pattern})(?![^?#])`,
					"u",
				),
		);
		REFERENCE.set(routes, regexps);
	}

	for (let i = 0; i < regexps.length; i++) {
		if (regexps[i]!.test(url)) {
			return routes[i]!.path;
		}
	}

	return MISS;
};

const targetsOf = (
	shape: Shape,
	routes: readonly Route[],
): [name: string, url: string][] => {
	const candidates = routes.filter((route) => !route.native);
	const pool = candidates.length === 0 ? routes : candidates;
	const farMiss =
		shape === "api" || shape === "served-native"
			? `${ORIGIN}/api/v1/nope/x/y`
			: `${ORIGIN}/nope/nothing`;

	return [
		["first", toUrl(pool[0]!.path)],
		["middle", toUrl(pool[pool.length >> 1]!.path)],
		["last", toUrl(pool.at(-1)!.path)],
		["404 near", `${toUrl(pool[pool.length >> 1]!.path)}/extra/more`],
		["404 far", farMiss],
	];
};

const SIZED = new Map<string, readonly [Shape, number]>();
const SCENARIOS: Scenario[] = [];

for (const [shape, sizes] of SHAPES) {
	for (const size of sizes) {
		const key = `${shape} ${size}`;

		SIZED.set(key, [shape, size]);

		const routes = await routesOf(currentRoot, key);

		for (const [target, url] of targetsOf(shape, routes)) {
			const probes = Array.from({ length: BATCH }, () => ({ url }));

			SCENARIOS.push({
				expected: reference(routes, url),
				inputs: () => probes,
				key,
				modes: [shape],
				name: `${key} ${target}`,
			});
		}
	}
}

const createEntry = (route: Route, isMarked: boolean): Entry => ({
	chain: [],
	createDispatch: isMarked
		? (): (() => string) => () => route.path
		: undefined,
	paramFlags: route.compiled.paramFlags,
	paramKeys: route.compiled.paramKeys,
	path: route.path,
	pattern: isMarked ? route.compiled.pattern : route.compiled.bare,
	response: undefined,
	route: undefined,
});

const miss = (): string => MISS;

const createTable = (router: Router, routes: readonly Route[]): Table => {
	const memory = router.createMethodData(
		"GET",
		routes.map((route) => createEntry(route, true)),
		miss,
	);

	if (!routes.some((route) => route.native)) {
		return memory;
	}

	return router.createMethodData(
		"GET",
		routes.map((route) => createEntry(route, !route.native)),
		miss,
		memory,
	);
};

const loadRouter = async (
	root: string,
	copy: string,
	replacements: readonly Replacement[],
): Promise<Subject> => {
	const source = patch(
		sourceOf(root, routerFiles(root), "{ createMethodData, dispatch }"),
		replacements,
	);
	const tables = new Map<string, Route[]>();

	for (const key of SIZED.keys()) {
		tables.set(key, await routesOf(root, key));
	}

	return {
		create: (label, key): [Router, Table] => {
			const router = instantiate(source, `${copy} ${label}`) as Router;

			return [router, createTable(router, tables.get(key)!)];
		},
	};
};

const REPLACEMENTS = new Map<string, readonly Replacement[]>([
	["anchored", ANCHORED],
	["count natives", COUNT_NATIVES],
	["eager bucket regexp", EAGER_BUCKET],
	["exec empty fallback", EXEC_EMPTY_FALLBACK],
	["half only", HALF_ONLY],
	["no half", NO_HALF],
	["no param prefix", NO_PARAM_PREFIX],
	["no size partition", NO_SIZE],
	["partition", PARTITION],
	["saves 24", SAVES_24],
	["three quarters", THREE_QUARTERS],
]);

const VARIANTS: BenchVariant<Subject>[] = [
	{ load: async (root, copy) => loadRouter(root, copy, []), name: "current" },
	...[...REPLACEMENTS].map(([name, replacements]): BenchVariant<Subject> => ({
		decided: true,
		load: async (root, copy) => loadRouter(root, copy, replacements),
		name,
	})),
];

const probeUrls = (routes: readonly Route[]): string[] => {
	const urls = [
		"/",
		"/api",
		"/api/v1/",
		"/api?x=/v1/r0",
		"/api/v1/r0?x=/a/b",
		"/caf%C3%A9/x",
		"/caf%c3%a9",
		"/nope/nothing",
		"/api/v1/nope/x/y",
		"/s0/items/",
		"//s0/items",
		"/s0#/items",
		"/t1/s0?x=/a/b",
	].flatMap((path) => [`${ORIGIN}${path}`, path]);
	const step = Math.max(1, Math.floor(routes.length / 200));

	for (let i = 0; i < routes.length; i += step) {
		const url = toUrl(routes[i]!.path);

		urls.push(
			url,
			url.slice(ORIGIN.length),
			`${url}/`,
			`${url}?q=1`,
			`${url}#f`,
			`${url}/extra?x=/a#f`,
			`${url}?x=/a/b`,
			`https://example.com:8080${url.slice(ORIGIN.length)}`,
		);
	}

	return urls;
};

const verifyRouters = async (): Promise<string[]> => {
	const problems: string[] = [];

	let checked = 0;

	for (const candidate of VARIANTS) {
		const subject = await loadRouter(
			currentRoot,
			"verify",
			REPLACEMENTS.get(candidate.name) ?? [],
		);

		for (const key of SIZED.keys()) {
			const routes = await routesOf(currentRoot, key);
			const [router, table] = subject.create(candidate.name, key);

			for (const url of probeUrls(routes)) {
				const actual = router.dispatch(table, { url }, undefined);
				const expected = reference(routes, url);

				checked++;

				if (actual !== expected) {
					problems.push(
						`${candidate.name} / ${key} / ${url}: ${actual} ≠ ${expected}`,
					);
				}
			}
		}
	}

	console.log(
		problems.length === 0
			? `router equivalence (after measuring): ok (${checked} urls)`
			: `router equivalence (after measuring): ${problems.length} mismatches\n${problems.slice(0, 20).join("\n")}`,
	);

	return problems;
};

await runBench<Subject, Probe>({
	check: (output, scenario) =>
		output === (scenario as Scenario).expected
			? undefined
			: `resolved ${String(output)} instead of ${(scenario as Scenario).expected}`,
	modes: SHAPES.map(([shape]) => shape),
	scenarios: SCENARIOS,
	target: (subject, scenario) => {
		const [router, table] = subject.create(
			scenario.name,
			(scenario as Scenario).key,
		);

		return (request): string => router.dispatch(table, request, undefined);
	},
	time: 200,
	title: "router (createMethodData + dispatch)",
	variants: VARIANTS,
});

if (argument("variant") === undefined) {
	const problems = await verifyRouters();

	if (problems.length > 0) {
		process.exitCode = 1;
	}
}
