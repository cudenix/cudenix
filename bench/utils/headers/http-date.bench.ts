import { runBench, sourceOf, sourceVariant } from "../../harness";

type Subject = (name: string) => () => string;

const FILE = "src/utils/headers/http-date.ts";
const BATCH = 256;
const IMF_FIXDATE =
	/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u;
const CALLS = Array.from({ length: BATCH }, (_, i) => i);

await runBench<Subject, number>({
	check: (output) =>
		output === "IMF-fixdate"
			? undefined
			: `formatted ${Bun.inspect(output)}`,
	normalize: (output) =>
		typeof output === "string" && IMF_FIXDATE.test(output)
			? "IMF-fixdate"
			: output,
	scenarios: [{ inputs: () => CALLS, name: "per call" }],
	target: (create, scenario) => {
		const format = create(scenario.name);

		return () => format();
	},
	title: "httpDate",
	variants: [
		sourceVariant("current", (root) => sourceOf(root, FILE, "httpDate")),
		sourceVariant(
			"toUTCString per call",
			() => "return () => new Date().toUTCString();",
			{ decided: true },
		),
	],
});
