import path from "node:path";

import { $, Glob } from "bun";

import manifest from "../package.json";
import { pruneDeclarations } from "./prune-declarations";

const ALIAS = /(?<prefix>from\s+|import\()"@\/(?<path>[^"]+)"/gu;
const BUN_GLOBAL = /\bBun(?:\.|[A-Z]\w*\b)/u;
const BUN_PRAGMA = "// @bun\n";
const BUN_REFERENCE = '/// <reference types="bun" />\n';
// each entry is the only copy of its code the client closure may hold, counted in its module's source
const CLIENT_ALLOWED_CODE = [
	{
		code: 'process.getBuiltinModule("node:fs")',
		module: "src/ecosystem/client/socket-link.ts",
		reason: "ws+unix links an unsafe socket path through a symlink (Bun's T29), a branch only Bun reaches",
	},
] as const;
const CLIENT_ENTRY = "ecosystem/client/index.js";
const CLIENT_FORBIDDEN_CODE = /\bBun\.|\bnode:/u;
const CLIENT_FORBIDDEN_MODULE = /^src\/(?:core|ecosystem\/plugins)\//u;
// a module may live in two bundles only while it holds no module state and nothing compares its values across bundles; the hash pins the source that was checked
const DUPLICABLE = new Map([
	["src/core/response.ts", "ccead3762b52dff0"],
	["src/utils/headers/media-types.ts", "aee70e69c8fc4c0b"],
	["src/utils/paths/compile-path-pattern.ts", "555d6125e543df97"],
	["src/utils/paths/encode-path-literal.ts", "e6a884f1e50b073e"],
	["src/utils/requests/in-memory-requests.ts", "f10ba077d08823b5"],
	["src/utils/websockets/decode-message.ts", "53af125ed14fb18d"],
	["src/utils/websockets/encode-message.ts", "002c23287a2ed093"],
	["src/utils/websockets/is-websocket-upgrade.ts", "63976e6e685a5246"],
]);
const EXTENSIONLESS =
	/(?<prefix>from\s+|import\()"(?<path>\.{1,2}\/[^"]+)(?<!\.js)"/gu;
const OUTDIR = "dist";
const ROOT_ENTRY = "./src/index.ts";
const CLIENT_SOURCE = "./src/ecosystem/client/index.ts";
const SOURCE_ROOT = path.resolve("src") + path.sep;

interface Relinked {
	readonly chunk: string;
	readonly modules: readonly string[];
	readonly outside: readonly string[];
}

const fail = (reason: string, details = ""): never => {
	process.stderr.write(`build failed: ${reason}\n${details}`);
	process.exit(1);
};

const lines = (items: readonly string[]): string =>
	items.map((item) => `${item}\n`).join("");

const entries = Object.values(manifest.exports);

const entrypoints = entries.flatMap((entry) =>
	typeof entry === "string"
		? []
		: [entry.default.replace("./dist/", "./src/").replace(/\.js$/u, ".ts")],
);

const targets = [
	manifest.main,
	manifest.module,
	manifest.types,
	...entries.flatMap((entry) =>
		typeof entry === "string" ? [entry] : [entry.types, entry.default],
	),
	...Object.values(manifest.typesVersions["*"]).flat(),
];

const publicCore: Bun.BunPlugin = {
	name: "public-core",
	setup: (build) => {
		build.onResolve({ filter: /^@\/core\/reply$/u }, () => ({
			external: true,
			path: "../../../index.js",
		}));
	},
};

const scan = async (pattern: string): Promise<string[]> => {
	const files = await Array.fromAsync(new Glob(pattern).scan(OUTDIR));

	return files.toSorted();
};

const readAll = async (pattern: string): Promise<[string, string][]> => {
	const files = await scan(pattern);

	return Promise.all(
		files.map(async (file): Promise<[string, string]> => [
			file,
			await Bun.file(path.join(OUTDIR, file)).text(),
		]),
	);
};

const rewrite = ([declaration, source]: [string, string]): [string, string] => {
	const root = path.relative(path.dirname(declaration), ".") || ".";

	return [
		declaration,
		source
			.replaceAll(ALIAS, `$<prefix>"${root}/$<path>"`)
			.replaceAll(EXTENSIONLESS, `$<prefix>"$<path>.js"`),
	];
};

const relink = async (map: string): Promise<Relinked> => {
	const file = Bun.file(path.join(OUTDIR, map));
	const json = (await file.json()) as {
		sources: string[];
		sourcesContent: undefined[];
	};
	const directory = path.dirname(path.join(OUTDIR, map));
	// Bun.build writes nested maps' sources relative to the outdir, not to the map
	const absolutes = json.sources.map((source) =>
		path.resolve(OUTDIR, source),
	);
	const existFlags = await Promise.all(
		absolutes.map(async (absolute) => Bun.file(absolute).exists()),
	);

	json.sources = absolutes.map((absolute) =>
		path.relative(directory, absolute),
	);
	// Bun decodes embedded sources on the first stack it formats, and stacks map to file, line and column without them
	json.sourcesContent = json.sources.map(() => undefined);

	await Bun.write(file, `${JSON.stringify(json)}\n`);

	return {
		chunk: map.slice(0, -".map".length),
		modules: absolutes.map((absolute) => path.relative(".", absolute)),
		outside: absolutes
			.filter(
				(absolute, index) =>
					!absolute.startsWith(SOURCE_ROOT) ||
					existFlags[index] !== true,
			)
			.map((absolute) => `${map}: ${path.relative(".", absolute)}`),
	};
};

await $`rm -rf ${OUTDIR}`;

const layouts: readonly Partial<Bun.BuildConfig>[] = [
	{ entrypoints: [ROOT_ENTRY], splitting: false },
	{ entrypoints: [CLIENT_SOURCE], splitting: true },
	{
		entrypoints: entrypoints.filter((entrypoint) =>
			entrypoint.includes("/plugins/"),
		),
		plugins: [publicCore],
		splitting: false,
	},
];

const [bundles, emitted] = await Promise.all([
	Promise.all(
		layouts.map(async (layout) =>
			Bun.build({
				entrypoints: [],
				minify: true,
				outdir: OUTDIR,
				root: "src",
				sourcemap: "linked",
				target: "bun",
				throw: false,
				...layout,
			}),
		),
	),

	$`bun x tsc --project tsconfig.build.json`.nothrow().quiet(),
]);

const logs = bundles.flatMap((bundle) =>
	bundle.success ? [] : bundle.logs.map((log) => Bun.inspect(log)),
);

if (logs.length > 0) {
	fail("Bun.build", lines(logs));
}

if (emitted.exitCode !== 0) {
	fail(
		"tsc --project tsconfig.build.json",
		`${emitted.stdout.toString()}${emitted.stderr.toString()}`,
	);
}

const declarations = await readAll("**/*.d.ts");
const rewritten = declarations.map((declaration) => rewrite(declaration));

const aliased = rewritten.filter(([, source]) => source.includes('"@/'));

if (aliased.length > 0) {
	fail(
		'declarations still import "@/"',
		lines(aliased.map(([file]) => path.join(OUTDIR, file))),
	);
}

const { reached, unresolved, unsupported } = await pruneDeclarations(
	OUTDIR,
	new Map(rewritten),
	[
		...new Set(
			targets
				.filter((target) => target.endsWith(".d.ts"))
				.map((target) => path.relative(OUTDIR, target)),
		),
	],
);

if (unsupported.length > 0) {
	fail(
		"declarations hold statements the pruning cannot follow",
		lines(unsupported),
	);
}

if (unresolved.length > 0) {
	fail("declarations import missing declarations", lines(unresolved));
}

await Promise.all(
	declarations
		.filter(([declaration]) => !reached.has(declaration))
		.map(async ([declaration]) =>
			Bun.file(path.join(OUTDIR, declaration)).delete(),
		),
);
await Promise.all(
	[...reached].map(async ([declaration, source]) =>
		Bun.write(
			path.join(OUTDIR, declaration),
			BUN_GLOBAL.test(source) ? BUN_REFERENCE + source : source,
		),
	),
);
await $`find ${OUTDIR} -type d -empty -delete`;

const maps = await scan("**/*.js.map");
const relinked = await Promise.all(maps.map(async (map) => relink(map)));
const outside = relinked.flatMap((entry) => entry.outside);

if (outside.length > 0) {
	fail("source maps point outside src/ or to missing files", lines(outside));
}

const chunks = new Map(await readAll("**/*.js"));
const unmapped = [...chunks.keys()].filter(
	(chunk) => !maps.includes(`${chunk}.map`),
);

if (unmapped.length > 0) {
	fail("chunks without a source map", lines(unmapped));
}

// without the pragma Bun transpiles the file again on every import
const untagged = [...chunks]
	.filter(([, source]) => !source.startsWith(BUN_PRAGMA))
	.map(([chunk]) => path.join(OUTDIR, chunk));

if (untagged.length > 0) {
	fail(`chunks that do not start with ${BUN_PRAGMA.trim()}`, lines(untagged));
}

const modules = new Map(relinked.map((entry) => [entry.chunk, entry.modules]));
const owners = new Map<string, Set<string>>();

for (const [chunk, sources] of modules) {
	for (const module of sources) {
		owners.set(module, (owners.get(module) ?? new Set()).add(chunk));
	}
}

const duplicated = await Promise.all(
	[...owners]
		.filter(([, files]) => files.size > 1)
		.map(async ([module, files]) => {
			const pinned = DUPLICABLE.get(module);

			if (pinned === undefined) {
				return `${module}: ${[...files].join(", ")}`;
			}

			const hash = new Bun.CryptoHasher("sha256")
				.update(await Bun.file(module).text())
				.digest("hex")
				.slice(0, pinned.length);

			return hash === pinned
				? undefined
				: `${module}: changed since it was proven duplicable (now ${hash})`;
		}),
);
const rejected = [
	...duplicated.filter((problem) => problem !== undefined),
	...[...DUPLICABLE.keys()]
		.filter((module) => (owners.get(module)?.size ?? 0) < 2)
		.map(
			(module) =>
				`${module}: pinned in DUPLICABLE, but one file holds it`,
		),
];

if (rejected.length > 0) {
	fail("modules bundled into more than one file", lines(rejected));
}

const allowances = await Promise.all(
	CLIENT_ALLOWED_CODE.map(async ({ code, module, reason }) => {
		const source = await Bun.file(module).text();

		return {
			code,
			expected: source.split(code).length - 1,
			module,
			reason,
			used: false,
		};
	}),
);
const transpiler = new Bun.Transpiler({ loader: "js" });
const closure = new Set([CLIENT_ENTRY]);
const leaks: string[] = [];

for (const chunk of closure) {
	const source = chunks.get(chunk);

	if (source === undefined) {
		leaks.push(`${chunk}: missing`);
		continue;
	}

	let checked = source;

	for (const allowance of allowances) {
		if (modules.get(chunk)?.includes(allowance.module) === true) {
			const parts = checked.split(allowance.code);
			const found = parts.length - 1;

			allowance.used = true;

			if (found === allowance.expected && found > 0) {
				checked = parts.join("");
			} else {
				leaks.push(
					`${chunk}: ${allowance.code} ${found} times where ${allowance.module} allows ${allowance.expected} (${allowance.reason})`,
				);
			}
		}
	}

	const code = CLIENT_FORBIDDEN_CODE.exec(checked);

	if (code !== null) {
		leaks.push(`${chunk}: ${code[0]}`);
	}

	for (const module of modules.get(chunk) ?? []) {
		if (CLIENT_FORBIDDEN_MODULE.test(module)) {
			leaks.push(`${chunk}: ${module}`);
		}
	}

	for (const { path: specifier } of transpiler.scanImports(source)) {
		if (specifier.startsWith(".")) {
			closure.add(path.join(path.dirname(chunk), specifier));
		} else {
			leaks.push(`${chunk}: imports ${specifier}`);
		}
	}
}

for (const { module, used } of allowances) {
	if (!used) {
		leaks.push(`${module}: an allowance outside the client closure`);
	}
}

if (leaks.length > 0) {
	fail(`${CLIENT_ENTRY} reaches server code`, lines(leaks));
}

const existFlags = await Promise.all(
	targets.map(async (target) => Bun.file(target).exists()),
);
const missing = targets.filter((_, index) => existFlags[index] === false);

if (missing.length > 0) {
	fail("package.json points to missing files", lines(missing));
}

const surface = async (entrypoint: string): Promise<string[]> => {
	const output = entrypoint
		.replace("./src/", `./${OUTDIR}/`)
		.replace(/\.ts$/u, ".js");
	const [source, built] = (await Promise.all([
		import(path.resolve(entrypoint)),
		import(path.resolve(output)),
	])) as [Record<string, unknown>, Record<string, unknown>];
	const expected = Object.keys(source).toSorted();
	const actual = Object.keys(built).toSorted();

	if (!Bun.deepEquals(actual, expected)) {
		return [
			`${output}: exports ${actual.join(", ")} instead of ${expected.join(", ")}`,
		];
	}

	return expected.flatMap((name) =>
		typeof built[name] === typeof source[name]
			? []
			: [
					`${output}: ${name} is a ${typeof built[name]}, not a ${typeof source[name]}`,
				],
	);
};

const surfaces = await Promise.all(
	entrypoints.map(async (entrypoint) => surface(entrypoint)),
).catch((error: unknown) => [[String(error)]]);
const mismatches = surfaces.flat();

if (mismatches.length > 0) {
	fail(
		"entry points differ from their sources at runtime",
		lines(mismatches),
	);
}
