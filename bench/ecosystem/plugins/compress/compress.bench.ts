import { existsSync } from "node:fs";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import {
	type BenchScenario,
	type BenchVariant,
	importRoot,
	instantiate,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../../../harness";

type Api = typeof import("@/index");

interface App {
	fetch: (request: Request) => Promise<Response> | Response;
}

interface Output {
	readonly body: Uint8Array;
	readonly encoding: null | string;
	readonly status: number;
	readonly type: null | string;
}

interface Scenario extends BenchScenario<Request> {
	readonly path: string;
}

interface Subject {
	readonly api: Api;
	readonly copy: string;
	readonly dependencies: Readonly<Record<string, unknown>>;
	readonly source: string | undefined;
}

const BATCH = 32;
const FILE = "src/ecosystem/plugins/compress/compress.ts";
const MEDIA_TYPES = "src/utils/headers/media-types.ts";
const filesOf = (root: string): string[] =>
	existsSync(`${root}/${MEDIA_TYPES}`) ? [MEDIA_TYPES, FILE] : [FILE];
const ORIGIN = "http://localhost";
const CHROME = "gzip, deflate, br, zstd";
const SAFARI = "gzip, deflate, br";
const FIREFOX = "gzip, deflate, br, zstd ";
const CURL = "deflate, gzip";

const DEPENDENCIES = [
	"brotliCompressSync",
	"classifyContent",
	"constants",
	"CONTENT_BYTES",
	"CONTENT_JSON",
	"CONTENT_RESPONSE",
	"CONTENT_STREAM",
	"CONTENT_TEXT",
	"Module",
	"ok",
	"Reply",
	"response",
	"selectEncoding",
	"withContent",
];

const makePayload = (bytes: number): unknown => {
	const items: unknown[] = [];

	for (let i = 0, length = 2; length < bytes; i++) {
		const item = {
			email: `user${i}@example.com`,
			id: i,
			name: `User ${i} ${(i * 2_654_435_761).toString(36)}`,
			score: (i * 37) % 101,
		};

		items.push(item);
		length += JSON.stringify(item).length + 1;
	}

	return { items };
};

const makeBelow = (limit: number): unknown => {
	const items: unknown[] = [];

	for (let i = 0; ; i++) {
		const item = { id: i, name: `User ${i}`, score: (i * 37) % 101 };

		if (JSON.stringify({ items: [...items, item] }).length >= limit) {
			return { items };
		}

		items.push(item);
	}
};

const BELOW_300 = makeBelow(300);
const BELOW_THRESHOLD = makeBelow(1024);
const MEDIUM = makePayload(2700);
const LARGE = makePayload(16_000);
const LARGE_JSON = JSON.stringify(LARGE);
const HUGE = makePayload(64_000);
const HTML = `<!doctype html><main>${"<p>hello world</p>".repeat(150)}</main>`;
const PNG = new Uint8Array(16_000).map((_, i) => (i * 7919) % 251);
const WASM = new Uint8Array(16_000).map((_, i) =>
	i % 64 < 40 ? i % 7 : (i * 31) % 251,
);
const TOKENS = Array.from({ length: 64 }, (_, i) =>
	new TextEncoder().encode(`token ${i} ${"lorem ipsum ".repeat(4)}`),
);

const tokenStream = (): ReadableStream<Uint8Array> => {
	let index = 0;

	return new ReadableStream({
		pull(controller) {
			if (index === TOKENS.length) {
				controller.close();
			} else {
				controller.enqueue(TOKENS[index++]);
			}
		},
	});
};

const scenario = (
	name: string,
	path: string,
	encodings: readonly (string | undefined)[],
): Scenario => {
	const requests = encodings.map(
		(encoding) =>
			new Request(`${ORIGIN}${path}`, {
				headers:
					encoding === undefined
						? {}
						: { "accept-encoding": encoding },
			}),
	);
	const inputs = Array.from(
		{ length: BATCH },
		(_, i) => requests[i % requests.length]!,
	);

	return { inputs: () => inputs, name, path };
};

const SCENARIOS: readonly Scenario[] = [
	scenario("no accept-encoding 2.7KB JSON", "/medium", [undefined]),
	scenario("no accept-encoding 17B JSON", "/small", [undefined]),
	scenario("17B JSON Chrome", "/small", [CHROME]),
	scenario("300B JSON Chrome", "/below-300", [CHROME]),
	scenario("300B JSON 4 browsers alternating", "/below-300", [
		CHROME,
		SAFARI,
		FIREFOX,
		CURL,
	]),
	scenario("1KB JSON under threshold Chrome", "/below-threshold", [CHROME]),
	scenario("16KB JSON gzip", "/large", ["gzip"]),
	scenario("64KB JSON gzip", "/huge", ["gzip"]),
	scenario("16KB JSON Chrome", "/large", [CHROME]),
	scenario("16KB JSON Safari", "/large", [SAFARI]),
	scenario("16KB Blob gzip", "/blob", ["gzip"]),
	scenario("2.7KB HTML string Chrome", "/html", [CHROME]),
	scenario("raw Response not compressible", "/png", ["gzip"]),
	scenario("ReadableStream 16KB gzip", "/stream", ["gzip"]),
	scenario("16KB Blob Chrome", "/blob", [CHROME]),
	scenario("16KB Blob Safari", "/blob", [SAFARI]),
	scenario("16KB Blob br", "/blob", ["br"]),
	scenario("16KB JSON staged headers Chrome", "/staged", [CHROME]),
	scenario("16KB JSON staged headers Safari", "/staged", [SAFARI]),
	scenario("16KB wasm Blob Chrome", "/wasm", [CHROME]),
	scenario("token stream 64x60B gzip", "/tokens", ["gzip"]),
	scenario("token stream 64x60B Chrome", "/tokens", [CHROME]),
	scenario("token stream 64x60B Safari", "/tokens", [SAFARI]),
];

const createApp = (subject: Subject, target: Scenario): App => {
	const { Cudenix, Module, ok } = subject.api;
	const plugin =
		subject.source === undefined
			? undefined
			: (
					instantiate(
						subject.source,
						`${subject.copy} ${target.name}`,
						subject.dependencies,
					) as () => unknown
				)();
	const empty = new Module() as unknown as {
		middleware: (fn: unknown) => unknown;
		use: (module: unknown) => unknown;
	};
	const withPlugin =
		plugin === undefined
			? empty
			: typeof plugin === "function"
				? empty.middleware(plugin)
				: empty.use(plugin);
	const live = (withPlugin as InstanceType<Api["Module"]>)
		.route("GET", "/wasm", () =>
			ok(new Blob([WASM], { type: "application/wasm" })),
		)
		.route("GET", "/tokens", () =>
			ok(
				new Response(tokenStream(), {
					headers: { "content-type": "text/plain; charset=utf-8" },
				}),
			),
		);
	const module = (live as unknown as InstanceType<Api["Module"]>)
		.route("GET", "/small", () => ok({ hello: "world" }))
		.route("GET", "/below-300", () => ok(BELOW_300))
		.route("GET", "/below-threshold", () => ok(BELOW_THRESHOLD))
		.route("GET", "/medium", () => ok(MEDIUM))
		.route("GET", "/large", () => ok(LARGE))
		.route("GET", "/huge", () => ok(HUGE))
		.route("GET", "/staged", (context) => {
			context.response.headers.set("cache-control", "private");
			context.response.headers.set("etag", '"v1"');

			return ok(LARGE);
		})
		.route("GET", "/blob", () =>
			ok(new Blob([LARGE_JSON], { type: "application/json" })),
		)
		.route("GET", "/html", (context) => {
			context.response.headers.set(
				"content-type",
				"text/html; charset=utf-8",
			);

			return ok(HTML);
		})
		.route("GET", "/png", () =>
			ok(new Response(PNG, { headers: { "content-type": "image/png" } })),
		)
		.route("GET", "/stream", () =>
			ok(
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(
								new TextEncoder().encode(LARGE_JSON),
							);
							controller.close();
						},
					}),
					{ headers: { "content-type": "application/json" } },
				),
			),
		);

	return new Cudenix(module).compile();
};

const dependenciesOf = async (
	root: string,
	api: Api,
): Promise<Record<string, unknown>> => ({
	...(await importRoot<Record<string, unknown>>(
		root,
		"src/core/response.ts",
	)),
	...(await importRoot<Record<string, unknown>>(
		root,
		"src/utils/headers/select-encoding.ts",
	)),
	...(await importRoot<Record<string, unknown>>(root, "src/core/reply.ts")),
	brotliCompressSync,
	constants,
	Module: api.Module,
	ok: api.ok,
});

const REUSE =
	"if (kind === CONTENT_JSON) {\n        staged.owned = new Response(body, jsonInit(status, vary && stagedHeaders === void 0));\n        staged.content = ok(staged.owned);\n      }";

const BELOW = `const body = serialize(kind, inner);
    if (body === void 0)
      return;
    const below = isBelow(body, threshold);
    if (below || encoding === void 0) {
      const vary = !below;
      if (vary && (stagedHeaders !== void 0 || kind !== CONTENT_JSON))
        addVary(staged);
      ${REUSE}
      return;
    }`;

const SERIALIZE_TWICE = patch(BELOW, [
	[
		REUSE,
		"if (vary && kind === CONTENT_JSON && stagedHeaders === void 0)\n        addVary(staged);",
	],
]);

const LITERAL_HEADERS = patch(BELOW, [
	[
		"jsonInit(status, vary && stagedHeaders === void 0)",
		'vary && stagedHeaders === void 0 ? { headers: { "content-type": JSON_TYPE, vary: "Accept-Encoding" }, status } : { headers: { "content-type": JSON_TYPE }, status }',
	],
]);

const MATERIALIZE: readonly Replacement[] = [
	[
		`${BELOW}\n    encoded = compressBytes(encoding, body);`,
		"if (kind === CONTENT_TEXT && inner.length * 3 < threshold)\n      return;\n    if (kind === CONTENT_JSON) {\n      try {\n        JSON.stringify(inner);\n      } catch {\n        return;\n      }\n    }\n    const materialized = response(content, void 0, stagedHeaders), bytes = Bun.peek(materialized.bytes());\n    if (bytes.byteLength < threshold)\n      return;\n    if (encoding === void 0) {\n      addVary(staged);\n      return;\n    }\n    encoded = compressBytes(encoding, bytes);",
	],
];

const MEMO =
	"let encoding;\n    if (header !== null) {\n      if (header !== lastHeader) {\n        lastHeader = header;\n        lastEncoding = selectEncoding(header, encodings);\n      }\n      encoding = lastEncoding;\n    }";

const estimate = (limit: string): string =>
	`if (kind === CONTENT_JSON && jsonBound(inner, ${limit}, 0) < ${limit})\n      return;\n    `;

const JSON_BOUND = `function jsonBound(value, limit, depth) {
  if (typeof value === "string") return value.length * 6 + 2;
  if (typeof value === "number") return 24;
  if (typeof value === "boolean") return 5;
  if (value === null || value === undefined || typeof value === "function" || typeof value === "symbol") return 4;
  if (typeof value !== "object" || depth > 8) return Infinity;
  let size = 2;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && size < limit; i++) size += jsonBound(value[i], limit - size, depth + 1) + 1;
    return size;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return Infinity;
  for (const key in value) {
    if (key === "toJSON") return Infinity;
    if (size >= limit) break;
    size += key.length * 6 + 4 + jsonBound(value[key], limit - size, depth + 1);
  }
  return size;
}
`;

const load = async (
	root: string,
	copy: string,
	replacements: readonly Replacement[] = [],
	prefix = "",
): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);

	return {
		api,
		copy,
		dependencies: await dependenciesOf(root, api),
		source: `${prefix}${patch(sourceOf(root, filesOf(root), "compress", DEPENDENCIES), replacements)}`,
	};
};

const DECIDED: readonly BenchVariant<Subject>[] = [
	{
		decided: true,
		load: (root, copy) =>
			load(root, copy, [
				[
					String.raw`[^;\s/]+\/[^;\s/]+\+(?:json|text|xml|yaml)`,
					String.raw`[^;\s]+\/[^;\s]+\+(?:json|text|xml|yaml)`,
				],
			]),
		name: "slash in type and subtype",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(root, copy, [
				[
					MEMO,
					"const encoding = header === null ? void 0 : selectEncoding(header, encodings);",
				],
			]),
		name: "select per request",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(root, copy, [["const vary = !below;", "const vary = !0;"]]),
		name: "vary typed",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(root, copy, [
				[
					"const returned = next();",
					"if (header === null)\n      return next();\n    const returned = next();",
				],
			]),
		name: "vary with accept-encoding only",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(root, copy, [
				[
					"staged.content = ok(staged.owned);\n      }",
					"staged.content = new Reply(staged.owned, content);\n      }",
				],
				[
					"staged.content = ok(staged.owned);\n};",
					"staged.content = new Reply(staged.owned, content);\n};",
				],
			]),
		name: "Reply cast",
	},
	{
		decided: true,
		load: (root, copy) => load(root, copy, MATERIALIZE),
		name: "materialize in memory",
	},
	{
		decided: true,
		load: (root, copy) => load(root, copy, [[BELOW, SERIALIZE_TWICE]]),
		name: "serialize twice",
	},
	{
		decided: true,
		load: (root, copy) => load(root, copy, [[BELOW, LITERAL_HEADERS]]),
		name: "reuse with literal headers",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(
				root,
				copy,
				[[BELOW, `${estimate("threshold")}${SERIALIZE_TWICE}`]],
				JSON_BOUND,
			),
		name: "estimate bound",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(
				root,
				copy,
				[[BELOW, `${estimate("threshold")}${BELOW}`]],
				JSON_BOUND,
			),
		name: "estimate + reuse",
	},
	{
		decided: true,
		load: (root, copy) =>
			load(
				root,
				copy,
				[
					[
						BELOW,
						`${estimate("(threshold < 128 ? threshold : 128)")}${BELOW}`,
					],
				],
				JSON_BOUND,
			),
		name: "estimate 128 + reuse",
	},
];

const NONE: BenchVariant<Subject> = {
	load: async (root, copy) => ({
		api: await importRoot<Api>(root, "src/index.ts", copy),
		copy,
		dependencies: {},
		source: undefined,
	}),
	name: "none",
};

const decode = (output: Output): string => {
	const { body, encoding } = output;
	const bytes = body as Uint8Array<ArrayBuffer>;

	if (encoding === "gzip") {
		return new TextDecoder().decode(Bun.gunzipSync(bytes));
	}

	if (encoding === "zstd") {
		return new TextDecoder().decode(Bun.zstdDecompressSync(bytes));
	}

	return new TextDecoder().decode(
		encoding === "br" ? brotliDecompressSync(bytes) : bytes,
	);
};

const essenceOf = (type: null | string): string | undefined =>
	type?.split(";", 1)[0]!.trim().toLowerCase();

const currentTypes = new Map<string, null | string>();

await runBench<Subject, Request>({
	async: true,
	normalize: (output, target, variant) => {
		const result = output as Output;
		const { type } = result;
		const reference = currentTypes.get(target.name);

		if (variant === "current") {
			currentTypes.set(target.name, type);
		}

		return {
			body: Bun.hash(decode(result)),
			status: result.status,
			// The base and the app without the plugin may add media type parameters such as charset; only the essence must match.
			type:
				(variant === "base" || variant === "none") &&
				reference !== undefined &&
				essenceOf(type) === essenceOf(reference)
					? reference
					: type,
		};
	},
	scenarios: SCENARIOS,
	target: (subject, target) => {
		const app = createApp(subject, target as Scenario);

		return async (request): Promise<Output> => {
			const response = await app.fetch(request);

			const { headers, status } = response;
			const encoding = headers.get("content-encoding");
			const type = headers.get("content-type");

			return { body: await response.bytes(), encoding, status, type };
		};
	},
	time: 200,
	title: "compress",
	variants: [
		{ load: (root, copy) => load(root, copy), name: "current" },
		NONE,
		...DECIDED,
	],
	warmupTime: 50,
});
