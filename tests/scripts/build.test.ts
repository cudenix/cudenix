import { describe, expect, it } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import { $ } from "bun";

import { buildPatched, stageBuild } from "../helpers/build-patched";

const BUILD_TIMEOUT = 30_000;
const ALLOWED = 'process.getBuiltinModule("node:fs")';
const BUN_GLOBAL = /\bBun(?:\.|[A-Z]\w*\b)/u;
const CLIENT_TAIL = 'export type { Jsonify } from "@/utils/types/jsonify";\n';
const PINNED_TAIL = ': (JSON.stringify(message) ?? "null");\n';
const CHAINED_CATCH = "\t\t\t.catch(ignore);\n";
const CONSTRUCTED =
	/(?<![\w$.])(?<name>[A-Za-z_$][\w$]*)=(?<value>new [A-Z]\w*\()/gu;

const readBuilt = async (
	extension: string,
): Promise<[file: string, source: string][]> => {
	const directory = await stageBuild();

	try {
		await $`${process.execPath} scripts/build.ts`.cwd(directory).quiet();

		const dist = path.join(directory, "dist");
		const files = await readdir(dist, { recursive: true });

		return await Promise.all(
			files
				.filter((file) => file.endsWith(extension))
				.map(async (file): Promise<[string, string]> => [
					file,
					await Bun.file(path.join(dist, file)).text(),
				]),
		);
	} finally {
		await rm(directory, { force: true, recursive: true });
	}
};

const sabotage = (anchor: string, code: string): [string, string, string] => [
	"scripts/build.ts",
	anchor,
	`${code}\n${anchor}`,
];

describe("scripts/build", () => {
	describe("bundles", () => {
		it(
			"should fail the build on an error of Bun.build",
			async () => {
				const [errors, code] = await buildPatched(
					"src/core/discard.ts",
					CHAINED_CATCH,
					"\t\t\t.catch(ignore;\n",
				);

				expect(code).toBe(1);
				expect(errors).toContain("build failed: Bun.build");
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a chunk that loses its // @bun pragma",
			async () => {
				const [errors, code] = await buildPatched(
					...sabotage(
						'const chunks = new Map(await readAll("**/*.js"));',
						String.raw`await Bun.write("dist/ecosystem/plugins/cors/index.js", (await Bun.file("dist/ecosystem/plugins/cors/index.js").text()).slice("// @bun\n".length));`,
					),
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: chunks that do not start with // @bun\ndist/ecosystem/plugins/cors/index.js\n",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a chunk without a source map",
			async () => {
				const [errors, code] = await buildPatched(
					"scripts/build.ts",
					'sourcemap: "linked",',
					'sourcemap: "none",',
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: chunks without a source map",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a source map that points outside src/",
			async () => {
				const [errors, code] = await buildPatched(
					...sabotage(
						'const maps = await scan("**/*.js.map");',
						'const corsMap = Bun.file("dist/ecosystem/plugins/cors/index.js.map");\nawait Bun.write(corsMap, JSON.stringify({ ...(await corsMap.json()), sources: ["../scripts/build.ts"] }));',
					),
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: source maps point outside src/ or to missing files\necosystem/plugins/cors/index.js.map: scripts/build.ts\n",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should publish source maps that map stacks to src/ without carrying its text",
			async () => {
				const maps = await readBuilt(".js.map");
				const parsed = maps.map(
					([file, source]) =>
						[
							file,
							JSON.parse(source) as {
								sources: string[];
								sourcesContent?: unknown[];
							},
						] as const,
				);

				expect(parsed.length).toBeGreaterThan(0);
				expect(
					parsed.filter(
						([, map]) =>
							map.sources.length === 0 ||
							map.sourcesContent?.length !== map.sources.length ||
							map.sourcesContent.some((text) => text !== null),
					),
				).toEqual([]);
			},
			BUILD_TIMEOUT,
		);
	});

	describe("duplicated modules", () => {
		it(
			"should leave in no bundle a value it constructs at import and never reads",
			async () => {
				const chunks = await readBuilt(".js");
				const unread = chunks.flatMap(([chunk, source]) =>
					[...source.matchAll(CONSTRUCTED)].flatMap(({ groups }) =>
						source.match(
							new RegExp(
								`(?<![\\w$.])${RegExp.escape(groups!.name!)}(?![\\w$])`,
								"gu",
							),
						)!.length === 1
							? [`${chunk}: ${groups!.name!}=${groups!.value!}`]
							: [],
					),
				);

				expect(chunks.length).toBeGreaterThan(0);
				expect(unread).toEqual([]);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a module that two bundles share without a pin",
			async () => {
				const [errors, code] = await buildPatched(
					"scripts/build.ts",
					'\t["src/utils/websockets/encode-message.ts", "002c23287a2ed093"],\n',
					"",
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: modules bundled into more than one file\nsrc/utils/websockets/encode-message.ts: ",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a pinned module whose source changed",
			async () => {
				const [errors, code] = await buildPatched(
					"src/utils/websockets/encode-message.ts",
					PINNED_TAIL,
					`${PINNED_TAIL}\n`,
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"src/utils/websockets/encode-message.ts: changed since it was proven duplicable",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a DUPLICABLE pin that no two bundles share",
			async () => {
				const [errors, code] = await buildPatched(
					"scripts/build.ts",
					"const DUPLICABLE = new Map([\n",
					'const DUPLICABLE = new Map([\n\t["src/core/guard.ts", "0000000000000000"],\n',
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"src/core/guard.ts: pinned in DUPLICABLE, but one file holds it\n",
				);
			},
			BUILD_TIMEOUT,
		);
	});

	describe("client closure", () => {
		it(
			"should fail the build on a client entry that reaches the server core",
			async () => {
				const [errors, code] = await buildPatched(
					"src/ecosystem/client/index.ts",
					CLIENT_TAIL,
					`${CLIENT_TAIL}export { classifyContent as leaked } from "@/core/response";\n`,
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"ecosystem/client/index.js: src/core/response.ts\n",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on a client entry that imports a bare specifier",
			async () => {
				const [errors, code] = await buildPatched(
					"src/ecosystem/client/index.ts",
					CLIENT_TAIL,
					`${CLIENT_TAIL}void import("bun:sqlite");\n`,
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"ecosystem/client/index.js: imports bun:sqlite\n",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on the allowed node: builtin in a module its allowance does not name",
			async () => {
				const [errors, code] = await buildPatched(
					"src/ecosystem/client/socket.ts",
					"\tinstance.raw = raw;\n",
					`\tinstance.raw = raw;\n\t${ALLOWED};\n`,
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"ecosystem/client/index.js reaches server code\necosystem/client/index.js: node:\n",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build when the bundle keeps fewer copies of the allowed node: builtin than its module",
			async () => {
				const [errors, code] = await buildPatched(
					"src/ecosystem/client/socket-link.ts",
					`\tconst fs = ${ALLOWED};\n`,
					`\tconst fs = ${ALLOWED};\n\n\tif (false) {\n\t\t${ALLOWED};\n\t}\n`,
				);

				expect(code).toBe(1);
				expect(errors).toMatch(
					/: process\.getBuiltinModule\("node:fs"\) 1 times where src\/ecosystem\/client\/socket-link\.ts allows 2 /u,
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on an allowance whose module left the client closure",
			async () => {
				const [errors, code] = await buildPatched(
					"src/ecosystem/client/client.ts",
					'import("@/ecosystem/client/socket-link")',
					'Promise.reject<typeof import("@/ecosystem/client/socket-link")>(new Error("unlinked"))',
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"ecosystem/client/index.js reaches server code\nsrc/ecosystem/client/socket-link.ts: an allowance outside the client closure\n",
				);
			},
			BUILD_TIMEOUT,
		);
	});

	describe("declarations", () => {
		it(
			"should fail the build on a type error of src/",
			async () => {
				const [errors, code] = await buildPatched(
					"src/core/discard.ts",
					CHAINED_CATCH,
					`${CHAINED_CATCH}\t\tconst broken: number = "x" as string;\n\t\tvoid broken;\n`,
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: tsc --project tsconfig.build.json",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			'should fail the build on a declaration that keeps an "@/" path',
			async () => {
				const [errors, code] = await buildPatched(
					"src/utils/types/xor.ts",
					"export type XOR<",
					'export type AliasText = "@/utils/types/xor";\n\nexport type XOR<',
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					'build failed: declarations still import "@/"\ndist/utils/types/xor.d.ts\n',
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should start every published declaration that names Bun with the bun types reference",
			async () => {
				const declarations = await readBuilt(".d.ts");

				expect(declarations.length).toBeGreaterThan(0);
				expect(
					declarations
						.filter(
							([, source]) =>
								BUN_GLOBAL.test(source) &&
								!source.startsWith(
									'/// <reference types="bun" />\n',
								),
						)
						.map(([file]) => file),
				).toEqual([]);
			},
			BUILD_TIMEOUT,
		);
	});

	describe("package", () => {
		it(
			"should fail the build on a package.json target that was not built",
			async () => {
				const [errors, code] = await buildPatched(
					"package.json",
					'"module": "dist/index.js"',
					'"module": "dist/missing.js"',
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: package.json points to missing files\ndist/missing.js\n",
				);
			},
			BUILD_TIMEOUT,
		);

		it(
			"should fail the build on an entry whose built exports differ from its source",
			async () => {
				const [errors, code] = await buildPatched(
					...sabotage(
						"const surfaces = await Promise.all(",
						String.raw`await Bun.write("dist/ecosystem/plugins/cors/index.js", (await Bun.file("dist/ecosystem/plugins/cors/index.js").text()).replace(/ as cors\}/u, " as corsx}"));`,
					),
				);

				expect(code).toBe(1);
				expect(errors).toContain(
					"build failed: entry points differ from their sources at runtime",
				);
			},
			BUILD_TIMEOUT,
		);
	});
});
