import { existsSync } from "node:fs";
import path from "node:path";

import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Read = (form: FormData) => Record<string, unknown>;

type Subject = (name: string) => Read;

const FILE = "src/utils/bodies/read-form-data.ts";
const BATCH = 32;

const NATIVE =
	"const readFormData = (form) => form.toJSON();\nreturn readFormData;";

const FOR_EACH = `const readFormData = (form) => {
	const fields = Object.create(null);
	form.forEach((value, name) => {
		const last = name.length - 1;
		const isList = last > 1 && name.charCodeAt(last) === 93 && name.charCodeAt(last - 1) === 91;
		const key = isList ? name.slice(0, -2) : name;
		const current = fields[key];
		if (current === undefined) {
			fields[key] = isList ? [value] : value;
		} else if (Array.isArray(current)) {
			current.push(value);
		} else {
			fields[key] = [current, value];
		}
	});
	return fields;
};
return readFormData;`;

const IN_PLACE = `const readFormData = (form) => {
	const fields = form.toJSON();
	const names = Object.keys(fields);
	Object.setPrototypeOf(fields, null);
	for (let i = 0; i < names.length; i++) {
		const name = names[i];
		const last = name.length - 1;
		if (last > 1 && name.charCodeAt(last) === 93 && name.charCodeAt(last - 1) === 91) {
			const key = name.slice(0, -2);
			const value = fields[name];
			const list = Array.isArray(value) ? value : [value];
			const current = fields[key];
			delete fields[name];
			fields[key] = current === undefined ? list : (Array.isArray(current) ? current : [current]).concat(list);
		}
	}
	return fields;
};
return readFormData;`;

const form = (
	entries: readonly (readonly [string, Blob | string])[],
): Promise<FormData> => {
	const data = new FormData();

	for (const [name, value] of entries) {
		data.append(name, value);
	}

	return new Request("https://example.test/upload", {
		body: data,
		method: "POST",
	}).formData() as Promise<FormData>;
};

const image = (name: string): File =>
	new File([new Uint8Array(2048).fill(80)], name, { type: "image/png" });

const ENTRIES: Readonly<
	Record<string, (i: number) => readonly (readonly [string, Blob | string])[]>
> = {
	"key[] wire: 1 file and 3 fields": (i) => [
		["files[]", image("a.png")],
		["city", "Montevideo"],
		["name", `Lucía ${i}`],
		["notes", "Entregar en portería"],
	],
	"key[] wire: 3 files and 2 tags": (i) => [
		["files[]", image("a.png")],
		["files[]", image("b.png")],
		["files[]", image("c.png")],
		["tag[]", "home"],
		["tag[]", `new ${i}`],
	],
	"plain: 12 fields": (i) =>
		Array.from(
			{ length: 12 },
			(_, field) =>
				[`field${field}`, `value number ${field + i}`] as const,
		),
	"plain: 3 fields": (i) => [
		["city", "Montevideo"],
		["name", `Lucía ${i}`],
		["notes", "Entregar en portería"],
	],
	"plain: file and 3 fields": (i) => [
		["avatar", image("a.png")],
		["city", "Montevideo"],
		["name", `Lucía ${i}`],
		["notes", "Entregar en portería"],
	],
	"repeated names: 3 files and 2 tags": (i) => [
		["files", image("a.png")],
		["files", image("b.png")],
		["files", image("c.png")],
		["tag", "home"],
		["tag", `new ${i}`],
	],
};

const describe = (value: unknown): unknown =>
	value instanceof File ? `file:${value.name}:${value.size}` : value;

const canonical = (output: unknown, fold: boolean): unknown => {
	const fields = output as Record<string, unknown>;
	const result: Record<string, unknown> = {};

	for (const name of Object.keys(fields)) {
		const value = fields[name];
		const isList = fold && name.endsWith("[]");
		const key = isList ? name.slice(0, -2) : name;

		result[key] =
			Array.isArray(value) || isList
				? (Array.isArray(value) ? value : [value]).map((item) =>
						describe(item),
					)
				: describe(value);
	}

	return result;
};

const scenarios: BenchScenario<FormData>[] = await Promise.all(
	Object.entries(ENTRIES).map(async ([name, entries]) => {
		const list = await Promise.all(
			Array.from({ length: BATCH }, (_, i) => form(entries(i))),
		);

		return { inputs: () => list, name };
	}),
);

const UNFOLDED = "toJSON (unfolded)";

await runBench<Subject, FormData>({
	check: (output) =>
		typeof output === "object" && output !== null
			? undefined
			: `unexpected ${Bun.inspect(output).slice(0, 80)}`,
	normalize: (output, _, name) =>
		canonical(output, name === UNFOLDED || name === "base"),
	scenarios,
	target: (create, scenario) => create(scenario.name),
	title: "readFormData",
	variants: [
		sourceVariant("current", (root) =>
			existsSync(path.join(root, FILE))
				? sourceOf(root, FILE, "readFormData")
				: NATIVE,
		),
		sourceVariant("forEach", () => FOR_EACH, { decided: true }),
		sourceVariant(UNFOLDED, () => NATIVE, { decided: true }),
		sourceVariant("toJSON + fold in place", () => IN_PLACE, {
			decided: true,
		}),
	],
});
