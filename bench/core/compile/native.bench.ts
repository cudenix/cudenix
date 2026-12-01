import { existsSync } from "node:fs";
import nodePath from "node:path";

import { LITERAL_SYNTAX_SOURCE } from "@/utils/paths/encode-path-literal";

import {
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	instantiate,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../harness";

type Guard = "backslash" | "dot" | "hash";

type Handler = (request: Probe, server: undefined) => number;

interface Probe {
	readonly params: Readonly<Record<string, string>>;
}

interface Scenario extends BenchScenario<Probe> {
	readonly falls: Guard | undefined;
	readonly path: string;
}

interface Subject {
	readonly guards: ReadonlySet<Guard>;
	readonly handlers: Map<string, Handler>;
	register: (
		routes: Record<string, Record<string, Handler>>,
		method: string,
		endpoint: unknown,
		fallback: Handler,
	) => void;
}

const BATCH = 1024;
const DISPATCHED = 1;
const FALLEN_BACK = 2;
const NATIVE = "src/core/compile/native.ts";
const DOT_SEGMENT = "src/utils/urls/is-dot-segment.ts";

const filesOf = (root: string): string[] =>
	existsSync(nodePath.join(root, DOT_SEGMENT))
		? [DOT_SEGMENT, NATIVE]
		: [NATIVE];

const GUARD = String.raw`if (isDotSegment(params[key]) || params[key].includes("\\"))`;

const guardWith = (condition: string): readonly Replacement[] => [
	[GUARD, `if (${condition})`],
];

const withHelper = (
	condition: string,
	helper: string,
): readonly Replacement[] => [
	...guardWith(condition),
	[
		"const registerNativeRoute = (",
		`${helper}\nconst registerNativeRoute = (`,
	],
];

const HASH_AND_BACKSLASH_SCAN = withHelper(
	"isDotSegment(params[key]) || hasRawOnly(params[key])",
	'const hasRawOnly = (value) => {\n  if (value.length > 16)\n    return value.includes("\\\\") || value.includes("#");\n  for (let i = 0;i < value.length; i++) {\n    const charCode = value.charCodeAt(i);\n    if (charCode === 92 || charCode === 35)\n      return !0;\n  }\n  return !1;\n};',
);

const HASH_AND_BACKSLASH = guardWith(
	String.raw`isDotSegment(params[key]) || params[key].includes("\\") || params[key].includes("#")`,
);

const HASH_FIRST = guardWith(
	String.raw`isDotSegment(params[key]) || params[key].includes("#") || params[key].includes("\\")`,
);

const HASH_OR_BACKSLASH_REGEXP = withHelper(
	"isDotSegment(params[key]) || RAW_ONLY.test(params[key])",
	String.raw`const RAW_ONLY = /[#\\]/u;`,
);

const CHAR_LOOP = withHelper(
	"isDotSegment(params[key]) || scanRawOnly(params[key])",
	"const scanRawOnly = (value) => {\n  for (let i = 0;i < value.length; i++) {\n    const code = value.charCodeAt(i);\n    if (code === 92 || code === 35)\n      return !0;\n  }\n  return !1;\n};",
);

const INDEX_OF = guardWith(
	String.raw`isDotSegment(params[key]) || params[key].indexOf("\\") !== -1 || params[key].indexOf("#") !== -1`,
);

const BACKSLASH_SCAN = withHelper(
	"isDotSegment(params[key]) || hasBackslash(params[key])",
	'const hasBackslash = (value) => {\n  if (value.length > 16)\n    return value.includes("\\\\");\n  for (let i = 0;i < value.length; i++)\n    if (value.charCodeAt(i) === 92)\n      return !0;\n  return !1;\n};',
);

const DOT_OR_BACKSLASH_REGEXP = withHelper(
	"DOT_OR_BACKSLASH.test(params[key])",
	String.raw`const DOT_OR_BACKSLASH = /^\.\.?$|\\/u;`,
);

const DOT_BY_FIRST_CHAR = guardWith(
	String.raw`(params[key].charCodeAt(0) === 46 && isDotSegment(params[key])) || params[key].includes("\\")`,
);

const HASH_ONLY = guardWith(
	'isDotSegment(params[key]) || params[key].includes("#")',
);

const DOT_ONLY = guardWith("isDotSegment(params[key])");

const NO_GUARD: readonly Replacement[] = [
	[
		"if (endpoint.paramKeys.length === 0) {\n    pathRoutes[method] = dispatch;",
		"if (!0) {\n    pathRoutes[method] = dispatch;",
	],
];

const guardsOf = (source: string): ReadonlySet<Guard> => {
	const loop = source.indexOf("for (const key in params)");
	const guards = new Set<Guard>();

	if (source.includes("isDotSegment(", loop)) {
		guards.add("dot");
	}

	if (
		source.includes(String.raw`("\\")`, loop) ||
		source.includes("hasRawOnly(params[key])", loop)
	) {
		guards.add("backslash");
	}

	if (
		source.includes('("#")', loop) ||
		source.includes("hasRawOnly(params[key])", loop)
	) {
		guards.add("hash");
	}

	return guards;
};

const scenario = (
	name: string,
	path: string,
	params: Readonly<Record<string, string>>,
	falls?: Guard,
): Scenario => ({
	falls,
	inputs: () =>
		Array.from({ length: BATCH }, () => ({ params: { ...params } })),
	name,
	path,
});

const loadSubject = (
	root: string,
	copy: string,
	replacements: readonly Replacement[],
	guards?: ReadonlySet<Guard>,
): Subject => {
	const source = patch(
		sourceOf(root, filesOf(root), "registerNativeRoute", [
			"LITERAL_SYNTAX_SOURCE",
		]),
		replacements,
	);

	return {
		guards: guards ?? guardsOf(source),
		handlers: new Map(),
		register: instantiate(source, copy, {
			LITERAL_SYNTAX_SOURCE,
		}) as Subject["register"],
	};
};

const CURRENT_GUARDS = guardsOf(
	sourceOf(currentRoot, filesOf(currentRoot), "registerNativeRoute"),
);

const expectedOf = ({ falls }: Scenario): number =>
	falls !== undefined && CURRENT_GUARDS.has(falls) ? FALLEN_BACK : DISPATCHED;

const handlerFor = (subject: Subject, path: string): Handler => {
	const cached = subject.handlers.get(path);

	if (cached !== undefined) {
		return cached;
	}

	const routes: Record<string, Record<string, Handler>> = {};
	const keys = path
		.split("/")
		.filter((segment) => segment.startsWith(":"))
		.map((segment) => segment.slice(1));

	subject.register(
		routes,
		"GET",
		{
			dispatch: (): number => DISPATCHED,
			paramKeys: keys,
			path,
			response: undefined,
		},
		(): number => FALLEN_BACK,
	);

	const handler = routes[path]!.GET!;

	subject.handlers.set(path, handler);

	return handler;
};

const ALL: ReadonlySet<Guard> = new Set(["backslash", "dot", "hash"]);

const variant = (
	name: string,
	replacements: readonly Replacement[],
	guards: readonly Guard[] | ReadonlySet<Guard>,
): BenchVariant<Subject> => ({
	decided: true,
	load: (root, copy) =>
		loadSubject(root, copy, replacements, new Set(guards)),
	name,
});

await runBench<Subject, Probe>({
	check: (output, current) =>
		output === expectedOf(current as Scenario)
			? undefined
			: `answered ${String(output)}`,
	scenarios: [
		scenario("1 param", "/users/:id", { id: "42" }),
		scenario("2 params", "/users/:id/posts/:post", {
			id: "42",
			post: "hello-world",
		}),
		scenario("uuid param", "/users/:id", {
			id: "0b9b6d3e-5f0c-4c47-9b1e-7d2f4f1f6a21",
		}),
		scenario("dot segment", "/users/:id", { id: ".." }, "dot"),
		scenario(
			"backslash",
			"/users/:id",
			{ id: String.raw`a\b` },
			"backslash",
		),
		scenario("hash", "/users/:id", { id: "abc#frag" }, "hash"),
	],
	target: (subject, current) => {
		const { falls, path } = current as Scenario;

		// a subject that answers the value another way than current runs no row of it, so every row compares the same work
		if (
			falls !== undefined &&
			subject.guards.has(falls) !== CURRENT_GUARDS.has(falls)
		) {
			return undefined;
		}

		const handler = handlerFor(subject, path);

		return (request): number => handler(request, undefined);
	},
	title: "native route raw-target guard",
	variants: [
		{ load: (root, copy) => loadSubject(root, copy, []), name: "current" },
		// a raw # sent Bun's native param to the fallback until a clean verdict found it 1.515× slower on a uuid param, 1.09× on 2 params and 1.17× on a dot segment
		variant("hash and backslash scan", HASH_AND_BACKSLASH_SCAN, ALL),
		variant("hash and backslash guard", HASH_AND_BACKSLASH, ALL),
		variant("hash or backslash regexp", HASH_OR_BACKSLASH_REGEXP, ALL),
		variant("hash first", HASH_FIRST, ALL),
		variant("hash or backslash char loop", CHAR_LOOP, ALL),
		variant("hash or backslash indexOf", INDEX_OF, ALL),
		// against the backslash guard of X6-3: the scan 0.90 on a uuid and 0.94 on 2 params, the RegExp 0.57–0.62, the first-char dot check 0.90–0.97; the guard costs 2–3 ns a param over dot segments only
		variant("backslash scan", BACKSLASH_SCAN, ["backslash", "dot"]),
		variant("dot or backslash regexp", DOT_OR_BACKSLASH_REGEXP, [
			"backslash",
			"dot",
		]),
		variant("dot by first char", DOT_BY_FIRST_CHAR, ["backslash", "dot"]),
		variant("hash only", HASH_ONLY, ["dot", "hash"]),
		variant("dot segments only", DOT_ONLY, ["dot"]),
		variant("no guard", NO_GUARD, []),
	],
});
