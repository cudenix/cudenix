import {
	type BenchScenario,
	importRoot,
	perScenario,
	runBench,
} from "../../harness";

type Api = typeof import("@/index");

type Compiled = readonly unknown[];

type Reject = (method: string, compiled: unknown[]) => void;

type Subject = (name: string) => () => string;

const SHAPES: Readonly<Record<string, (group: number) => string[]>> = {
	crud: (group) => [
		`/api/v1/res${String(group)}`,
		`/api/v1/res${String(group)}/:id`,
		`/api/v1/res${String(group)}/:id/items/:item?`,
		`/api/v1/res${String(group)}/files/...path`,
	],
	"optional tail": (group) => [
		`/v1/items${String(group)}/:id/meta`,
		`/v1/items${String(group)}/:id/:view?`,
	],
	tenant: (group) => [
		`/:tenant/r${String(group)}/all`,
		`/:tenant/r${String(group)}/:id?`,
	],
};

const SIZES = [10, 30, 100];

const SCENARIOS = Object.keys(SHAPES).flatMap((shape) =>
	SIZES.map((size) => `${shape} ${String(size)}`),
);

const declare = (api: Api, name: string): unknown => {
	const shape = name.slice(0, name.lastIndexOf(" "));
	const size = Number(name.slice(name.lastIndexOf(" ") + 1));
	let module = new api.Module() as unknown as {
		route: (method: string, path: string, handler: unknown) => never;
	};

	for (let group = 0; group < size; group++) {
		for (const path of SHAPES[shape]!(group)) {
			module = module.route("GET", path, () => api.ok(1));
		}
	}

	return module;
};

const load = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);
	const { compileRoute } = await importRoot<{
		compileRoute: (declared: unknown) => unknown;
	}>(root, "src/core/compile/compile.ts", copy);
	const { flatten } = await importRoot<{
		flatten: (module: unknown, modules: unknown[]) => unknown[];
	}>(root, "src/core/compile/flatten.ts", copy);
	const { rejectDuplicates } = await importRoot<{ rejectDuplicates: Reject }>(
		root,
		"src/core/compile/duplicates.ts",
		copy,
	);

	return perScenario((name) => {
		const compiled: Compiled = flatten(declare(api, name), []).map(
			(declared) => compileRoute(declared),
		);

		return (): string => {
			try {
				rejectDuplicates("GET", [...compiled]);

				return "ok";
			} catch (error) {
				return String(error);
			}
		};
	});
};

const scenarios: BenchScenario<undefined>[] = SCENARIOS.map((name) => ({
	inputs: () => Array.from({ length: 4 }, () => undefined),
	name,
}));

await runBench<Subject, undefined>({
	scenarios,
	target: (subject, scenario) => {
		const run = subject(scenario.name);

		return (): string => run();
	},
	time: 300,
	title: "rejectDuplicates: settle a route by one url before walking the automata",
	variants: [{ load, name: "current" }],
});
