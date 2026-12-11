import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { fail, ok } from "@/core/reply";

import {
	argument,
	type BenchScenario,
	type BenchVariant,
	instantiate,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../harness";

type Input = readonly [
	content: unknown,
	cookies: unknown,
	staged: Staged | undefined,
	raw: Request,
	owned?: boolean,
];

interface Normalized {
	readonly body: string;
	readonly headers?: readonly (readonly [string, string])[];
	readonly status: number;
}

type Respond = (input: Input) => Response;

interface Scenario extends BenchScenario<Input> {
	readonly bodyOnly?: boolean;
	readonly gated?: boolean;
	readonly implicitType?: string;
	readonly iterable?: boolean;
	readonly status: number;
}

type Staged = readonly (readonly [name: string, value: string])[];

interface Subject {
	readonly classifies: boolean;
	create: (this: void, label: string) => Respond;
	readonly iterates: boolean;
}

const BATCH = 256;

const FILE = "src/core/response.ts";

const MARK = "src/utils/requests/in-memory-requests.ts";

const SERVERS = "src/core/servers.ts";

const STAGED_HEADERS = "src/utils/headers/staged-headers.ts";

const OBJECT = { id: 1, name: "cudenix", nested: { ok: true }, tags: ["a", "b", "c"] };

const RESPONSE_BRANCH = "return finishOwn(assertUnread(inner), cookies, headers, raw, owned);";

const OWN_COPY =
	"const result = inner === owned || raw !== void 0 && inner.status === 200 ? inner : copyResponse(inner);";

const RELEASE = "inner.body?.cancel().catch(ignore);\n";

const ITERABLE_CHECK =
	"if ((prototype === OBJECT_PROTOTYPE || prototype === null) && !(Symbol.asyncIterator in inner))";

const PROTOTYPE_CHECK = `  const prototype = Object.getPrototypeOf(inner);\n  ${ITERABLE_CHECK}\n    return CONTENT_JSON;\n`;

const RESPONSE_CHECK = "  if (inner instanceof Response)\n    return CONTENT_RESPONSE;\n";

const PRIMITIVE_CHECK =
	'if (typeof inner !== "object")\n    return typeof inner === "string" ? CONTENT_TEXT : CONTENT_JSON;';

const HEADERS_LOOP =
	'for (let i = 0;i < fieldNames.length; i++) {\n    const name = fieldNames[i];\n    if (name === "set-cookie" || name === "vary")\n      target.append(name, fieldValues[i]);\n    else\n      target.set(name, fieldValues[i]);\n  }';

const NULL_GUARD = "if (inner === null || Array.isArray(inner))";

const BINARY_CHECKS =
	"  if (ArrayBuffer.isView(inner) || inner instanceof ArrayBuffer || inner instanceof URLSearchParams)\n    return CONTENT_BYTES;\n  return inner instanceof Blob || inner instanceof ReadableStream || inner instanceof FormData || Symbol.asyncIterator in inner ? CONTENT_STREAM : CONTENT_JSON;";

const EMPTY_BRANCH =
	"const inner = content.content, { status } = content;\n  if (inner === null || inner === void 0)\n    return finish(status === 204 ? NOT_CONTENT.clone() : new Response(void 0, { status }), cookies, headers);";

const BINARY_GUARD =
	"if (kind === CONTENT_BYTES && !(inner instanceof URLSearchParams) && needsBinaryType(raw, server))";

const NEEDS_BINARY_TYPE =
	"needsBinaryType = (raw, server) => raw === void 0 ? server === void 0 : IN_MEMORY_REQUESTS.has(raw)";

const BINARY_INIT_CHOICE =
	", binaryInit = (inner, status) => {\n  if (inner.byteLength === 0)\n    return status === 200 ? void 0 : { status };\n  return status === 200 ? BINARY_INIT : { headers: BINARY_HEADERS, status };\n}";

const BINARY_RETURN = "return new Response(inner, binaryInit(inner, status));";

const STAGED_BINARY_RETURN =
	"return finish(new Response(inner, binaryInit(inner, status)), cookies, headers);";

const TYPED_INIT = "status === 200 ? BINARY_INIT : { headers: BINARY_HEADERS, status }";

const TYPED_RETURNS: readonly Replacement[] = [
	[BINARY_RETURN, `return new Response(inner, ${TYPED_INIT});`],
	[STAGED_BINARY_RETURN, `return finish(new Response(inner, ${TYPED_INIT}), cookies, headers);`],
];

const PLAIN_BODY =
	"return finish(status === 200 ? new Response(inner) : new Response(inner, { status }), cookies, headers);";

const BINARY_BRANCH = `${BINARY_GUARD}\n    ${STAGED_BINARY_RETURN}\n  ${PLAIN_BODY}`;

const subject = (
	root: string,
	copy: string,
	replacements: readonly Replacement[] = [],
): Subject => {
	const files = [MARK, STAGED_HEADERS, SERVERS].filter((file) =>
		existsSync(path.resolve(root, file)),
	);
	const staging = files.includes(STAGED_HEADERS) ? "StagedHeaders" : "Headers";
	const source = patch(
		sourceOf(
			root,
			[...files, FILE],
			`((stage) => (input) => response(input[0], input[1], stage(input[2]), input[3], undefined, input[4] ? input[0].content : undefined))((pairs) => {
	if (pairs === undefined)
		return undefined;
	const headers = new ${staging}();
	for (let i = 0; i < pairs.length; i++)
		headers.append(pairs[i][0], pairs[i][1]);
	return headers;
})`,
		),
		replacements,
	);

	const text = readFileSync(path.resolve(root, FILE), "utf8");

	return {
		classifies: text.includes("export const classifyContent"),
		create: (label) => instantiate(source, `${copy} ${label}`) as Respond,
		iterates:
			text.includes("!(Symbol.asyncIterator in inner)") &&
			!replacements.some(([from]) => from === ITERABLE_CHECK || from === BINARY_CHECKS),
	};
};

const variant = (name: string, replacements: readonly Replacement[]): BenchVariant<Subject> => ({
	decided: true,
	load: (root, copy) => subject(root, copy, replacements),
	name,
});

const shared = (create: () => Input): Scenario["inputs"] => {
	const inputs = Array.from({ length: BATCH }, create);

	return () => inputs;
};

const fresh =
	(create: () => Input): Scenario["inputs"] =>
	() =>
		Array.from({ length: BATCH }, create);

const staged = (): Staged => [["x-request-id", "abc"]];

const cookies = (): Staged => [
	["set-cookie", "a=1"],
	["set-cookie", "b=2"],
	["vary", "origin"],
];

const form = new FormData();

form.set("a", "1");
form.set("b", "dos");

const bytes = new Uint8Array(64);

const REQUEST = new Request("http://localhost/a");

const iterable = (): AsyncIterable<string> => ({
	async *[Symbol.asyncIterator](): AsyncGenerator<string> {
		yield "hello ";
		yield "world";
	},
});

const SCENARIOS: readonly Scenario[] = [
	{
		inputs: shared(() => [ok(OBJECT), undefined, undefined, REQUEST]),
		name: "json",
		status: 200,
	},
	{
		inputs: shared(() => [ok([OBJECT, OBJECT]), undefined, undefined, REQUEST]),
		name: "json-array",
		status: 200,
	},
	{
		inputs: shared(() => [ok(OBJECT, { status: 201 }), undefined, undefined, REQUEST]),
		name: "json-201",
		status: 201,
	},
	{
		implicitType: "text/plain;charset=utf-8",
		inputs: shared(() => [ok("hello world"), undefined, undefined, REQUEST]),
		name: "text",
		status: 200,
	},
	{
		implicitType: "application/octet-stream",
		inputs: shared(() => [ok(bytes), undefined, undefined, REQUEST]),
		name: "bytes",
		status: 200,
	},
	{
		implicitType: "application/octet-stream",
		inputs: shared(() => [ok(bytes, { status: 201 }), undefined, undefined, REQUEST]),
		name: "bytes 201",
		status: 201,
	},
	{
		implicitType: "application/octet-stream",
		inputs: shared(() => [ok(bytes), undefined, staged(), REQUEST]),
		name: "staged bytes",
		status: 200,
	},
	{
		inputs: shared(() => [ok(OBJECT), undefined, staged(), REQUEST]),
		name: "staged-json",
		status: 200,
	},
	{
		implicitType: "text/plain;charset=utf-8",
		inputs: shared(() => [ok("hello world"), undefined, staged(), REQUEST]),
		name: "staged-text",
		status: 200,
	},
	{
		inputs: shared(() => [ok(undefined), undefined, undefined, REQUEST]),
		name: "204 empty",
		status: 204,
	},
	{
		gated: true,
		inputs: shared(() => [fail(undefined, { status: 401 }), undefined, undefined, REQUEST]),
		name: "401 empty",
		status: 401,
	},
	{
		bodyOnly: true,
		inputs: shared(() => [ok(12_345), undefined, undefined, REQUEST]),
		name: "number",
		status: 200,
	},
	{
		implicitType: "text/plain;charset=utf-8",
		inputs: fresh(() => [ok(new Response("hello world")), undefined, undefined, REQUEST]),
		name: "raw-response",
		status: 200,
	},
	{
		implicitType: "text/plain;charset=utf-8",
		inputs: fresh(() => [ok(new Response("hello world")), undefined, staged(), REQUEST]),
		name: "raw-response staged",
		status: 200,
	},
	{
		gated: true,
		implicitType: "text/plain;charset=utf-8",
		inputs: fresh(() => [ok(new Response("hello world")), undefined, cookies(), REQUEST]),
		name: "set-cookie staged",
		status: 200,
	},
	{
		implicitType: "text/plain;charset=utf-8",
		inputs: fresh(() => [ok(new Response("hello world")), undefined, staged(), REQUEST, true]),
		name: "owned raw-response staged",
		status: 200,
	},
	{
		implicitType: "text/plain;charset=utf-8",
		inputs: fresh(() => [
			ok(
				new Response("hello world", {
					headers: { "content-type": "text/plain;charset=utf-8" },
				}),
			),
			undefined,
			staged(),
			REQUEST,
		]),
		name: "typed raw-response staged",
		status: 200,
	},
	{
		inputs: fresh(() => [
			ok(new Response(undefined, { status: 204 })),
			undefined,
			staged(),
			REQUEST,
		]),
		name: "204 raw-response staged",
		status: 204,
	},
	{
		inputs: fresh(() => [
			ok(Response.redirect("http://localhost/b", 302)),
			undefined,
			staged(),
			REQUEST,
		]),
		name: "redirect raw staged",
		status: 302,
	},
	{
		inputs: shared(() => [ok(form), undefined, undefined, REQUEST]),
		name: "form-data",
		status: 200,
	},
	{
		inputs: fresh(() => [ok(iterable()), undefined, undefined, REQUEST]),
		iterable: true,
		name: "iterable literal",
		status: 200,
	},
];

const normalize = async (output: unknown, scenario: Scenario): Promise<Normalized> => {
	const result = output as Response;
	const { headers, status } = result;
	const type = headers.get("content-type");
	const boundary = type?.match(/boundary=(?<boundary>.+)$/u)?.groups?.boundary;
	const text = await result.text();

	if (scenario.bodyOnly === true) {
		return { body: text, status };
	}

	const entries: [string, string][] = [];

	for (const [name, value] of headers) {
		if (name !== "content-type") {
			entries.push([name, value]);
		}
	}

	const wireType = type ?? scenario.implicitType;

	if (wireType !== undefined) {
		entries.push(["content-type", wireType]);
	}

	return {
		body: boundary === undefined ? text : text.replaceAll(boundary, "BOUNDARY"),
		headers: entries
			.map(([name, value]): [string, string] => [
				name,
				boundary === undefined ? value : value.replaceAll(boundary, "BOUNDARY"),
			])
			.toSorted(([left], [right]) => left.localeCompare(right)),
		status,
	};
};

const DECIDED: readonly BenchVariant<Subject>[] = [
	variant("for-of headers", [
		[
			HEADERS_LOOP,
			'for (const [name, value] of headers)\n    if (name === "set-cookie" || name === "vary")\n      target.append(name, value);\n    else\n      target.set(name, value);',
		],
	]),
	variant("mutate in place", [[OWN_COPY, "const result = inner;"]]),
	variant("copy always (clone + release)", [
		[OWN_COPY, "const result = inner === owned ? inner : copyResponse(inner);"],
	]),
	variant("copy off a typed 200", [
		[
			OWN_COPY,
			'const result = inner === owned || raw !== void 0 && inner.status === 200 && inner.headers.has("content-type") ? inner : copyResponse(inner);',
		],
	]),
	variant("copy body-less only", [
		[
			OWN_COPY,
			"const result = inner.body === null ? new Response(void 0, { headers: inner.headers, status: inner.status, statusText: inner.statusText }) : inner;",
		],
	]),
	variant("clone without release", [[RELEASE, ""]]),
	variant("copy with the body", [
		[
			OWN_COPY,
			"const result = inner === owned ? inner : new Response(inner.body, { headers: inner.headers, status: inner.status, statusText: inner.statusText });",
		],
	]),
	variant("no bodyUsed check", [
		[RESPONSE_BRANCH, "return finishOwn(inner, cookies, headers, raw, owned);"],
	]),
	variant("iterable literal as JSON", [
		[ITERABLE_CHECK, "if (prototype === OBJECT_PROTOTYPE || prototype === null)"],
	]),
	variant("response before prototype", [
		[PROTOTYPE_CHECK + RESPONSE_CHECK, RESPONSE_CHECK + PROTOTYPE_CHECK],
	]),
	variant("string first", [
		[
			PRIMITIVE_CHECK,
			'if (typeof inner === "string")\n    return CONTENT_TEXT;\n  if (typeof inner !== "object")\n    return CONTENT_JSON;',
		],
	]),
	variant("no null guard", [[NULL_GUARD, "if (Array.isArray(inner))"]]),
	variant("number as text", [
		[
			PRIMITIVE_CHECK,
			'if (typeof inner !== "object")\n    return typeof inner === "string" || typeof inner === "number" || typeof inner === "boolean" ? CONTENT_TEXT : CONTENT_JSON;',
		],
	]),
	variant("explicit text content-type", [
		[
			"const NOT_CONTENT = ",
			'const TEXT_HEADERS = { "content-type": "text/plain;charset=utf-8" }, TEXT_INIT = { headers: TEXT_HEADERS };\nconst NOT_CONTENT = ',
		],
		[
			PLAIN_BODY,
			'return finish(typeof inner === "string" ? new Response(inner, status === 200 ? TEXT_INIT : { headers: TEXT_HEADERS, status }) : status === 200 ? new Response(inner) : new Response(inner, { status }), cookies, headers);',
		],
	]),
	variant("w3 classifier", [
		[PRIMITIVE_CHECK, 'if (typeof inner !== "object")\n    return CONTENT_TEXT;'],
		[NULL_GUARD, "if (Array.isArray(inner))"],
		[
			BINARY_CHECKS,
			'  const name = inner.constructor?.name;\n  if (name === void 0 || name === "Object" || name === "Array")\n    return CONTENT_JSON;\n  return name === "Response" ? CONTENT_RESPONSE : CONTENT_TEXT;',
		],
	]),
	variant("status after empty check", [
		[
			EMPTY_BRANCH,
			"const inner = content.content;\n  if (inner === null || inner === void 0)\n    return finish(content.status === 204 ? NOT_CONTENT.clone() : new Response(void 0, { status: content.status }), cookies, headers);\n  const { status } = content;",
		],
	]),
	variant("no binary type", [[BINARY_BRANCH, PLAIN_BODY]]),
	variant("always binary type", [[NEEDS_BINARY_TYPE, "needsBinaryType = () => !0"]]),
	variant("symbol mark", [
		[
			NEEDS_BINARY_TYPE,
			'IN_MEMORY = Symbol.for("cudenix.in-memory"), needsBinaryType = (raw, server) => raw === void 0 ? server === void 0 : raw[IN_MEMORY] === !0',
		],
	]),
	variant("no empty bytes check", [[BINARY_INIT_CHOICE, ""], ...TYPED_RETURNS]),
	variant("empty bytes check inside needsBinaryType", [
		[
			`${NEEDS_BINARY_TYPE}${BINARY_INIT_CHOICE}`,
			"needsBinaryType = (inner, raw, server) => (raw === void 0 ? server === void 0 : IN_MEMORY_REQUESTS.has(raw)) && inner.byteLength !== 0",
		],
		[BINARY_GUARD, BINARY_GUARD.replace("(raw, server)", "(inner, raw, server)")],
		[BINARY_GUARD, BINARY_GUARD.replace("(raw, server)", "(inner, raw, server)")],
		...TYPED_RETURNS,
	]),
	variant("empty bytes check inline", [
		[BINARY_INIT_CHOICE, ""],
		[BINARY_GUARD, BINARY_GUARD.replace("))", ") && inner.byteLength !== 0)")],
		[BINARY_GUARD, BINARY_GUARD.replace("))", ") && inner.byteLength !== 0)")],
		...TYPED_RETURNS,
	]),
	variant("empty bytes check in a nested function", [
		[
			BINARY_INIT_CHOICE,
			", bytesNeedType = (inner, raw, server) => needsBinaryType(raw, server) && inner.byteLength !== 0",
		],
		[BINARY_GUARD, BINARY_GUARD.replace("needsBinaryType(raw", "bytesNeedType(inner, raw")],
		[BINARY_GUARD, BINARY_GUARD.replace("needsBinaryType(raw", "bytesNeedType(inner, raw")],
		...TYPED_RETURNS,
	]),
];

const base = argument("base");

await runBench<Subject, Input>({
	check: (output, scenario) => {
		const { status } = output as Normalized;

		return status === (scenario as Scenario).status ? undefined : `answered ${status}`;
	},
	normalize: async (output, scenario) => normalize(output, scenario as Scenario),
	scenarios: SCENARIOS,
	target: (loaded, scenario) =>
		((scenario as Scenario).gated === true && !loaded.classifies) ||
		((scenario as Scenario).iterable === true && !loaded.iterates)
			? undefined
			: loaded.create(scenario.name),
	time: 150,
	title: "response materialization",
	variants: [
		{ load: (root, copy) => subject(root, copy), name: "current" },
		...DECIDED,
		...(base === undefined
			? []
			: [{ load: (_root: string, copy: string) => subject(base, copy), name: "base copy" }]),
	],
	warmupTime: 50,
});
