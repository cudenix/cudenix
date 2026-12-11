import {
	type BenchScenario,
	httpFetch,
	importRoot,
	listenAddress,
	perScenario,
	runBench,
} from "../harness";

type AnyModule = import("../../src/index").AnyModule;

type Api = typeof import("../../src/index");

interface Output {
	readonly body: string;
	readonly date: boolean;
	readonly length: null | string;
	readonly status: number;
	readonly type: null | string;
}

interface Scenario extends BenchScenario<number> {
	readonly expected: number;
	readonly method: string;
	readonly path: string;
	readonly serve: Serve;
}

type Serve = "app fetch" | "captured" | "listen" | "memory" | "wildcard";

interface Subject {
	readonly api: Api;
	readonly targets: (name: string) => Map<string, Target>;
}

type Target = (input: number) => Output | Promise<Output>;

const BATCH = 32;

const COLD_ROUTES = 300;

const coldModule = ({ Module, ok }: Api): AnyModule => {
	let module: AnyModule = new Module();

	for (let i = 0; i < COLD_ROUTES; i++) {
		const kind = i % 3;

		if (kind === 0) {
			module = module.route("GET", `/s${i}/a`, ok({ i }));
		} else if (kind === 1) {
			module = module.route("GET", `/p${i}/:id`, () => ok({ i }));
		} else {
			module = module.route("PUT", `/o${i}`, ok({ i }));
		}
	}

	return module;
};

const COLD_LISTENS: readonly (readonly [string, Readonly<Record<string, Response>>])[] = [
	["listen with routes", { "/*": new Response("wild"), "/api/*": new Response("api") }],
	["listen with own routes", { "/own": new Response("own") }],
	["listen with a wildcard Response", { "/*": new Response("wild") }],
];

const ORIGIN = "http://localhost";

const COLD_REQUESTS = [
	["GET", "/s0/a"],
	["GET", "/p1/x"],
	["PUT", "/o2"],
	["GET", "/own"],
] as const;

const INPUTS = Array.from({ length: BATCH }, (_, i) => i);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const servers: Bun.Server<unknown>[] = [];

const scenario = (
	name: string,
	serve: Serve,
	method: string,
	path: string,
	expected = 200,
): Scenario => ({
	expected,
	inputs: () => INPUTS,
	method,
	modes: [serve === "memory" || serve === "captured" ? "memory" : "served"],
	name,
	path,
	serve,
});

const SCENARIOS: Scenario[] = [
	scenario("listen / static text GET", "listen", "GET", "/text"),
	scenario("listen / static json PUT", "listen", "PUT", "/put"),
	scenario("listen / static json POST", "listen", "POST", "/post", 201),
	scenario("listen / static untyped Blob GET", "listen", "GET", "/blob"),
	scenario("listen / static untyped Blob HEAD", "listen", "HEAD", "/blob"),
	scenario("listen / dynamic GET", "listen", "GET", "/dynamic/7"),
	scenario("listen / static text HEAD", "listen", "HEAD", "/text"),
	scenario("listen / dynamic HEAD", "listen", "HEAD", "/dynamic/7"),
	scenario("listen / 404 HEAD", "listen", "HEAD", "/missing", 404),
	scenario("app fetch / static HEAD", "app fetch", "HEAD", "/text"),
	scenario("app fetch / dynamic HEAD", "app fetch", "HEAD", "/dynamic/7"),
	scenario("app fetch / dynamic GET", "app fetch", "GET", "/dynamic/7"),
	scenario("app fetch / 404 HEAD", "app fetch", "HEAD", "/missing", 404),
	scenario("memory / dynamic GET", "memory", "GET", "/dynamic/7"),
	scenario("memory / dynamic HEAD", "memory", "HEAD", "/dynamic/7"),
	scenario("in process / app.fetch GET with server", "captured", "GET", "/dynamic/7"),
	scenario("in process / app.fetch HEAD with server", "captured", "HEAD", "/dynamic/7"),
	scenario("wildcard / miss", "wildcard", "GET", "/nope"),
	scenario("wildcard / compiled route", "wildcard", "GET", "/dynamic/7"),
];

const createModule = (api: Api) =>
	new api.Module()
		.route("GET", "/text", api.ok("hello"))
		.route("PUT", "/put", api.ok({ saved: true }))
		.route("POST", "/post", api.ok({ saved: true }, { status: 201 }))
		.route("GET", "/blob", api.ok(new Blob([PNG])))
		.route("GET", "/dynamic/:id", (context) => api.ok(`id ${context.request.params.id}`));

const read = async (response: Response): Promise<Output> => ({
	body: await response.text(),
	date: response.headers.has("date"),
	length: response.headers.get("content-length"),
	status: response.status,
	type: response.headers.get("content-type"),
});

const served = (server: Bun.Server<unknown>, target: Scenario): Target => {
	const init = { method: target.method };

	return async () => read(await httpFetch(server, target.path, init));
};

const serverFor = (api: Api, serve: Serve): Bun.Server<unknown> => {
	if (serve === "app fetch") {
		const app = new api.Cudenix(createModule(api));
		const server = Bun.serve({ ...listenAddress(), fetch: app.fetch });

		servers.push(server);

		return server;
	}

	const app = new api.Cudenix(createModule(api));
	const server = app.listen({
		...listenAddress(),
		...(serve === "wildcard" ? { routes: { "/*": new Response("wild") } } : {}),
	});

	servers.push(server);

	return server;
};

const FAKE_SERVER = {} as Bun.Server<unknown>;

type Fetch = (request: Request, server: Bun.Server<unknown>) => Promise<Response> | Response;

const capture = (api: Api): Fetch => {
	const app = new api.Cudenix(createModule(api));
	const { serve } = Bun;

	Bun.serve = () => FAKE_SERVER;

	try {
		app.listen({ hostname: "127.0.0.1", port: 0 });
	} finally {
		Bun.serve = serve;
	}

	return app.fetch;
};

const loadSubject = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const byServe = new Map<Serve, Bun.Server<unknown>>();

	return {
		api,
		targets: perScenario(() => {
			const targets = new Map<string, Target>();

			for (const target of SCENARIOS) {
				if (target.serve === "captured") {
					const call = capture(api);
					const request = { method: target.method };

					targets.set(target.name, async () =>
						read(
							await call(
								new Request(`${ORIGIN}${target.path}`, request),
								FAKE_SERVER,
							),
						),
					);

					continue;
				}

				if (target.serve === "memory") {
					const app = new api.Cudenix(createModule(api));
					const request = { method: target.method };

					targets.set(target.name, async () =>
						read(await app.fetch(new Request(`${ORIGIN}${target.path}`, request))),
					);

					continue;
				}

				let server = byServe.get(target.serve);

				if (server === undefined) {
					server = serverFor(api, target.serve);
					byServe.set(target.serve, server);
				}

				targets.set(target.name, served(server, target));
			}

			return targets;
		}),
	};
};

try {
	await runBench<Subject, number>({
		async: true,
		check: (output, target) => {
			const { status } = output as Output;

			return status === (target as Scenario).expected ? undefined : `answered ${status}`;
		},
		cold: async (load) => {
			const subject = await load();
			const { Cudenix } = subject.api;
			const listened: Record<string, number> = {};

			let compile = 0;

			for (const [name, routes] of COLD_LISTENS) {
				const app = new Cudenix(coldModule(subject.api));
				const started = performance.now();

				app.compile();

				const compiled = performance.now();
				const server = app.listen({ ...listenAddress("unix"), routes });

				listened[name] = performance.now() - compiled;
				compile ||= compiled - started;

				await server.stop(true);
			}

			return { compile, ...listened };
		},
		coldFingerprint: async ({ api }) => {
			const app = new api.Cudenix(coldModule(api)).compile();
			const answers: unknown[] = [];

			for (const [method, pathname] of COLD_REQUESTS) {
				const response = await app.fetch(new Request(`${ORIGIN}${pathname}`, { method }));

				answers.push([method, pathname, response.status, await response.text()]);
			}

			return answers;
		},
		modes: ["served", "memory", "cold"],
		network: { modes: ["served"] },
		// a HEAD that Bun serves keeps the body Bun drops, so only its status compares
		normalize: (output, target) => {
			const { body, status } = output as Output;

			return (target as Scenario).method === "HEAD" ? { status } : { body, status };
		},
		scenarios: SCENARIOS,
		target: (subject, target) => subject.targets("all").get(target.name),
		title: "listen paths (V5)",
		variants: [{ load: loadSubject, name: "current" }],
	});
} finally {
	await Promise.all(servers.map(async (server) => server.stop(true)));
}
