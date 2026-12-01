import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Select = (header: string) => string | undefined;

type Subject = (name: string) => Select;

const FILE = "src/utils/headers/select-encoding.ts";
const BATCH = 256;
const CANDIDATES = ["zstd", "br", "gzip"] as const;
const SELECT = "(header) => selectEncoding(header, candidates)";

const SPLIT_TRIM = String.raw`const QUALITY = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;
const selectEncoding = (header, candidates) => {
	const qualities = [];
	for (let i = 0; i < candidates.length; i++) {
		qualities.push(-1);
	}
	let wildcard = -1;
	const members = header.split(",");
	for (let i = 0; i < members.length; i++) {
		const parts = members[i].split(";");
		const name = parts[0].trim().toLowerCase();
		if (name === "") {
			continue;
		}
		let quality = 1;
		for (let j = 1; j < parts.length; j++) {
			const parameter = parts[j].trim();
			if (parameter.length >= 2 && (parameter[0] === "q" || parameter[0] === "Q") && parameter[1] === "=") {
				const value = parameter.slice(2);
				quality = QUALITY.test(value) ? Number(value) : -1;
			}
		}
		if (quality < 0) {
			continue;
		}
		if (name === "*") {
			wildcard = quality;
			continue;
		}
		const index = candidates.indexOf(name);
		if (index !== -1) {
			qualities[index] = quality;
		}
	}
	let best;
	let bestQuality = 0;
	for (let i = 0; i < candidates.length; i++) {
		const quality = qualities[i] === -1 ? wildcard : qualities[i];
		if (quality > bestQuality) {
			best = candidates[i];
			bestQuality = quality;
		}
	}
	return best;
};`;

const headers = (
	values: readonly string[],
): BenchScenario<string>["inputs"] => {
	const list = Array.from(
		{ length: BATCH },
		(_, i) => values[i % values.length]!,
	);

	return () => list;
};

await runBench<Subject, string>({
	check: (output) =>
		output === undefined || CANDIDATES.includes(output as "br")
			? undefined
			: `selected ${Bun.inspect(output)}`,
	scenarios: [
		{ inputs: headers(["gzip, deflate, br, zstd"]), name: "Chrome" },
		{ inputs: headers(["gzip, deflate, br"]), name: "Safari" },
		{
			inputs: headers(["deflate, gzip, br, zstd"]),
			name: "curl --compressed",
		},
		{ inputs: headers(["gzip"]), name: "gzip only" },
		{
			inputs: headers([
				"br;q=0.8, gzip;q=1, *;q=0",
				"gzip;q=0.5, zstd;q=0.9",
				"zstd;q=0, br;q=0.4, gzip",
				"GZIP;Q=0.5, br;q=0.6",
			]),
			name: "q-values",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "selectEncoding",
	variants: [
		sourceVariant(
			"current",
			(root) => sourceOf(root, FILE, SELECT, ["candidates"]),
			{ scope: { candidates: CANDIDATES } },
		),
		sourceVariant(
			"split + trim",
			() =>
				`const { candidates } = dependencies;\n${SPLIT_TRIM}\nreturn ${SELECT};`,
			{ scope: { candidates: CANDIDATES } },
		),
	],
});
