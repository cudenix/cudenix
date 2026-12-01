import path from "node:path";

import { $, Glob } from "bun";

interface Coverage {
	functionsFound: number;
	functionsHit: number;
	linesFound: number;
	linesHit: number;
}

const COVERAGE_DIR = "node_modules/.cache/coverage";
const LCOV = path.join(COVERAGE_DIR, "lcov.info");

const transpiler = new Bun.Transpiler({ loader: "ts" });

const percent = (hit: number, found: number): string =>
	found === 0 ? "100.00" : ((hit / found) * 100).toFixed(2);

const parseRecord = (record: string): [string, Coverage] | undefined => {
	const fields = new Map<string, string>();

	for (const line of record.split("\n")) {
		const separator = line.indexOf(":");

		if (separator > 0) {
			fields.set(line.slice(0, separator), line.slice(separator + 1));
		}
	}

	const file = fields.get("SF");

	if (file === undefined) {
		return undefined;
	}

	return [
		path.relative(".", file),
		{
			functionsFound: Number(fields.get("FNF") ?? 0),
			functionsHit: Number(fields.get("FNH") ?? 0),
			linesFound: Number(fields.get("LF") ?? 0),
			linesHit: Number(fields.get("LH") ?? 0),
		},
	];
};

const readLcov = async (): Promise<Map<string, Coverage>> => {
	const file = Bun.file(LCOV);

	if (!(await file.exists())) {
		return new Map();
	}

	const text = await file.text();

	return new Map(
		text.split("end_of_record").flatMap((record) => {
			const entry = parseRecord(record);

			return entry ? [entry] : [];
		}),
	);
};

const hasRuntimeCode = async (file: string): Promise<boolean> => {
	const source = await Bun.file(file).text();

	return transpiler.transformSync(source).trim() !== "";
};

const describe = (file: string, coverage: Coverage | undefined): string => {
	if (!coverage) {
		return `${file}: missing from coverage`;
	}

	const lines = percent(coverage.linesHit, coverage.linesFound);
	const functions = percent(coverage.functionsHit, coverage.functionsFound);

	return `${file}: lines ${lines}%, functions ${functions}%`;
};

const isComplete = (coverage: Coverage | undefined): boolean =>
	coverage !== undefined &&
	coverage.linesHit === coverage.linesFound &&
	coverage.functionsHit === coverage.functionsFound;

await $`rm -rf ${COVERAGE_DIR}`;

const tests =
	await $`bun test --coverage --coverage-reporter=lcov --coverage-reporter=text --coverage-dir=${COVERAGE_DIR}`.nothrow();

const sources = await Array.fromAsync(new Glob("src/**/*.ts").scan("."));
const candidates = sources.filter((file) => !file.endsWith(".d.ts")).toSorted();
const runtimeFlags = await Promise.all(
	candidates.map(async (file) => hasRuntimeCode(file)),
);
const coverage = await readLcov();

const incomplete = candidates.flatMap((file, index) => {
	const entry = coverage.get(file);

	return runtimeFlags[index] === true && !isComplete(entry)
		? [describe(file, entry)]
		: [];
});

if (incomplete.length > 0) {
	process.stderr.write(
		`\nsrc files below 100% line and function coverage:\n${incomplete.map((line) => `  ${line}\n`).join("")}`,
	);
}

if (tests.exitCode !== 0) {
	process.stderr.write(
		`\nbun test failed with exit code ${tests.exitCode}\n`,
	);
}

if (incomplete.length > 0 || tests.exitCode !== 0) {
	process.exit(1);
}
