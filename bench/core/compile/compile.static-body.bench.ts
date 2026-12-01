import {
	type BenchScenario,
	currentRoot,
	importRoot,
	patchedRoot,
	perScenario,
	runBench,
	sortedHeaders,
} from "../../harness";

type Api = typeof import("@/index");

type Fetch = (request: Request) => Promise<Response> | Response;

interface Scenario extends BenchScenario<Request> {
	readonly content: unknown;
	readonly method: "GET" | "POST";
	readonly path: string;
}

type Subject = (name: string) => Fetch;

const BATCH = 256;
const ORIGIN = "http://localhost";
const COMPILE = "src/core/compile/compile.ts";
const READ = "read";

const json = (size: number, name: string): Record<string, unknown> => ({
	items: Array.from(
		{ length: Math.max(1, Math.floor(size / 32)) },
		(_, i) => ({ id: i, name: `${name}-${String(i)}` }),
	),
});

const staticScenario = (
	name: string,
	content: unknown,
	method: Scenario["method"] = "GET",
	path = "/static",
): Scenario => ({
	content,
	inputs: () =>
		Array.from(
			{ length: BATCH },
			() => new Request(`${ORIGIN}${path}`, { method }),
		),
	method,
	name,
	path,
});

const SCENARIOS: readonly Scenario[] = [
	staticScenario("text 5 B", "a".repeat(5)),
	staticScenario("text 1 KiB", "a".repeat(1024)),
	staticScenario("text 16 KiB", "a".repeat(16_384)),
	staticScenario("text 64 B POST", "a".repeat(64), "POST"),
	staticScenario("accented text 16 KiB", "ñ".repeat(16_384)),
	staticScenario("rest text 1 KiB", "a".repeat(1024), "GET", "/static/a/b"),
	staticScenario("json 855 B", json(1024, "item")),
	staticScenario("json 3.5 KB", json(4096, "item")),
	staticScenario("json 7.3 KB", json(8192, "item")),
	staticScenario("json 14.6 KB", json(16_384, "item")),
	staticScenario("accented json 14.6 KB", json(16_384, "ítem")),
];

const byName = new Map(SCENARIOS.map((scenario) => [scenario.name, scenario]));

const createApp = (api: Api, name: string): Fetch => {
	const { Cudenix, Module, ok } = api;
	const scenario = byName.get(name)!;
	const app = new Cudenix(
		new Module().route(
			scenario.method,
			scenario.path === "/static" ? "/static" : "/static/...rest",
			ok(scenario.content as never) as never,
		),
	).compile();

	return (request) => app.fetch(request);
};

const load = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);

	return perScenario((name) => createApp(api, name));
};

await runBench<Subject, Request>({
	async: true,
	modes: ["fetch", READ],
	normalize: async (output) => {
		const [response, body] = Array.isArray(output)
			? (output as [Response, ArrayBuffer])
			: [output as Response, await (output as Response).arrayBuffer()];

		return {
			body: new TextDecoder().decode(body),
			headers: sortedHeaders(response.headers),
			status: response.status,
		};
	},
	scenarios: SCENARIOS,
	target: (subject, scenario, mode) => {
		const fetch = subject(scenario.name);

		return mode === READ
			? async (request): Promise<[Response, ArrayBuffer]> => {
					const response = await fetch(request);

					return [response, await response.arrayBuffer()];
				}
			: fetch;
	},
	time: 300,
	title: "static body: clone the compiled Response or build it again",
	variants: [
		{ load, name: "current" },
		{
			decided: true,
			load,
			name: "x eager static rebuild",
			root: () =>
				patchedRoot(currentRoot, COMPILE, [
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
				]),
		},
		{
			decided: true,
			load,
			name: "x rebuild non-ASCII text too",
			root: () =>
				patchedRoot(currentRoot, COMPILE, [
					[
						"		if (!isAscii(content)) {\n			return undefined;\n		}\n\n",
						"",
					],
					[
						"serialized.length < MIN_REBUILT_JSON ||\n			!isAscii(serialized)",
						"serialized.length < MIN_REBUILT_JSON",
					],
				]),
		},
	],
});
