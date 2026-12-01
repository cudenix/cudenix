import { existsSync } from "node:fs";

import {
	type BenchScenario,
	type BenchVariant,
	importRoot,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Allow = ReturnType<AllowModule["createAllow"]>;

type AllowModule = typeof import("@/core/compile/allow");

type Input = Request | string;

type PathModule = typeof import("@/utils/paths/compile-path-pattern");

type PathsByMethod = Map<string, string[]>;

interface Scenario extends BenchScenario<Input> {
	readonly allow: string;
	readonly checked: boolean;
	readonly kind: "list" | "miss";
	readonly status: number;
	readonly table: string;
}

type Subject = (name: string, table: string) => Allow;

const ALLOW = "src/core/compile/allow.ts";
const ROUTER = "src/core/compile/router.ts";
const SEGMENT_KIND = "src/utils/paths/segment-kind.ts";
const ALLOW_405 = "DELETE, GET, HEAD, PATCH, POST, OPTIONS";
const ALLOW_OPTIONS = "GET, HEAD, PATCH, POST, PUT, OPTIONS";
const BATCH = 256;
const METHODS = ["DELETE", "GET", "PATCH", "POST", "PUT"] as const;
const ORIGIN = "http://localhost";
const PATHS = 20;
const SIZES = [20, 200, 1000, 2000, 5000] as const;
const SMALL = "small";

const REST_SEGMENT = String.raw`[^/\\\s?#]+`;
const SAFE_REST_SEGMENT = String.raw`(?![^/\\\s?#]*%(?:2[fF]|5[cC]|00))[^/\\\s?#]+`;

const routerFiles = (root: string): string[] =>
	existsSync(`${root}/${SEGMENT_KIND}`) ? [SEGMENT_KIND, ROUTER] : [ROUTER];

const DUPLICATED: readonly Replacement[] = [
	[
		"every = new Set;\n  for (let i = 0;i < methods.length; i++) {",
		"every = [];\n  for (let i = 0;i < methods.length; i++) {",
	],
	["every.add(patterns[j]);", "every.push(patterns[j]);"],
	[
		'const alternatives = [...every].join("|");\n  if (isWhole !== !0 && isPartitioned(every.size, alternatives.length))\n    return;\n  const any = every.size === 0 ? void 0 : createAnchoredRegExp(alternatives);',
		'const alternatives = every.join("|");\n  if (isWhole !== !0 && isPartitioned(every.length, alternatives.length))\n    return;\n  const any = every.length === 0 ? void 0 : createAnchoredRegExp(alternatives);',
	],
];

const OTHER_METHODS: readonly Replacement[] = [
	[
		"any = every.size === 0 ? void 0 : createAnchoredRegExp(alternatives);\n  let regexps;\n  return (url, exists) => {\n    if (exists !== !0 && (any === void 0 || !any.test(url)))",
		'any = every.size === 0 ? void 0 : createAnchoredRegExp(alternatives), gates = new Map;\n  for (let i = 0;i < names.length; i++) {\n    const others = [];\n    for (let j = 0;j < names.length; j++)\n      if (j !== i) others.push(...bareByMethod.get(names[j]));\n    gates.set(names[i], others.length === 0 ? void 0 : createAnchoredRegExp(others.join("|")));\n  }\n  let regexps;\n  return (url, method) => {\n    const gate = method !== void 0 && gates.has(method) ? gates.get(method) : any;\n    if (gate === void 0 || !gate.test(url))',
	],
	[
		"miss: (request) => {\n      const allow = list(request.url);",
		"miss: (request) => {\n      const allow = list(request.url, request.method);",
	],
	[
		"sharedMiss: (request) => {\n      const allow = list(request.url);",
		"sharedMiss: (request) => {\n      const allow = list(request.url, request.method);",
	],
];

const HEADERS_IN_INIT: readonly Replacement[] = [
	[
		'const answered = new Response(void 0, request.method === "OPTIONS" ? NO_CONTENT_INIT : NOT_ALLOWED_INIT);\n  answered.headers.set("allow", allow);\n  return answered;',
		'return new Response(void 0, {\n    headers: { allow },\n    status: request.method === "OPTIONS" ? 204 : 405\n  });',
	],
];

const PARTITION_TEST =
	"isWhole !== !0 && isPartitioned(every.size, alternatives.length)";

const UNPARTITIONED: readonly Replacement[] = [
	[
		"createList(methods, bareByMethod) ?? partitionList",
		"createList(methods, bareByMethod, !0) ?? partitionList",
	],
];

const BY_COUNT: readonly Replacement[] = [
	[
		PARTITION_TEST,
		"isWhole !== !0 && [...bareByMethod.values()].flat().length >= 48",
	],
];

const BY_SOURCE: readonly Replacement[] = [
	[PARTITION_TEST, "isWhole !== !0 && alternatives.length >= 65536"],
];

const unsafeRestBare = (bare: string): string =>
	bare.replaceAll(SAFE_REST_SEGMENT, REST_SEGMENT);

const smallPathOf = (index: number): string => {
	const kind = index % 4;

	if (kind === 0) {
		return `/s${index}`;
	}

	if (kind === 1) {
		return `/r${index}/:id`;
	}

	return kind === 2 ? `/o${index}/:id?` : `/f${index}/...path`;
};

const smallTable = (): PathsByMethod => {
	const byMethod = new Map<string, string[]>();

	for (let m = 0; m < METHODS.length; m++) {
		const paths: string[] = [];

		for (let i = 0; i < PATHS; i++) {
			paths.push(smallPathOf(m * 4 + i));
		}

		byMethod.set(METHODS[m]!, paths);
	}

	byMethod.set("HEAD", byMethod.get("GET")!);

	return byMethod;
};

const sizedTable = (size: number): PathsByMethod => {
	const byMethod = new Map<string, string[]>([
		["DELETE", []],
		["GET", []],
		["PATCH", []],
		["POST", []],
	]);

	for (let i = 0; i < size; i++) {
		const kind = i % 4;
		const path =
			kind === 0
				? `/api/v1/resource${i}/:id/items/:item`
				: kind === 1
					? `/api/v1/resource${i}/:id`
					: kind === 2
						? `/api/v1/resource${i}/search/:q?`
						: `/api/v1/resource${i}/files/...path`;

		byMethod.get("GET")!.push(path);

		if (kind < 2) {
			byMethod.get("PATCH")!.push(path);
			byMethod.get("DELETE")!.push(path);
		}

		if (kind === 1) {
			byMethod.get("POST")!.push(`/api/v1/resource${i}`);
		}
	}

	byMethod.set("HEAD", byMethod.get("GET")!);

	return byMethod;
};

const TABLES = new Map<string, PathsByMethod>([[SMALL, smallTable()]]);

for (const size of SIZES) {
	TABLES.set(String(size), sizedTable(size));
}

const BARES = new Map<string, Map<string, Map<string, string[]>>>();

const baresOf = async (
	root: string,
): Promise<Map<string, Map<string, string[]>>> => {
	const cached = BARES.get(root);

	if (cached !== undefined) {
		return cached;
	}

	const { compilePathPattern } = await importRoot<PathModule>(
		root,
		"src/utils/paths/compile-path-pattern.ts",
	);
	const tables = new Map<string, Map<string, string[]>>();

	for (const [key, paths] of TABLES) {
		tables.set(
			key,
			new Map(
				[...paths].map(([method, list]) => [
					method,
					list.map((path) => compilePathPattern(path).bare),
				]),
			),
		);
	}

	BARES.set(root, tables);

	return tables;
};

const scenario = (
	name: string,
	table: string,
	kind: Scenario["kind"],
	request: readonly [method: string, path: string],
	expected: readonly [status: number, allow: string],
	checked = true,
): Scenario => {
	const [method, path] = request;
	const url = `${ORIGIN}${path}`;
	const urls = Array.from({ length: BATCH }, () => url);

	return {
		allow: expected[1],
		checked,
		inputs: () =>
			kind === "list"
				? urls
				: Array.from(
						{ length: BATCH },
						() => new Request(url, { method }),
					),
		kind,
		name,
		status: expected[0],
		table,
	};
};

const SCENARIOS: Scenario[] = [
	scenario("list 405", SMALL, "list", ["PUT", "/r13/42"], [405, ALLOW_405]),
	scenario("miss 405", SMALL, "miss", ["PUT", "/r13/42"], [405, ALLOW_405]),
	scenario("list 404", SMALL, "list", ["GET", "/nope/a/b"], [404, ""]),
	scenario("miss 404", SMALL, "miss", ["GET", "/nope/a/b"], [404, ""]),
	scenario("list 404 near", SMALL, "list", ["GET", "/r13/42/x"], [404, ""]),
	scenario("miss 404 near", SMALL, "miss", ["GET", "/r13/42/x"], [404, ""]),
	scenario(
		"list options",
		SMALL,
		"list",
		["OPTIONS", "/s20"],
		[204, ALLOW_OPTIONS],
	),
	scenario(
		"miss options",
		SMALL,
		"miss",
		["OPTIONS", "/s20"],
		[204, ALLOW_OPTIONS],
	),
	scenario(
		"miss 405 no table",
		SMALL,
		"miss",
		["QUERY", "/r13/42"],
		[405, ALLOW_405],
	),
];

for (const size of SIZES) {
	const middle = (size >> 1) & ~3;
	const key = String(size);
	const targets = [
		["404 far", ["GET", "/nope/x/y"], [404, ""]],
		[
			"404 near",
			["GET", `/api/v1/resource${middle}/1/items/2/extra`],
			[404, ""],
		],
		[
			"404 rest unsafe",
			["DELETE", `/api/v1/resource${middle + 3}/files/a%2Fb`],
			[404, ""],
		],
		[
			"405",
			["POST", `/api/v1/resource${middle}/1/items/2`],
			[405, "DELETE, GET, HEAD, PATCH, OPTIONS"],
		],
		[
			"options",
			["OPTIONS", `/api/v1/resource${middle + 1}/7`],
			[204, "DELETE, GET, HEAD, PATCH, OPTIONS"],
		],
	] as const;

	for (const [target, request, expected] of targets) {
		for (const kind of ["list", "miss"] as const) {
			SCENARIOS.push(
				scenario(
					`${key} ${kind} ${target}`,
					key,
					kind,
					request,
					expected,
					target !== "404 rest unsafe",
				),
			);
		}
	}
}

const loadAllow = async (
	root: string,
	copy: string,
	replacements: readonly Replacement[],
	transform: (bare: string) => string = (bare) => bare,
): Promise<Subject> => {
	const { NOT_FOUND } = await importRoot<typeof import("@/core/response")>(
		root,
		"src/core/response.ts",
		copy,
	);
	const bares = await baresOf(root);
	const source = patch(
		sourceOf(root, [...routerFiles(root), ALLOW], "createAllow", [
			"NOT_FOUND",
		]),
		replacements,
	);
	const create = instancesOf(source, copy, { NOT_FOUND }) as unknown as (
		label: string,
	) => AllowModule["createAllow"];

	return (name, table) =>
		create(name)(
			new Map(
				[...bares.get(table)!].map(([method, list]) => [
					method,
					list.map((bare) => transform(bare)),
				]),
			) as never,
			TABLES.get(table) as never,
		);
};

const loadSafeOnPercent = async (
	root: string,
	copy: string,
): Promise<Subject> => {
	const fast = await loadAllow(root, `${copy} fast`, [], unsafeRestBare);
	const strict = await loadAllow(root, `${copy} strict`, []);

	return (name, table) => {
		const normal = fast(name, table);
		const safe = strict(name, table);

		return {
			list: (url) =>
				url.includes("%") ? safe.list(url) : normal.list(url),
			miss: (request) =>
				request.url.includes("%")
					? safe.miss(request)
					: normal.miss(request),
			sharedMiss: (request) =>
				request.url.includes("%")
					? safe.sharedMiss(request)
					: normal.sharedMiss(request),
		};
	};
};

const decided = (
	name: string,
	load: BenchVariant<Subject>["load"],
): BenchVariant<Subject> => ({ decided: true, load, name });

await runBench<Subject, Input>({
	check: (output, current) => {
		const { allow, checked, kind, status } = current as Scenario;

		if (!checked) {
			return undefined;
		}

		const actual =
			kind === "list"
				? { allow: output, status }
				: (output as { allow: null | string; status: number });

		return actual.status === status && (actual.allow ?? "") === allow
			? undefined
			: `answered ${actual.status} ${String(actual.allow)}`;
	},
	normalize: (output, current) => {
		if (!(current as Scenario).checked) {
			return undefined;
		}

		return output instanceof Response
			? {
					allow: output.headers.get("allow"),
					body: output.body === null,
					status: output.status,
				}
			: output;
	},
	scenarios: SCENARIOS,
	target: (create, current) => {
		const { kind, name, table } = current as Scenario;
		const allow = create(name, table);

		return kind === "list"
			? (allow.list as (input: Input) => string)
			: (allow.miss as (input: Input) => Response);
	},
	time: 150,
	title: "Allow (createAllow list/miss by table size)",
	variants: [
		{
			load: async (root, copy) => loadAllow(root, copy, []),
			name: "current",
		},
		decided("other methods", async (root, copy) =>
			loadAllow(root, copy, OTHER_METHODS),
		),
		decided("headers in the init", async (root, copy) =>
			loadAllow(root, copy, HEADERS_IN_INIT),
		),
		decided("duplicated union", async (root, copy) =>
			loadAllow(root, copy, DUPLICATED),
		),
		decided("unpartitioned", async (root, copy) =>
			loadAllow(root, copy, UNPARTITIONED),
		),
		decided("partitioned from 48 patterns", async (root, copy) =>
			loadAllow(root, copy, BY_COUNT),
		),
		// the 64 KiB of source the router goes by split a 1 000-route list once X6-3 lengthened every param, while one RegExp stays fast up to about 2 000 alternatives
		decided("partitioned from 64 KiB of source", async (root, copy) =>
			loadAllow(root, copy, BY_SOURCE),
		),
		decided("unsafe rest bare", async (root, copy) =>
			loadAllow(root, copy, [], unsafeRestBare),
		),
		decided("safe rest only with %", loadSafeOnPercent),
	],
});
