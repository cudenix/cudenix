import { type BenchScenario, instancesOf, patch, runBench, sourceOf } from "../../harness";

type Decoder = (value: string) => string;

type Subject = (name: string) => Decoder;

const FILES = ["src/utils/encodings/hex-values.ts", "src/utils/encodings/percent-decode.ts"];

const decoderSource = (root: string): string => sourceOf(root, FILES, "percentDecode");

const load =
	(make: (source: string) => string = (source) => source) =>
	(root: string, copy: string): Subject => {
		const source = make(decoderSource(root));

		return instancesOf(source, copy);
	};

const cycle = (values: readonly string[]): BenchScenario<string>["inputs"] => {
	const list = Array.from({ length: 256 }, (_, i) => values[i % values.length]!);

	return () => list;
};

await runBench<Subject, string>({
	scenarios: [
		{
			inputs: cycle([
				"user-42",
				"a8f5f167f44f4964e6c998dee827110c",
				"2026-11-26",
				"products",
			]),
			name: "no escape",
		},
		{ inputs: cycle(["hello%20world", "a%2Fb", "50%25", "x%3Dy"]), name: "one ascii escape" },
		{
			inputs: cycle(["Jos%C3%A9", "Nu%C3%B1ez", "caf%C3%A9", "%C3%A9t%C3%A9"]),
			name: "short non-ascii",
		},
		{
			inputs: cycle([
				"%E6%97%A5%E6%9C%AC%E8%AA%9E%E3%83%86%E3%82%AD%E3%82%B9%E3%83%88",
				"%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82",
				"%F0%9F%98%80%F0%9F%98%81",
			]),
			name: "fully encoded non-ascii",
		},
		{
			inputs: cycle([
				"analytics%3Dyes%26ads%3Dno%26personalization%3Dno",
				"https%3A%2F%2Fexample.com%2Fcallback%3Fstate%3Dabc123",
				"Mar%C3%ADa%20Rodr%C3%ADguez%20de%20la%20Pe%C3%B1a",
			]),
			name: "long mixed",
		},
		{ inputs: cycle(["100%zz", "50%", "%C0%80abc", "%ED%A0%80"]), name: "malformed" },
	],
	target: (create, scenario) => create(scenario.name),
	title: "percentDecode",
	variants: [
		{ load: load(), name: "current" },
		{
			decided: true,
			load: load((source) =>
				patch(source, [
					[
						"\nreturn percentDecode;",
						'\nreturn (value) => { if (value.indexOf("%") === -1) { return value; } try { return decodeURIComponent(value); } catch { return percentDecode(value); } };',
					],
				]),
			),
			name: "decodeURIComponent first",
		},
		{
			decided: true,
			load: load((source) => patch(source, [["if (isNative)", "if (false)"]])),
			name: "tolerant loop only",
		},
		{
			decided: true,
			load: load((source) =>
				patch(source, [
					[
						"if (i + 2 >= length) {\n      decoded += value.slice(i);\n      break;\n    }\n",
						"",
					],
				]),
			),
			name: "no length guard",
		},
		{
			decided: true,
			load: load((source) =>
				patch(source, [
					[
						'const nextPercentIndex = value.indexOf("%", i + 1);\n      if (nextPercentIndex === -1) {\n        decoded += value.slice(i);\n        break;\n      }\n      decoded += value.slice(i, nextPercentIndex);\n      i = nextPercentIndex;\n      continue;',
						'decoded += "%";\n      i++;\n      continue;',
					],
				]),
			),
			name: "one char from a broken escape",
		},
	],
});
