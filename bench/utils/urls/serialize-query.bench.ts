import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Query = Readonly<Record<string, unknown>>;

type Serialize = (query: Query) => string;

type Subject = (name: string) => Serialize;

const FILE = "src/utils/urls/serialize-query.ts";
const BATCH = 256;

const SEARCH_PARAMS = `const serializeValue = (value) => {
	if (typeof value !== "object" || value === null) {
		return String(value);
	}
	return value instanceof Date ? value.toISOString() : JSON.stringify(value);
};
const serializeQuery = (query) => {
	const params = new URLSearchParams();
	const keys = Object.keys(query);
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i];
		const value = query[key];
		if (value !== undefined && value !== null) {
			params.append(key, serializeValue(value));
		}
	}
	const search = params.toString();
	return search === "" ? "" : "?" + search;
};`;

const queries = (
	make: (i: number) => Query,
): BenchScenario<Query>["inputs"] => {
	const list = Array.from({ length: BATCH }, (_, i) => make(i));

	return () => list;
};

const missing: unknown = JSON.parse("null");

const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 1);

await runBench<Subject, Query>({
	normalize: (output) => {
		const search = output as string;

		return [search.slice(0, 1), ...new URLSearchParams(search)];
	},
	scenarios: [
		{ inputs: queries(() => ({})), name: "empty" },
		{
			inputs: queries((i) => ({
				page: i,
				q: "bun framework",
				sort: "desc",
			})),
			name: "3 keys",
		},
		{
			inputs: queries((i) => ({
				active: i % 2 === 0,
				cursor: undefined,
				from: new Date(START + (i % 30) * DAY),
				limit: 50,
				owner: missing,
				tags: ["shoes", `size-${40 + (i % 6)}`],
				to: new Date(START + (i % 30) * DAY + 7 * DAY),
			})),
			name: "filters (dates, array, nullish)",
		},
		{
			inputs: queries((i) => ({
				city: "São Paulo",
				note: `entregar en portería #${i}`,
				q: "café & té",
				redirect: "/cuenta/pedidos?tab=1",
			})),
			name: "escapes",
		},
		{
			inputs: queries((i) => ({
				filter: {
					price: { max: 200 + (i % 10), min: 10 },
					stock: true,
				},
				ids: [i, i + 1, i + 2],
				q: "shoes",
				tags: ["[sale]", "{new}"],
			})),
			name: "json (object, array, json-shaped strings)",
		},
		{
			inputs: queries((i) => ({
				brand: "acme",
				category: "shoes",
				color: "red",
				currency: "UYU",
				locale: "es-UY",
				max: 200,
				min: 10,
				page: i,
				size: 40 + (i % 6),
				sort: "price",
			})),
			name: "10 keys",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "serializeQuery",
	variants: [
		sourceVariant("current", (root) =>
			sourceOf(root, FILE, "serializeQuery"),
		),
		sourceVariant(
			"URLSearchParams (escapes [ and {)",
			() => `${SEARCH_PARAMS}\nreturn serializeQuery;`,
			{ decided: true },
		),
	],
});
