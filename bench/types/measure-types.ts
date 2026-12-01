import {
	cp,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export interface FilesMeasurement {
	errors: string[];
	floor: number;
	instantiations: number;
	marginal: number;
	marginalTypes: number;
	types: number;
}

export interface FilesOptions {
	floor?: false | string | undefined;
	src?: string;
	workdir: string;
}

export interface PatchBenchOptions {
	apps: string[];
	check?: boolean;
	checkApps?: string[];
	project?: boolean;
	root: string;
	variants: Record<string, string[]>;
}

export interface PatchBenchRow {
	apps: Record<string, FilesMeasurement>;
	failure?: string;
	identical: Record<string, string>;
	newProjectErrors: string[];
	project?: TypeMeasurement;
	variant: string;
}

export interface TypeBenchOptions {
	fixtures?: string;
	root: string;
	usages: string;
	variants: Record<string, string>;
}

export interface TypeMeasurement {
	checkTimeMs: number;
	errors: string[];
	exitCode: number;
	instantiations: number;
	memoryKb: number;
	output: string;
	types: number;
}

const IDENTITY = [
	"type Identical<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends (<T>() => T extends Right ? 1 : 2) ? true : false;",
	"type IsAny<T> = 0 extends 1 & T ? true : false;",
];

const CLONED = new Set([
	"bench",
	"package.json",
	"scripts",
	"src",
	"tests",
	"tsconfig.build.json",
	"tsconfig.json",
]);

const ERROR_LINE =
	/^(?<file>\S[^(]*)\((?<line>\d+),(?<column>\d+)\): error (?<code>TS\d+): (?<message>.*)$/u;

const IMPORT = /\b(?:from|import)\s+["'](?<specifier>[^"']+)["']/gu;

const tscBin = path.join(
	path.dirname(Bun.resolveSync("typescript/package.json", import.meta.dir)),
	"bin",
	"tsc",
);

const typeRoots = path.dirname(
	path.dirname(Bun.resolveSync("@types/bun/package.json", import.meta.dir)),
);

const toolModules = path.dirname(typeRoots);

const readNumber = (output: string, label: string): number => {
	const match = new RegExp(`^${label}:\\s+(?<value>[\\d.,]+)`, "mu").exec(
		output,
	);
	const value = match?.groups?.value;

	if (value === undefined) {
		throw new Error(`tsc printed no "${label}" diagnostic:\n${output}`);
	}

	return Number(value.replaceAll(",", ""));
};

const run = async (
	command: string[],
	cwd: string,
): Promise<{ code: number; output: string }> => {
	const child = Bun.spawn(command, {
		cwd,
		stderr: "pipe",
		stdin: "ignore",
		stdout: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	return { code, output: stdout + stderr };
};

const exists = async (file: string): Promise<boolean> => {
	try {
		await realpath(file);

		return true;
	} catch {
		return false;
	}
};

export const withWorkdir = async <Result>(
	task: (workdir: string) => Promise<Result>,
): Promise<Result> => {
	const workdir = await realpath(
		await mkdtemp(path.join(tmpdir(), "measure-types-")),
	);

	try {
		return await task(workdir);
	} finally {
		await rm(workdir, { force: true, recursive: true });
	}
};

export const ambientFiles = async (src: string): Promise<string[]> => {
	const entries = await readdir(src, {
		recursive: true,
		withFileTypes: true,
	});

	return entries
		.filter((entry) => entry.isFile() && entry.name.endsWith(".d.ts"))
		.map((entry) => path.join(entry.parentPath, entry.name))
		.toSorted();
};

const writeTsconfig = async (
	root: string,
	directory: string,
	include: string[],
	paths: Record<string, string[]>,
): Promise<void> => {
	await mkdir(directory, { recursive: true });
	await writeFile(
		path.join(directory, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				noUnusedLocals: false,
				noUnusedParameters: false,
				paths,
				typeRoots: [typeRoots],
			},
			exclude: [],
			extends: path.join(root, "tsconfig.json"),
			include,
		}),
	);
};

export const measureProject = async (
	directory: string,
): Promise<TypeMeasurement> => {
	const { code, output } = await run(
		[
			process.execPath,
			tscBin,
			"--project",
			directory,
			"--noEmit",
			"--extendedDiagnostics",
			"--singleThreaded",
		],
		directory,
	);

	return {
		checkTimeMs: readNumber(output, "Check time") * 1000,
		errors: output.split("\n").filter((line) => ERROR_LINE.test(line)),
		exitCode: code,
		instantiations: readNumber(output, "Instantiations"),
		memoryKb: readNumber(output, "Memory used"),
		output,
		types: readNumber(output, "Types"),
	};
};

const importedSpecifiers = async (files: string[]): Promise<string[]> => {
	const specifiers = new Set<string>();
	const seen = new Set<string>();
	const queue = [...files];

	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		if (seen.has(file)) {
			continue;
		}

		seen.add(file);

		const source = await readFile(file, "utf8");

		for (const match of source.matchAll(IMPORT)) {
			const specifier = match.groups?.specifier ?? "";

			if (specifier.startsWith(".")) {
				const resolved = path.resolve(path.dirname(file), specifier);

				queue.push(
					resolved.endsWith(".ts") ? resolved : `${resolved}.ts`,
				);
			} else if (/^@[\w-]*\//u.test(specifier)) {
				specifiers.add(specifier);
			}
		}
	}

	return [...specifiers].toSorted();
};

const srcPaths = (src: string): Record<string, string[]> => ({
	"@/*": [path.join(src, "*")],
});

const errorFile = (line: string): string =>
	ERROR_LINE.exec(line)?.groups?.file ?? line;

const appErrors = (
	errors: string[],
	directory: string,
	src: string,
): string[] =>
	errors.filter(
		(line) =>
			!path.resolve(directory, errorFile(line)).startsWith(`${src}/`),
	);

export const measureFiles = async (
	root: string,
	files: string[],
	{ floor, src = path.join(root, "src"), workdir }: FilesOptions,
): Promise<FilesMeasurement> => {
	const key = Bun.hash(files.join("\n")).toString(36);
	const appDirectory = path.join(workdir, `app-${key}`);
	const ambient = await ambientFiles(src);

	await writeTsconfig(
		root,
		appDirectory,
		[...files, ...ambient],
		srcPaths(src),
	);

	const app = await measureProject(appDirectory);
	let floorMeasurement = { instantiations: 0, types: 0 };

	if (floor !== false) {
		const floorDirectory = path.join(workdir, `floor-${key}`);
		let floorFile = floor;

		if (floorFile === undefined) {
			const specifiers = await importedSpecifiers(files);

			floorFile = path.join(floorDirectory, "floor.ts");
			await mkdir(floorDirectory, { recursive: true });
			await writeFile(
				floorFile,
				`${specifiers.map((specifier) => `import "${specifier}";`).join("\n")}\nexport {};\n`,
			);
		}

		await writeTsconfig(
			root,
			floorDirectory,
			[floorFile, ...ambient],
			srcPaths(src),
		);
		floorMeasurement = await measureProject(floorDirectory);
	}

	return {
		errors: appErrors(app.errors, appDirectory, src),
		floor: floorMeasurement.instantiations,
		instantiations: app.instantiations,
		marginal: app.instantiations - floorMeasurement.instantiations,
		marginalTypes: app.types - floorMeasurement.types,
		types: app.types,
	};
};

export const runTypeBench = async ({
	fixtures = "",
	root: rootArgument,
	usages,
	variants,
}: TypeBenchOptions): Promise<Record<string, TypeMeasurement>> => {
	const root = path.resolve(rootArgument);
	const src = path.join(root, "src");
	const check = process.argv.includes("--check");
	const names = Object.keys(variants);
	const results: Record<string, TypeMeasurement> = {};

	await withWorkdir(async (workdir) => {
		const ambient = await ambientFiles(src);

		const measureSource = async (
			name: string,
			source: string,
		): Promise<TypeMeasurement> => {
			const directory = path.join(workdir, name);

			await writeTsconfig(
				root,
				directory,
				["./*.ts", ...ambient],
				srcPaths(src),
			);
			await writeFile(
				path.join(directory, "bench.ts"),
				`${source}\nexport {};\n`,
			);

			const measurement = await measureProject(directory);

			return {
				...measurement,
				errors: measurement.errors.filter((line) =>
					/(?:^|\/)bench\.ts\(/u.test(line),
				),
			};
		};

		const floor = await measureSource("floor", fixtures);

		for (const name of names) {
			const measurement = await measureSource(
				name,
				`${fixtures}\n${variants[name] ?? ""}\n${usages}`,
			);

			if (measurement.errors.length > 0) {
				throw new Error(
					`${name} does not typecheck:\n${measurement.errors.join("\n")}`,
				);
			}

			results[name] = {
				...measurement,
				instantiations:
					measurement.instantiations - floor.instantiations,
				types: measurement.types - floor.types,
			};
		}

		if (!check) {
			return;
		}

		if (variants.current === undefined) {
			throw new Error("--check needs a variant named current");
		}

		const compare = (
			left: string,
			right: string,
			label: string,
		): Promise<TypeMeasurement> =>
			measureSource(
				`check-${label}`,
				[
					fixtures,
					...IDENTITY,
					`namespace Left {\n${variants[left] ?? ""}\n${usages}\n}`,
					`namespace Right {\n${variants[right] ?? ""}\n${usages}\n}`,
					"export const identical: Identical<Left.Usages, Right.Usages> = true;",
					"export const anyLeft: IsAny<Left.Usages> = false;",
					`export const negative: Identical<Left.Usages, Right.Usages & { readonly "~negative": 1 }> = false;`,
				].join("\n"),
			);

		const control = await compare("current", "current", "control");

		if (control.errors.length > 0) {
			throw new Error(
				`no-op control reads different: Usages holds a type that is not comparable across namespaces (a generic interface declared in the variant, e.g. a Module instance); export its type arguments with infer instead:\n${control.errors.join("\n")}`,
			);
		}

		for (const [index, name] of names.entries()) {
			if (name !== "current") {
				const measurement = await compare(
					"current",
					name,
					`variant-${index}`,
				);

				if (measurement.errors.length > 0) {
					throw new Error(
						`${name} resolves to a different type than current:\n${measurement.errors.join("\n")}`,
					);
				}
			}
		}
	});

	const current = results.current?.instantiations;

	console.table(
		names.map((name) => ({
			instantiations: results[name]?.instantiations,
			types: results[name]?.types,
			variant: name,
			"vs current":
				current === undefined
					? ""
					: ((results[name]?.instantiations ?? 0) / current).toFixed(
							3,
						),
		})),
	);

	return results;
};

const stripLevel = async (patchFile: string): Promise<number> => {
	const target = /^\+\+\+ (?<target>\S+)/mu.exec(
		await readFile(patchFile, "utf8"),
	)?.groups?.target;

	if (target === undefined) {
		throw new Error(`${patchFile} has no +++ header`);
	}

	const index = target.split("/").findIndex((part) => CLONED.has(part));

	if (index === -1) {
		throw new Error(
			`${patchFile}: cannot find a cloned entry in ${target}`,
		);
	}

	return index;
};

const cloneRoot = async (
	root: string,
	target: string,
	patches: string[],
): Promise<void> => {
	await mkdir(target, { recursive: true });

	const entries = new Set(await readdir(root));

	for (const entry of CLONED) {
		if (entries.has(entry)) {
			const from = path.join(root, entry);
			const cloned = await run(
				["cp", "-Rc", from, path.join(target, entry)],
				target,
			);

			if (cloned.code !== 0) {
				await cp(from, path.join(target, entry), { recursive: true });
			}
		}
	}

	const rootModules = path.join(root, "node_modules");

	await symlink(
		(await exists(rootModules)) ? rootModules : toolModules,
		path.join(target, "node_modules"),
	);

	for (const patchFile of patches) {
		const { code, output } = await run(
			[
				"patch",
				`-p${await stripLevel(patchFile)}`,
				"--batch",
				"--forward",
				"-s",
				"-i",
				patchFile,
			],
			target,
		);

		if (code !== 0) {
			throw new Error(`${patchFile} does not apply:\n${output}`);
		}
	}
};

const rewriteAlias = async (
	directory: string,
	alias: string,
): Promise<void> => {
	const entries = await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	});

	for (const entry of entries) {
		if (entry.isFile() && entry.name.endsWith(".ts")) {
			const file = path.join(entry.parentPath, entry.name);
			const source = await readFile(file, "utf8");

			await writeFile(file, source.replaceAll(`"@/`, `"${alias}/`));
		}
	}
};

const relativeError = (line: string): string =>
	line.replace(/^.*?\/?(?<entry>(?:src|tests|bench|scripts)\/)/u, "$<entry>");

const errorKey = (line: string): string => {
	const groups = ERROR_LINE.exec(relativeError(line))?.groups;

	return groups === undefined
		? line
		: `${groups.file} ${groups.code} ${groups.message}`;
};

const appLabels = (apps: string[]): Map<string, string> => {
	const names = apps.map((app) => path.basename(app, ".ts"));

	return new Map(
		apps.map((app, index) => {
			const name = names[index] ?? app;

			return [
				app,
				names.indexOf(name) === names.lastIndexOf(name)
					? name
					: `${path.basename(path.dirname(app))}/${name}`,
			];
		}),
	);
};

export const usageKeys = async (app: string): Promise<string[]> => {
	const source = await readFile(app, "utf8");
	const body = /^export interface Usages \{(?<body>[\s\S]*?)\n\}/mu.exec(
		source,
	)?.groups?.body;

	if (body === undefined) {
		throw new Error(`${app} must export "interface Usages { ... }"`);
	}

	return [...body.matchAll(/^\t(?<key>\w+):/gmu)].map(
		(match) => match.groups?.key ?? "",
	);
};

export const copyNoop = async (src: string, target: string): Promise<void> => {
	await cp(src, target, { recursive: true });

	const files = await readdir(target, { recursive: true });
	const [first] = files
		.filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
		.toSorted();

	if (first === undefined) {
		throw new Error(`${src} has no .ts file for the no-op control`);
	}

	const file = path.join(target, first);

	await writeFile(file, `${await readFile(file, "utf8")}\n`);
};

export const checkIdentity = async (
	root: string,
	workdir: string,
	name: string,
	leftSrc: string,
	rightSrc: string,
	app: string,
): Promise<string> => {
	const directory = path.join(
		workdir,
		`check-${name}-${Bun.hash(app).toString(36)}`,
	);
	const keys = await usageKeys(app);
	const ambient: string[] = [];

	for (const [side, src] of [
		["left", leftSrc],
		["right", rightSrc],
	] as const) {
		await cp(src, path.join(directory, side, "src"), { recursive: true });
		await cp(path.dirname(app), path.join(directory, side, "apps"), {
			recursive: true,
		});
		await rewriteAlias(path.join(directory, side), `@${side}`);
		ambient.push(
			...(await ambientFiles(path.join(directory, side, "src"))),
		);
	}

	const header = [
		...IDENTITY,
		`import type { Usages as Left } from "./left/apps/${path.basename(app, ".ts")}";`,
		`import type { Usages as Right } from "./right/apps/${path.basename(app, ".ts")}";`,
	];
	const lines = [
		...header,
		...keys.map(
			(key) =>
				`export const ${key}: [Identical<Left["${key}"], Right["${key}"]>, IsAny<Left["${key}"]>, IsAny<Right["${key}"]>] = [true, false, false];`,
		),
		"export const whole: Identical<Left, Right> = true;",
		`export const negative: Identical<Left, Right & { readonly "~negative": 1 }> = false;`,
	];

	await writeFile(path.join(directory, "check.ts"), `${lines.join("\n")}\n`);
	await writeTsconfig(
		root,
		directory,
		[path.join(directory, "check.ts"), ...ambient],
		{
			"@left/*": [path.join(directory, "left/src/*")],
			"@right/*": [path.join(directory, "right/src/*")],
		},
	);

	const { errors } = await measureProject(directory);

	if (
		errors.some(
			(line) =>
				!line.startsWith("check.ts(") &&
				/(?:^|\/)apps\/[\w-]+\.ts\(/u.test(line),
		)
	) {
		return "app does not compile";
	}

	const failing = errors
		.filter((line) => line.startsWith("check.ts("))
		.map((line) => {
			const index =
				Number(ERROR_LINE.exec(line)?.groups?.line) - header.length - 1;

			return (
				keys[index] ??
				(index === keys.length ? "whole" : "negative control broken")
			);
		});

	return failing.length === 0
		? "yes"
		: `NO (${[...new Set(failing)].join(", ")})`;
};

const printPatchRows = (rows: PatchBenchRow[]): void => {
	const [base] = rows;

	console.table(
		rows.map((row) => {
			const table: Record<string, number | string> = {
				variant: row.variant,
			};

			if (row.failure !== undefined) {
				table.failure = row.failure.slice(0, 120);

				return table;
			}

			for (const [app, measurement] of Object.entries(row.apps)) {
				table[`${app} total`] = measurement.instantiations;
				table[`${app} marginal`] = measurement.marginal;
				table[`${app} ×`] = (
					measurement.marginal /
					(base?.apps[app]?.marginal ?? Number.NaN)
				).toFixed(3);

				if (measurement.errors.length > 0) {
					table[`${app} errors`] = measurement.errors.length;
				}
			}

			if (row.project) {
				table.project = row.project.instantiations;
				table["project errors"] = row.project.errors.length;
				table["new errors"] = row.newProjectErrors.length;
			}

			for (const [app, verdict] of Object.entries(row.identical)) {
				table[`${app} identical`] = verdict;
			}

			return table;
		}),
	);

	for (const row of rows) {
		for (const [app, measurement] of Object.entries(row.apps)) {
			if (measurement.errors.length > 0) {
				console.error(
					`${row.variant} ${app}:\n${measurement.errors.join("\n")}`,
				);
			}
		}

		if (row.newProjectErrors.length > 0) {
			console.error(
				`${row.variant} new project errors:\n${row.newProjectErrors.join("\n")}`,
			);
		}
	}
};

export const runPatchBench = async ({
	apps,
	check = process.argv.includes("--check"),
	checkApps = apps,
	project = process.argv.includes("--project"),
	root: rootArgument,
	variants,
}: PatchBenchOptions): Promise<PatchBenchRow[]> =>
	withWorkdir(async (workdir) => {
		const root = path.resolve(rootArgument);
		const rows: PatchBenchRow[] = [];
		const labels = appLabels([...new Set([...apps, ...checkApps])]);
		const currentSrc = path.join(workdir, "current", "src");
		const currentErrors = new Set<string>();

		for (const [name, patches] of Object.entries({
			current: [],
			...variants,
		})) {
			const clone = path.join(workdir, name);
			const row: PatchBenchRow = {
				apps: {},
				identical: {},
				newProjectErrors: [],
				variant: name,
			};

			try {
				await cloneRoot(root, clone, patches);
			} catch (error) {
				if (name === "current") {
					throw error;
				}

				row.failure = (error as Error).message
					.split("\n")
					.slice(0, 3)
					.join(" ");
				rows.push(row);
				continue;
			}

			for (const app of apps) {
				row.apps[labels.get(app) ?? app] = await measureFiles(
					clone,
					[app],
					{
						src: path.join(clone, "src"),
						workdir: path.join(workdir, `${name}-measure`),
					},
				);
			}

			if (project) {
				row.project = await measureProject(clone);

				for (const line of row.project.errors) {
					if (name === "current") {
						currentErrors.add(errorKey(line));
					} else if (!currentErrors.has(errorKey(line))) {
						row.newProjectErrors.push(relativeError(line));
					}
				}
			}

			if (check) {
				for (const app of checkApps) {
					const label = labels.get(app) ?? app;

					if (name === "current") {
						const noop = path.join(workdir, "noop-src");

						await rm(noop, { force: true, recursive: true });
						await copyNoop(currentSrc, noop);

						const control = await checkIdentity(
							root,
							workdir,
							"control",
							currentSrc,
							noop,
							app,
						);

						if (control !== "yes") {
							throw new Error(
								`no-op control on ${label} reads "${control}": the identity check is not trustworthy`,
							);
						}

						row.identical[label] = "control yes";
					} else {
						row.identical[label] = await checkIdentity(
							root,
							workdir,
							name,
							currentSrc,
							path.join(clone, "src"),
							app,
						);
					}
				}
			}

			rows.push(row);
			await rm(path.join(workdir, `${name}-measure`), {
				force: true,
				recursive: true,
			});
		}

		printPatchRows(rows);

		return rows;
	});

if (import.meta.main) {
	const args = process.argv.slice(2);
	const [root, ...files] = args.filter((arg) => !arg.startsWith("--"));
	const floorArgument = args.find((arg) => arg.startsWith("--floor="));

	if (root === undefined || files.length === 0) {
		throw new Error(
			"usage: bun bench/types/measure-types.ts <root> <app.ts>... [--floor=<file>|--no-floor]",
		);
	}

	let floor: false | string | undefined;

	if (args.includes("--no-floor")) {
		floor = false;
	} else if (floorArgument !== undefined) {
		floor = path.resolve(floorArgument.slice("--floor=".length));
	}

	const measurement = await withWorkdir((workdir) =>
		measureFiles(
			path.resolve(root),
			files.map((file) => path.resolve(file)),
			{ floor, workdir },
		),
	);

	console.log(JSON.stringify(measurement));

	if (measurement.errors.length > 0) {
		console.error(measurement.errors.join("\n"));
		process.exitCode = 1;
	}
}
