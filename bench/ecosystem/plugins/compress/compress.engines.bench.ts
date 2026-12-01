import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import { Reply } from "@/core/reply";

import {
	argument,
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	flag,
	instantiate,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../../harness";

type Encoding = "br" | "gzip" | "zstd";

type Engine = (
	encoding: Encoding,
	body: string,
) => Promise<Uint8Array> | Uint8Array;

interface Scenario extends BenchScenario<string> {
	readonly encoding: Encoding;
}

const FILE = "src/ecosystem/plugins/compress/compress.ts";

const ENGINE_START = "compressBytes = (encoding, body) => {";

const DEPENDENCIES = { brotliCompressSync, constants, Reply };

const makeJson = (bytes: number): string => {
	const items: unknown[] = [];

	for (let i = 0, length = 2; length < bytes; i++) {
		const item = {
			createdAt: new Date(
				1_700_000_000_000 + i * 7_919_000,
			).toISOString(),
			email: `user${i}@example.com`,
			id: i,
			name: `User ${i} ${(i * 2_654_435_761).toString(36)}`,
			roles: i % 3 === 0 ? ["admin", "editor"] : ["viewer"],
			score: (i * 37) % 101,
		};

		items.push(item);
		length += JSON.stringify(item).length + 1;
	}

	return JSON.stringify({ items, total: items.length });
};

const makeHtml = (bytes: number): string => {
	let html = "<!doctype html><html><body><table>";

	for (let i = 0; html.length < bytes; i++) {
		html += `<tr class="row-${i % 7}"><td>${i}</td><td><a href="/users/${i}">User ${(i * 2_654_435_761).toString(36)}</a></td><td>${(i * 37) % 101}</td></tr>`;
	}

	return `${html}</table></body></html>`;
};

const PAYLOADS = [
	["2KB", makeJson(2000), 16],
	["16KB", makeJson(16_000), 4],
	["64KB", makeJson(64_000), 2],
	["128KB", makeJson(128_000), 1],
	["16KB html", makeHtml(16_000), 4],
] as const;

const SCENARIOS: readonly Scenario[] = (
	["zstd", "br", "gzip"] as const
).flatMap((encoding) =>
	PAYLOADS.map(([size, text, batch]) => {
		const inputs = Array.from({ length: batch }, () => text);

		return { encoding, inputs: () => inputs, name: `${encoding} ${size}` };
	}),
);

const load = (
	root: string,
	copy: string,
	replacements: readonly Replacement[] = [],
): Engine =>
	instantiate(
		patch(
			sourceOf(root, FILE, "compressBytes", Object.keys(DEPENDENCIES)),
			replacements,
		),
		copy,
		DEPENDENCIES,
	) as Engine;

const variant = (
	name: string,
	replacements: readonly Replacement[],
	decided?: boolean,
): BenchVariant<Engine> => ({
	decided,
	load: (root, copy) => load(root, copy, replacements),
	name,
});

const VARIANTS: readonly BenchVariant<Engine>[] = [
	{ load: (root, copy) => load(root, copy), name: "current" },
	variant("zstd default level", [
		["ZSTD_OPTIONS = { level: 1 }", "ZSTD_OPTIONS = {}"],
	]),
	variant("gzip level 1", [
		["? Bun.gzipSync(body)", "? Bun.gzipSync(body, { level: 1 })"],
	]),
	variant("x zlib at every size", [
		["body.length < GZIP_LIBDEFLATE_FROM", "true"],
	]),
	variant("libdeflate at every size", [
		["body.length < GZIP_LIBDEFLATE_FROM", "false"],
	]),
	variant("br q4", [
		["BROTLI_OPTIONS = { level: 2 }", "BROTLI_OPTIONS = { level: 4 }"],
	]),
	variant(
		"CompressionStream",
		[
			[
				ENGINE_START,
				`compressBytes = (encoding, body) => new Response(new Blob([body]).stream().pipeThrough(new CompressionStream(encoding === "br" ? "brotli" : encoding))).bytes(), replacedCompressBytes = (encoding, body) => {`,
			],
		],
		true,
	),
	variant(
		"CompressionStream levels",
		[
			[
				ENGINE_START,
				`compressBytes = (encoding, body) => new Response(compressStream(encoding, new Blob([body]).stream())).bytes(), replacedCompressBytes = (encoding, body) => {`,
			],
		],
		true,
	),
];

const decode = (encoding: Encoding, bytes: Uint8Array<ArrayBuffer>): string =>
	new TextDecoder().decode(
		encoding === "zstd"
			? Bun.zstdDecompressSync(bytes)
			: encoding === "gzip"
				? Bun.gunzipSync(bytes)
				: brotliDecompressSync(bytes),
	);

await runBench<Engine, string>({
	async: true,
	normalize: (output, scenario) =>
		Bun.hash(
			decode(
				(scenario as Scenario).encoding,
				output as Uint8Array<ArrayBuffer>,
			),
		),
	scenarios: SCENARIOS,
	target: (engine, scenario) => (body) =>
		engine((scenario as Scenario).encoding, body),
	time: 200,
	title: "compress engines",
	variants: VARIANTS,
	warmupTime: 50,
});

if (argument("variant") === undefined && !flag("verify-variants")) {
	const rows: Record<string, number | string>[] = [];

	for (const engine of VARIANTS) {
		const compressBytes = await engine.load(
			currentRoot,
			`${engine.name} bytes`,
		);
		const row: Record<string, number | string> = { variant: engine.name };

		for (const scenario of SCENARIOS) {
			const output = await compressBytes(
				scenario.encoding,
				scenario.inputs("hot")[0]!,
			);

			row[scenario.name] = output.byteLength;
		}

		rows.push(row);
	}

	console.log("\n## bytes out");
	console.table(rows);
}
