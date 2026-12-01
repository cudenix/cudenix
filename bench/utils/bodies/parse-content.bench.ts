import { existsSync } from "node:fs";
import path from "node:path";

import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Parse = (response: Response) => unknown;

type Subject = (name: string) => Parse;

const FILE = "src/utils/bodies/parse-content.ts";

const MEDIA_TYPES = "src/utils/headers/media-types.ts";

const filesOf = (root: string): string[] =>
	existsSync(path.join(root, MEDIA_TYPES)) ? [MEDIA_TYPES, FILE] : [FILE];

const BYTES = new Uint8Array(512).fill(7);

const STATUS_CHECK = "if (status === 204 || status === 205 || status === 304)";

const BODY_NULL_FIRST: readonly Replacement[] = [
	[
		STATUS_CHECK,
		"if (response.body === null || status === 204 || status === 205 || status === 304)",
	],
];

const JSON_CHECK =
	'if (JSON_MEDIA_TYPE.test(contentType) || contentType.includes("+") && JSON_SUFFIX_MEDIA_TYPE.test(contentType))';

const SINGLE_REGEXP: readonly Replacement[] = [
	[
		"const parseContent = (response) =>",
		String.raw`const SINGLE_JSON = /^(?:application\/json|[^\t ,;]*\+json)[\t ]*(?:[,;]|$)/i;
const parseContent = (response) =>`,
	],
	[JSON_CHECK, "if (SINGLE_JSON.test(contentType))"],
];

const STARTS_WITH_SHORTCUT: readonly Replacement[] = [
	[
		JSON_CHECK,
		'if ((contentType.length === 16 || contentType.charCodeAt(16) === 59) && contentType.startsWith("application/json") || JSON_MEDIA_TYPE.test(contentType) || contentType.includes("+") && JSON_SUFFIX_MEDIA_TYPE.test(contentType))',
	],
];

const HEAD = String.raw`const parseContent = (response) => {
  const { status } = response;
  if (status === 204 || status === 205 || status === 304)
    return;
  const contentType = response.headers.get("content-type");
  if (contentType === null || contentType === "")
    return response.bytes().then(untyped);
  if (JSON_MEDIA_TYPE.test(contentType))
    return response.json();
  const suffixed = contentType.includes("+");
  if (suffixed && JSON_SUFFIX_MEDIA_TYPE.test(contentType))
    return response.json();`;

const SUFFIXED_ONCE = String.raw`${HEAD}
  if (TEXT_MEDIA_TYPE.test(contentType))
    return response.text().then(emptyToUndefined);
  if (MULTIPART_MEDIA_TYPE.test(contentType))
    return response.formData();
  if (URLENCODED_MEDIA_TYPE.test(contentType))
    return response.text().then(toSearchParams);
  return TEXTUAL_MEDIA_TYPE.test(contentType) || suffixed && XML_SUFFIX_MEDIA_TYPE.test(contentType) ? response.text().then(emptyToUndefined) : response.blob();
};`;

const ONE_TEXTUAL_REGEXP = String.raw`const TEXTUAL_OR_XML = /^(?:application\/(?:xml|javascript|ecmascript)|[^	 ,;]*\+xml)[	 ]*(?:[,;]|$)/i;
${HEAD}
  if (TEXT_MEDIA_TYPE.test(contentType))
    return response.text().then(emptyToUndefined);
  if (MULTIPART_MEDIA_TYPE.test(contentType))
    return response.formData();
  if (URLENCODED_MEDIA_TYPE.test(contentType))
    return response.text().then(toSearchParams);
  return TEXTUAL_OR_XML.test(contentType) ? response.text().then(emptyToUndefined) : response.blob();
};`;

const FIRST_CHAR = String.raw`${HEAD}
  const first = contentType.charCodeAt(0) | 32;
  if (first === 116) {
    if (TEXT_MEDIA_TYPE.test(contentType))
      return response.text().then(emptyToUndefined);
  } else if (first === 109) {
    if (MULTIPART_MEDIA_TYPE.test(contentType))
      return response.formData();
  } else if (first === 97) {
    if (URLENCODED_MEDIA_TYPE.test(contentType))
      return response.text().then(toSearchParams);
    if (TEXTUAL_MEDIA_TYPE.test(contentType))
      return response.text().then(emptyToUndefined);
  }
  return suffixed && XML_SUFFIX_MEDIA_TYPE.test(contentType) ? response.text().then(emptyToUndefined) : response.blob();
};`;

const FIRST_CHAR_AT_13 = String.raw`${HEAD}
  const first = contentType.charCodeAt(0) | 32;
  if (first === 116) {
    if (TEXT_MEDIA_TYPE.test(contentType))
      return response.text().then(emptyToUndefined);
  } else if (first === 109) {
    if (MULTIPART_MEDIA_TYPE.test(contentType))
      return response.formData();
  } else if (first === 97) {
    const code = contentType.charCodeAt(13) | 32;
    if (code === 45) {
      if (URLENCODED_MEDIA_TYPE.test(contentType))
        return response.text().then(toSearchParams);
    } else if ((code === 109 || code === 97 || code === 99) && TEXTUAL_MEDIA_TYPE.test(contentType))
      return response.text().then(emptyToUndefined);
  }
  return suffixed && XML_SUFFIX_MEDIA_TYPE.test(contentType) ? response.text().then(emptyToUndefined) : response.blob();
};`;

const UNBOUNDED_CHAR_13: readonly Replacement[] = [
	[
		"const code = contentType.length > 13 ? contentType.charCodeAt(13) : 0",
		"const code = contentType.charCodeAt(13)",
	],
];

const UNGUARDED_TEXTUAL: readonly Replacement[] = [
	[
		"const code = contentType.length > 13 ? contentType.charCodeAt(13) : 0, lower = code >= 65 && code <= 90 ? code + 32 : code;\n  return (lower === 97 || lower === 99 || lower === 109) && TEXTUAL_MEDIA_TYPE.test(contentType)",
		"return TEXTUAL_MEDIA_TYPE.test(contentType)",
	],
];

const replaceParseContent = (source: string, body: string): string =>
	`${source.slice(0, source.indexOf("const parseContent = "))}${body}\nreturn parseContent;`;

const TEXT_JSON_PARSE: readonly Replacement[] = [
	[
		"const parseContent = (response) =>",
		'const parseJson = (text) => text === "" ? void 0 : JSON.parse(text);\nconst parseContent = (response) =>',
	],
	["return response.json();", "return response.text().then(parseJson);"],
];

const variant = (
	name: string,
	replacements: readonly Replacement[] = [],
	body?: string,
): BenchVariant<Subject> => ({
	decided: replacements.length > 0 || body !== undefined,
	load: (root, copy) => {
		const patched = patch(
			sourceOf(root, filesOf(root), "parseContent"),
			replacements,
		);
		const source =
			body === undefined ? patched : replaceParseContent(patched, body);

		return instancesOf(source, copy);
	},
	name,
});

const scenario = (
	name: string,
	make: (i: number) => Response,
): BenchScenario<Response> => ({
	inputs: () => Array.from({ length: 64 }, (_, i) => make(i)),
	name,
});

await runBench<Subject, Response>({
	async: true,
	normalize: (output) =>
		output instanceof Blob ? `blob ${output.size} ${output.type}` : output,
	scenarios: [
		scenario("json", (i) => Response.json({ id: i, name: "user" })),
		scenario(
			"problem+json",
			(i) =>
				new Response(`{"status":422,"id":${i}}`, {
					headers: {
						"content-type":
							"application/problem+json; charset=utf-8",
					},
				}),
		),
		scenario(
			"text",
			(i) =>
				new Response(`hello ${i}`, {
					headers: { "content-type": "text/plain;charset=utf-8" },
				}),
		),
		scenario("no content-type", (i) => new Response(`hello ${i}`)),
		scenario(
			"ndjson",
			(i) =>
				new Response(`{"id":${i}}\n`, {
					headers: { "content-type": "application/x-ndjson" },
				}),
		),
		scenario(
			"png",
			() =>
				new Response(BYTES, {
					headers: { "content-type": "image/png" },
				}),
		),
		scenario("204", () => new Response(undefined, { status: 204 })),
	],
	target: (create, current) => create(current.name),
	title: "parseContent (fresh in-memory responses)",
	variants: [
		variant("current"),
		variant("body === null first", BODY_NULL_FIRST),
		variant("single anchored regexp", SINGLE_REGEXP),
		variant("startsWith shortcut + regexps", STARTS_WITH_SHORTCUT),
		variant("text + JSON.parse", TEXT_JSON_PARSE),
		variant("char 13 without length check", UNBOUNDED_CHAR_13),
		variant("textual regexp unguarded", UNGUARDED_TEXTUAL),
		variant("suffixed once", [], SUFFIXED_ONCE),
		variant("one textual regexp", [], ONE_TEXTUAL_REGEXP),
		variant("first char", [], FIRST_CHAR),
		variant("first char + char 13", [], FIRST_CHAR_AT_13),
	],
});
