import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Check = (literal: string) => boolean;

type Subject = (name: string) => Check;

const FILE = "src/utils/paths/encode-path-literal.ts";

const CHAR_LOOP = `return (literal) => {
	for (let i = 0; i < literal.length; i++) {
		const charCode = literal.charCodeAt(i);
		if (charCode < 33 || charCode > 126 || charCode === 34 || charCode === 35 || charCode === 60 || charCode === 62 || charCode === 63 || charCode === 94 || charCode === 96 || charCode === 123 || charCode === 125) {
			return true;
		}
	}
	return false;
};`;

const segments = (
	make: (i: number) => string,
): BenchScenario<string>["inputs"] => {
	const list = Array.from({ length: 256 }, (_, i) => make(i));

	return () => list;
};

await runBench<Subject, string>({
	scenarios: [
		{ inputs: segments((i) => `users${i % 7}`), name: "short ascii" },
		{
			inputs: segments((i) => `organization-settings-${i % 7}-members`),
			name: "long ascii",
		},
		{
			inputs: segments((i) => `caf${i % 2 ? "é" : "e"}`),
			name: "non-ascii",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "needsPathEncoding",
	variants: [
		sourceVariant("current", (root) =>
			sourceOf(root, FILE, "needsPathEncoding"),
		),
		sourceVariant("char code loop", () => CHAR_LOOP, { decided: true }),
		sourceVariant(
			"RegExp test without u",
			() =>
				'const SYNTAX = /[^!-~]|["#<>?^`{}]/;\nreturn (literal) => SYNTAX.test(literal);',
			{ decided: true },
		),
	],
});
