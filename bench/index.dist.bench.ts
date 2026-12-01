import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AnyModule } from "@/core/module";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import {
	argument,
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	flag,
	patch,
	type Replacement,
	runBench,
	runClean,
	sortedHeaders,
} from "./harness";

type Api = typeof import("@/index");

interface Build {
	readonly decided?: boolean;
	readonly name: string;
	readonly replacements: readonly Replacement[];
	readonly rewrite?: (stage: string) => readonly Replacement[];
}

type ClientApi = typeof import("@/ecosystem/client/index");

type CompressApi = typeof import("@/ecosystem/plugins/compress/index");

type CorsApi = typeof import("@/ecosystem/plugins/cors/index");

interface Entries {
	readonly client: string;
	readonly compress: string;
	readonly cors: string;
	readonly root: string;
}

interface Loaded extends Entries {
	readonly api: Api;
}

interface Scenario extends BenchScenario<Request> {
	readonly body?: string;
	readonly expected: string;
	readonly method: string;
	readonly path: string;
	readonly routes: (api: Api) => AnyModule;
	readonly status: number;
}

const PACKAGE = "@cudenix/cudenix";
const INSTALLS = "CUDENIX_DIST_BENCH_INSTALLS";
const ORIGIN = "http://localhost";
const ALLOWED = "https://app.example";
const BUILD_OPTION = "throw: false,";
const LAYOUTS = "const layouts: readonly Partial<Bun.BuildConfig>[] = [";
const SURFACE_GUARD = "if (mismatches.length > 0) {";
const UNUSED_PIN_GUARD = "(owners.get(module)?.size ?? 0) < 2";
const CURRENT_ROOT = "current (root)";
const SAME_TYPE = ["current", "current (copy)", "no-op copy", "original"];
const HOT = "fetch";
const BATCH = 256;
const SOURCE = /(?:^|\/)(?<module>src\/.+)$/u;
const LAZY_FS = 'process.getBuiltinModule("node:fs")';
const CLIENT_SOURCES = "src/ecosystem/client/";

const entry = argument("entry") ?? "server";

if (entry !== "server" && entry !== "client") {
	throw new Error(`--entry must be server or client, got "${entry}"`);
}

const minify = (name: string, value: string): Build => ({
	name,
	replacements: [[BUILD_OPTION, `${BUILD_OPTION} minify: ${value},`]],
});

const SPLIT: readonly Replacement[] = [
	[
		LAYOUTS,
		`${LAYOUTS} { entrypoints, splitting: true }];\nconst unsplit = [`,
	],
	[SURFACE_GUARD, "if (mismatches.length < 0) {"],
	[UNUSED_PIN_GUARD, "false"],
];

const importFsStatically = (stage: string): readonly Replacement[] => {
	const script = readFileSync(path.join(stage, "scripts/build.ts"), "utf8");
	const files = [...new Bun.Glob("src/**/*.ts").scanSync(stage)].filter(
		(file) =>
			!file.startsWith(CLIENT_SOURCES) &&
			readFileSync(path.join(stage, file), "utf8").includes(LAZY_FS),
	);

	if (files.length === 0) {
		throw new Error(
			`no ${LAZY_FS} outside the client to import statically`,
		);
	}

	const pins: Replacement[] = [];

	for (const file of files) {
		const target = path.join(stage, file);
		const source = `import * as staticFs from "node:fs";\n${readFileSync(target, "utf8").replaceAll(LAZY_FS, "staticFs")}`;
		const pinned = `["${file}", "`;
		const start = script.indexOf(pinned);

		writeFileSync(target, source);

		if (start !== -1) {
			const hash = script.slice(
				start + pinned.length,
				script.indexOf('"', start + pinned.length),
			);

			pins.push([
				`${pinned}${hash}"`,
				`${pinned}${new Bun.CryptoHasher("sha256").update(source).digest("hex").slice(0, hash.length)}"`,
			]);
		}
	}

	return pins;
};

const BUILDS: readonly Build[] = [
	{ ...minify("unminified", "false"), decided: true },
	{ ...minify("minify whitespace", "{ whitespace: true }"), decided: true },
	{ ...minify("minify syntax", "{ syntax: true }"), decided: true },
	{
		...minify(
			"minify whitespace+syntax",
			"{ syntax: true, whitespace: true }",
		),
		decided: true,
	},
	{
		decided: true,
		name: "split unminified",
		replacements: [...minify("", "false").replacements, ...SPLIT],
	},
	{ decided: true, name: "split + minify all", replacements: SPLIT },
	{
		decided: true,
		name: "static node:fs",
		replacements: [],
		rewrite: importFsStatically,
	},
];

const requested = argument("variants")?.split(",");

const isSelected = (build: Build): boolean =>
	requested === undefined
		? build.decided !== true || flag("verify-variants")
		: requested.includes("all") || requested.includes(build.name);

const run = (command: readonly string[], cwd: string): void => {
	const result = Bun.spawnSync([...command], {
		cwd,
		stderr: "pipe",
		stdout: "pipe",
	});

	if (result.exitCode !== 0) {
		throw new Error(
			`${command.join(" ")} failed in ${cwd}:\n${result.stderr.toString()}${result.stdout.toString()}`,
		);
	}
};

const pack = (
	workspace: string,
	label: string,
	root: string,
	build?: Build,
): string => {
	const stage = path.join(workspace, `stage-${label}`);

	mkdirSync(stage);

	for (const file of [
		"src",
		"scripts",
		"package.json",
		...new Bun.Glob("tsconfig*.json").scanSync(root),
	]) {
		cpSync(path.join(root, file), path.join(stage, file), {
			recursive: true,
		});
	}

	symlinkSync(
		path.join(root, "node_modules"),
		path.join(stage, "node_modules"),
	);

	const script = path.join(stage, "scripts/build.ts");

	writeFileSync(
		script,
		patch(readFileSync(script, "utf8"), [
			...(build?.replacements ?? []),
			...(build?.rewrite?.(stage) ?? []),
		]),
	);
	run([process.execPath, "scripts/build.ts"], stage);

	const tarball = path.join(workspace, `${label}.tgz`);

	run(
		[
			process.execPath,
			"pm",
			"pack",
			"--ignore-scripts",
			"--quiet",
			"--filename",
			tarball,
		],
		stage,
	);

	return tarball;
};

const install = (tarball: string, directory: string): string => {
	const target = path.join(directory, "node_modules", PACKAGE);

	mkdirSync(target, { recursive: true });
	run(["tar", "-xzf", tarball, "-C", target, "--strip-components=1"], ".");

	return directory;
};

const prepare = (): Record<string, string> => {
	const workspace = mkdtempSync(path.join(tmpdir(), "cudenix-dist-bench-"));

	process.on("exit", () => {
		rmSync(workspace, { force: true, recursive: true });
	});

	const installs: Record<string, string> = {};
	const current = pack(workspace, "current", currentRoot);

	for (const [index, name] of SAME_TYPE.entries()) {
		installs[name] = install(
			current,
			path.join(workspace, `install-${String(index)}`),
		);
	}

	const base = argument("base");

	if (base !== undefined) {
		installs.base = install(
			pack(workspace, "base", path.resolve(base)),
			path.join(workspace, "install-base"),
		);
	}

	for (const [index, build] of BUILDS.filter((candidate) =>
		isSelected(candidate),
	).entries()) {
		installs[build.name] = install(
			pack(workspace, `variant-${String(index)}`, currentRoot, build),
			path.join(workspace, `install-variant-${String(index)}`),
		);
	}

	process.env[INSTALLS] = JSON.stringify(installs);

	return installs;
};

const installs = ((): Readonly<Record<string, string>> => {
	const existing = process.env[INSTALLS];

	return existing === undefined
		? prepare()
		: (JSON.parse(existing) as Record<string, string>);
})();

const resolveEntries = (name: string): Entries => {
	if (name === CURRENT_ROOT) {
		const manifest = JSON.parse(
			readFileSync(path.join(currentRoot, "package.json"), "utf8"),
		) as { exports: Record<string, { default: string } | string> };
		const of = (specifier: string): string => {
			const target = manifest.exports[specifier];

			return path.join(
				currentRoot,
				typeof target === "string" ? target : target!.default,
			);
		};

		return {
			client: of("./client"),
			compress: of("./compress"),
			cors: of("./cors"),
			root: of("."),
		};
	}

	const directory = installs[name] ?? installs.current!;
	const of = (specifier: string): string =>
		Bun.resolveSync(specifier, directory);

	return {
		client: of(`${PACKAGE}/client`),
		compress: of(`${PACKAGE}/compress`),
		cors: of(`${PACKAGE}/cors`),
		root: of(PACKAGE),
	};
};

// each sample imports in a process that loaded nothing else, so a builtin the harness already holds still costs what a user pays
const SERVER_SCRIPT = `const [root, cors, compress] = process.argv.slice(2);
const started = performance.now();
const { Cudenix, Module, ok } = await import(root);
const imported = performance.now();
const app = new Cudenix(new Module().route("GET", "/", () => ok("v1")));
const response = await app.fetch(new Request("${ORIGIN}/"));
await response.text();
const answered = performance.now();
await import(cors);
const corsImported = performance.now();
const { compress: compression } = await import(compress);
const compressImported = performance.now();
const compressed = new Cudenix(new Module().middleware(compression()).route("GET", "/large", () => ok("x".repeat(4096))));
const compressedBuilt = performance.now();
const encoded = await compressed.fetch(new Request("${ORIGIN}/large", { headers: { "accept-encoding": "br" } }));
await encoded.arrayBuffer();
const brotlied = performance.now();
if (encoded.headers.get("content-encoding") !== "br") throw new Error("no br");
let stackLength = 0;
const failing = new Cudenix(new Module().middleware(async (_context, next) => {
	try {
		return await next();
	} catch (error) {
		stackLength = error.stack.length;

		return ok("caught");
	}
}).route("GET", "/boom", () => {
	throw new Error("boom");
}));
const failingBuilt = performance.now();
await (await failing.fetch(new Request("${ORIGIN}/boom"))).text();
const errored = performance.now();
if (stackLength === 0) throw new Error("no stack");
console.log(JSON.stringify({
	"app + first fetch": answered - imported,
	"first br response": brotlied - compressedBuilt,
	"first error with stack": errored - failingBuilt,
	"import .": imported - started,
	"import ./compress": compressImported - corsImported,
	"import ./cors": corsImported - answered,
	"import . + ./cors + ./compress": imported - started + (compressImported - answered),
	total: answered - started,
}));
`;

const CLIENT_SCRIPT = `const started = performance.now();
await import(process.argv[2]);
console.log(JSON.stringify({ "import ./client": performance.now() - started }));
`;

const duplicable = new Set(
	Array.from(
		readFileSync(
			path.join(currentRoot, "scripts/build.ts"),
			"utf8",
		).matchAll(/^\t\["(?<module>src\/[^"]+)", "[0-9a-f]+"\],$/gmu),
		(match) => match.groups?.module,
	),
);

const owners = (directory: string): Map<string, Set<string>> => {
	const root = path.join(directory, "node_modules", PACKAGE);
	const found = new Map<string, Set<string>>();

	for (const map of new Bun.Glob("**/*.js.map").scanSync(root)) {
		const { sources } = JSON.parse(
			readFileSync(path.join(root, map), "utf8"),
		) as { sources: string[] };

		for (const source of sources) {
			const module = SOURCE.exec(source)?.groups?.module ?? source;

			found.set(module, (found.get(module) ?? new Set()).add(map));
		}
	}

	return found;
};

const behave = async (entries: Entries): Promise<unknown> => {
	const { Cudenix, Module, ok } = (await import(entries.root)) as Api;
	const { cors } = (await import(entries.cors)) as CorsApi;
	const { compress } = (await import(entries.compress)) as CompressApi;
	const { client } = (await import(entries.client)) as ClientApi;
	const app = new Cudenix(
		new Module()
			.middleware(cors({ origin: [ALLOWED] }))
			.middleware(compress())
			.route("GET", "/bytes", () => ok(new Uint8Array([1, 2])))
			.route("GET", "/text", () => ok("x".repeat(4096))),
	);
	const refused = await app.fetch(
		new Request(`${ORIGIN}/text`, {
			headers: {
				"access-control-request-method": "GET",
				origin: "https://evil.example",
			},
			method: "OPTIONS",
		}),
	);
	const compressed = await app.fetch(
		new Request(`${ORIGIN}/text`, {
			headers: { "accept-encoding": "gzip", origin: ALLOWED },
		}),
	);
	const reply = await client(app).bytes.get();
	const body = await compressed.arrayBuffer();
	// a base root may name the native response property differently
	const native = Object.values(reply).find(
		(value): value is Response => value instanceof Response,
	)!;

	return {
		bytes: [
			native.headers.get("content-type"),
			reply.content instanceof Blob,
		],
		compressed: [
			compressed.status,
			compressed.headers.get("content-encoding"),
			compressed.headers.get("access-control-allow-origin"),
			body.byteLength,
		],
		refused: [refused.status, await refused.text()],
	};
};

const verifyPackages = async (): Promise<void> => {
	const expected = await behave(resolveEntries("current"));
	const names = Object.keys(installs).filter(
		(name) => name === "current" || !SAME_TYPE.includes(name),
	);
	const problems: string[] = [];

	for (const name of names) {
		const duplicated = [...owners(installs[name]!)].filter(
			([module, files]) => files.size > 1 && !duplicable.has(module),
		);

		if (duplicated.length > 0) {
			problems.push(
				`${name}: modules in more than one file: ${duplicated.map(([module, files]) => `${module} (${[...files].join(", ")})`).join("; ")}`,
			);
		}

		const actual = await behave(resolveEntries(name));

		if (!Bun.deepEquals(actual, expected)) {
			problems.push(
				`${name}: ${Bun.inspect(actual)} ≠ ${Bun.inspect(expected)}`,
			);
		}
	}

	console.log(
		problems.length === 0
			? "identity and behaviour of every package (after measuring): ok"
			: `identity and behaviour (after measuring): ${String(problems.length)} problems\n${problems.join("\n")}`,
	);

	if (problems.some((problem) => problem.startsWith("current:"))) {
		process.exitCode = 1;
	}
};

const loadPackage = async (name: string): Promise<Loaded> => {
	const entries = resolveEntries(name);

	return { ...entries, api: (await import(entries.root)) as Api };
};

const variant = (build: Build): BenchVariant<Loaded> => ({
	decided: build.decided,
	load: async (_root, name) => loadPackage(name),
	name: build.name,
	root: () => currentRoot,
});

const named: StandardSchemaV1<unknown, { name: string }> = {
	"~standard": {
		validate: (value) =>
			typeof value === "object" &&
			value !== null &&
			typeof (value as Record<string, unknown>).name === "string"
				? { value: value as { name: string } }
				: { issues: [{ message: "name must be a string" }] },
		vendor: "bench",
		version: 1,
	},
};

const defineScenario = (
	name: string,
	options: Omit<Scenario, "inputs" | "modes" | "name">,
): Scenario => ({
	...options,
	inputs: () =>
		Array.from(
			{ length: BATCH },
			() =>
				new Request(`${ORIGIN}${options.path}`, {
					body: options.body,
					headers:
						options.body === undefined
							? undefined
							: { "content-type": "application/json" },
					method: options.method,
				}),
		),
	modes: [HOT],
	name,
});

// each scenario builds its own app, so no route or middleware of one shapes the work of another
const SCENARIOS: readonly Scenario[] = [
	defineScenario("plain", {
		expected: "v1",
		method: "GET",
		path: "/plain",
		routes: ({ Module, ok }) =>
			new Module().route("GET", "/plain", () => ok("v1")),
		status: 200,
	}),
	defineScenario("params", {
		expected: "p2",
		method: "GET",
		path: "/users/p1/posts/p2",
		routes: ({ Module, ok }) =>
			new Module().route("GET", "/users/:id/posts/:post", ({ request }) =>
				ok(request.params.post),
			),
		status: 200,
	}),
	defineScenario("sync chain", {
		expected: "c1",
		method: "GET",
		path: "/chain",
		routes: ({ Module, ok }) =>
			new Module()
				.middleware((_context, next) => next())
				.middleware((_context, next) => next())
				.middleware((_context, next) => next())
				.route("GET", "/chain", () => ok("c1")),
		status: 200,
	}),
	defineScenario("boundary async", {
		expected: "b1",
		method: "GET",
		path: "/boundary",
		routes: ({ fail, Module, ok }) =>
			new Module()
				.middleware(async (_context, next) => {
					try {
						return await next();
					} catch {
						return fail("failed", { status: 500 });
					}
				})
				.route("GET", "/boundary", async () => {
					await Promise.resolve();

					return ok("b1");
				}),
		status: 200,
	}),
	defineScenario("body validator", {
		body: JSON.stringify({ name: "n1" }),
		expected: "n1",
		method: "POST",
		path: "/body",
		routes: ({ Module, ok }) =>
			new Module().route(
				"POST",
				"/body",
				({ request }) => ok(request.body.name),
				{ validator: { request: { body: named } } },
			),
		status: 200,
	}),
	defineScenario("raw response", {
		expected: "raw",
		method: "GET",
		path: "/raw",
		routes: ({ Module, ok }) =>
			new Module().route("GET", "/raw", () => ok(new Response("raw"))),
		status: 200,
	}),
	defineScenario("not found", {
		expected: "",
		method: "GET",
		path: "/missing",
		routes: ({ Module, ok }) =>
			new Module().route("GET", "/plain", () => ok("v1")),
		status: 404,
	}),
	defineScenario("static head", {
		expected: "",
		method: "HEAD",
		path: "/static",
		routes: ({ Module, ok }) =>
			new Module().route("GET", "/static", ok("s1")),
		status: 200,
	}),
];

await runBench<Loaded, Request>({
	async: true,
	check: (output, scenario) => {
		const { body, status } = output as {
			readonly body: string;
			readonly status: number;
		};
		const expected = scenario as Scenario;

		return status === expected.status && body === expected.expected
			? undefined
			: `answered ${String(status)} with ${body}`;
	},
	cold: async (load) => {
		const entries = await load();

		return entry === "client"
			? runClean(CLIENT_SCRIPT, [entries.client])
			: runClean(SERVER_SCRIPT, [
					entries.root,
					entries.cors,
					entries.compress,
				]);
	},
	coldFingerprint: behave,
	// the dispatch rows run on demand (--modes=fetch) and in bench:verify, so the cold verdict stays a short run
	modes:
		argument("modes") === undefined && !flag("verify-variants")
			? ["cold"]
			: ["cold", HOT],
	normalize: async (output) => {
		const response = output as Response;

		return {
			body: await response.text(),
			headers: sortedHeaders(response.headers),
			status: response.status,
		};
	},
	scenarios: SCENARIOS,
	target: (subject, scenario) =>
		new subject.api.Cudenix((scenario as Scenario).routes(subject.api))
			.fetch,
	title: `dist: cold import and dispatch of the packed package (${entry} entries)`,
	variants: [
		{ load: async (_root, name) => loadPackage(name), name: "current" },
		...BUILDS.map((build) => variant(build)),
	],
});

if (argument("variant") === undefined) {
	await verifyPackages();
}
