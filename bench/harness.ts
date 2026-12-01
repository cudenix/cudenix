import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Bench } from "tinybench";

export type BenchFunction<Input> = (input: Input) => unknown;

export interface BenchScenario<Input> {
	inputs: (mode: string) => readonly Input[];
	readonly modes?: readonly string[];
	readonly name: string;
}

export interface BenchVariant<Subject> {
	readonly decided?: boolean | undefined;
	load: (root: string, copy: string) => Promise<Subject> | Subject;
	readonly name: string;
	root?: () => string;
}

export type ListenAddress =
	| { readonly hostname: "127.0.0.1"; readonly port: 0 }
	| { readonly unix: string };

export type Replacement = readonly [from: string, to: string];

interface BenchNetwork {
	readonly modes: readonly string[];
	readonly tcp?: boolean;
}

interface BenchSpec<Subject, Input> {
	readonly async?: boolean;
	check?: (
		output: unknown,
		scenario: BenchScenario<Input>,
		mode: string,
	) => string | undefined;
	cold?: (
		load: () => Promise<Subject>,
	) => Promise<Readonly<Record<string, number>>>;
	coldFingerprint?: (subject: Subject) => unknown;
	readonly iterations?: number | undefined;
	readonly modes?: readonly string[];
	readonly network?: BenchNetwork;
	normalize?: (
		output: unknown,
		scenario: BenchScenario<Input>,
		variant: string,
	) => unknown;
	readonly scenarios: readonly BenchScenario<Input>[];
	target?: (
		subject: Subject,
		scenario: BenchScenario<Input>,
		mode: string,
	) => BenchFunction<Input> | undefined;
	readonly tie?: number;
	readonly time?: number | undefined;
	readonly title: string;
	readonly variants: readonly BenchVariant<Subject>[];
	readonly warmupIterations?: number | undefined;
	readonly warmupTime?: number | undefined;
}

interface ChildOutput {
	readonly fingerprint?: unknown;
	readonly results: Readonly<Record<string, number>>;
}

interface Loopback {
	readonly degraded: boolean;
	readonly milliseconds: number;
}

interface Measured {
	readonly fingerprints: Map<string, unknown[]>;
	readonly forward: Map<string, number[]>;
	readonly ratios: Map<string, Map<string, number[]>>;
	readonly reverse: Map<string, number[]>;
	readonly values: Map<string, Map<string, number[]>>;
}

interface Pass<Subject> {
	readonly label: string;
	readonly mode: string;
	readonly only: readonly string[] | undefined;
	readonly variants: readonly PreparedVariant<Subject>[];
}

interface Prepared<Subject> {
	readonly cold: readonly PreparedVariant<Subject>[];
	readonly hot: readonly PreparedVariant<Subject>[];
}

interface PreparedVariant<Subject> {
	readonly informative?: boolean;
	load: () => Promise<Subject>;
	readonly name: string;
}

interface Probed<Subject> {
	readonly participants: readonly PreparedVariant<Subject>[];
	readonly passes: readonly Pass<Subject>[];
}

interface Row {
	readonly control: string;
	readonly mode: string;
	readonly range: string;
	readonly ratio: number | undefined;
	readonly scenario: string;
	readonly value: number | undefined;
	readonly variant: string;
	readonly verdict: string;
}

type Transport = "tcp" | "unix";

interface Verified {
	readonly mismatched: Set<string>;
	readonly problems: string[];
}

const CONTROL = "current (copy)";
const CONTROL_TOLERANCE = 0.03;
const COLD_CONTROL_HALF_WIDTH = 0.05;
const COLD_INFORMATIVE_MS = 0.1;
const CURRENT = "current";
const CURRENT_ROOT = "current (root)";
const NO_OP_COPY = "no-op copy";
const BASE = "base";
const COLD = "cold";
const HOT = "hot";
const TIE = 1 - CONTROL_TOLERANCE;
const REGRESSION = 1 / 0.95;
const NOT_RUN = "n/a (does not run this scenario)";
const NOT_EQUIVALENT = "no verdict (not equivalent)";
const NOT_CHECKED =
	"cold equivalence (after measuring): not checked, the bench has no coldFingerprint";
const ANY = "*";
const CHILD_TIMEOUT_SECONDS = 180;
const ROUNDS = 9;
const ITERATIONS = 64;
const WARMUP_ITERATIONS = 16;
const COLD_SAMPLES = 31;
const RESAMPLES = 2000;
const LOOPBACK_BYTES = 16_384;
const LOOPBACK_DEGRADED_MS = 50;
const RESERVED = new Set([BASE, CONTROL, CURRENT_ROOT, NO_OP_COPY, "original"]);
const PARENT_ONLY = new Set(["json", "modes", "rounds", "samples"]);
const WORKSPACE = "CUDENIX_BENCH_WORKSPACE";

export const currentRoot = path.resolve(import.meta.dir, "..");

export const argument = (name: string): string | undefined => {
	const prefix = `--${name}=`;

	return process.argv
		.find((value) => value.startsWith(prefix))
		?.slice(prefix.length);
};

export const flag = (name: string): boolean =>
	process.argv.includes(`--${name}`);

const median = (values: Iterable<number>): number => {
	const sorted = [...values].toSorted((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);

	return sorted.length % 2 === 0
		? (sorted[middle - 1]! + sorted[middle]!) / 2
		: sorted[middle]!;
};

const workspace = (): string => {
	const existing = process.env[WORKSPACE];

	if (existing !== undefined) {
		return existing;
	}

	const created = mkdtempSync(path.join(tmpdir(), "cudenix-bench-"));

	process.env[WORKSPACE] = created;
	process.on("exit", () => {
		rmSync(created, { force: true, recursive: true });
	});

	return created;
};

const transport = (): Transport => {
	const value = argument("transport") ?? "unix";

	if (value !== "tcp" && value !== "unix") {
		throw new Error(`--transport must be tcp or unix, got "${value}"`);
	}

	return value;
};

let sockets = 0;

export const listenAddress = (kind: Transport = transport()): ListenAddress =>
	kind === "tcp"
		? { hostname: "127.0.0.1", port: 0 }
		: {
				unix: path.join(
					workspace(),
					`${process.pid}-${String(++sockets)}.sock`,
				),
			};

const unixPath = (server: Bun.Server<unknown>): string | undefined =>
	server.port === undefined ? server.url.pathname : undefined;

export const httpFetch = async (
	server: Bun.Server<unknown>,
	pathname: string,
	init?: RequestInit,
): Promise<Response> => {
	const unix = unixPath(server);

	return unix === undefined
		? fetch(`http://127.0.0.1:${String(server.port)}${pathname}`, init)
		: fetch(`http://localhost${pathname}`, { ...init, unix });
};

const HTTP_DATE =
	/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/u;

// a Date header can tick to the next second between two compared responses, so equivalence keeps only that it is a valid HTTP date
export const sortedHeaders = (headers: Headers): [string, string][] =>
	[...headers]
		.map(([name, value]): [string, string] =>
			name === "date" && HTTP_DATE.test(value)
				? [name, "<http date>"]
				: [name, value],
		)
		.toSorted(([left], [right]) => left.localeCompare(right));

export const socketUrl = (
	server: Bun.Server<unknown>,
	pathname: string,
): string => {
	const unix = unixPath(server);

	return unix === undefined
		? `ws://127.0.0.1:${String(server.port)}${pathname}`
		: `ws+unix://${unix}:${pathname}`;
};

export const connectRaw = async (
	server: Bun.Server<unknown>,
	socket: Bun.SocketHandler<undefined>,
): Promise<Bun.Socket> => {
	const unix = unixPath(server);

	return unix === undefined
		? Bun.connect({ hostname: "127.0.0.1", port: server.port!, socket })
		: Bun.connect({ socket, unix });
};

export const runClean = async (
	source: string,
	args: readonly string[],
): Promise<Readonly<Record<string, number>>> => {
	const directory = workspace();
	const script = path.join(
		directory,
		`clean-${Bun.hash(source).toString(16)}.mjs`,
	);

	if (!existsSync(script)) {
		writeFileSync(script, source);
	}

	const child = Bun.spawn([process.execPath, script, ...args], {
		cwd: directory,
		stderr: "pipe",
		stdout: "pipe",
	});
	const [output, errors, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	if (code !== 0) {
		throw new Error(
			`clean process failed (${args.join(" ")}):\n${errors}${output}`,
		);
	}

	return JSON.parse(output.trim().split("\n").at(-1)!) as Record<
		string,
		number
	>;
};

export const perScenario = <Instance>(
	create: (label: string) => Instance,
): ((name: string) => Instance) => {
	const instances = new Map<string, Instance>();

	return (name) => {
		let instance = instances.get(name);

		if (instance === undefined) {
			instance = create(name);
			instances.set(name, instance);
		}

		return instance;
	};
};

const transpiler = new Bun.Transpiler({ loader: "ts", target: "bun" });

const bodyOf = (root: string, file: string): string =>
	transpiler
		.transformSync(readFileSync(path.resolve(root, file), "utf8"))
		.replaceAll(/^import\s[^;]+;$/gmu, "")
		.replaceAll(/^export\s(?:\*|\{)[^;]*;$/gmu, "")
		.replaceAll(/^export\s+(?:default\s+)?/gmu, "");

export const sourceOf = (
	root: string,
	files: readonly string[] | string,
	exportName: string,
	dependencies: readonly string[] = [],
): string =>
	`const { ${dependencies.join(", ")} } = dependencies;\n${(typeof files === "string" ? [files] : files).map((file) => bodyOf(root, file)).join("\n")}\nreturn ${exportName};`;

export const patch = (
	source: string,
	replacements: readonly Replacement[],
): string => {
	let patched = source;

	for (const [from, to] of replacements) {
		if (!patched.includes(from)) {
			throw new Error(`patch target not found: ${from}`);
		}

		if (from === to) {
			throw new Error(`patch changes nothing: ${from}`);
		}

		patched = patched.replace(from, to);
	}

	return patched;
};

const copiedRoot = (
	key: string,
	root: string,
	write?: (target: string) => void,
): string => {
	const name = `CUDENIX_BENCH_ROOT_${Bun.hash(key).toString(16)}`;
	const existing = process.env[name];

	if (existing !== undefined) {
		return existing;
	}

	const target = path.join(workspace(), `root-${Bun.hash(key).toString(16)}`);

	mkdirSync(target);
	cpSync(path.join(root, "src"), path.join(target, "src"), {
		recursive: true,
	});
	writeFileSync(
		path.join(target, "tsconfig.json"),
		JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
	);
	write?.(target);
	process.env[name] = target;

	return target;
};

export const patchedRoot = (
	root: string,
	file: string,
	replacements: readonly Replacement[],
): string =>
	copiedRoot(
		JSON.stringify(["patched", root, file, replacements]),
		root,
		(target) => {
			writeFileSync(
				path.join(target, file),
				patch(
					readFileSync(path.join(root, file), "utf8"),
					replacements,
				),
			);
		},
	);

const plainCopy = (root: string, label: string): string =>
	copiedRoot(JSON.stringify(["copy", root, label]), root);

export const instantiate = (
	source: string,
	label: string,
	dependencies: Readonly<Record<string, unknown>> = {},
): unknown =>
	(
		new Function("dependencies", `/* ${label} */\n${source}`) as (
			values: Readonly<Record<string, unknown>>,
		) => unknown
	)(dependencies);

export const instancesOf = (
	source: string,
	copy: string,
	scope?: Readonly<Record<string, unknown>>,
): ((label: string) => never) =>
	perScenario(
		(label) => instantiate(source, `${copy} ${label}`, scope) as never,
	);

export const sourceVariant = (
	name: string,
	source: (root: string) => string,
	{
		decided,
		scope,
	}: {
		readonly decided?: boolean | undefined;
		readonly scope?: Readonly<Record<string, unknown>>;
	} = {},
): BenchVariant<(label: string) => never> => ({
	decided,
	load: (root, copy) => instancesOf(source(root), copy, scope),
	name,
});

export const importRoot = async <Module>(
	root: string,
	file: string,
	copy?: string,
): Promise<Module> => {
	const target = path.resolve(root, file);

	return (await import(
		copy === undefined
			? target
			: `${target}?copy=${encodeURIComponent(copy)}`
	)) as Module;
};

const baseRoot = (): string | undefined => {
	const base = argument("base");

	return base === undefined ? undefined : path.resolve(base);
};

const requestedModes = <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
): readonly string[] => argument("modes")?.split(",") ?? spec.modes ?? [HOT];

const selectVariants = <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
): BenchVariant<Subject>[] => {
	const requested = argument("variants");
	const names = requested?.split(",") ?? [];

	for (const name of names) {
		if (
			name !== "all" &&
			name !== "none" &&
			!spec.variants.some((variant) => variant.name === name)
		) {
			throw new Error(`${spec.title}: unknown variant "${name}"`);
		}
	}

	return spec.variants.filter((variant) => {
		if (variant.name === CURRENT) {
			return false;
		}

		if (RESERVED.has(variant.name)) {
			throw new Error(
				`${spec.title}: variant name "${variant.name}" is reserved`,
			);
		}

		if (requested === undefined) {
			return variant.decided !== true;
		}

		return names.includes("all") || names.includes(variant.name);
	});
};

const prepareVariants = <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
): Prepared<Subject> => {
	const current = spec.variants.find((variant) => variant.name === CURRENT);

	if (current === undefined) {
		throw new Error(`${spec.title}: no variant named "${CURRENT}"`);
	}

	const base = baseRoot();
	const others = selectVariants(spec).map(
		(variant): PreparedVariant<Subject> => {
			const root = variant.root?.() ?? currentRoot;

			return {
				load: async () => variant.load(root, variant.name),
				name: variant.name,
			};
		},
	);
	const hot: PreparedVariant<Subject>[] = [
		{ load: async () => current.load(currentRoot, CURRENT), name: CURRENT },
		{ load: async () => current.load(currentRoot, CONTROL), name: CONTROL },
	];

	if (base !== undefined) {
		hot.push({ load: async () => current.load(base, BASE), name: BASE });
	}

	hot.push(...others);

	const isCold =
		spec.cold !== undefined &&
		(argument("variant") === undefined
			? requestedModes(spec).includes(COLD)
			: flag("cold"));
	const usesCopies =
		base !== undefined ||
		spec.variants.some(
			(variant) =>
				variant.root !== undefined &&
				others.some((other) => other.name === variant.name),
		);

	if (!isCold || !usesCopies) {
		return { cold: hot, hot };
	}

	const copy = plainCopy(currentRoot, CURRENT);
	const noOp = plainCopy(currentRoot, NO_OP_COPY);
	const cold: PreparedVariant<Subject>[] = [
		{ load: async () => current.load(copy, CURRENT), name: CURRENT },
		{ load: async () => current.load(copy, CONTROL), name: CONTROL },
		{ load: async () => current.load(noOp, NO_OP_COPY), name: NO_OP_COPY },
		{
			informative: true,
			load: async () => current.load(currentRoot, CURRENT_ROOT),
			name: CURRENT_ROOT,
		},
	];

	if (base !== undefined) {
		const baseCopy = plainCopy(base, BASE);

		cold.push({
			load: async () => current.load(baseCopy, BASE),
			name: BASE,
		});
	}

	cold.push(...others);

	return { cold, hot };
};

const resolveTarget = <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	subject: Subject,
	scenario: BenchScenario<Input>,
	mode: string,
): BenchFunction<Input> | undefined =>
	spec.target === undefined
		? (subject as BenchFunction<Input>)
		: spec.target(subject, scenario, mode);

const selectScenarios = <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	mode: string,
): BenchScenario<Input>[] => {
	const requested = argument("scenarios")?.split(",");
	const only = argument("only");
	const subset =
		only === undefined
			? undefined
			: (JSON.parse(decodeURIComponent(only)) as string[]);

	return spec.scenarios.filter(
		(scenario) =>
			(scenario.modes === undefined || scenario.modes.includes(mode)) &&
			(requested === undefined || requested.includes(scenario.name)) &&
			(subset === undefined || subset.includes(scenario.name)),
	);
};

const createTask = <Input>(
	label: string,
	isAsync: boolean,
	fn: BenchFunction<Input>,
	holder: { inputs: readonly Input[]; outputs: unknown[] },
	now: () => number,
): (() => unknown) =>
	(
		new Function(
			"fn",
			"holder",
			"now",
			isAsync
				? `/* ${label} */\nreturn async function () { const inputs = holder.inputs; const outputs = holder.outputs; const start = now(); for (let i = 0; i < inputs.length; i++) { let output = fn(inputs[i]); if (output instanceof Promise) { output = await output; } outputs[i] = output; } const elapsed = now() - start; return { overriddenDuration: elapsed / inputs.length, overriddenIterationCost: elapsed }; };`
				: `/* ${label} */\nreturn function () { const inputs = holder.inputs; const outputs = holder.outputs; const start = now(); for (let i = 0; i < inputs.length; i++) { outputs[i] = fn(inputs[i]); } const elapsed = now() - start; return { overriddenDuration: elapsed / inputs.length, overriddenIterationCost: elapsed }; };`,
		) as (
			measured: BenchFunction<Input>,
			state: { inputs: readonly Input[]; outputs: unknown[] },
			clock: () => number,
		) => () => unknown
	)(fn, holder, now);

const prime = async <Input>(
	fn: BenchFunction<Input>,
	inputs: readonly Input[],
): Promise<void> => {
	for (let i = 0; i < inputs.length; i++) {
		const output = fn(inputs[i]!);

		if (output instanceof Promise) {
			await output;
		}
	}
};

const rowKey = (mode: string, scenario: string, variant: string): string =>
	`${mode}\n${scenario}\n${variant}`;

const writeOutput = (value: unknown): void => {
	process.stdout.write(`\n${JSON.stringify(value)}\n`);
};

const runChild = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	variant: PreparedVariant<Subject>,
	mode: string,
	round: number,
): Promise<void> => {
	const subject = await variant.load();
	const scenarios = selectScenarios(spec, mode);
	const ordered = round % 2 === 1 ? scenarios.toReversed() : scenarios;
	const bench = new Bench({
		iterations: spec.iterations ?? ITERATIONS,
		time: Number(argument("time") ?? spec.time ?? 300),
		warmupIterations: spec.warmupIterations ?? WARMUP_ITERATIONS,
		warmupTime: Number(argument("warmup") ?? spec.warmupTime ?? 100),
	});
	const now = (): number => bench.now();
	const isAsync = spec.async === true;
	const names: string[] = [];

	for (const scenario of ordered) {
		const fn = resolveTarget(spec, subject, scenario, mode);

		if (fn === undefined) {
			continue;
		}

		await prime(fn, scenario.inputs(mode));

		const inputs = scenario.inputs(mode);
		const holder = {
			inputs,
			outputs: Array.from<unknown>({ length: inputs.length }),
		};
		const options = {
			async: isAsync,
			beforeEach: (): void => {
				holder.inputs = scenario.inputs(mode);
			},
		};

		if (names.length === 0) {
			bench.add(
				"discarded",
				createTask(
					`discarded ${variant.name}`,
					isAsync,
					fn,
					holder,
					now,
				),
				options,
			);
		}

		names.push(scenario.name);
		bench.add(
			scenario.name,
			createTask(
				`${scenario.name} ${variant.name}`,
				isAsync,
				fn,
				holder,
				now,
			),
			options,
		);
	}

	await bench.run();

	const results: Record<string, number> = {};

	for (const task of bench.tasks) {
		const { result } = task;

		if (result.state !== "completed") {
			throw new Error(`${task.name}: ${result.state}`, {
				cause: result.state === "errored" ? result.error : undefined,
			});
		}

		if (task.name !== "discarded") {
			results[task.name] = result.latency.p50 * 1e6;
		}
	}

	writeOutput({ results });
};

const runProbeChild = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	variant: PreparedVariant<Subject>,
	mode: string,
): Promise<void> => {
	const subject = await variant.load();

	writeOutput({
		scenarios: selectScenarios(spec, mode)
			.filter(
				(scenario) =>
					resolveTarget(spec, subject, scenario, mode) !== undefined,
			)
			.map((scenario) => scenario.name),
	});
};

const runColdChild = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	variant: PreparedVariant<Subject>,
): Promise<void> => {
	if (spec.cold === undefined) {
		throw new Error(`${spec.title}: no cold measurement`);
	}

	const results = await spec.cold(async () => variant.load());

	writeOutput({
		fingerprint:
			spec.coldFingerprint === undefined
				? undefined
				: await spec.coldFingerprint(await variant.load()),
		results,
	});
};

const shell = (command: string): string =>
	Bun.spawnSync(["sh", "-c", command]).stdout.toString().trim();

const timeWait = (): string =>
	shell(
		`out=$(netstat -an -p tcp 2>/dev/null || netstat -ant 2>/dev/null); if [ -n "$out" ]; then printf '%s\\n' "$out" | grep -c TIME_WAIT; else echo unavailable; fi`,
	);

const load = (): string =>
	`${shell("uptime; ps -Ao pcpu,comm -r | head -9")
		.split("\n")
		.map((line) => line.slice(0, 120))
		.join("\n")}\nTIME_WAIT: ${timeWait()}`;

const childTimeout = (): number =>
	Number(argument("child-timeout") ?? CHILD_TIMEOUT_SECONDS);

const keyOf = (value: string): string => {
	const end = value.indexOf("=");

	return value.slice(2, end === -1 ? undefined : end);
};

const spawnChild = async <Output>(args: readonly string[]): Promise<Output> => {
	const overridden = new Set(args.map((value) => keyOf(value)));
	const forwarded = process.argv.slice(2).filter((value) => {
		if (!value.startsWith("--")) {
			return false;
		}

		const key = keyOf(value);

		return !PARENT_ONLY.has(key) && !overridden.has(key);
	});
	const seconds = childTimeout();
	const child = Bun.spawn(
		[process.execPath, process.argv[1]!, ...args, ...forwarded],
		{ env: { ...process.env }, stderr: "pipe", stdout: "pipe" },
	);
	const timer = setTimeout(() => {
		child.kill("SIGKILL");
	}, seconds * 1000);
	const [output, errors, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);

	clearTimeout(timer);

	if (child.signalCode === "SIGKILL") {
		throw new Error(
			`child timed out after ${String(seconds)} s (${args.join(" ")}):\n${errors}${output}`,
		);
	}

	if (code !== 0) {
		throw new Error(
			`child failed (${args.join(" ")}):\n${errors}${output}`,
		);
	}

	return JSON.parse(output.trim().split("\n").at(-1)!) as Output;
};

const orderFor = <Item>(items: readonly Item[], round: number): Item[] => {
	const shift = Math.floor(round / 2) % items.length;
	const rotated = [...items.slice(shift), ...items.slice(0, shift)];

	return round % 2 === 0 ? rotated : rotated.toReversed();
};

const push = <Key, Value>(
	map: Map<Key, Value[]>,
	key: Key,
	value: Value,
): void => {
	const list = map.get(key);

	if (list === undefined) {
		map.set(key, [value]);
	} else {
		list.push(value);
	}
};

const nested = (
	map: Map<string, Map<string, number[]>>,
	key: string,
): Map<string, number[]> => {
	let inner = map.get(key);

	if (inner === undefined) {
		inner = new Map();
		map.set(key, inner);
	}

	return inner;
};

const childArgs = (
	name: string,
	mode: string,
	round: number,
	only: readonly string[] | undefined,
): string[] => {
	const args =
		mode === COLD
			? ["--cold", `--variant=${name}`, `--round=${String(round)}`]
			: [
					"--child",
					`--variant=${name}`,
					`--mode=${mode}`,
					`--round=${String(round)}`,
				];

	if (only !== undefined) {
		args.push(`--only=${encodeURIComponent(JSON.stringify(only))}`);
	}

	return args;
};

const measurePass = async <Subject>(
	pass: Pass<Subject>,
	rounds: number,
	isNetwork: boolean,
): Promise<Measured> => {
	const measured: Measured = {
		fingerprints: new Map(),
		forward: new Map(),
		ratios: new Map(),
		reverse: new Map(),
		values: new Map(),
	};
	const names = pass.variants.map((variant) => variant.name);

	if (pass.mode === COLD) {
		for (const name of names) {
			await spawnChild(childArgs(name, COLD, -1, pass.only));
		}
	}

	for (let round = 0; round < rounds; round++) {
		const order = orderFor(names, round);
		const perVariant = new Map<string, Readonly<Record<string, number>>>();

		for (const name of order) {
			const output = await spawnChild<ChildOutput>(
				childArgs(name, pass.mode, round, pass.only),
			);

			perVariant.set(name, output.results);

			if (pass.mode === COLD) {
				push(measured.fingerprints, name, output.fingerprint);
			}
		}

		const current = perVariant.get(CURRENT)!;
		const isForward = order.indexOf(CURRENT) < order.indexOf(CONTROL);

		for (const [scenario, reference] of Object.entries(current)) {
			for (const name of names) {
				const value = perVariant.get(name)![scenario];

				if (value === undefined) {
					continue;
				}

				push(nested(measured.values, scenario), name, value);
				push(
					nested(measured.ratios, scenario),
					name,
					reference / value,
				);

				if (name === CONTROL) {
					push(
						isForward ? measured.forward : measured.reverse,
						scenario,
						reference / value,
					);
				}
			}
		}

		console.log(
			`${pass.label}: round ${String(round + 1)}/${String(rounds)}${isNetwork ? ` (TIME_WAIT ${timeWait()})` : ""}`,
		);
	}

	return measured;
};

const isWithin = (values: readonly number[] | undefined): boolean =>
	values !== undefined &&
	values.length > 0 &&
	Math.abs(median(values) - 1) <= CONTROL_TOLERANCE;

const formatControl = (values: readonly number[] | undefined): string =>
	values === undefined || values.length === 0
		? "-"
		: median(values).toFixed(3);

const random = (seed: number): (() => number) => {
	let state = seed >>> 0;

	return () => {
		state = (state + 0x6d_2b_79_f5) >>> 0;

		let value = Math.imul(state ^ (state >>> 15), state | 1);

		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

		return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
	};
};

const interval = (values: readonly number[]): readonly [number, number] => {
	const next = random(0x9e_37_79_b9);
	const medians = new Float64Array(RESAMPLES);
	const sample = new Float64Array(values.length);

	for (let i = 0; i < RESAMPLES; i++) {
		for (let j = 0; j < values.length; j++) {
			sample[j] = values[Math.floor(next() * values.length)]!;
		}

		medians[i] = median(sample);
	}

	medians.sort();

	return [
		medians[Math.floor(RESAMPLES * 0.025)]!,
		medians[Math.ceil(RESAMPLES * 0.975) - 1]!,
	];
};

const formatInterval = ([low, high]: readonly [number, number]): string =>
	`${low.toFixed(3)}–${high.toFixed(3)}`;

const isControlInterval = ([low, high]: readonly [number, number]): boolean =>
	low <= 1 && high >= 1 && (high - low) / 2 <= COLD_CONTROL_HALF_WIDTH;

const reading = (name: string, ratio: number): string =>
	`current is ${ratio >= 1 ? `${ratio.toFixed(3)}× slower` : `${(1 / ratio).toFixed(3)}× faster`} than ${name === BASE ? BASE : "the variant"}`;

const judge = (
	name: string,
	low: number,
	high: number,
	tie: number,
): string => {
	if (name === BASE) {
		if (low > REGRESSION) {
			return ": REGRESSION";
		}

		return high > REGRESSION ? ": no verdict" : "";
	}

	if (low >= tie) {
		return ": variant ties or wins";
	}

	return high < tie ? ": variant loses" : ": no verdict";
};

const hotVerdict = (
	name: string,
	ratio: number,
	isControlValid: boolean,
	tie: number,
): string => {
	if (name === CURRENT) {
		return "";
	}

	if (name === CONTROL) {
		return isControlValid ? "control ok" : "control off";
	}

	const text = reading(name, ratio);

	return isControlValid
		? `${text}${judge(name, ratio, ratio, tie)}`
		: `control off; ${text}`;
};

const coldVerdict = (
	variant: PreparedVariant<unknown>,
	ratio: number,
	bounds: readonly [number, number],
	isControlValid: boolean,
	isTiny: boolean,
	tie: number,
): string => {
	if (variant.name === CURRENT) {
		return "";
	}

	if (variant.name === CONTROL || variant.name === NO_OP_COPY) {
		return isControlInterval(bounds) ? "control ok" : "control off";
	}

	if (variant.informative === true) {
		return "informative (root)";
	}

	const text = reading(variant.name, ratio);

	if (isTiny) {
		return `informative (< 0.1 ms); ${text}`;
	}

	return isControlValid
		? `${text}${judge(variant.name, bounds[0], bounds[1], tie)}`
		: `control off; ${text}`;
};

const tabulate = <Subject>(
	pass: Pass<Subject>,
	measured: Measured,
	degraded: boolean,
	tie: number,
): Row[] => {
	const rows: Row[] = [];
	const isCold = pass.mode === COLD;

	for (const [scenario, values] of measured.values) {
		const ratios = measured.ratios.get(scenario)!;
		const forward = measured.forward.get(scenario);
		const reverse = measured.reverse.get(scenario);
		const controls = [CONTROL, NO_OP_COPY]
			.map((name) => ratios.get(name))
			.filter((list) => list !== undefined);
		const controlBounds = controls.map((list) => interval(list));
		const isControlValid = isCold
			? controlBounds.length > 0 &&
				controlBounds.every((bound) => isControlInterval(bound))
			: isWithin(forward) && isWithin(reverse);
		const isTiny =
			isCold && median(values.get(CURRENT)!) < COLD_INFORMATIVE_MS;

		for (const variant of pass.variants) {
			const list = values.get(variant.name);
			const ratioList = ratios.get(variant.name);

			if (list === undefined || ratioList === undefined) {
				continue;
			}

			const ratio = median(ratioList);
			const bounds = isCold
				? interval(ratioList)
				: ([Math.min(...ratioList), Math.max(...ratioList)] as const);
			const verdict = isCold
				? coldVerdict(
						variant,
						ratio,
						bounds,
						isControlValid,
						isTiny,
						tie,
					)
				: hotVerdict(variant.name, ratio, isControlValid, tie);

			rows.push({
				control: isCold
					? controlBounds
							.map((bound) => formatInterval(bound))
							.join(" ")
					: `${formatControl(forward)}/${formatControl(reverse)}`,
				mode: pass.mode,
				range: isCold
					? formatInterval(bounds)
					: `${bounds[0].toFixed(2)}–${bounds[1].toFixed(2)}`,
				ratio,
				scenario,
				value: median(list),
				variant: variant.name,
				verdict:
					degraded && verdict !== "" && !verdict.startsWith("control")
						? "no verdict (loopback degraded)"
						: verdict,
			});
		}
	}

	return rows;
};

const completeRows = <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	mode: string,
	participants: readonly PreparedVariant<Subject>[],
	rows: readonly Row[],
): Row[] => {
	const order = selectScenarios(spec, mode).map((scenario) => scenario.name);
	const rank = (name: string): number => {
		const index = order.indexOf(name);

		return index === -1 ? order.length : index;
	};
	const complete: Row[] = [];

	for (const scenario of [
		...new Set(rows.map((row) => row.scenario)),
	].toSorted((left, right) => rank(left) - rank(right))) {
		const measured = rows.filter((row) => row.scenario === scenario);

		for (const variant of participants) {
			complete.push(
				measured.find((row) => row.variant === variant.name) ?? {
					control: measured[0]!.control,
					mode,
					range: "-",
					ratio: undefined,
					scenario,
					value: undefined,
					variant: variant.name,
					verdict: NOT_RUN,
				},
			);
		}
	}

	return complete;
};

const printRows = (
	mode: string,
	tie: number,
	count: number,
	passes: readonly Pass<unknown>[],
	absent: readonly string[],
	rows: readonly Row[],
): void => {
	const ratio = `ratio = current time / row time, so > 1 means current is slower than that row; a base row above ${REGRESSION.toFixed(3)}${mode === COLD ? " (whole interval)" : ""} is a regression; a variant ties or wins at ${tie.toFixed(3)}${mode === COLD ? " (whole interval)" : ""} or more`;

	console.log(
		mode === COLD
			? `\n## ${mode} (median ms per sample, ${String(count)} processes per variant; ${ratio}; range and control = 95 % bootstrap interval of the median paired ratio; control ok when it holds 1.00 with a half-width ≤ ${String(COLD_CONTROL_HALF_WIDTH)})`
			: `\n## ${mode} (median ns/op, ${String(count)} rounds, one process per variant and round; ${ratio}; control = current / current (copy) with current first / second)`,
	);

	if (passes.length > 1) {
		console.log(
			passes
				.map(
					(pass, index) =>
						`pass ${String(index + 1)}/${String(passes.length)}: ${pass.variants.map((variant) => variant.name).join(", ")} × ${pass.only!.join(", ")}`,
				)
				.join("\n"),
		);
	}

	if (absent.length > 0) {
		console.log(`not in this mode (no scenario): ${absent.join(", ")}`);
	}

	console.table(
		rows.map((row) => ({
			control: row.control,
			median: row.value?.toFixed(mode === COLD ? 3 : 1) ?? "n/a",
			range: row.range,
			ratio: row.ratio?.toFixed(3) ?? "n/a",
			scenario: row.scenario,
			variant: row.variant,
			verdict: row.verdict,
		})),
	);
};

const settle = async (output: unknown): Promise<unknown> =>
	output instanceof Promise ? ((await output) as unknown) : output;

const verify = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	variants: readonly PreparedVariant<Subject>[],
	modes: readonly string[],
): Promise<Verified> => {
	const problems: string[] = [];
	const mismatched = new Set<string>();
	const current = spec.variants.find((variant) => variant.name === CURRENT)!;
	const original = await current.load(currentRoot, "original");
	const normalize = (
		output: unknown,
		scenario: BenchScenario<Input>,
		variant: string,
	): unknown =>
		spec.normalize === undefined
			? output
			: spec.normalize(output, scenario, variant);
	const subjects = new Map<string, Subject>();

	for (const variant of variants) {
		subjects.set(variant.name, await variant.load());
	}

	for (const mode of modes) {
		if (mode === COLD) {
			continue;
		}

		for (const scenario of selectScenarios(spec, mode)) {
			const reference = resolveTarget(spec, original, scenario, mode);

			if (reference === undefined) {
				continue;
			}

			const inputs = scenario.inputs(mode);
			const expected: unknown[] = [];

			for (const input of inputs) {
				expected.push(
					await normalize(
						await settle(reference(input)),
						scenario,
						CURRENT,
					),
				);
			}

			for (const value of expected) {
				const problem = spec.check?.(value, scenario, mode);

				if (problem !== undefined) {
					problems.push(
						`${mode} / ${scenario.name} / original: ${problem}`,
					);
					mismatched.add(rowKey(mode, scenario.name, ANY));
					break;
				}
			}

			for (const variant of variants) {
				const fn = resolveTarget(
					spec,
					subjects.get(variant.name)!,
					scenario,
					mode,
				);

				if (fn === undefined) {
					continue;
				}

				const fresh = scenario.inputs(mode);

				for (let i = 0; i < fresh.length; i++) {
					const actual = await normalize(
						await settle(fn(fresh[i]!)),
						scenario,
						variant.name,
					);

					if (!Bun.deepEquals(actual, expected[i])) {
						problems.push(
							`${mode} / ${scenario.name} / ${variant.name}: ${Bun.inspect(actual).slice(0, 160)} ≠ ${Bun.inspect(expected[i]).slice(0, 160)}`,
						);
						mismatched.add(
							rowKey(mode, scenario.name, variant.name),
						);
						break;
					}
				}
			}
		}
	}

	return { mismatched, problems };
};

const verifyCold = (
	fingerprints: ReadonlyMap<string, readonly unknown[]>,
	verified: Verified,
): void => {
	const expected = fingerprints.get(CURRENT)?.[0];

	for (const [name, list] of fingerprints) {
		const actual = list.find((value) => !Bun.deepEquals(value, expected));

		if (actual !== undefined || list.length === 0) {
			verified.problems.push(
				`${COLD} / ${name}: ${Bun.inspect(actual).slice(0, 160)} ≠ ${Bun.inspect(expected).slice(0, 160)}`,
			);
			verified.mismatched.add(rowKey(COLD, ANY, name));
		}
	}
};

const markRows = (rows: readonly Row[], mismatched: Set<string>): Row[] =>
	rows.map((row) =>
		row.variant !== CURRENT &&
		[
			rowKey(row.mode, row.scenario, row.variant),
			rowKey(row.mode, row.scenario, ANY),
			rowKey(row.mode, ANY, row.variant),
			rowKey(row.mode, ANY, ANY),
		].some((key) => mismatched.has(key))
			? { ...row, verdict: NOT_EQUIVALENT }
			: row,
	);

const probeLoopback = async (): Promise<Loopback> => {
	const payload = new Uint8Array(LOOPBACK_BYTES).fill(120);
	const listener = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: {
			data: (socket, data) => {
				socket.write(data);
			},
		},
	});

	let received = 0;
	let arrived: (() => void) | undefined;

	const client = await Bun.connect({
		hostname: "127.0.0.1",
		port: listener.port,
		socket: {
			data: (_socket, data) => {
				received += data.byteLength;

				if (received >= LOOPBACK_BYTES) {
					arrived?.();
				}
			},
		},
	});
	const echo = async (): Promise<number> => {
		const { promise, resolve } = Promise.withResolvers<void>();

		received = 0;
		arrived = resolve;

		const started = performance.now();

		client.write(payload);
		await promise;

		return performance.now() - started;
	};

	let best = Number.POSITIVE_INFINITY;

	try {
		for (let i = 0; i < 4; i++) {
			best = Math.min(best, await echo());
		}
	} finally {
		client.end();
		listener.stop(true);
	}

	return { degraded: best > LOOPBACK_DEGRADED_MS, milliseconds: best };
};

const probeScenarios = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	variants: readonly PreparedVariant<Subject>[],
	mode: string,
): Promise<Probed<Subject>> => {
	if (
		mode === COLD ||
		spec.target === undefined ||
		variants.every(
			(variant) => variant.name === CURRENT || variant.name === CONTROL,
		)
	) {
		return {
			participants: variants,
			passes: [{ label: mode, mode, only: undefined, variants }],
		};
	}

	const sets = new Map<string, readonly string[]>();

	for (const variant of variants) {
		if (variant.name === CONTROL) {
			continue;
		}

		const { scenarios } = await spawnChild<{ scenarios: string[] }>([
			"--probe",
			`--variant=${variant.name}`,
			`--mode=${mode}`,
		]);

		sets.set(variant.name, scenarios);
	}

	const reference = sets.get(CURRENT)!;
	const participants =
		reference.length === 0
			? []
			: variants.filter(
					(variant) =>
						variant.name === CONTROL ||
						sets.get(variant.name)!.length > 0,
				);
	const groups = new Map<
		string,
		{ only: string[]; variants: PreparedVariant<Subject>[] }
	>();

	for (const scenario of reference) {
		const members = participants.filter(
			(variant) =>
				variant.name === CONTROL ||
				sets.get(variant.name)!.includes(scenario),
		);
		const key = members.map((variant) => variant.name).join("\n");
		const group = groups.get(key);

		if (group === undefined) {
			groups.set(key, { only: [scenario], variants: members });
		} else {
			group.only.push(scenario);
		}
	}

	const passes = [...groups.values()];

	return {
		participants,
		passes: passes.map((group, index) => ({
			label:
				passes.length === 1
					? mode
					: `${mode} pass ${String(index + 1)}/${String(passes.length)}`,
			mode,
			only: group.only,
			variants: group.variants,
		})),
	};
};

const runParent = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
	prepared: Prepared<Subject>,
): Promise<void> => {
	const started = performance.now();
	const rounds = Number(argument("rounds") ?? ROUNDS);
	const samples = Number(argument("samples") ?? COLD_SAMPLES);
	const available = spec.modes ?? [HOT];
	const modes = requestedModes(spec);

	for (const mode of modes) {
		if (!available.includes(mode)) {
			throw new Error(
				`${spec.title}: unknown mode "${mode}" (${available.join(", ")})`,
			);
		}
	}

	const networkModes = modes.filter(
		(mode) => spec.network?.modes.includes(mode) === true,
	);
	const kind: Transport = spec.network?.tcp === true ? "tcp" : transport();
	const loopback =
		networkModes.length > 0 && kind === "tcp"
			? await probeLoopback()
			: undefined;

	console.log(
		`# ${spec.title} | Bun ${Bun.version} (${Bun.revision.slice(0, 9)}) | rounds=${String(rounds)} samples=${String(samples)} | modes=${modes.join(",")} | ${new Date().toISOString()}`,
	);
	console.log(`current: ${currentRoot}`);

	const base = baseRoot();

	if (base !== undefined) {
		console.log(`base: ${base}`);
	}

	console.log(
		`variants: ${prepared.hot.map((variant) => variant.name).join(", ")}`,
	);

	if (prepared.cold !== prepared.hot && modes.includes(COLD)) {
		console.log(
			`cold variants (same-type copies): ${prepared.cold.map((variant) => variant.name).join(", ")}`,
		);
	}

	if (networkModes.length > 0) {
		console.log(
			loopback === undefined
				? `transport: ${kind} (${networkModes.join(", ")})`
				: `transport: tcp (${networkModes.join(", ")}) | loopback 16 KB echo ${loopback.milliseconds.toFixed(2)} ms: ${loopback.degraded ? "DEGRADED, network rows have no verdict" : "HEALTHY"}`,
		);
	}

	console.log(`## load at start\n${load()}`);

	const rows: Row[] = [];
	const tables: {
		absent: string[];
		count: number;
		mode: string;
		passes: readonly Pass<Subject>[];
		rows: Row[];
	}[] = [];
	const fingerprints = new Map<string, unknown[]>();

	for (const mode of modes) {
		const isCold = mode === COLD;
		const count = isCold ? samples : rounds;
		const isNetwork = networkModes.includes(mode);
		const variants = isCold ? prepared.cold : prepared.hot;
		const { participants, passes } = await probeScenarios(
			spec,
			variants,
			mode,
		);
		const modeRows: Row[] = [];

		for (const pass of passes) {
			const measured = await measurePass(pass, count, isNetwork);

			for (const [name, list] of measured.fingerprints) {
				fingerprints.set(name, [
					...(fingerprints.get(name) ?? []),
					...list,
				]);
			}

			modeRows.push(
				...tabulate(
					pass,
					measured,
					isNetwork && loopback?.degraded === true,
					spec.tie ?? TIE,
				),
			);
		}

		if (passes.length === 0) {
			continue;
		}

		tables.push({
			absent: variants
				.filter((variant) => !participants.includes(variant))
				.map((variant) => variant.name),
			count,
			mode,
			passes,
			rows: completeRows(spec, mode, participants, modeRows),
		});
	}

	console.log(`\n## load at end\n${load()}`);

	const verified = await verify(spec, prepared.hot, modes);
	const hasCold = tables.some((table) => table.mode === COLD);

	if (hasCold && spec.coldFingerprint !== undefined) {
		verifyCold(fingerprints, verified);
	}

	for (const table of tables) {
		const marked = markRows(table.rows, verified.mismatched);

		printRows(
			table.mode,
			spec.tie ?? TIE,
			table.count,
			table.passes,
			table.absent,
			marked,
		);
		rows.push(...marked);
	}

	const { problems } = verified;

	console.log(
		problems.length === 0
			? "\nequivalence (after measuring): ok"
			: `\nequivalence (after measuring): ${String(problems.length)} mismatches; their rows read "${NOT_EQUIVALENT}"\n${problems.join("\n")}`,
	);

	if (hasCold && spec.coldFingerprint === undefined) {
		console.log(NOT_CHECKED);
	}

	const json = argument("json");

	if (json !== undefined) {
		await Bun.write(
			json,
			JSON.stringify(
				{
					base,
					current: currentRoot,
					loopback,
					problems,
					rounds,
					rows,
					samples,
					title: spec.title,
					transport: networkModes.length > 0 ? kind : undefined,
				},
				undefined,
				"\t",
			),
		);
	}

	console.log(
		`elapsed: ${((performance.now() - started) / 1000).toFixed(0)} s`,
	);

	if (problems.length > 0) {
		process.exitCode = 1;
	}
};

const verifyVariants = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
): Promise<void> => {
	const problems: string[] = [];
	const modes = requestedModes(spec);
	const checksCold =
		modes.includes(COLD) && spec.coldFingerprint !== undefined;
	const current = spec.variants.find((variant) => variant.name === CURRENT)!;
	const expected = checksCold
		? await spec.coldFingerprint!(
				await current.load(currentRoot, "original"),
			)
		: undefined;

	for (const variant of spec.variants) {
		if (variant.name === CURRENT) {
			continue;
		}

		try {
			const root = variant.root?.() ?? currentRoot;

			const verified = await verify(
				spec,
				[
					{
						load: async () => variant.load(root, variant.name),
						name: variant.name,
					},
				],
				modes,
			);

			problems.push(...verified.problems);

			if (checksCold) {
				const actual = await spec.coldFingerprint!(
					await variant.load(root, `${variant.name} fingerprint`),
				);

				if (!Bun.deepEquals(actual, expected)) {
					problems.push(
						`${COLD} / ${variant.name}: ${Bun.inspect(actual).slice(0, 160)} ≠ ${Bun.inspect(expected).slice(0, 160)}`,
					);
				}
			}
		} catch (error) {
			problems.push(`${variant.name}: ${String(error)}`);
		}
	}

	console.log(
		problems.length === 0
			? `${spec.title}: every variant loads and matches current${modes.includes(COLD) && !checksCold ? ` (${NOT_CHECKED})` : ""}`
			: `${spec.title}: ${String(problems.length)} problems\n${problems.join("\n")}`,
	);

	if (problems.length > 0) {
		process.exitCode = 1;
	}
};

export const runBench = async <Subject, Input>(
	spec: BenchSpec<Subject, Input>,
): Promise<void> => {
	const name = argument("variant");

	if (name === undefined && flag("cold")) {
		throw new Error(
			`${spec.title}: --cold only marks a cold child; ask for the cold mode with --modes=cold`,
		);
	}

	if (flag("verify-variants")) {
		const created = workspace();

		try {
			await verifyVariants(spec);
		} finally {
			rmSync(created, { force: true, recursive: true });
		}

		return;
	}

	if (name === undefined) {
		const created = workspace();

		try {
			await runParent(spec, prepareVariants(spec));
		} finally {
			rmSync(created, { force: true, recursive: true });
		}

		return;
	}

	const prepared = prepareVariants(spec);

	const isCold = flag("cold");
	const variant = (isCold ? prepared.cold : prepared.hot).find(
		(candidate) => candidate.name === name,
	);

	if (variant === undefined) {
		throw new Error(`${spec.title}: unknown variant "${name}"`);
	}

	if (isCold) {
		await runColdChild(spec, variant);

		return;
	}

	const mode = argument("mode") ?? HOT;

	if (flag("probe")) {
		await runProbeChild(spec, variant, mode);

		return;
	}

	await runChild(spec, variant, mode, Number(argument("round") ?? 0));
};
