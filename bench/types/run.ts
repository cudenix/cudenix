import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
	checkIdentity,
	copyNoop,
	type FilesMeasurement,
	measureFiles,
	withWorkdir,
} from "./measure-types";

const args = process.argv.slice(2);
const rootArgument = args.find((arg) => !arg.startsWith("--"));
const baseArgument = args
	.find((arg) => arg.startsWith("--base="))
	?.slice("--base=".length);
const appsArgument = args
	.find((arg) => arg.startsWith("--apps="))
	?.slice("--apps=".length);
const identity = args.includes("--identity");

if (rootArgument === undefined) {
	throw new Error(
		"usage: bun bench/types/run.ts <root> [--base=<root>] [--identity] [--apps=<app>,<app>]",
	);
}

if (identity && baseArgument === undefined) {
	throw new Error("--identity needs --base=<root>");
}

const root = path.resolve(rootArgument);
const base =
	baseArgument === undefined ? undefined : path.resolve(baseArgument);
const appsDirectory = path.join(import.meta.dir, "apps");
const available = readdirSync(appsDirectory)
	.filter((file) => file.endsWith(".ts"))
	.map((file) => file.slice(0, -".ts".length))
	.toSorted();
const APPS = appsArgument?.split(",") ?? available;

for (const name of APPS) {
	if (!available.includes(name)) {
		throw new Error(`unknown app "${name}" (${available.join(", ")})`);
	}
}

const appFile = (name: string): string =>
	path.join(appsDirectory, `${name}.ts`);
const IDENTITY_APPS = available.filter((name) =>
	/^export interface Usages \{/mu.test(readFileSync(appFile(name), "utf8")),
);
const started = performance.now();

const measureRoot = async (
	target: string,
	workdir: string,
): Promise<Map<string, FilesMeasurement>> => {
	const results = new Map<string, FilesMeasurement>();

	for (const name of APPS) {
		results.set(
			name,
			await measureFiles(target, [appFile(name)], { workdir }),
		);
	}

	return results;
};

await withWorkdir(async (workdir) => {
	const current = await measureRoot(root, path.join(workdir, "current"));
	const previous =
		base === undefined
			? undefined
			: await measureRoot(base, path.join(workdir, "base"));

	console.log(`root: ${root}${base === undefined ? "" : `\nbase: ${base}`}`);
	console.table(
		APPS.map((name) => {
			const measurement = current.get(name);
			const before = previous?.get(name);
			const row: Record<string, number | string> = {
				app: name,
				floor: measurement?.floor ?? Number.NaN,
				marginal: measurement?.marginal ?? Number.NaN,
				total: measurement?.instantiations ?? Number.NaN,
			};

			if (before !== undefined && measurement !== undefined) {
				row["base marginal"] = before.marginal;
				row["base total"] = before.instantiations;
				row["Δ marginal"] = measurement.marginal - before.marginal;
				row["Δ total"] =
					measurement.instantiations - before.instantiations;
				row["×"] = (measurement.marginal / before.marginal).toFixed(3);
			}

			return row;
		}),
	);

	for (const [label, results] of [
		["root", current],
		["base", previous],
	] as const) {
		for (const [name, measurement] of results ?? []) {
			if (measurement.errors.length > 0) {
				console.error(
					`${label} ${name}:\n${measurement.errors.join("\n")}`,
				);
				process.exitCode = 1;
			}
		}
	}

	if (!identity || base === undefined) {
		return;
	}

	const rootSrc = path.join(root, "src");
	const noopSrc = path.join(workdir, "noop-src");
	const verdicts: Record<string, string>[] = [];

	await copyNoop(rootSrc, noopSrc);

	for (const name of IDENTITY_APPS.filter((app) => APPS.includes(app))) {
		const control = await checkIdentity(
			root,
			workdir,
			`control-${name}`,
			rootSrc,
			noopSrc,
			appFile(name),
		);
		const identical =
			control === "yes"
				? await checkIdentity(
						root,
						workdir,
						`base-${name}`,
						path.join(base, "src"),
						rootSrc,
						appFile(name),
					)
				: "untrusted";

		if (control !== "yes" || identical !== "yes") {
			process.exitCode = 1;
		}

		verdicts.push({ app: name, "base ≡ root": identical, control });
	}

	console.table(verdicts);
});

console.log(`done in ${((performance.now() - started) / 1000).toFixed(1)} s`);
