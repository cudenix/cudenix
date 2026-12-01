import {
	type BenchScenario,
	patch,
	type Replacement,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Pairs = readonly (readonly [method: "append" | "set", string, string])[];

type Stage = (pairs: Pairs) => string;

type Subject = (name: string) => Stage;

const FILE = "src/utils/headers/staged-headers.ts";
const BATCH = 256;
const STAGE = `(pairs) => {
	const headers = new StagedHeaders();
	for (let i = 0; i < pairs.length; i++) {
		const pair = pairs[i];
		headers[pair[0]](pair[1], pair[2]);
	}
	const { fieldNames, fieldValues } = headers;
	let length = 0;
	for (let i = 0; i < fieldNames.length; i++) {
		length += fieldNames[i].length + fieldValues[i].length;
	}
	return \`\${String(length)} \${headers.get("vary") ?? ""}\`;
}`;

const NO_LOWERCASE_PATH: readonly Replacement[] = [
	["if (LOWERCASE_NAME_REGEXP.test(text))\n    return text;\n", ""],
];

const VALUE_REGEXP: readonly Replacement[] = [
	["if (text.length > 16)", "if (true)"],
];

const EDGE_REGEXP: readonly Replacement[] = [
	[
		"text = trimEdges(text);",
		String.raw`text = text.replaceAll(/^[\t\n\r ]+|[\t\n\r ]+$/gu, "");`,
	],
];

const VALUE_LOOP: readonly Replacement[] = [
	["if (text.length > 16)", "if (false)"],
];

const NATIVE = patch(STAGE, [
	["new StagedHeaders()", "new Headers()"],
	[
		"const { fieldNames, fieldValues } = headers;\n\tlet length = 0;\n\tfor (let i = 0; i < fieldNames.length; i++) {\n\t\tlength += fieldNames[i].length + fieldValues[i].length;\n\t}",
		"let length = 0;\n\theaders.forEach((value, name) => {\n\t\tlength += name.length + value.length;\n\t});",
	],
]);

const pairs = (value: Pairs): BenchScenario<Pairs>["inputs"] => {
	const list = Array.from({ length: BATCH }, () => value);

	return () => list;
};

const expected = (value: Pairs): string => {
	const headers = new Headers();
	let length = 0;

	for (const [method, name, text] of value) {
		headers[method](name, text);
	}

	for (const [name, text] of headers) {
		length += name.length + text.length;
	}

	return `${String(length)} ${headers.get("vary") ?? ""}`;
};

const SCENARIOS: readonly ({ value: Pairs } & BenchScenario<Pairs>)[] = (
	[
		["single", [["set", "x-request-id", "abc"]]],
		[
			"cors",
			[
				["append", "vary", "Origin"],
				["set", "access-control-allow-origin", "https://example.com"],
				["set", "access-control-allow-credentials", "true"],
				[
					"set",
					"access-control-expose-headers",
					"x-request-id, x-total",
				],
			],
		],
		[
			"mixed case",
			[
				["set", "Content-Type", "application/json"],
				["set", "X-Request-Id", " abc "],
				["append", "Vary", "Accept-Encoding"],
			],
		],
		[
			"set-cookie",
			[
				["append", "set-cookie", "a=1; Path=/"],
				["append", "set-cookie", "b=2; Path=/"],
				["set", "cache-control", "no-store"],
			],
		],
	] as const
).map(([name, value]) => ({ inputs: pairs(value), name, value }));

await runBench<Subject, Pairs>({
	check: (output, scenario) => {
		const want = expected(
			SCENARIOS.find(({ name }) => name === scenario.name)!.value,
		);

		return output === want
			? undefined
			: `${Bun.inspect(output)} instead of ${Bun.inspect(want)}`;
	},
	scenarios: SCENARIOS,
	target: (create, scenario) => create(scenario.name),
	title: "StagedHeaders",
	variants: [
		sourceVariant("current", (root) => sourceOf(root, FILE, STAGE)),
		sourceVariant("no lowercase path", (root) =>
			patch(sourceOf(root, FILE, STAGE), NO_LOWERCASE_PATH),
		),
		sourceVariant("value regexp", (root) =>
			patch(sourceOf(root, FILE, STAGE), VALUE_REGEXP),
		),
		sourceVariant("value loop", (root) =>
			patch(sourceOf(root, FILE, STAGE), VALUE_LOOP),
		),
		sourceVariant(
			"edge RegExp",
			(root) => patch(sourceOf(root, FILE, STAGE), EDGE_REGEXP),
			{ decided: true },
		),
		sourceVariant("native headers", () => `return ${NATIVE};`, {
			decided: true,
		}),
	],
});
