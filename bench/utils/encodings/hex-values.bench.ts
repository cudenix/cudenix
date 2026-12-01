import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

type Decoder = (value: string) => string;

type Subject = (name: string) => Decoder;

const FILES = [
	"src/utils/encodings/hex-values.ts",
	"src/utils/encodings/percent-decode.ts",
];

const LOOKUP = /HEX_VALUES\[(?<code>[^\]]+)\]/gu;

const ARITHMETIC =
	"const hexOf = (c) => { if (c >= 48 && c <= 57) { return c - 48; } const l = c | 32; return l >= 97 && l <= 102 ? l - 87 : -1; };";

const PARSE_INT =
	"const hexOf = (c) => { const v = Number.parseInt(String.fromCharCode(c), 16); return Number.isNaN(v) ? -1 : v; };";

const withHelper = (source: string, helper: string): string => {
	if (!source.includes("HEX_VALUES[")) {
		throw new Error("patch target not found: a HEX_VALUES lookup");
	}

	return `${helper}\n${source.replaceAll(LOOKUP, "hexOf($<code>)")}`;
};

const decoder = (name: string, helper?: string): BenchVariant<Subject> => ({
	decided: helper !== undefined,
	load: (root, copy) => {
		const source = sourceOf(root, FILES, "percentDecode");

		return instancesOf(
			helper === undefined ? source : withHelper(source, helper),
			copy,
		);
	},
	name,
});

const cycle = (values: readonly string[]): BenchScenario<string>["inputs"] => {
	const list = Array.from(
		{ length: 256 },
		(_, i) => values[i % values.length]!,
	);

	return () => list;
};

await runBench<Subject, string>({
	scenarios: [
		{
			inputs: cycle(["hello%20world", "a%2Fb", "50%25", "x%3Dy"]),
			name: "one ascii escape",
		},
		{
			inputs: cycle([
				"Jos%C3%A9",
				"Nu%C3%B1ez",
				"caf%C3%A9",
				"%C3%A9t%C3%A9",
			]),
			name: "short non-ascii",
		},
		{
			inputs: cycle([
				"analytics%3Dyes%26ads%3Dno%26personalization%3Dno",
				"Mar%C3%ADa%20Rodr%C3%ADguez%20de%20la%20Pe%C3%B1a",
			]),
			name: "long mixed",
		},
		{
			inputs: cycle(["100%zz", "50%", "%C0%80abc", "%ED%A0%80"]),
			name: "malformed",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "HEX_VALUES lookup inside percentDecode",
	variants: [
		decoder("current"),
		decoder("arithmetic hexOf", ARITHMETIC),
		decoder("Number.parseInt hexOf", PARSE_INT),
	],
});
