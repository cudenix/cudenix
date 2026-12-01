import { existsSync } from "node:fs";
import path from "node:path";

import {
	type BenchScenario,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

interface Input {
	readonly body: unknown;
	readonly headers: Headers;
	result: unknown;
}

type Serialize = (input: Input) => Input;

type Subject = (name: string) => Serialize;

const FILE = "src/utils/bodies/serialize-body.ts";
const MEDIA_TYPES = "src/utils/headers/media-types.ts";
const filesOf = (root: string): string[] =>
	existsSync(path.join(root, MEDIA_TYPES)) ? [MEDIA_TYPES, FILE] : [FILE];
const BATCH = 128;
const PASSTHROUGH_BATCH = 4096;
const SERIALIZE =
	"(input) => { input.result = serializeBody(input.body, input.headers); return input; }";

const FIELDS = [
	"id",
	"email",
	"name",
	"city",
	"country",
	"postal",
	"phone",
	"currency",
	"locale",
	"notes",
];

const record = (keys: number, i: number): Record<string, unknown> => {
	const body: Record<string, unknown> = {};

	for (let k = 0; k < keys; k++) {
		const field = `${FIELDS[k % FIELDS.length]!}${k < FIELDS.length ? "" : String(k)}`;

		body[field] =
			k % 5 === 0
				? i + k
				: k % 7 === 3
					? [`sku-${i}`, k]
					: `value ${i}-${k}`;
	}

	return body;
};

const AVATAR = new File([new Uint8Array(256).fill(7)], "avatar.png", {
	type: "image/png",
});

const form = (i: number): FormData => {
	const data = new FormData();

	data.append("name", `Lucía ${i}`);
	data.append("city", "Montevideo");
	data.append("avatar", AVATAR);

	return data;
};

const wrap = (bodies: readonly unknown[]): Input[] =>
	bodies.map((body) => ({ body, headers: new Headers(), result: undefined }));

const fresh = (
	make: (i: number) => unknown,
): BenchScenario<Input>["inputs"] => {
	const bodies = Array.from({ length: BATCH }, (_, i) => make(i));

	return () => wrap(bodies);
};

const reused = (
	count: number,
	make: (i: number) => unknown,
): BenchScenario<Input>["inputs"] => {
	const list = wrap(Array.from({ length: count }, (_, i) => make(i)));

	return () => list;
};

const plain = (value: unknown): unknown =>
	value instanceof File
		? `file ${value.name} ${String(value.size)} ${value.type}`
		: value;

// the base sends a list without [] after its name
const unlisted = (name: string): string =>
	name.endsWith("[]") ? name.slice(0, -2) : name;

await runBench<Subject, Input>({
	normalize: (output) => {
		const { headers, result } = output as Input;

		return {
			headers: [...headers],
			result:
				result instanceof FormData
					? [
							...(result as unknown as Iterable<
								readonly [string, unknown]
							>),
						].map(([key, value]) => [unlisted(key), plain(value)])
					: result,
		};
	},
	scenarios: [
		{ inputs: fresh((i) => record(2, i)), name: "JSON 2 keys" },
		{ inputs: fresh((i) => record(10, i)), name: "JSON 10 keys" },
		{ inputs: fresh((i) => record(30, i)), name: "JSON 30 keys" },
		{
			inputs: fresh((i) => `Order ${i} was received at the warehouse.`),
			name: "string",
		},
		{ inputs: reused(PASSTHROUGH_BATCH, form), name: "FormData" },
		{
			inputs: reused(BATCH, (i) => ({
				avatar: AVATAR,
				city: "Montevideo",
				name: `Lucía ${i}`,
			})),
			name: "object with File",
		},
		{
			inputs: reused(BATCH, (i) => ({
				files: [AVATAR, AVATAR],
				name: `Lucía ${i}`,
				tags: ["home", "new"],
			})),
			name: "object with File list (key[])",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "serializeBody",
	variants: [
		{
			load: (root, copy) => {
				const source = sourceOf(root, filesOf(root), SERIALIZE);

				return instancesOf(source, copy);
			},
			name: "current",
		},
	],
});
