import {
	argument,
	currentRoot,
	importRoot,
	patchedRoot,
	runBench,
} from "../harness";

type Api = typeof import("@/index");

interface LooseApp {
	compile: () => unknown;
	fetch: (request: Request) => Promise<Response> | Response;
}

interface LooseModule {
	middleware: (
		handler: (context: unknown, next: () => Promise<void>) => unknown,
	) => LooseModule;
	route: (
		method: string,
		path: string,
		handler: () => unknown,
	) => LooseModule;
	use: (module: LooseModule) => LooseModule;
	validator: (validator: unknown) => LooseModule;
}

type Results = Record<string, number>;

interface Subject {
	readonly copy: string;
	readonly root: string;
}

const METHODS = ["GET", "POST", "PUT"] as const;
const MODULE = "src/core/module.ts";
const SIZES = [10, 100, 1000] as const;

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

const targetOf = (index: number): string =>
	routePath(index)
		.replace(":id?", "x")
		.replace(":id", "x")
		.replace("...path", "y/z");

const declare = (api: Api, size: number): LooseModule => {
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

const verify = async (app: LooseApp, size: number): Promise<void> => {
	for (const index of [0, 1, size - 1]) {
		const method = METHODS[index % METHODS.length]!;
		const target = targetOf(index);
		const response = await app.fetch(
			new Request(`http://localhost${target}`, { method }),
		);
		const body = await response.text();

		if (response.status !== 200 || body !== JSON.stringify({ i: index })) {
			throw new Error(
				`${method} ${target}: ${String(response.status)} ${body}`,
			);
		}
	}
};

const measure = async (
	{ copy, root }: Subject,
	size: number,
): Promise<Results> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const started = performance.now();
	const module = declare(api, size);
	const declared = performance.now();
	const app = new api.Cudenix(module as never) as unknown as LooseApp;

	app.compile();

	const compiled = performance.now();

	await verify(app, size);

	return {
		[`compile ${size}`]: compiled - declared,
		[`declare + compile ${size}`]: compiled - started,
		[`declare ${size}`]: declared - started,
	};
};

const spawnSize = (size: number): Results => {
	const child = Bun.spawnSync(
		[
			process.execPath,
			process.argv[1]!,
			...process.argv.slice(2),
			`--size=${size}`,
		],
		{ stderr: "pipe", stdout: "pipe" },
	);

	if (child.exitCode !== 0) {
		throw new Error(`size ${size} failed:\n${child.stderr.toString()}`);
	}

	return (
		JSON.parse(child.stdout.toString().trim().split("\n").at(-1)!) as {
			results: Results;
		}
	).results;
};

const load = (root: string, copy: string): Subject => ({ copy, root });

await runBench<Subject, never>({
	cold: async (loadSubject) => {
		const subject = await loadSubject();
		const size = argument("size");

		if (size !== undefined) {
			return measure(subject, Number(size));
		}

		const results: Results = {};

		for (const each of SIZES) {
			Object.assign(results, spawnSize(each));
		}

		return results;
	},
	coldFingerprint: async ({ copy, root }) => {
		const api = await importRoot<Api>(root, "src/index.ts", copy);
		const app = new api.Cudenix(
			declare(api, SIZES[0]) as never,
		) as unknown as LooseApp;
		const answers: unknown[] = [];

		for (let index = 0; index < 4; index++) {
			const response = await app.fetch(
				new Request(`http://localhost${targetOf(index)}`, {
					method: METHODS[index % METHODS.length]!,
				}),
			);

			answers.push([index, response.status, await response.text()]);
		}

		return answers;
	},
	modes: ["cold"],
	scenarios: [],
	title: "Module: declare and compile() cold",
	variants: [
		{ load, name: "current" },
		{
			decided: true,
			load,
			name: "stale handles through a constructor",
			root: () =>
				patchedRoot(currentRoot, MODULE, [
					[
						`	const next = Object.create(Module.prototype) as ModuleState;

	next.chain = chain;
	next.prefix = module.prefix;
	next.type = "MODULE";
	module.chain = STALE;`,
						`	const next = new Handle(chain, module.prefix);

	module.chain = STALE;`,
					],
					[
						"const extend = (",
						`const Handle = function (
	this: ModuleState,
	chain: ModuleChain,
	prefix: string,
) {
	this.chain = chain;
	this.prefix = prefix;
	this.type = "MODULE";
} as unknown as new (chain: ModuleChain, prefix: string) => ModuleState;

Handle.prototype = Module.prototype;

const extend = (`,
					],
				]),
		},
	],
});
