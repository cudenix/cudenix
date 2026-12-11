import { existsSync } from "node:fs";
import path from "node:path";

import { ok } from "@/core/reply";
import { response } from "@/core/response";

import {
	type BenchFunction,
	type BenchScenario,
	currentRoot,
	importRoot,
	instantiate,
	patchedRoot,
	runBench,
	sortedHeaders,
	sourceOf,
} from "../../harness";

type Input = readonly [response: Response, content: unknown];

interface Normalized {
	readonly body: "empty" | "null" | "present";
	readonly headers: readonly (readonly [string, string])[];
	readonly status: number;
}

interface Scenario extends BenchScenario<Input> {
	readonly served: boolean;
	readonly status: number;
}

type Subject = ReadonlyMap<string, BenchFunction<Input>>;

const BATCH = 128;

const HEAD = "src/core/compile/head.ts";

const RESPONSE = "src/core/response.ts";

const OPTIONAL_FILES = [
	"src/utils/headers/media-types.ts",
	"src/utils/files/is-path-file.ts",
	"src/utils/files/is-missing-file.ts",
];

const filesOf = (root: string): string[] => [
	...OPTIONAL_FILES.filter((file) => existsSync(path.join(root, file))),
	HEAD,
];

const DEPENDENCIES = [
	"classifyContent",
	"CONTENT_BYTES",
	"CONTENT_JSON",
	"CONTENT_TEXT",
	"copyResponse",
	"existsSync",
	"missingFile",
	"unservableFile",
];

const OBJECT = { id: 1, name: "cudenix", nested: { ok: true }, tags: ["a", "b", "c"] };

const CHUNK = new TextEncoder().encode("hello world");

const scenario = (name: string, create: () => unknown, served = false): Scenario => {
	const sample = create();

	return {
		inputs: () =>
			Array.from({ length: BATCH }, (): Input => {
				const content = create();
				const reply = ok(content);

				return [response(reply), reply.content];
			}),
		name,
		served,
		status: sample === undefined || sample === null ? 204 : 200,
	};
};

const SCENARIOS: readonly Scenario[] = [
	scenario("json", () => OBJECT),
	scenario("text", () => "hello world"),
	scenario("bytes", () => new Uint8Array(64)),
	scenario("blob", () => new Blob(["hello world"])),
	scenario(
		"stream",
		() =>
			new ReadableStream({
				start(controller): void {
					controller.enqueue(CHUNK);
					controller.close();
				},
			}),
	),
	scenario("204 empty", () => undefined),
	scenario("path file", () => Bun.file(import.meta.path)),
	scenario("json served", () => OBJECT, true),
	scenario("text served", () => "hello world", true),
	scenario("path file served", () => Bun.file(import.meta.path), true),
];

const loadSubject = async (root: string, copy: string): Promise<Subject> => {
	const subject = new Map<string, BenchFunction<Input>>();

	for (const { name, served } of SCENARIOS) {
		const label = `${copy} ${name}`;

		subject.set(
			name,
			instantiate(
				sourceOf(
					root,
					filesOf(root),
					`(input) => toHead(input[0], input[1], ${served})`,
					DEPENDENCIES,
				),
				label,
				{
					...(await importRoot<Readonly<Record<string, unknown>>>(root, RESPONSE, label)),
					existsSync,
				},
			) as BenchFunction<Input>,
		);
	}

	return subject;
};

const normalize = async (output: unknown): Promise<Normalized> => {
	const result = output as Response;
	const { headers, status } = result;
	const entries = sortedHeaders(headers);
	const { body } = result;

	if (body === null) {
		return { body: "null", headers: entries, status };
	}

	return { body: (await result.text()) === "" ? "empty" : "present", headers: entries, status };
};

await runBench<Subject, Input>({
	check: (output, current) => {
		const { body, status } = output as Normalized;
		const expected = current as Scenario;

		if (status !== expected.status) {
			return `answered ${status}`;
		}

		return (body === "present") === expected.served ? undefined : `body ${body}`;
	},
	normalize: async (output) => normalize(output),
	scenarios: SCENARIOS,
	target: (subject, current) => subject.get(current.name),
	title: "HEAD response derivation",
	variants: [
		{ load: loadSubject, name: "current" },
		{
			decided: true,
			load: loadSubject,
			name: "cancel a blob body",
			root: () =>
				patchedRoot(currentRoot, HEAD, [
					["!isInMemory(content) && !(content instanceof Blob)", "!isInMemory(content)"],
				]),
		},
		{
			decided: true,
			load: loadSubject,
			name: "unservable check on every in-memory HEAD",
			root: () =>
				patchedRoot(currentRoot, HEAD, [
					[
						`	if (!served && isPathFile(content)) {
		const failed = unservableFile(content);

		if (failed !== undefined) {
			return failed;
		}
	}`,
						`	if (!served) {
		const failed = unservableFile(content);

		if (failed !== undefined) {
			return failed;
		}
	}`,
					],
				]),
		},
	],
});
