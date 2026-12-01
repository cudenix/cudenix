import path from "node:path";

const root = path.join(import.meta.dir, "../..");

const SCRIPT = `const [target, names] = [process.argv[1], JSON.parse(process.argv[2])];
const transpiler = new Bun.Transpiler({ loader: "ts" });

for (const { path: specifier } of transpiler.scanImports(await Bun.file(target).text())) {
	await import(Bun.resolveSync(specifier, target));
}

if (require.cache[target] !== undefined) {
	throw new Error(target + " is already loaded by its own imports");
}

const counts = Object.fromEntries(names.map((name) => [name, 0]));

for (const name of names) {
	if (name === "Promise.resolve") {
		const resolve = Promise.resolve;

		Promise.resolve = function (...values) {
			counts[name]++;

			return resolve.apply(this, values);
		};
	} else {
		globalThis[name] = new Proxy(globalThis[name], {
			construct: (target, values, newTarget) => {
				counts[name]++;

				return Reflect.construct(target, values, newTarget);
			},
		});
	}
}

await import(target);
console.log(JSON.stringify(counts));
`;

export const builtAtImport = (
	file: string,
	names: readonly string[],
): Record<string, number> => {
	const child = Bun.spawnSync(
		[
			process.execPath,
			"-e",
			SCRIPT,
			path.join(root, file),
			JSON.stringify(names),
		],
		{ cwd: root, stderr: "inherit" },
	);

	return JSON.parse(child.stdout.toString()) as Record<string, number>;
};
