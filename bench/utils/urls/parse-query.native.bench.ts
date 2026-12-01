import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Parser = (url: string) => Record<string, unknown>;

type Subject = (name: string) => Parser;

const FILES = [
	"src/utils/encodings/hex-values.ts",
	"src/utils/urls/parse-urlencoded.ts",
	"src/utils/urls/parse-query.ts",
];

const URL_SEARCH_PARAMS =
	'return (url) => { const q = url.indexOf("?"); if (q === -1) { return Object.create(null); } const h = url.indexOf("#", q); return new URLSearchParams(url.slice(q + 1, h === -1 ? undefined : h)).toJSON(); };';

const URL_SEARCH_PARAMS_OF_URL =
	"return (url) => new URL(url).searchParams.toJSON();";

const urls = (
	make: (i: number) => string,
	count = 64,
): BenchScenario<string>["inputs"] => {
	const list = Array.from({ length: count }, (_, i) => make(i));

	return () => list;
};

const repeated = (keys: number, times: number, i: number): string => {
	const pairs: string[] = [];

	for (let time = 0; time < times; time++) {
		for (let key = 0; key < keys; key++) {
			pairs.push(`field${key}=${i + time}`);
		}
	}

	return `http://localhost:3000/report?${pairs.join("&")}`;
};

await runBench<Subject, string>({
	normalize: (output) =>
		Object.entries(output as Record<string, unknown>).toSorted(([a], [b]) =>
			a < b ? -1 : 1,
		),
	scenarios: [
		{
			inputs: urls((i) => `http://localhost:3000/products/${i}`, 512),
			name: "no query",
		},
		{
			inputs: urls(
				(i) =>
					`http://localhost:3000/search?q=bun+framework&page=${i}&sort=desc`,
			),
			name: "3 params",
		},
		{
			inputs: urls(
				(i) =>
					`http://localhost:3000/p?category=shoes&brand=acme&size=4${i % 10}&color=red&color=blue&name=Mar%C3%ADa%20P&page=${i}`,
			),
			name: "8 params, repeat, escapes",
		},
		{ inputs: urls((i) => repeated(40, 2, i)), name: "40 keys × 2" },
	],
	target: (create, scenario) => create(scenario.name),
	title: "parseQuery vs native URLSearchParams (native has no JSON coercion: an upper bound)",
	variants: [
		sourceVariant("current", (root) => sourceOf(root, FILES, "parseQuery")),
		sourceVariant("URLSearchParams#toJSON", () => URL_SEARCH_PARAMS, {
			decided: true,
		}),
		sourceVariant(
			"new URL().searchParams.toJSON",
			() => URL_SEARCH_PARAMS_OF_URL,
			{ decided: true },
		),
	],
});
