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

type Decoder = (value: string) => string[] | undefined;

type Subject = (name: string) => Decoder;

const DOT_SEGMENT = "src/utils/urls/is-dot-segment.ts";

const filesOf = (root: string): string[] => [
	"src/utils/encodings/hex-values.ts",
	"src/utils/encodings/percent-decode.ts",
	...(existsSync(path.join(root, DOT_SEGMENT)) ? [DOT_SEGMENT] : []),
	"src/utils/urls/decode-rest-param.ts",
];

const RAW_LOOP =
	'  const { length } = value;\n  let hasEscape = !1, previous = 47;\n  for (let i = 0;i < length; i++) {\n    const charCode = value.charCodeAt(i);\n    if (charCode === 37)\n      hasEscape = !0;\n    else if (charCode === 46 && previous === 47) {\n      const next = i + 1 === length ? 47 : value.charCodeAt(i + 1);\n      if (next === 47 || next === 46 && (i + 2 === length || value.charCodeAt(i + 2) === 47))\n        return;\n    }\n    previous = charCode;\n  }\n  const segments = value.split("/");\n  if (!hasEscape)\n    return segments;';

const ENDS_SEGMENT =
	"const endsSegment = (value, index) => index === value.length || value.charCodeAt(index) === 47;\n";

const LOOK_BACK_LOOP: readonly Replacement[] = [
	[
		RAW_LOOP,
		'  let hasEscape = !1;\n  for (let i = 0;i < value.length; i++) {\n    const charCode = value.charCodeAt(i);\n    if (charCode === 37)\n      hasEscape = !0;\n    else if (charCode === 46 && (i === 0 || value.charCodeAt(i - 1) === 47) && (endsSegment(value, i + 1) || value.charCodeAt(i + 1) === 46 && endsSegment(value, i + 2)))\n      return;\n  }\n  const segments = value.split("/");\n  if (!hasEscape)\n    return segments;',
	],
	[
		"const decodeRestParam = (value) => {",
		`${ENDS_SEGMENT}const decodeRestParam = (value) => {`,
	],
];

const DOT_INDEX_LOOP: readonly Replacement[] = [
	[
		RAW_LOOP,
		'  const segments = value.split("/");\n  const hasEscape = value.includes("%");\n  for (let i = value.indexOf(".");i !== -1; i = value.indexOf(".", i + 1))\n    if ((i === 0 || value.charCodeAt(i - 1) === 47) && (i + 1 === value.length || value.charCodeAt(i + 1) === 47 || value.charCodeAt(i + 1) === 46 && (i + 2 === value.length || value.charCodeAt(i + 2) === 47)))\n      return;\n  if (!hasEscape)\n    return segments;',
	],
];

const SEGMENT_LOOP: readonly Replacement[] = [
	[
		RAW_LOOP,
		'  const segments = value.split("/");\n  const hasEscape = value.includes("%");\n  for (let i = 0;i < segments.length; i++)\n    if (isDotSegment(segments[i]))\n      return;\n  if (!hasEscape)\n    return segments;',
	],
];

const SLASH_DOT_SEARCH: readonly Replacement[] = [
	[
		RAW_LOOP,
		'  const segments = value.split("/");\n  const hasEscape = value.includes("%");\n  if (value.charCodeAt(0) === 46 || value.includes("/.")) {\n    for (let i = 0;i < segments.length; i++)\n      if (isDotSegment(segments[i]))\n        return;\n  }\n  if (!hasEscape)\n    return segments;',
	],
];

const CALLBACK_REFERENCE: readonly Replacement[] = [
	[
		"segments.map((segment) => percentDecode(segment))",
		"segments.map(percentDecode)",
	],
];

const DECODED_CHECK: readonly Replacement[] = [
	["  if (UNSAFE_ESCAPE.test(value))\n    return;\n", ""],
	[
		"  for (let i = 0;i < decoded.length; i++)\n    if (isDotSegment(decoded[i]))\n      return;",
		"  for (let i = 0;i < decoded.length; i++) {\n    const segment = decoded[i];\n    if (isDotSegment(segment))\n      return;\n    for (let j = 0;j < segment.length; j++) {\n      const charCode = segment.charCodeAt(j);\n      if (charCode === 47 || charCode === 92 || charCode === 0)\n        return;\n    }\n  }",
	],
];

const IN_PLACE_LOOP: readonly Replacement[] = [
	[
		"  const decoded = segments.map((segment) => percentDecode(segment));\n  for (let i = 0;i < decoded.length; i++)\n    if (isDotSegment(decoded[i]))\n      return;\n  return decoded;",
		"  for (let i = 0;i < segments.length; i++) {\n    const segment = percentDecode(segments[i]);\n    if (isDotSegment(segment))\n      return;\n    segments[i] = segment;\n  }\n  return segments;",
	],
];

const REJECTED = "with %2F";

const SPLIT_ONLY_WITH_SLASH: readonly Replacement[] = [
	[
		'  const segments = value.split("/");\n  if (!hasEscape)\n    return segments;',
		'  if (!hasEscape)\n    return value.includes("/") ? value.split("/") : [value];\n  const segments = value.split("/");',
	],
];

const cycle = (values: readonly string[]): BenchScenario<string>["inputs"] => {
	const list = Array.from(
		{ length: 256 },
		(_, i) => values[i % values.length]!,
	);

	return () => list;
};

const isUnsafe = (segment: string): boolean =>
	segment === "." ||
	segment === ".." ||
	segment.includes("/") ||
	segment.includes("\\") ||
	segment.includes("\u0000");

const loadDecoder = (
	root: string,
	copy: string,
	replacements: readonly Replacement[] = [],
): Subject => {
	const source = patch(
		sourceOf(root, filesOf(root), "decodeRestParam"),
		replacements,
	);

	return instancesOf(source, copy);
};

await runBench<Subject, string>({
	check: (output, scenario) =>
		(scenario.name === REJECTED) === (output === undefined)
			? undefined
			: `decoded ${Bun.inspect(output)}`,
	normalize: (output, scenario) =>
		scenario.name === REJECTED &&
		Array.isArray(output) &&
		(output as string[]).some((segment) => isUnsafe(segment))
			? undefined
			: output,
	scenarios: [
		{
			inputs: cycle(["a/b/c", "src/core/x.ts", "2026/11/27", "v1/b/c"]),
			name: "3 segments",
		},
		{
			inputs: cycle([
				"a/b/c/d/e/f/g/h",
				"src/core/compile/router/tables/buckets/x/y.ts",
			]),
			name: "8 segments",
		},
		{
			inputs: cycle(["readme.md", "index", "2026-11-27", "a"]),
			name: "1 segment",
		},
		{
			inputs: cycle([
				".well-known/x",
				"a/.hidden/b",
				".git/HEAD",
				"x/.env",
			]),
			name: "dot-led names",
		},
		{
			inputs: cycle(["my%20files/a%20b/c", "docs/q%201/x", "a%20b"]),
			name: "with %20",
		},
		{
			inputs: cycle(["a%2F..%2Fsecret", "x/b%2Fc", "%2Fetc/passwd"]),
			name: REJECTED,
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "decodeRestParam",
	variants: [
		{ load: (root, copy) => loadDecoder(root, copy), name: "current" },
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, CALLBACK_REFERENCE),
			name: "callback reference",
		},
		{
			decided: true,
			load: (root, copy) =>
				loadDecoder(root, copy, SPLIT_ONLY_WITH_SLASH),
			name: "split only with /",
		},
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, DECODED_CHECK),
			name: "decoded charCode check",
		},
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, IN_PLACE_LOOP),
			name: "in-place loop",
		},
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, LOOK_BACK_LOOP),
			name: "look back at each dot",
		},
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, SEGMENT_LOOP),
			name: "dot check per split segment",
		},
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, SLASH_DOT_SEARCH),
			name: "search for /. first",
		},
		{
			decided: true,
			load: (root, copy) => loadDecoder(root, copy, DOT_INDEX_LOOP),
			name: "indexOf from dot to dot",
		},
	],
});
