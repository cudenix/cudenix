import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import oxfmtConfig from "../oxfmt.config";
import oxlintConfig from "../oxlint.config";
import { CLIENT_REGEXPS, DEVELOPER_REGEXPS } from "./helpers/linear-regexps";
import { random } from "./helpers/random";
import { regExpSites } from "./helpers/regexp-sites";

const root = `${import.meta.dir}/..`;
const self = "tests/conventions.test.ts";
const kebabCase = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const patternBench = /^bench\/patterns\/[a-z0-9]+(?:-[a-z0-9]+)*\.bench\.ts$/u;
const seededGenerator = /%\s*2_?147_?483_?64[78]\b/u;

const forbidden = [
	{
		directories: ["src"],
		pattern: /new Function|\bFunction\(|\beval\b|\.toString\(|\bnode:vm\b/u,
		rule: "code generation out of src/",
	},
	{
		directories: ["src"],
		pattern:
			/\b(?:onError|onRequest|onBeforeHandle|onAfterHandle|mapResponse|onAfterResponse|mount)\b/u,
		rule: "onError, lifecycle hooks, and mount out of src/",
	},
	{
		directories: ["src"],
		pattern: /openapi|swagger|\bDeno\b|\bnode:(?:http2?|https|net)\b/iu,
		rule: "OpenAPI and other runtimes out of src/",
	},
	{
		directories: ["src", "tests", "bench", "scripts"],
		pattern: /@deprecated|\/\*\*\s|\b(?:TODO|FIXME)\b/u,
		rule: "JSDoc, deprecation aliases, and TODO markers out of the code",
	},
	{
		directories: ["tests", "bench"],
		pattern: /\bjit\b/iu,
		rule: "jit out of tests/ and bench/",
	},
	{
		directories: ["bench"],
		pattern: /ALL_VARIANTS|\b(?:process|Bun)\.env(?:\.\w+|\[\s*["'`])/u,
		rule: "variant switches in environment variables out of bench/, so --variants is the only one",
	},
];

const lintPatterns = "bench/patterns/lint-patterns.bench.ts";
const lintCase = /\b(?:scenario|pendingScenario)\(\s*"(?<name>[a-z0-9-]+)"/gu;
const ruleStem = /^(?:[\w-]+\/)?(?:no-|prefer-|require-)?(?<stem>.+)$/u;
const offForSpeed = [
	"eslint/require-unicode-regexp",
	"no-magic-numbers",
	"perfectionist/sort-array-includes",
	"promise/prefer-await-to-then",
	"typescript/prefer-for-of",
	"typescript/promise-function-async",
	"unicorn/no-immediate-mutation",
	"unicorn/no-new-array",
	"unicorn/prefer-code-point",
	"unicorn/prefer-modern-math-apis",
	"unicorn/prefer-number-coercion",
	"unicorn/prefer-string-raw",
];

const offForOtherReasons = [
	"eslint/block-scoped-var",
	"eslint/capitalized-comments",
	"eslint/class-methods-use-this",
	"eslint/grouped-accessor-pairs",
	"eslint/id-denylist",
	"eslint/max-lines",
	"eslint/max-lines-per-function",
	"eslint/max-statements",
	"eslint/no-alert",
	"eslint/no-bitwise",
	"eslint/no-case-declarations",
	"eslint/no-continue",
	"eslint/no-eq-null",
	"eslint/no-fallthrough",
	"eslint/no-implied-eval",
	"eslint/no-negated-condition",
	"eslint/no-new-func",
	"eslint/no-new-wrappers",
	"eslint/no-redeclare",
	"eslint/no-restricted-exports",
	"eslint/no-restricted-properties",
	"eslint/no-script-url",
	"eslint/no-ternary",
	"eslint/no-throw-literal",
	"eslint/no-undef",
	"eslint/no-undefined",
	"eslint/no-void",
	"eslint/prefer-promise-reject-errors",
	"eslint/require-await",
	"eslint/sort-imports",
	"eslint/sort-keys",
	"eslint/sort-vars",
	"eslint/vars-on-top",
	"import/consistent-type-specifier-style",
	"import/export",
	"import/exports-last",
	"import/extensions",
	"import/group-exports",
	"import/max-dependencies",
	"import/named",
	"import/no-amd",
	"import/no-anonymous-default-export",
	"import/no-commonjs",
	"import/no-dynamic-require",
	"import/no-named-export",
	"import/no-nodejs-modules",
	"import/no-relative-parent-imports",
	"import/no-webpack-loader-syntax",
	"import/prefer-default-export",
	"oxc/no-async-await",
	"oxc/no-barrel-file",
	"oxc/no-optional-chaining",
	"oxc/no-rest-spread-properties",
	"promise/always-return",
	"typescript/ban-types",
	"typescript/consistent-return",
	"typescript/consistent-type-imports",
	"typescript/explicit-member-accessibility",
	"typescript/no-empty-interface",
	"typescript/no-explicit-any",
	"typescript/no-generated-empty-object-type",
	"typescript/no-invalid-void-type",
	"typescript/no-mixed-enums",
	"typescript/no-namespace",
	"typescript/no-non-null-assertion",
	"typescript/no-require-imports",
	"typescript/no-restricted-types",
	"typescript/no-unnecessary-condition",
	"typescript/no-unnecessary-qualifier",
	"typescript/no-unsafe-enum-assignment",
	"typescript/no-unsafe-enum-comparison",
	"typescript/no-unsafe-type-assertion",
	"typescript/no-var-requires",
	"typescript/parameter-properties",
	"typescript/prefer-enum-initializers",
	"typescript/prefer-find",
	"typescript/prefer-literal-enum-member",
	"typescript/prefer-readonly-parameter-types",
	"unicorn/empty-brace-spaces",
	"unicorn/max-nested-calls",
	"unicorn/no-document-cookie",
	"unicorn/no-instanceof-array",
	"unicorn/no-nested-ternary",
	"unicorn/no-static-only-class",
	"unicorn/no-useless-undefined",
	"unicorn/number-literal-case",
	"unicorn/prefer-add-event-listener",
	"unicorn/prefer-classlist-toggle",
	"unicorn/prefer-dom-node-append",
	"unicorn/prefer-dom-node-dataset",
	"unicorn/prefer-dom-node-remove",
	"unicorn/prefer-dom-node-text-content",
	"unicorn/prefer-includes",
	"unicorn/prefer-keyboard-event-key",
	"unicorn/prefer-math-trunc",
	"unicorn/prefer-modern-dom-apis",
	"unicorn/prefer-query-selector",
	"unicorn/require-post-message-target-origin",
];

const optionsForOtherReasons = [
	"eslint/func-style",
	"eslint/id-length",
	"eslint/id-match",
	"eslint/no-restricted-globals",
	"eslint/no-restricted-imports",
	"eslint/no-use-before-define",
	"eslint/one-var",
	"promise/no-callback-in-promise",
	"typescript/method-signature-style",
	"unicorn/filename-case",
];
const measuredOptions: Readonly<Record<string, string>> = {
	"prefer-destructuring": "destructure-array",
	"typescript/strict-boolean-expressions": "nullable-string",
};

const removedPaths = [
	"src/core/analyzer.ts",
	"src/core/jit.ts",
	"src/core/mount.ts",
	"src/ecosystem/plugins/standard-schema",
	"tests/core/analyzer.test.ts",
	"tests/tsconfig.json",
	"tests/usage/jit.test.ts",
	"tests/usage/mounts.test.ts",
];

interface ListedName {
	exported: string;
	imported: string;
	typeOnly: boolean;
}

const entryPoints: Readonly<
	Record<
		string,
		{ source: string; types: readonly string[]; values: readonly string[] }
	>
> = {
	".": {
		source: "src/index.ts",
		types: [
			"AnyFail",
			"AnyModule",
			"AnyOk",
			"Context",
			"ErrorStatus",
			"ExtractUrlParams",
			"Fail",
			"HttpMethod",
			"ListenOptions",
			"MergeRoutes",
			"MiddlewareFn",
			"Next",
			"Ok",
			"Prettify",
			"SSEFrame",
			"SSEStream",
			"Socket",
			"SocketMessages",
			"SocketServerOptions",
			"StagedHeaders",
			"SuccessStatus",
			"Topic",
			"ValidationFail",
			"ValidationIssue",
		],
		values: [
			"Cudenix",
			"Module",
			"Reply",
			"fail",
			"ok",
			"publish",
			"topic",
		],
	},
	"./client": {
		source: "src/ecosystem/client/index.ts",
		types: [
			"Client",
			"ClientCallInit",
			"ClientCallOptions",
			"ClientChain",
			"ClientInit",
			"ClientReply",
			"ClientRequestInit",
			"ClientSSEFrame",
			"ClientSSEReturnFrame",
			"ClientSSEStream",
			"ClientSocket",
			"ClientSocketInit",
			"ClientSocketOptions",
			"Jsonify",
		],
		values: ["client", "routeUrl"],
	},
	"./compress": {
		source: "src/ecosystem/plugins/compress/index.ts",
		types: ["CompressOptions"],
		values: ["compress"],
	},
	"./cors": {
		source: "src/ecosystem/plugins/cors/index.ts",
		types: ["CorsOptions"],
		values: ["cors"],
	},
};

const mediaTypes = "src/utils/headers/media-types.ts";
const mediaTypeLiterals = [
	String.raw`/^application\/json[`,
	String.raw`/^[^\t ,;]*\+json[`,
	String.raw`/^multipart\/form-data[`,
	String.raw`/^text\//i`,
	String.raw`/^application\/x-www-form-urlencoded[`,
	String.raw`/^text\/event-stream[`,
	"text/plain;charset=utf-8",
];

const reExport =
	/export\s+(?<typeOnly>type\s+)?\{(?<names>[^}]*)\}\s*from\s*"[^"]+";/gu;
const declaredExport =
	/^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum|namespace)\s+(?<name>[\w$]+)/gmu;
const localExportList = /^export\s+(?:type\s+)?\{(?<names>[^}]*)\};/gmu;
const namedImport =
	/^(?:import|export)\s+(?:type\s+)?\{(?<names>[^}]*)\}\s*from\s*"(?<specifier>[^"]+)";/gmu;
const topLevelBinding =
	/^(?:export\s+)?(?:const|let|(?:async\s+)?function\*?|class)\s+(?<name>[\w$]+)/gmu;
const benchTie = /^\t*tie: /mu;
const scenarioInstances = /perScenario\(\s*\(\w+\)\s*=>\s*instantiate\(/gu;
const expectErrorOnAlias =
	/\/\/ @ts-expect-error[^\n]*\n\s*(?:export\s+)?type\s+\w+/gu;
const typeOnlyTest = /\.types\.test\.ts$|^tests\/utils\/types\//u;
const browserAcceptEncodings = [
	"CHROME_ACCEPT_ENCODING",
	"SAFARI_ACCEPT_ENCODING",
] as const;
const runsChain = /\bnew Cudenix\(/u;
const importsCompress = /from "@\/ecosystem\/plugins\/compress\/compress"/u;
const portZero = /\bport: 0\b/gu;
const loopbackHost = /\bhostname: "127\.0\.0\.1"/u;

const isOff = (setting: unknown): boolean => {
	const severity = Array.isArray(setting)
		? (setting as unknown[])[0]
		: setting;

	return severity === "off" || severity === "allow" || severity === 0;
};

const hasLintCase = (rule: string, cases: readonly string[]): boolean => {
	const stem = ruleStem.exec(rule)!.groups!.stem!;

	return cases.some(
		(name) =>
			name === stem ||
			name.startsWith(`${stem}-`) ||
			stem.startsWith(`${name}-`),
	);
};

const listFiles = (directory: string): string[] =>
	[...new Bun.Glob("**").scanSync({ cwd: `${root}/${directory}` })]
		.map((file) => `${directory}/${file}`)
		.toSorted();

const sources = new Set(listFiles("src"));
const scriptSources = new Set(listFiles("scripts"));

const mirrorsSource = (stem: string): boolean => {
	if (sources.has(`src/${stem}.ts`) || scriptSources.has(`${stem}.ts`)) {
		return true;
	}

	const dot = stem.lastIndexOf(".");

	return (
		dot > stem.lastIndexOf("/") &&
		kebabCase.test(stem.slice(dot + 1)) &&
		sources.has(`src/${stem.slice(0, dot)}.ts`)
	);
};

const isAllowedTest = (file: string): boolean =>
	file === self ||
	file.startsWith("tests/fixtures/") ||
	(file.startsWith("tests/helpers/") && file.endsWith(".ts")) ||
	(file.endsWith(".test.ts") &&
		mirrorsSource(file.slice("tests/".length, -".test.ts".length)));

const hasMirrorTest = (source: string, tests: readonly string[]): boolean => {
	const base = `tests/${source.slice("src/".length, -".ts".length)}`;

	return tests.some(
		(file) =>
			file === `${base}.test.ts` ||
			(file.startsWith(`${base}.`) &&
				file.endsWith(".test.ts") &&
				kebabCase.test(
					file.slice(base.length + 1, -".test.ts".length),
				)),
	);
};

const isAllowedBench = (file: string): boolean =>
	file === "bench/harness.ts" ||
	(file.startsWith("bench/types/") && file.endsWith(".ts")) ||
	patternBench.test(file) ||
	(file.endsWith(".bench.ts") &&
		mirrorsSource(file.slice("bench/".length, -".bench.ts".length)));

const enclosingObject = (source: string, index: number): string => {
	let start = index;
	let end = index;

	for (let depth = 0; start > 0; start--) {
		if (source[start - 1] === "}") {
			depth++;
		} else if (source[start - 1] === "{") {
			if (depth === 0) {
				break;
			}

			depth--;
		}
	}

	for (let depth = 0; end < source.length; end++) {
		if (source[end] === "{") {
			depth++;
		} else if (source[end] === "}") {
			if (depth === 0) {
				break;
			}

			depth--;
		}
	}

	return source.slice(start, end);
};

const lineOf = (source: string, index: number): number =>
	source.slice(0, index).split("\n").length;

const listedNames = (list: string): ListedName[] =>
	list
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item !== "")
		.map((item) => {
			const [imported = "", exported = imported] = item
				.replace(/^type\s+/u, "")
				.split(/\s+as\s+/u);

			return { exported, imported, typeOnly: item.startsWith("type ") };
		});

const reExportedTypes = (source: string): string[] => {
	const types: string[] = [];

	for (const match of source.matchAll(reExport)) {
		for (const { exported, typeOnly } of listedNames(
			match.groups!.names!,
		)) {
			if (typeOnly || match.groups!.typeOnly !== undefined) {
				types.push(exported);
			}
		}
	}

	return types;
};

const resolveSpecifier = (
	file: string,
	specifier: string,
): string | undefined => {
	if (specifier.startsWith("@/")) {
		return `src/${specifier.slice(2)}.ts`;
	}

	return specifier.startsWith(".")
		? `${path.join(path.dirname(file), specifier)}.ts`
		: undefined;
};

const exportedNames = (source: string): Set<string> => {
	const names = new Set<string>();

	for (const match of source.matchAll(declaredExport)) {
		names.add(match.groups!.name!);
	}

	for (const match of source.matchAll(localExportList)) {
		for (const { exported } of listedNames(match.groups!.names!)) {
			names.add(exported);
		}
	}

	return names;
};

describe("conventions", () => {
	describe("layout", () => {
		it("should keep tests/ a mirror of src/ and scripts/ plus its helpers and fixtures", () => {
			const offenders = listFiles("tests").filter(
				(file) => !isAllowedTest(file),
			);

			expect(offenders).toEqual([]);
		});

		it("should give every source file of src/ a mirror test", () => {
			const tests = listFiles("tests");
			const offenders = [...sources].filter(
				(file) =>
					file.endsWith(".ts") &&
					!file.endsWith(".d.ts") &&
					!hasMirrorTest(file, tests),
			);

			expect(offenders).toEqual([]);
		});

		it("should keep bench/ a mirror of src/ plus its harness, patterns, and type tools", () => {
			const offenders = listFiles("bench").filter(
				(file) => !isAllowedBench(file),
			);

			expect(offenders).toEqual([]);
		});

		it("should keep src/ and scripts/ to TypeScript sources, so no docs ship beside the code", () => {
			const offenders = [
				...listFiles("src"),
				...listFiles("scripts"),
			].filter((file) => !file.endsWith(".ts"));

			expect(offenders).toEqual([]);
		});

		it("should keep the deleted analyzer, jit, mount, and standard-schema files deleted", () => {
			expect(
				removedPaths.filter((file) => existsSync(`${root}/${file}`)),
			).toEqual([]);
		});

		it("should ship cors and compress as the only plugins", () => {
			expect(
				readdirSync(`${root}/src/ecosystem/plugins`).toSorted(),
			).toEqual(["compress", "cors"]);
		});
	});

	describe("regexps", () => {
		it("should list every RegExp of src/ as linear-checked or as one that only sees the developer's strings", async () => {
			const listed = new Set([
				...Object.keys(CLIENT_REGEXPS),
				...Object.keys(DEVELOPER_REGEXPS),
			]);
			const found = new Set<string>();

			for (const file of sources) {
				if (!file.endsWith(".ts")) {
					continue;
				}

				for (const { key } of regExpSites(
					file,
					await Bun.file(`${root}/${file}`).text(),
				)) {
					found.add(key);
				}
			}

			expect({
				stale: [...listed].filter((key) => !found.has(key)),
				unlisted: [...found].filter((key) => !listed.has(key)),
			}).toEqual({ stale: [], unlisted: [] });
			expect(
				Object.keys(CLIENT_REGEXPS).filter((key) =>
					Object.hasOwn(DEVELOPER_REGEXPS, key),
				),
			).toEqual([]);
		});

		it("should find the RegExps of a source past strings, templates, comments, and divisions", () => {
			const sites = regExpSites(
				"src/x.ts",
				[
					"const A = /a+$/u;",
					'const B = "/not/" + `/${`/${"x"}/`}/` + 1 / 2; // /c/',
					"/* /d/ */",
					"export const C = (value) =>",
					'\tvalue.replace(/[/]/gu, "") || new RegExp(value);',
					"type D = `${string}/:${string}`;",
					"// /e/",
				].join("\n"),
			);

			expect(sites).toEqual([
				{ flags: "u", key: "src/x.ts#A", source: "a+$" },
				{ flags: "gu", key: "src/x.ts#C", source: "[/]" },
				{ flags: undefined, key: "src/x.ts#C", source: undefined },
			]);
		});
	});

	describe("servers", () => {
		it("should bind every port 0 server of tests/ and bench/ to 127.0.0.1, so no other listener on the port can answer", async () => {
			const offenders: string[] = [];

			for (const directory of ["tests", "bench"]) {
				for (const file of listFiles(directory)) {
					if (file === self || typeOnlyTest.test(file)) {
						continue;
					}

					const source = await Bun.file(`${root}/${file}`).text();

					for (const match of source.matchAll(portZero)) {
						if (
							!loopbackHost.test(
								enclosingObject(source, match.index),
							)
						) {
							offenders.push(
								`${file}:${lineOf(source, match.index)}`,
							);
						}
					}
				}
			}

			expect(offenders).toEqual([]);
		});
	});

	describe("package", () => {
		it("should map every export of package.json to an entry point of src/", async () => {
			const { exports } = (await Bun.file(
				`${root}/package.json`,
			).json()) as {
				exports: Record<string, Record<string, string> | string>;
			};

			expect(exports).toEqual({
				...Object.fromEntries(
					Object.entries(entryPoints).map(
						([specifier, { source }]) => {
							const built = `./dist/${source.slice("src/".length, -".ts".length)}`;

							return [
								specifier,
								{
									default: `${built}.js`,
									types: `${built}.d.ts`,
								},
							];
						},
					),
				),
				"./package.json": "./package.json",
			});
		});

		it("should give every subpath export the same types under typesVersions, for node10 resolution", async () => {
			const { exports, typesVersions } = (await Bun.file(
				`${root}/package.json`,
			).json()) as {
				exports: Record<string, Record<string, string> | string>;
				typesVersions: unknown;
			};

			expect(typesVersions).toEqual({
				"*": Object.fromEntries(
					Object.entries(exports).flatMap(([specifier, target]) =>
						specifier === "." || typeof target === "string"
							? []
							: [[specifier.slice("./".length), [target.types]]],
					),
				),
			});
		});

		it("should declare no runtime dependency and an optional typescript peer from 5.9", async () => {
			const manifest = (await Bun.file(
				`${root}/package.json`,
			).json()) as Record<string, unknown>;

			expect({
				peerDependencies: manifest.peerDependencies,
				peerDependenciesMeta: manifest.peerDependenciesMeta,
				runtime: [
					"bundleDependencies",
					"bundledDependencies",
					"dependencies",
					"optionalDependencies",
				].filter((field) => field in manifest),
			}).toEqual({
				peerDependencies: {
					"@types/bun": ">=1.4.5",
					typescript: ">=5.9",
				},
				peerDependenciesMeta: { typescript: { optional: true } },
				runtime: [],
			});
		});
	});

	describe("lint", () => {
		it("should skip in oxlint the trees that oxfmt skips and nested configs in check, so a worktree under .claude cannot break check", async () => {
			const { scripts } = (await Bun.file(
				`${root}/package.json`,
			).json()) as { scripts: Record<string, string> };

			expect({
				check: scripts.check
					?.split(" ")
					.includes("--disable-nested-config"),
				linter: oxlintConfig.ignorePatterns,
				worktrees: ["**/.agents/**", "**/.claude/**"].filter(
					(pattern) => oxfmtConfig.ignorePatterns?.includes(pattern),
				),
			}).toEqual({
				check: true,
				linter: oxfmtConfig.ignorePatterns,
				worktrees: ["**/.agents/**", "**/.claude/**"],
			});
		});

		it("should list every rule turned off for src/ as off for speed or for another reason, and measure in lint-patterns.bench.ts each one off for speed and every option that relaxes one", async () => {
			const source = await Bun.file(`${root}/${lintPatterns}`).text();
			const cases = [...source.matchAll(lintCase)].map(
				(match) => match.groups!.name!,
			);
			const ruleSets = [
				oxlintConfig.rules ?? {},
				...(oxlintConfig.overrides ?? [])
					.filter(({ files }) =>
						[files].flat().every((file) => file.startsWith("src/")),
					)
					.map(({ rules }) => rules ?? {}),
			];
			const off = new Set<string>();
			const configured = new Set<string>();

			for (const rules of ruleSets) {
				for (const [rule, setting] of Object.entries(rules)) {
					if (isOff(setting)) {
						off.add(rule);
					} else if (Array.isArray(setting) && setting.length > 1) {
						configured.add(rule);
					}
				}
			}

			expect({
				stale: [
					...[...offForSpeed, ...offForOtherReasons].filter(
						(rule) => !off.has(rule),
					),
					...[
						...optionsForOtherReasons,
						...Object.keys(measuredOptions),
					].filter((rule) => !configured.has(rule)),
				],
				unlisted: [...off].filter(
					(rule) =>
						!offForSpeed.includes(rule) &&
						!offForOtherReasons.includes(rule),
				),
				unmeasured: [
					...[...off].filter(
						(rule) =>
							!offForOtherReasons.includes(rule) &&
							!hasLintCase(rule, cases),
					),
					...[...configured].filter(
						(rule) =>
							!optionsForOtherReasons.includes(rule) &&
							!cases.includes(measuredOptions[rule] ?? ""),
					),
				],
			}).toEqual({ stale: [], unlisted: [], unmeasured: [] });
		});
	});

	describe("entry points", () => {
		for (const [specifier, expected] of Object.entries(entryPoints)) {
			it(`should export from ${specifier} exactly its named public surface`, async () => {
				const source = await Bun.file(
					`${root}/${expected.source}`,
				).text();

				expect({
					rest: source.replaceAll(reExport, "").trim(),
					types: reExportedTypes(source).toSorted(),
					values: Object.keys(
						(await import(`${root}/${expected.source}`)) as object,
					).toSorted(),
				}).toEqual({
					rest: "",
					types: [...expected.types],
					values: [...expected.values],
				});
			});
		}

		it("should prefix every type of ./client with Client, except Jsonify", async () => {
			const source = await Bun.file(
				`${root}/${entryPoints["./client"]!.source}`,
			).text();

			expect(
				reExportedTypes(source).filter(
					(name) => !name.startsWith("Client") && name !== "Jsonify",
				),
			).toEqual([]);
		});
	});

	describe("exports", () => {
		it("should import every export of src/ and bench/harness.ts somewhere else", async () => {
			const files = ["src", "tests", "bench", "scripts"].flatMap(
				(directory) =>
					listFiles(directory).filter((file) => file.endsWith(".ts")),
			);
			const imported = new Set<string>();
			const exported: [string, Set<string>][] = [];

			for (const file of files) {
				const source = await Bun.file(`${root}/${file}`).text();

				for (const match of source.matchAll(namedImport)) {
					const target = resolveSpecifier(
						file,
						match.groups!.specifier!,
					);

					if (target !== undefined && target !== file) {
						for (const { imported: name } of listedNames(
							match.groups!.names!,
						)) {
							imported.add(`${target}: ${name}`);
						}
					}
				}

				if (file.startsWith("src/") || file === "bench/harness.ts") {
					exported.push([file, exportedNames(source)]);
				}
			}

			expect(
				exported
					.flatMap(([file, names]) =>
						[...names]
							.map((name) => `${file}: ${name}`)
							.filter((entry) => !imported.has(entry)),
					)
					.toSorted(),
			).toEqual([]);
		});
	});

	describe("media types", () => {
		it("should take every shared media type pattern of src/ from media-types.ts", async () => {
			const offenders: string[] = [];

			for (const file of listFiles("src")) {
				if (file === mediaTypes) {
					continue;
				}

				const text = await Bun.file(`${root}/${file}`).text();
				const source = text.toLowerCase();

				for (const literal of mediaTypeLiterals) {
					if (source.includes(literal)) {
						offenders.push(`${file}: ${literal}`);
					}
				}
			}

			expect(offenders).toEqual([]);
		});

		it("should keep every guarded media type literal in media-types.ts", async () => {
			const text = await Bun.file(`${root}/${mediaTypes}`).text();
			const source = text.toLowerCase();

			expect(
				mediaTypeLiterals.filter(
					(literal) => !source.includes(literal),
				),
			).toEqual([]);
		});
	});

	describe("helpers", () => {
		it("should take every shared helper from tests/helpers/ instead of redeclaring it", async () => {
			const helpers = new Set<string>();
			const offenders: string[] = [];

			for (const file of listFiles("tests/helpers")) {
				for (const name of exportedNames(
					await Bun.file(`${root}/${file}`).text(),
				)) {
					helpers.add(name);
				}
			}

			for (const file of listFiles("tests")) {
				if (
					file.startsWith("tests/helpers/") ||
					!file.endsWith(".ts")
				) {
					continue;
				}

				const source = await Bun.file(`${root}/${file}`).text();

				for (const match of source.matchAll(topLevelBinding)) {
					if (helpers.has(match.groups!.name!)) {
						offenders.push(
							`${file}:${lineOf(source, match.index)}: ${match.groups!.name!}`,
						);
					}
				}
			}

			expect(offenders).toEqual([]);
		});

		it("should draw every seeded fuzz from tests/helpers/random.ts, whose generator repeats no draw", async () => {
			const offenders: string[] = [];
			const draws = new Set<number>();
			const next = random(1);

			for (const file of [...listFiles("tests"), ...listFiles("bench")]) {
				if (file === self || file === "tests/helpers/random.ts") {
					continue;
				}

				const source = await Bun.file(`${root}/${file}`).text();
				const match = seededGenerator.exec(source);

				if (match) {
					offenders.push(
						`${file}:${lineOf(source, match.index)}: ${match[0]}`,
					);
				}
			}

			for (let draw = 0; draw < 50_000; draw++) {
				draws.add(next());
			}

			expect(offenders).toEqual([]);
			expect(draws.size).toBe(50_000);
		});
	});

	describe("plugins", () => {
		it("should send the accept-encoding of Chrome and Safari in every plugin test that runs the chain, since the in-memory client sends none", async () => {
			const offenders: string[] = [];

			for (const file of listFiles("tests")) {
				if (!file.endsWith(".test.ts") || typeOnlyTest.test(file)) {
					continue;
				}

				const source = await Bun.file(`${root}/${file}`).text();

				if (
					!runsChain.test(source) ||
					!(
						file.startsWith("tests/ecosystem/plugins/") ||
						importsCompress.test(source)
					)
				) {
					continue;
				}

				for (const name of browserAcceptEncodings) {
					if (source.split(name).length < 3) {
						offenders.push(`${file}: ${name}`);
					}
				}
			}

			expect(offenders).toEqual([]);
		});

		it("should take every shared bench helper from bench/harness.ts instead of redeclaring it", async () => {
			const harness = exportedNames(
				await Bun.file(`${root}/bench/harness.ts`).text(),
			);
			const offenders: string[] = [];

			for (const file of listFiles("bench")) {
				if (file === "bench/harness.ts" || !file.endsWith(".ts")) {
					continue;
				}

				const source = await Bun.file(`${root}/${file}`).text();

				for (const match of source.matchAll(topLevelBinding)) {
					if (harness.has(match.groups!.name!)) {
						offenders.push(
							`${file}:${lineOf(source, match.index)}: ${match.groups!.name!}`,
						);
					}
				}

				for (const match of source.matchAll(scenarioInstances)) {
					offenders.push(
						`${file}:${lineOf(source, match.index)}: instancesOf`,
					);
				}
			}

			expect(offenders).toEqual([]);
		});

		it("should leave the 0.97 tie of the harness to every bench but lint-patterns.bench.ts", async () => {
			const declaring: string[] = [];

			for (const file of listFiles("bench")) {
				if (file === "bench/harness.ts" || !file.endsWith(".ts")) {
					continue;
				}

				if (benchTie.test(await Bun.file(`${root}/${file}`).text())) {
					declaring.push(file);
				}
			}

			expect(declaring).toEqual([lintPatterns]);
		});
	});

	describe("type tests", () => {
		it("should put every @ts-expect-error on a used expression, so an unused alias cannot satisfy it", async () => {
			const offenders: string[] = [];

			for (const file of [...listFiles("tests"), ...listFiles("bench")]) {
				if (file === self) {
					continue;
				}

				const source = await Bun.file(`${root}/${file}`).text();

				for (const match of source.matchAll(expectErrorOnAlias)) {
					offenders.push(`${file}:${lineOf(source, match.index)}`);
				}
			}

			expect(offenders).toEqual([]);
		});
	});

	describe("forbidden traces", () => {
		for (const { directories, pattern, rule } of forbidden) {
			it(`should keep ${rule}`, async () => {
				const offenders: string[] = [];

				for (const directory of directories) {
					for (const file of listFiles(directory)) {
						if (file === self) {
							continue;
						}

						const source = await Bun.file(`${root}/${file}`).text();
						const match = pattern.exec(source);

						if (match) {
							offenders.push(
								`${file}:${lineOf(source, match.index)}: ${match[0]}`,
							);
						}
					}
				}

				expect(offenders).toEqual([]);
			});
		}
	});
});
