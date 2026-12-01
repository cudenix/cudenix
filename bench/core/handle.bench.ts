import {
	type BenchScenario,
	currentRoot,
	importRoot,
	patchedRoot,
	perScenario,
	type Replacement,
	runBench,
} from "../harness";

type Api = typeof import("@/index");

type Fetch = (request: Request) => Promise<Response> | Response;

interface Normalized {
	readonly body: string;
	readonly status: number;
	readonly type: null | string;
}

type Subject = (name: string) => Fetch;

const BATCH = 256;
const ORIGIN = "http://localhost";
const CHAIN = "src/core/chain.ts";
const COMPILE = "src/core/compile/compile.ts";
const HANDLE = "src/core/handle.ts";

const tick = async (): Promise<void> => {
	await Promise.resolve();
};

const PATHS: Readonly<Record<string, string>> = {
	"async fulfilled": "/fulfilled",
	"deferred async": "/deferred",
	"middleware suspended": "/chained",
	suspended: "/suspended",
	"suspended param": "/param/abc",
	sync: "/sync",
};

const createApp = (api: Api): Fetch => {
	const { Cudenix, Module, ok } = api;
	const app = new Cudenix(
		new Module()
			.route("GET", "/sync", () => ok({ a: "v1" }))
			.route("GET", "/fulfilled", async () => ok({ a: "v1" }))
			.route("GET", "/suspended", async () => {
				await tick();

				return ok({ a: "v1" });
			})
			.route("GET", "/param/:id/:x?", async (context) => {
				await tick();

				return ok({ a: context.request.params.id });
			})
			.route("GET", "/deferred", async () => {
				await tick();

				return ok(() => Promise.resolve({ a: "v1" }));
			})
			.group((module) =>
				module
					.middleware(async (_context, next) => next())
					.route("GET", "/chained", async () => {
						await tick();

						return ok({ a: "v1" });
					}),
			),
	).compile();

	return (request) => app.fetch(request);
};

const load = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);

	return perScenario(() => createApp(api));
};

const DIRECT: readonly (readonly [string, readonly Replacement[]])[] = [
	[CHAIN, [["const stageReply = (", "export const stageReply = ("]]],
	[
		HANDLE,
		[
			[
				'import { discardStaged, keepSurviving, type Run } from "@/core/chain";',
				'import { discardStaged, keepSurviving, type Run, stageReply } from "@/core/chain";',
			],
			[
				"export const handleHead = (",
				`const respondSafely = (context: AnyContext): Response => {
	try {
		return respond(context);
	} catch (error) {
		return failed(context, error);
	}
};

const respondStaged = (
	context: AnyContext,
	reply: AnyFail | AnyOk,
): MaybePromise<Response> => {
	let staged: MaybePromise<void>;

	try {
		staged = stageReply(context, reply);
	} catch (error) {
		return failed(context, error);
	}

	if (!(staged instanceof Promise)) {
		return respondSafely(context);
	}

	const fail = (error: unknown): Response => failed(context, error);

	return staged.then(() => respondSafely(context), fail);
};

export const handleDirect = (
	endpoint: Endpoint,
	handler: (context: AnyContext) => MaybePromise<AnyFail | AnyOk>,
	request: Request,
	server: Bun.Server<unknown> | undefined,
	match?: RegExpExecArray,
): MaybePromise<Response> => {
	let params: Record<string, unknown> | undefined;

	if (endpoint.paramKeys.length > 0) {
		params = parseParams(endpoint, request, match);

		if (params === undefined) {
			return endpoint.notFound(request, server, false);
		}
	}

	const context = new Context(request, params, endpoint.path, server);

	let returned: MaybePromise<AnyFail | AnyOk>;

	try {
		returned = handler(context);
	} catch (error) {
		return failed(context, error);
	}

	if (!(returned instanceof Promise)) {
		return respondStaged(context, returned);
	}

	if (Bun.peek.status(returned) === "fulfilled") {
		return respondStaged(context, Bun.peek(returned) as AnyFail | AnyOk);
	}

	const fail = (error: unknown): Response => failed(context, error);

	return returned.then((reply) => respondStaged(context, reply), fail);
};

export const handleHead = (`,
			],
		],
	],
	[
		COMPILE,
		[
			[
				"	handle,\n	handleHead,",
				"	handle,\n	handleDirect,\n	handleHead,",
			],
			[
				'	} else if (kind === "memory") {',
				`	} else if (
		kind === "memory" &&
		!route.native &&
		!route.synthetic &&
		route.chain.length === 0 &&
		!route.route.sse &&
		route.route.validator?.responses === undefined
	) {
		const { handler } = route.route;

		createDispatch =
			(endpoint): Endpoint["dispatch"] =>
			(request, server, match): MaybePromise<Response> =>
				handleDirect(endpoint, handler as never, request, server, match);
	} else if (kind === "memory") {`,
			],
		],
	],
];

const directRoot = (): string => {
	let root = currentRoot;

	for (const [file, replacements] of DIRECT) {
		root = patchedRoot(root, file, replacements);
	}

	return root;
};

const syncTry = (materialize: string): Replacement => [
	`	if (!(pending instanceof Promise)) {
		try {
			return ${materialize};
		} catch (error) {
			return failed(context, error);
		}
	}`,
	`	if (!(pending instanceof Promise)) {
		return ${materialize};
	}`,
];

const NO_SYNC_TRY: readonly Replacement[] = [
	syncTry("respond(context)"),
	syncTry("respondHead(context, served)"),
	syncTry("finishUpgrade(context, route, served)"),
];

const scenarios: BenchScenario<Request>[] = Object.entries(PATHS).map(
	([name, pathname]) => ({
		inputs: () =>
			Array.from(
				{ length: BATCH },
				() => new Request(`${ORIGIN}${pathname}`),
			),
		name,
	}),
);

await runBench<Subject, Request>({
	async: true,
	modes: ["fetch"],
	normalize: async (output) => {
		const response = output as Response;

		return {
			body: await response.text(),
			status: response.status,
			type: response.headers.get("content-type"),
		} satisfies Normalized;
	},
	scenarios,
	target: (subject, scenario) => subject(scenario.name),
	time: 300,
	title: "handle (chainless handler: one promise hop)",
	variants: [
		{ load, name: "current" },
		{ decided: true, load, name: "direct handler", root: directRoot },
		{
			// 0.996 to 1.011 on the six rows: the sync try is free
			decided: true,
			load,
			name: "no sync try",
			root: () => patchedRoot(currentRoot, HANDLE, NO_SYNC_TRY),
		},
	],
});
