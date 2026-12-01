import { fail, ok } from "@/core/reply";
import type { AnySSEFrame } from "@/utils/types/sse-frame";

import {
	type BenchScenario,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

interface Serializers {
	serializeFrame: (this: void, frame: AnySSEFrame) => string;
	serializeReturn: (this: void, value: unknown) => string;
}

interface Subject {
	readonly caps: boolean;
	make: (this: void, label: string) => Serializers;
}

const FILE = "src/utils/sse/serialize-frame.ts";
const EXPORTS = "{ serializeFrame, serializeReturn }";
const BATCH = 128;
const LARGE_BATCH = 16;
const RETURN_FRAME = "return frame";
const CAPPED_RETRY = "retry above the timer limit";

const GATE = String.raw`UNSAFE_OR_NON_ASCII = /[\0\n\r\u0080-\u{10FFFF}]/u;`;
const UNSAFE_DECLARATION = String.raw`const UNSAFE = /[\0\n\r]/gu, LINE_BREAK = /[\0\n\r]/, MAX_RETRY = 2147483647, NON_ASCII = /[^\0-\u007F]/u, ${GATE}`;
const ID_STRIP = 'id.replaceAll(UNSAFE, "")';
const STRIPPED_ID_FIELD = `fields += \`id: \${${ID_STRIP}}
\`;`;
const ID_FIELDS = `if (id !== void 0)
    if (UNSAFE_OR_NON_ASCII.test(id)) {
      if (NON_ASCII.test(id))
        throw TypeError("an event stream id must be ASCII");
      ${STRIPPED_ID_FIELD}
    } else
      fields += \`id: \${id}
\`;`;
const EVENT_CHECK = "LINE_BREAK.test(event)";
const DATA_RETURN = `return \`data: \${JSON.stringify(frame.data) ?? "null"}

\`;`;
const FAST_GUARD = "if (id === void 0 && event === void 0 && retry === void 0)";
const FAST_PATH = `${FAST_GUARD}
    ${DATA_RETURN}`;
const FIELDS_DATA = "const data = JSON.stringify(frame.data);";
const FIELDS_RETURN = `return \`\${fields}data: \${data ?? "null"}

\`;`;
const RETURN_RETURN = `return \`event: return
data: \${JSON.stringify(value) ?? "null"}

\`;`;
const RETRY_FIELD = "retry < MAX_RETRY ? Math.trunc(retry) : MAX_RETRY";

const includesBreak = (name: string): string =>
	`${name}.includes("\\n") || ${name}.includes("\\r") || ${name}.includes("\\0")`;

const REPLACE_ALL_EVENT: readonly Replacement[] = [
	[EVENT_CHECK, 'event.replaceAll(UNSAFE, "") !== event'],
];

const INCLUDES_EVENT: readonly Replacement[] = [
	[EVENT_CHECK, includesBreak("event")],
];

const NO_FAST_PATH: readonly Replacement[] = [[FAST_PATH, ""]];

const CONCATENATION: readonly Replacement[] = [
	[
		DATA_RETURN,
		String.raw`return "data: " + (JSON.stringify(frame.data) ?? "null") + "\n\n";`,
	],
	[STRIPPED_ID_FIELD, `fields += "id: " + ${ID_STRIP} + "\\n";`],
	[
		`fields += \`id: \${id}
\`;`,
		String.raw`fields += "id: " + id + "\n";`,
	],
	[
		`fields += \`event: \${event}
\`;`,
		String.raw`fields += "event: " + event + "\n";`,
	],
	[
		`fields += \`retry: \${${RETRY_FIELD}}
\`;`,
		`fields += "retry: " + (${RETRY_FIELD}) + "\\n";`,
	],
	[
		FIELDS_RETURN,
		String.raw`return fields + "data: " + (data ?? "null") + "\n\n";`,
	],
	[
		RETURN_RETURN,
		String.raw`return "event: return\ndata: " + (JSON.stringify(value) ?? "null") + "\n\n";`,
	],
];

const DATA_LINE_HELPER: readonly Replacement[] = [
	[FAST_PATH, `${FAST_GUARD}\n    return dataLine(frame.data);`],
	[FIELDS_DATA, ""],
	[FIELDS_RETURN, "return fields + dataLine(frame.data);"],
	[RETURN_RETURN, "return `event: return\\n${dataLine(value)}`;"],
	[
		UNSAFE_DECLARATION,
		`${UNSAFE_DECLARATION}
const dataLine = (value) => \`data: \${JSON.stringify(value) ?? "null"}

\`;`,
	],
];

const NO_ASCII_CHECK: readonly Replacement[] = [
	[ID_FIELDS, `if (id !== void 0)\n    ${STRIPPED_ID_FIELD}`],
];

const SEPARATE_ASCII_TEST: readonly Replacement[] = [
	[
		ID_FIELDS,
		`if (id !== void 0) {\n    if (NON_ASCII.test(id))\n      throw TypeError("an event stream id must be ASCII");\n    ${STRIPPED_ID_FIELD}\n  }`,
	],
];

const gate = (regexp: string): readonly Replacement[] => [
	[GATE, `UNSAFE_OR_NON_ASCII = ${regexp};`],
];

const MATH_MIN_RETRY: readonly Replacement[] = [
	[RETRY_FIELD, "Math.min(Math.trunc(retry), MAX_RETRY)"],
];

const WORDS = [
	"order",
	"Montevideo",
	"portería",
	"shipped",
	'"quoted"',
	"después",
	"warehouse",
	"Lucía",
];

const text = (size: number, seed: number): string => {
	let value = "";

	for (let i = 0; value.length < size; i++) {
		value += `${WORDS[(seed + i) % WORDS.length]} `;
	}

	return value.slice(0, size);
};

const record = (i: number): unknown => ({
	id: i,
	items: [`sku-${i}`, `sku-${i + 1}`],
	status: i % 2 === 0 ? "shipped" : "pending",
	total: 12.5 + i,
});

const batch = (
	size: number,
	build: (i: number) => unknown,
): BenchScenario<unknown>["inputs"] => {
	const list = Array.from({ length: size }, (_, i) => build(i));

	return () => list;
};

const load =
	(replacements: readonly Replacement[]) =>
	(root: string, copy: string): Subject => {
		const source = patch(sourceOf(root, FILE, EXPORTS), replacements);

		return {
			caps: source.includes("MAX_RETRY"),
			make: instancesOf(source, copy),
		};
	};

await runBench<Subject, unknown>({
	check: (output) =>
		typeof output === "string" && output.endsWith("\n\n")
			? undefined
			: "not a frame",
	scenarios: [
		{
			inputs: batch(BATCH, (i) => ({ data: record(i) })),
			name: "data object",
		},
		{
			inputs: batch(BATCH, (i) => ({ data: `token ${i}` })),
			name: "data string",
		},
		{
			inputs: batch(BATCH, (i) => ({
				data: record(i),
				event: "order",
				id: `${1000 + i}`,
				retry: 1500,
			})),
			name: "all fields",
		},
		{
			inputs: batch(BATCH, (i) => ({
				data: record(i),
				event: "order",
				id: `${1000 + i}\r\n${i}`,
			})),
			name: "unsafe id",
		},
		{
			inputs: batch(BATCH, (i) => ({
				data: `token ${i}`,
				id: `0193a5c2-7f4e-7b1d-9c3a-${String(i).padStart(12, "0")}`,
			})),
			name: "uuid id",
		},
		{
			inputs: batch(BATCH, (i) => ({
				data: `token ${i}`,
				event: i % 2 === 0 ? "order.shipped" : "order.pending",
			})),
			name: "event only",
		},
		{
			inputs: batch(BATCH, (i) => ({
				data: i,
				retry: i % 2 === 0 ? 1e21 : Infinity,
			})),
			name: CAPPED_RETRY,
		},
		{
			inputs: batch(LARGE_BATCH, (i) => ({
				data: { seq: i, text: text(10_240, i) },
				id: `${i}`,
			})),
			name: "10 KB data",
		},
		{
			inputs: batch(BATCH, (i) =>
				i % 4 === 0
					? fail({ code: "gone", seq: i }, { status: 410 })
					: ok({ count: i, done: true }),
			),
			name: RETURN_FRAME,
		},
	],
	target: ({ caps, make }, scenario) => {
		if (scenario.name === CAPPED_RETRY && !caps) {
			return undefined;
		}

		const serializers = make(scenario.name);

		return scenario.name === RETURN_FRAME
			? serializers.serializeReturn
			: (serializers.serializeFrame as (input: unknown) => string);
	},
	title: "serializeFrame",
	variants: [
		{ load: load([]), name: "current" },
		{
			decided: true,
			load: load(NO_FAST_PATH),
			name: "no data-only fast path",
		},
		{
			decided: true,
			load: load(CONCATENATION),
			name: "string concatenation",
		},
		{
			decided: true,
			load: load(DATA_LINE_HELPER),
			name: "data line helper",
		},
		{ load: load(REPLACE_ALL_EVENT), name: "replaceAll event check" },
		{ load: load(INCLUDES_EVENT), name: "includes event check" },
		{ load: load(MATH_MIN_RETRY), name: "Math.min retry" },
		{
			// 0.934 on all fields, 1.047 on an unsafe id and 1.095 on a uuid id: about 2 ns per long id buys the round trip of Last-Event-ID
			decided: true,
			load: load(NO_ASCII_CHECK),
			name: "x no ASCII id check",
		},
		{
			decided: true,
			load: load(SEPARATE_ASCII_TEST),
			name: "ASCII test before an unconditional replaceAll",
		},
		{
			// 0.996, 1.000 and 1.013: a tie, so the u flag oxlint asks for stays
			decided: true,
			load: load(gate(String.raw`/[\0\n\r\u0080-\uFFFF]/`)),
			name: "gate without u",
		},
		{
			decided: true,
			load: load(
				gate(String.raw`/[^\u0001-\u0009\u000B\u000C\u000E-\u007F]/u`),
			),
			name: "negated gate with u",
		},
	],
});
