import { existsSync } from "node:fs";

import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Compile = (path: string) => (params?: Params) => string;

type Params = Readonly<Record<string, unknown>> | undefined;

interface Scenario extends BenchScenario<Params> {
	readonly path: string;
}

type Subject = (name: string) => Compile;

const FILE = "src/utils/paths/compile-client-path.ts";
const PATTERN_FILE = "src/utils/paths/compile-path-pattern.ts";
const LITERAL_FILE = "src/utils/paths/encode-path-literal.ts";

const filesOf = (root: string): readonly string[] =>
	existsSync(`${root}/${LITERAL_FILE}`)
		? [PATTERN_FILE, LITERAL_FILE, FILE]
		: [PATTERN_FILE, FILE];

const DOT_GUARD = `  if (segment.length <= 2 && (segment === "." || segment === ".."))
    throw Error(\`path param "\${name}" cannot be "." or ".."\`);
`;

const NO_DOT_GUARD: readonly Replacement[] = [[DOT_GUARD, ""]];

const REST_CHECK = "if (isUnsafeRestSegment(segment))";

const NO_REST_CHECK: readonly Replacement[] = [[REST_CHECK, "if (!1)"]];

const INCLUDES_REST_CHECK: readonly Replacement[] = [
	[
		REST_CHECK,
		String.raw`if (segment.includes("/") || segment.includes("\\") || segment.includes("\x00"))`,
	],
];

const REGEXP_REST_CHECK: readonly Replacement[] = [
	[
		"isUnsafeRestSegment = (segment) =>",
		String.raw`REST_UNSAFE = /[\/\\\0]/u, isUnsafeRestSegment = (segment) =>`,
	],
	[REST_CHECK, "if (REST_UNSAFE.test(segment))"],
];

const INHERITED_FLAG: readonly Replacement[] = [
	[
		`return {
    name: segment.slice(start, optional ? -1 : segment.length),
    optional,`,
		`const name = segment.slice(start, optional ? -1 : segment.length);
  return {
    isInherited: name in Object.prototype,
    name,
    optional,`,
	],
	[
		"value = values !== void 0 && Object.hasOwn(values, param.name) ? values[param.name] : void 0;",
		"value = param.isInherited && (values === void 0 || !Object.hasOwn(values, param.name)) ? void 0 : values?.[param.name];",
	],
];

const NO_ROUND_TRIP: readonly Replacement[] = [
	["if (!isAmbiguous(params))", "if (!0)"],
];

const SHARED = String.raw`const encodeSegment = (name, value) => {
	const segment = String(value);
	if (segment.length <= 2 && (segment === "." || segment === "..")) throw Error("path param \"" + name + "\" cannot be \".\" or \"..\"");
	return "/" + encodeURIComponent(segment);
};
const encodeRestSegment = (name, value) => {
	const segment = String(value);
	if (segment.includes("/") || segment.includes("\\") || segment.includes("\0")) throw Error("rest param \"" + name + "\" cannot contain \"/\", \"\\\" or NUL");
	return encodeSegment(name, segment);
};
const encodeRest = (name, value) => {
	if (!Array.isArray(value)) return encodeRestSegment(name, value);
	let encoded = "";
	for (let i = 0; i < value.length; i++) encoded += encodeRestSegment(name, value[i]);
	return encoded;
};
const parseParam = (segment) => {
	const start = segment.charCodeAt(0) === 58 ? 1 : segment.startsWith("...") ? 3 : 0;
	if (start === 0) return undefined;
	const name = segment.slice(start, segment.endsWith("?") ? -1 : segment.length);
	return { name, rest: start === 3 };
};
const read = (param, values) => values !== undefined && Object.hasOwn(values, param.name) ? values[param.name] : undefined;`;

const MIXED_PARTS = String.raw`${SHARED}
const compileClientPath = (path) => {
	const segments = path.split("/");
	const parts = [];
	let literal = "";
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i];
		const param = parseParam(segment);
		if (param === undefined) { literal += i === 0 ? segment : "/" + segment; continue; }
		if (literal !== "") { parts.push(literal); literal = ""; }
		parts.push(param);
	}
	if (literal !== "" || parts.length === 0) parts.push(literal);
	return (values) => {
		let built = "";
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			if (typeof part === "string") { built += part; continue; }
			const value = read(part, values);
			if (value !== undefined && value !== "") built += part.rest ? encodeRest(part.name, value) : encodeSegment(part.name, value);
		}
		return built === "" ? "/" : built;
	};
};
return compileClientPath;`;

const ARRAY_JOIN = String.raw`${SHARED}
const compileClientPath = (path) => {
	const segments = path.split("/");
	const literals = [];
	const params = [];
	let literal = "";
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i];
		const param = parseParam(segment);
		if (param === undefined) { literal += i === 0 ? segment : "/" + segment; continue; }
		literals.push(literal);
		literal = "";
		params.push(param);
	}
	literals.push(literal);
	return (values) => {
		const out = [literals[0]];
		for (let i = 0; i < params.length; i++) {
			const param = params[i];
			const value = read(param, values);
			if (value !== undefined && value !== "") out.push(param.rest ? encodeRest(param.name, value) : encodeSegment(param.name, value));
			out.push(literals[i + 1]);
		}
		const built = out.join("");
		return built === "" ? "/" : built;
	};
};
return compileClientPath;`;

const instances = (source: string, copy: string): Subject =>
	instancesOf(source, copy);

const patched = (
	name: string,
	replacements: readonly Replacement[] = [],
): BenchVariant<Subject> => ({
	decided: replacements.length > 0,
	load: (root, copy) =>
		instances(
			patch(
				sourceOf(root, filesOf(root), "compileClientPath"),
				replacements,
			),
			copy,
		),
	name,
});

const written = (name: string, source: string): BenchVariant<Subject> => ({
	decided: true,
	load: (_, copy) => instances(source, copy),
	name,
});

const scenario = (
	name: string,
	path: string,
	make: (i: number) => Params,
	count = 64,
): Scenario => {
	const list = Array.from({ length: count }, (_, i) => make(i));

	return { inputs: () => list, name, path };
};

await runBench<Subject, Params>({
	scenarios: [
		scenario("static", "/users/me/settings", () => undefined, 4096),
		scenario("1 param", "/users/:id", (i) => ({ id: `user-${i}` })),
		scenario("1 param, escapes", "/files/:name", (i) => ({
			name: `a b/c?${i}#é`,
		})),
		scenario("optional absent", "/posts/:id?/comments", () => ({}), 1024),
		scenario("optional last present", "/posts/:id?", (i) => ({
			id: `p-${i}`,
		})),
		scenario("rest 3", "/files/...path", (i) => ({
			path: ["src", "core", `file-${i}.ts`],
		})),
		scenario("rest 8", "/files/...path", (i) => ({
			path: ["a", "b", "c", "d", "e", "f", "g", `file-${i}.ts`],
		})),
		scenario(
			"3 params + rest",
			"/orgs/:org/repos/:repo/tree/:ref/...path",
			(i) => ({
				org: "acme",
				path: ["src", "core", `file-${i}.ts`],
				ref: "main",
				repo: `repo-${i}`,
			}),
		),
		scenario("optional before param", "/:lang?/posts/:slug", (i) => ({
			lang: i % 2 === 0 ? "en" : undefined,
			slug: `post-${i}`,
		})),
		scenario("rest before param", "/tree/...path/blame/:line", (i) => ({
			line: String(i),
			path: ["src", "core", `file-${i}.ts`],
		})),
		scenario("two optionals", "/archive/:year?/:month?", (i) => ({
			month: String(1 + (i % 12)),
			year: String(2000 + i),
		})),
	],
	target: (create, current) =>
		create(current.name)((current as Scenario).path),
	title: "compileClientPath (built path per call)",
	variants: [
		patched("current"),
		patched("no dot guard", NO_DOT_GUARD),
		patched("no rest check", NO_REST_CHECK),
		patched("regexp rest check", REGEXP_REST_CHECK),
		patched("includes rest check", INCLUDES_REST_CHECK),
		patched("inherited flag", INHERITED_FLAG),
		patched("no round trip", NO_ROUND_TRIP),
		written("mixed parts", MIXED_PARTS),
		written("array join", ARRAY_JOIN),
	],
});
