import {
	type BenchFunction,
	type BenchScenario,
	importRoot,
	runBench,
} from "../../harness";

type Api = typeof import("@/index");

type Input = Request;

interface LooseModule {
	route: (method: string, path: string, handler: unknown) => LooseModule;
}

interface Scenario extends BenchScenario<Input> {
	readonly body: string;
	readonly size: number;
}

type Subject = ReadonlyMap<string, BenchFunction<Input>>;

const BATCH = 64;

const ORIGIN = "http://localhost";

const declare = (size: number): string[] => {
	const paths: string[] = [];

	for (let k = 0; paths.length < size; k++) {
		const kind = k % 5;

		if (kind === 0) {
			paths.push(`/s${k}/items`);
		} else if (kind === 1) {
			paths.push(`/p${k}/:id`);
		} else if (kind === 2) {
			paths.push(`/o${k}/:id?`);
		} else if (kind === 3) {
			paths.push(`/v${k}/:lang?/docs`);
		} else {
			paths.push(`/r${k}/...rest`);
		}
	}

	return paths;
};

const scenario = (
	name: string,
	size: number,
	url: string,
	body: string,
): Scenario => ({
	body,
	inputs: () =>
		Array.from({ length: BATCH }, () => new Request(`${ORIGIN}${url}`)),
	name: `${name} ${size}`,
	size,
});

const SIZES = [20, 200] as const;

const SCENARIOS: readonly Scenario[] = SIZES.flatMap((size) => {
	const last = size - 1 - ((size - 1) % 5);

	return [
		scenario("static", size, `/s${last}/items`, `/s${last}/items`),
		scenario("param", size, `/p${last + 1}/42`, `/p${last + 1}/:id`),
		scenario(
			"trailing absent",
			size,
			`/o${last + 2}`,
			`/o${last + 2}/:id?`,
		),
		scenario(
			"trailing present",
			size,
			`/o${last + 2}/42`,
			`/o${last + 2}/:id?`,
		),
		scenario(
			"inner absent",
			size,
			`/v${last + 3}/docs`,
			`/v${last + 3}/:lang?/docs`,
		),
		scenario(
			"inner present",
			size,
			`/v${last + 3}/en/docs`,
			`/v${last + 3}/:lang?/docs`,
		),
		scenario("miss", size, "/nope/nope/nope", ""),
	];
});

const loadSubject = async (root: string, copy: string): Promise<Subject> => {
	const subject = new Map<string, BenchFunction<Input>>();

	for (const { name, size } of SCENARIOS) {
		const { Cudenix, Module, ok } = await importRoot<Api>(
			root,
			"src/index.ts",
			`${copy} ${name}`,
		);

		let module = new Module() as unknown as LooseModule;

		for (const path of declare(size)) {
			module = module.route("GET", path, (): unknown => ok(path));
		}

		const app = new Cudenix(module as never).compile();

		subject.set(name, (request) => app.fetch(request));
	}

	return subject;
};

await runBench<Subject, Input>({
	async: true,
	check: (output, current) => {
		const { body, status } = output as { body: string; status: number };
		const expected = (current as Scenario).body;

		if (expected === "") {
			return status === 404 ? undefined : `answered ${status}`;
		}

		return status === 200 && body === expected
			? undefined
			: `answered ${status} ${body}`;
	},
	normalize: async (output) => {
		const response = await (output as Promise<Response> | Response);

		return { body: await response.text(), status: response.status };
	},
	scenarios: SCENARIOS,
	target: (subject, current) => subject.get(current.name),
	title: "dispatch of optional params",
	variants: [{ load: loadSubject, name: "current" }],
});
