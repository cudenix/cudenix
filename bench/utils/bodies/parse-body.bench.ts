import { existsSync } from "node:fs";
import path from "node:path";

import {
	type BenchScenario,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Parser = (request: Request) => unknown;

interface Read {
	then: (onFulfilled: (value: unknown) => unknown) => unknown;
}

type Subject = (name: string) => Parser;

const URLENCODED_FILES = [
	"src/utils/encodings/hex-values.ts",
	"src/utils/urls/parse-urlencoded.ts",
];
const READ_FORM_DATA = "src/utils/bodies/read-form-data.ts";
const MEDIA_TYPES = "src/utils/headers/media-types.ts";
const parseBodyFiles = (root: string): string[] => [
	...URLENCODED_FILES,
	...[READ_FORM_DATA, MEDIA_TYPES].filter((file) =>
		existsSync(path.join(root, file)),
	),
	"src/utils/bodies/parse-body.ts",
];

const CASCADE = String.raw`const BINARY = /^application\/octet-stream[\t ]*(?:[,;]|$)/i;
const JSON_TYPE = /^application\/json[\t ]*(?:[,;]|$)/i;
const MULTIPART = /^multipart\/form-data[\t ]*(?:[,;]|$)/i;
const URLENCODED = /^application\/x-www-form-urlencoded[\t ]*(?:[,;]|$)/i;
const formDataToJSON = (form) => form.toJSON();
const parseForm = (text) => parseUrlencoded(text, 0, text.length, false);
const parse = (request) => {
	const type = request.headers.get("content-type");
	if (type === null || type === "") {
		return request.text();
	}
	if (JSON_TYPE.test(type)) {
		return request.json();
	}
	if (BINARY.test(type)) {
		return request.arrayBuffer();
	}
	if (URLENCODED.test(type)) {
		return request.text().then(parseForm);
	}
	if (MULTIPART.test(type)) {
		return request.formData().then(formDataToJSON);
	}
	return request.text();
};`;

const CASCADE_NAME = "cascade 2729f32";
const READ = "read";
const CLASSIFY = "classify";

const PLAN_ORDER_NAME = "plan order, inline";

const PLAN_ORDER = String.raw`const parseBody = (request) => {
	const contentType = request.headers.get("content-type");
	if (contentType === null || contentType === "") {
		return request.arrayBuffer().then(nonEmpty);
	}
	if (contentType.startsWith("application/json") && (contentType.length === 16 || contentType.charCodeAt(16) === 59)) {
		return request.json();
	}
	const code = contentType.charCodeAt(12);
	switch (code >= 65 && code <= 90 ? code + 32 : code) {
		case 106: {
			if (JSON_MEDIA_TYPE.test(contentType)) {
				return request.json();
			}
			break;
		}
		case 111: {
			if (BINARY_MEDIA_TYPE.test(contentType)) {
				return request.arrayBuffer();
			}
			break;
		}
		case 114: {
			if (MULTIPART_MEDIA_TYPE.test(contentType)) {
				return request.formData().then(readFormData);
			}
			break;
		}
		case 120: {
			if (URLENCODED_MEDIA_TYPE.test(contentType)) {
				return request.text().then(parseUrlencodedBody);
			}
			break;
		}
		default:
	}
	if (contentType.includes("+") && JSON_SUFFIX_MEDIA_TYPE.test(contentType)) {
		return request.json();
	}
	return TEXT_MEDIA_TYPE.test(contentType) ? request.text() : request.arrayBuffer();
};`;

const NO_JSON_SHORTCUT: readonly Replacement[] = [
	[
		'  if ((contentType.length === 16 || contentType.charCodeAt(16) === 59) && contentType.startsWith("application/json"))\n    return request.json();\n',
		"",
	],
];

const REGEX_KNOWN: readonly Replacement[] = [
	[
		'(contentType.length === 24 || contentType.charCodeAt(24) === 59) && contentType.startsWith("application/octet-stream") || ',
		"",
	],
	[
		'contentType.charCodeAt(19) === 59 && contentType.startsWith("multipart/form-data") || ',
		"",
	],
	[
		'(contentType.length === 33 || contentType.charCodeAt(33) === 59) && contentType.startsWith("application/x-www-form-urlencoded") || ',
		"",
	],
];

const replaceParseBody = (source: string, body: string): string =>
	`${source.slice(0, source.indexOf("const parseBody = "))}${body}\nreturn parseBody;`;

const json = JSON.stringify({
	customer: { email: "lucia@example.com", id: 731 },
	items: [
		{ quantity: 2, sku: "T-938" },
		{ quantity: 1, sku: "L-712" },
	],
	notes: "Enviar después de las 15:00",
});
const form =
	"name=Luc%C3%ADa+Ramos&city=Montevideo&tag=home&tag=new&notes=Entregar+en+porter%C3%ADa";
const boundary = "----BenchOrder57ef";
const multipart = [
	...Object.entries({
		city: "Montevideo",
		name: "Lucía",
		notes: "Entregar en portería",
	}).map(
		([field, value]) =>
			`--${boundary}\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${value}\r\n`,
	),
	`--${boundary}--\r\n`,
].join("");
const part = (name: string, value: string): string =>
	`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const filePart = (name: string, filename: string): string =>
	`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n${"P".repeat(2048)}\r\n`;
const multipartList = [
	filePart("files[]", "a.png"),
	filePart("files[]", "b.png"),
	part("name", "Lucía"),
	part("tags[]", "home"),
	`--${boundary}--\r\n`,
].join("");
const binary = new Uint8Array(2048).fill(157);
// ASCII bytes keep the legacy text reading foldable back into the same ArrayBuffer
const image = new Uint8Array(2048).fill(80);
const textBody =
	"Order 97ae50 was received. Please confirm the requested delivery time.";
const xml =
	'<?xml version="1.0"?><order id="97ae50"><item sku="T-938" quantity="2"/></order>';

type Case = readonly [body: Bun.BodyInit | undefined, type?: string];

const READ_CASES: Readonly<Record<string, readonly Case[]>> = {
	"+json": [
		[json, "application/problem+json"],
		[json, "application/vnd.api+json"],
		[json, "application/merge-patch+json; charset=utf-8"],
	],
	json: [
		[json, "application/json"],
		[json, "application/json; charset=utf-8"],
		[json, "application/json"],
	],
	"known non-json": [
		[binary, "application/octet-stream"],
		[multipart, `multipart/form-data; boundary=${boundary}`],
		[form, "application/x-www-form-urlencoded"],
		[form, "application/x-www-form-urlencoded; charset=UTF-8"],
	],
	"multipart key[]": [
		[multipartList, `multipart/form-data; boundary=${boundary}`],
	],
	none: [[image], [undefined], [textBody], [undefined, ""]],
	other: [
		[xml, "application/xml"],
		[image, "image/png"],
		[image, "application/pdf"],
	],
	text: [
		[textBody, "text/plain; charset=utf-8"],
		[textBody, "text/csv"],
		[textBody, "text/plain"],
		[textBody, "text/html; charset=utf-8"],
	],
};

const CLASSIFY_TYPES: Readonly<
	Record<string, readonly (string | undefined)[]>
> = {
	"+json": [
		"application/problem+json",
		"application/vnd.api+json",
		"application/merge-patch+json; charset=utf-8",
	],
	json: [
		"application/json",
		"application/json; charset=utf-8",
		"application/json",
	],
	known: [
		"application/octet-stream",
		`multipart/form-data; boundary=${boundary}`,
		"application/x-www-form-urlencoded",
		"application/x-www-form-urlencoded; charset=UTF-8",
	],
	none: [undefined, ""],
	other: ["application/xml", "image/png", "application/pdf"],
	text: [
		"text/plain; charset=utf-8",
		"text/csv",
		"text/plain",
		"text/html; charset=utf-8",
	],
};

const READ_BATCH = 64;
const CLASSIFY_BATCH = 512;

const requestFor = ([body, type]: Case): Request =>
	new Request("https://example.test/orders", {
		body,
		headers: type === undefined ? undefined : { "content-type": type },
		method: "POST",
	});

const BUFFER = new ArrayBuffer(1);
const FORM_FIELDS = { form: "fields" };
const JSON_VALUE = { json: "value" };
const TEXT = "";

const KINDS = new Map<unknown, string>([
	[BUFFER, "arrayBuffer"],
	[FORM_FIELDS, "formData"],
	[JSON_VALUE, "json"],
	[TEXT, "text"],
]);

const reader = (payload: unknown): Read => ({
	// oxlint-disable-next-line unicorn/no-thenable -- a sync thenable keeps the body read and its microtask out of the timed classification
	then: (onFulfilled) => onFulfilled(payload),
});

class ClassifyRequest extends Request {}

for (const [name, read] of [
	["arrayBuffer", reader(BUFFER)],
	[
		"formData",
		{
			// oxlint-disable-next-line unicorn/no-thenable -- the form reader is timed in the read scenarios, not in the classification
			then: () => FORM_FIELDS,
		},
	],
	["json", reader(JSON_VALUE)],
	["text", reader(TEXT)],
] as const) {
	Object.defineProperty(ClassifyRequest.prototype, name, {
		configurable: true,
		value: (): Read => read,
		writable: true,
	});
}

const classifyRequests = (types: readonly (string | undefined)[]): Request[] =>
	Array.from(
		{ length: CLASSIFY_BATCH },
		(_, i) =>
			new ClassifyRequest("https://example.test/orders", {
				headers:
					types[i % types.length] === undefined
						? undefined
						: { "content-type": types[i % types.length]! },
				method: "POST",
			}),
	);

const encoder = new TextEncoder();

const toBuffer = (text: string): ArrayBuffer | undefined =>
	text === "" ? undefined : encoder.encode(text).buffer;

const kindOf = (output: unknown, scenario: BenchScenario<Request>): unknown =>
	scenario.modes?.includes(CLASSIFY) === true
		? (KINDS.get(output) ?? output)
		: output;

const LEGACY = new Set(["base", CASCADE_NAME]);

const foldLists = (output: unknown): unknown => {
	const fields = output as Record<string, unknown>;
	const folded: Record<string, unknown> = {};

	for (const name of Object.keys(fields)) {
		const value = fields[name];

		if (name.endsWith("[]")) {
			folded[name.slice(0, -2)] = Array.isArray(value) ? value : [value];
		} else {
			folded[name] = value;
		}
	}

	return folded;
};

const FOLDS: Readonly<Record<string, (output: unknown) => unknown>> = {
	"+json": (output) =>
		typeof output === "string" ? (JSON.parse(output) as unknown) : output,
	"classify +json": (output) => (output === "text" ? "json" : output),
	"classify none": (output) => (output === "text" ? "arrayBuffer" : output),
	"classify other": (output) => (output === "text" ? "arrayBuffer" : output),
	"multipart key[]": foldLists,
	none: (output) => (typeof output === "string" ? toBuffer(output) : output),
	other: (output) => (typeof output === "string" ? toBuffer(output) : output),
};

const isObject = (output: unknown): boolean =>
	typeof output === "object" &&
	output !== null &&
	!(output instanceof ArrayBuffer);

const EXPECTED: Readonly<Record<string, (output: unknown) => boolean>> = {
	"+json": isObject,
	"classify +json": (output) => output === "json",
	"classify json": (output) => output === "json",
	"classify known": (output) =>
		output === "arrayBuffer" || output === "formData" || isObject(output),
	"classify none": (output) => output === "arrayBuffer",
	"classify other": (output) => output === "arrayBuffer",
	"classify text": (output) => output === "text",
	json: isObject,
	"known non-json": (output) =>
		output instanceof ArrayBuffer || isObject(output),
	"multipart key[]": isObject,
	none: (output) => output === undefined || output instanceof ArrayBuffer,
	other: (output) => output instanceof ArrayBuffer,
	text: (output) => typeof output === "string",
};

const scenarios: BenchScenario<Request>[] = [
	...Object.entries(READ_CASES).map(([name, cases]) => ({
		inputs: (): Request[] =>
			Array.from({ length: READ_BATCH }, (_, i) =>
				requestFor(cases[i % cases.length]!),
			),
		modes: [READ],
		name,
	})),
	...Object.entries(CLASSIFY_TYPES).map(([family, types]) => {
		const requests = classifyRequests(types);

		return {
			inputs: (): Request[] => requests,
			modes: [CLASSIFY],
			name: `${CLASSIFY} ${family}`,
		};
	}),
];

const instances =
	(source: (root: string) => string) =>
	(root: string, copy: string): Subject => {
		const code = source(root);

		return instancesOf(code, copy);
	};

await runBench<Subject, Request>({
	async: true,
	check: (output, scenario) =>
		EXPECTED[scenario.name]!(output)
			? undefined
			: `unexpected reader result ${Bun.inspect(output).slice(0, 80)}`,
	modes: [READ, CLASSIFY],
	normalize: (output, scenario, variant) =>
		LEGACY.has(variant) && scenario.name in FOLDS
			? FOLDS[scenario.name]!(kindOf(output, scenario))
			: kindOf(output, scenario),
	scenarios,
	target: (create, scenario) => create(scenario.name),
	title: "parseBody",
	variants: [
		{
			load: instances((root) =>
				sourceOf(root, parseBodyFiles(root), "parseBody"),
			),
			name: "current",
		},
		{
			decided: true,
			load: instances(
				(root) =>
					`${CASCADE}\n${sourceOf(root, URLENCODED_FILES, "parse")}`,
			),
			name: CASCADE_NAME,
		},
		{
			decided: true,
			load: instances((root) =>
				replaceParseBody(
					sourceOf(root, parseBodyFiles(root), "parseBody"),
					PLAN_ORDER,
				),
			),
			name: PLAN_ORDER_NAME,
		},
		{
			decided: true,
			load: instances((root) =>
				patch(
					sourceOf(root, parseBodyFiles(root), "parseBody"),
					REGEX_KNOWN,
				),
			),
			name: "regex only for known types",
		},
		{
			decided: true,
			load: instances((root) =>
				patch(
					sourceOf(root, parseBodyFiles(root), "parseBody"),
					NO_JSON_SHORTCUT,
				),
			),
			name: "no json shortcut",
		},
	],
});
