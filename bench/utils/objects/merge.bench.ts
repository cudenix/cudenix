import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

type Factory = (i: number) => Store;

type PerRequest = (stores: readonly Store[]) => Store;

type Store = Record<string, unknown>;

type Subject = (name: string) => PerRequest;

const BATCH = 256;

const FILE = "src/utils/objects/merge.ts";

const NAMES = [
	"user",
	"session",
	"db",
	"tenant",
	"requestId",
	"locale",
	"flags",
	"auth",
	"ip",
	"trace",
	"cart",
	"org",
];

const perRequest = (create: string, combine: string): string =>
	`(stores) => { const store = ${create}; for (let i = 0; i < stores.length; i++) { ${combine}(store, stores[i]); } return store; }`;

const variant = (
	name: string,
	create: string,
	combine: string,
): BenchVariant<Subject> => ({
	decided: name !== "current",
	load: (root, copy) => {
		const source = sourceOf(root, FILE, perRequest(create, combine));

		return instancesOf(source, copy);
	},
	name,
});

const factory = (body: string): Factory =>
	new Function("i", `return ${body};`) as Factory;

// each factory is its own literal site, like the object a store handler returns
const FACTORIES = Array.from({ length: 12 }, (_, k) =>
	factory(
		k % 3 === 0
			? `{ ${NAMES[k]!}: { id: i } }`
			: `{ ${NAMES[k]!}: { id: i }, ${NAMES[(k * 7 + 3) % 12]!}: "v" + i }`,
	),
);

const WIDE_FACTORIES = Array.from({ length: 4 }, (_, k) =>
	factory(
		`{ ${Array.from({ length: 6 }, (_item, j) => `${NAMES[(k + j) % 12]!}: i + ${j}`).join(", ")} }`,
	),
);

const batch =
	(create: (i: number) => Store[]): BenchScenario<Store[]>["inputs"] =>
	() =>
		Array.from({ length: BATCH }, (_, i) => create(i));

const routes = (count: number): BenchScenario<Store[]>["inputs"] =>
	batch((i) => {
		const k = i % count;

		return k % 4 === 1
			? [FACTORIES[k]!(i), FACTORIES[(k + 5) % 12]!(i)]
			: [FACTORIES[k]!(i)];
	});

await runBench<Subject, Store[]>({
	normalize: (output) => Object.entries(output as Store),
	scenarios: [
		{
			inputs: batch((i) => [{ user: { id: i, role: "admin" } }]),
			name: "mono 1 store 1 key",
		},
		{
			inputs: batch((i) => [
				{ session: "s", user: { id: i } },
				{ db: "pool", tenant: `t${i % 8}` },
				{ requestId: `r${i}` },
			]),
			name: "mono 3 stores 5 keys",
		},
		{ inputs: routes(4), name: "poly 4 routes" },
		{ inputs: routes(12), name: "mega 12 routes" },
		{
			inputs: batch((i) => [WIDE_FACTORIES[i % 4]!(i)]),
			name: "wide 6 keys",
		},
	],
	target: (make, scenario) => make(scenario.name),
	title: "merge",
	variants: [
		variant("current", "Object.create(null)", "merge"),
		variant("{} + merge", "{}", "merge"),
		variant(
			"Object.create(null) + Object.assign",
			"Object.create(null)",
			"Object.assign",
		),
		variant("{} + Object.assign", "{}", "Object.assign"),
	],
});
