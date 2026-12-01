import { describe, expect, it, spyOn } from "bun:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import type { StagedResponse } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import type { Next } from "@/core/middleware";
import { Module } from "@/core/module";
import { type AnyFail, type AnyOk, fail, ok, type Reply } from "@/core/reply";
import { compress } from "@/ecosystem/plugins/compress/compress";
import { cors } from "@/ecosystem/plugins/cors/cors";
import type { StagedHeaders } from "@/utils/headers/staged-headers";
import { IN_MEMORY_REQUESTS } from "@/utils/requests/in-memory-requests";

import {
	CHROME_ACCEPT_ENCODING,
	SAFARI_ACCEPT_ENCODING,
} from "../../../helpers/accept-encoding";
import { HANDSHAKE, rawRequest } from "../../../helpers/raw-request";
import { serveApp } from "../../../helpers/serve-app";

const BIG = {
	items: Array.from({ length: 100 }, (_, i) => ({
		id: i,
		name: `item-${i}`,
	})),
};
const BIG_JSON = JSON.stringify(BIG);
const HTML = `<!doctype html><p>${"hello ".repeat(400)}</p>`;

const decode = (
	encoding: null | string,
	bytes: Uint8Array<ArrayBuffer>,
): Uint8Array => {
	if (encoding === "zstd") {
		return Bun.zstdDecompressSync(bytes);
	}

	if (encoding === "gzip") {
		return Bun.gunzipSync(bytes);
	}

	return encoding === "br" ? brotliDecompressSync(bytes) : bytes;
};

const read = async (response: Response) => {
	const bytes = new Uint8Array(await response.arrayBuffer());

	return {
		body: new TextDecoder().decode(
			decode(response.headers.get("content-encoding"), bytes),
		),
		headers: response.headers,
		size: bytes.byteLength,
		status: response.status,
	};
};

const streamOf = (text: string): ReadableStream<Uint8Array> =>
	new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});

const LIVE_FIRST = "first ".repeat(400);
const LIVE_SECOND = "second ".repeat(400);

const liveStream = (gate: Promise<void>): ReadableStream<Uint8Array> => {
	let sent = 0;

	return new ReadableStream({
		async pull(controller) {
			sent++;

			if (sent === 1) {
				controller.enqueue(new TextEncoder().encode(LIVE_FIRST));
			} else if (sent === 2) {
				await gate;
				controller.enqueue(new TextEncoder().encode(LIVE_SECOND));
			} else {
				controller.close();
			}
		},
	});
};

const LIVE_BODIES: readonly [
	string,
	(
		headers: StagedHeaders,
		gate: Promise<void>,
	) => Reply<unknown, number, boolean>,
][] = [
	[
		"a streamed Response",
		(_, gate) =>
			ok(
				new Response(liveStream(gate), {
					headers: { "content-type": "text/plain" },
				}),
			),
	],
	[
		"a typed ReadableStream",
		(headers, gate) => {
			headers.set("content-type", "text/plain");

			return ok(liveStream(gate));
		},
	],
	[
		"a typed async iterable",
		(headers, gate) => {
			headers.set("content-type", "text/plain");

			return ok(
				(async function* () {
					yield LIVE_FIRST;
					await gate;
					yield LIVE_SECOND;
				})(),
			);
		},
	],
];

const outer: { status: number; success: boolean }[] = [];

const app = new Cudenix(
	new Module()
		.middleware(async (context, next) => {
			const done = await next();

			const { content } = context.response;

			if (content !== undefined && !(content instanceof ReadableStream)) {
				outer.push({
					status: content.status,
					success: content.success,
				});
			}

			return done;
		})
		.middleware(compress())
		.route("GET", "/big", () => ok(BIG))
		.route("GET", "/async", async () => {
			await Bun.sleep(1);

			return ok(BIG);
		})
		.route("GET", "/small", () => ok({ a: 1 }))
		.route("GET", "/html", (context) => {
			context.response.headers.set(
				"content-type",
				"text/html; charset=utf-8",
			);

			return ok(HTML);
		})
		.route("GET", "/text", () => ok(HTML))
		.route("GET", "/short-text", () => ok("x".repeat(100)))
		.route("GET", "/text-under-bytes", () => ok("x".repeat(400)))
		.route("GET", "/multibyte", () => ok("€".repeat(400)))
		.route("GET", "/bytes", (context) => {
			context.response.headers.set("content-type", "text/plain");

			return ok(new TextEncoder().encode(HTML));
		})
		.route("GET", "/untyped-bytes", () =>
			ok(new TextEncoder().encode(HTML)),
		)
		.route("GET", "/search-params", () =>
			ok(new URLSearchParams({ data: HTML })),
		)
		.route("GET", "/png", (context) => {
			context.response.headers.set("content-type", "image/png");

			return ok(BIG);
		})
		.route("GET", "/fail", () => fail(BIG, { status: 404 }))
		.route("GET", "/partial", () => ok(BIG, { status: 206 }))
		.route("GET", "/etag", (context) => {
			context.response.headers.set("etag", '"v1"');

			return ok(BIG);
		})
		.route("GET", "/weak-etag", (context) => {
			context.response.headers.set("etag", 'W/"v1"');

			return ok(BIG);
		})
		.route("GET", "/no-transform", (context) => {
			context.response.headers.set(
				"cache-control",
				"public, no-transform",
			);

			return ok(BIG);
		})
		.route("GET", "/cacheable", (context) => {
			context.response.headers.set("cache-control", "public, max-age=60");

			return ok(BIG);
		})
		.route("GET", "/staged-encoding", (context) => {
			context.response.headers.set("content-encoding", "identity");

			return ok(BIG);
		})
		.route("GET", "/staged-range", (context) => {
			context.response.headers.set("content-range", "bytes 0-9/100");

			return ok(BIG);
		})
		.route("GET", "/declared-length", (context) => {
			context.response.headers.set("content-length", "10");

			return ok(BIG);
		})
		.route("GET", "/declared-large", (context) => {
			context.response.headers.set("content-length", "999999");

			return ok(BIG);
		})
		.route("GET", "/vary-star", (context) => {
			context.response.headers.set("vary", "*");

			return ok(BIG);
		})
		.route("GET", "/vary-cookie", (context) => {
			context.response.headers.append("vary", "Origin");
			context.response.cookies.set("session", "abc");

			return ok(BIG);
		})
		.route("GET", "/empty", () => ok(null))
		.route("GET", "/inner-no-transform", () =>
			ok(
				new Response(BIG_JSON, {
					headers: {
						"cache-control": "no-transform",
						"content-type": "application/json",
					},
				}),
			),
		)
		.route("GET", "/pre-encoded", () =>
			ok(
				new Response(Bun.gzipSync(BIG_JSON), {
					headers: {
						"content-encoding": "gzip",
						"content-type": "application/json",
					},
				}),
			),
		)
		.route("GET", "/inner-partial", () =>
			ok(
				new Response(HTML, {
					headers: { "content-type": "text/html" },
					status: 206,
				}),
			),
		)
		.route("GET", "/inner-no-content", () =>
			ok(
				new Response(null, {
					headers: { "content-type": "application/json" },
					status: 204,
				}),
			),
		)
		.route("GET", "/inner-not-modified", () =>
			ok(
				new Response(null, {
					headers: { "content-type": "application/json" },
					status: 304,
				}),
			),
		)
		.route("GET", "/inner-empty", () =>
			ok(
				new Response(null, {
					headers: { "content-type": "application/json" },
				}),
			),
		)
		.route("GET", "/inner-untyped", () => ok(new Response(HTML)))
		.route("GET", "/inner-staged", (context) => {
			context.response.headers.set("content-type", "text/html");

			return ok(new Response(HTML));
		})
		.route("GET", "/stream", () =>
			ok(
				new Response(streamOf(BIG_JSON), {
					headers: { "content-type": "application/json" },
				}),
			),
		)
		.route("GET", "/raw-stream", (context) => {
			context.response.headers.set("content-type", "application/json");

			return ok(streamOf(BIG_JSON));
		})
		.route("GET", "/untyped-stream", () => ok(streamOf(BIG_JSON)))
		.route("GET", "/raw-json", () =>
			ok(
				new Response(BIG_JSON, {
					headers: { "content-type": "application/json" },
				}),
			),
		)
		.route("GET", "/wasm", () =>
			ok(new Blob([HTML], { type: "application/wasm" })),
		)
		.route("GET", "/json-as-font", (context) => {
			context.response.headers.set("content-type", "font/ttf");

			return ok(BIG);
		})
		.route("GET", "/font-bytes", (context) => {
			context.response.headers.set("content-type", "font/ttf");

			return ok(new TextEncoder().encode(HTML));
		})
		.route("GET", "/file", () => ok(Bun.file(import.meta.path)))
		.route("GET", "/blob", () =>
			ok(new Blob([BIG_JSON], { type: "application/json" })),
		)
		.route("GET", "/image-blob", () =>
			ok(new Blob([BIG_JSON], { type: "image/png" })),
		)
		.route("GET", "/small-blob", () =>
			ok(new Blob(["tiny"], { type: "text/plain" })),
		)
		.route("GET", "/form", () => {
			const form = new FormData();

			form.set("data", HTML);

			return ok(form);
		})
		.route("GET", "/iterable", (context) => {
			context.response.headers.set("content-type", "text/plain");

			return ok(
				(async function* () {
					yield "a".repeat(800);
					await Bun.sleep(1);
					yield "b".repeat(800);
					yield "c".repeat(800);
				})(),
			);
		})
		.sse("GET", "/sse", async function* () {
			yield { data: "x".repeat(4000) };
		}),
);

const fetchEncoded = (
	path: string,
	encoding?: string,
	init: RequestInit = {},
): Promise<Response> | Response =>
	app.fetch(
		new Request(`http://localhost${path}`, {
			...init,
			headers: {
				...(init.headers as Record<string, string> | undefined),
				...(encoding === undefined
					? {}
					: { "accept-encoding": encoding }),
			},
		}),
	);

const createSmall = (plugin: boolean) => {
	const base = new Module();
	const module = plugin ? base.middleware(compress()) : base;

	return module
		.route("GET", "/small", (context) => {
			context.response.headers.append("vary", "Origin");
			context.response.headers.set("x-id", "1");
			context.response.cookies.set("a", "1");

			return ok({ a: 1, text: "é" });
		})
		.route("GET", "/missing", () =>
			fail({ reason: "missing" }, { status: 404 }),
		)
		.route("GET", "/problem", (context) => {
			context.response.headers.set(
				"content-type",
				"application/problem+json",
			);

			return fail({ title: "bad" }, { status: 422 });
		});
};

const snapshot = async (response: Response) => ({
	body: await response.text(),
	headers: [...response.headers].filter(([name]) => name !== "date"),
	status: response.status,
	statusText: response.statusText,
});

const outcome = async (response: Response) => ({
	body: await response.text().catch((error: unknown) => `<${String(error)}>`),
	encoding: response.headers.get("content-encoding"),
	status: response.status,
});

const guarded = async (_context: unknown, next: () => Next | Promise<Next>) => {
	try {
		return await next();
	} catch (error) {
		return fail({ caught: String(error) }, { status: 500 });
	}
};

const createCyclic = (): unknown => {
	const cyclic: Record<string, unknown> = { padding: "x".repeat(2000) };

	cyclic.self = cyclic;

	return cyclic;
};

const UNSERIALIZABLE: readonly [string, () => unknown][] = [
	["a bigint", () => ({ id: 1n })],
	[
		"a bigint over the threshold",
		() => ({ id: 1n, padding: "x".repeat(4096) }),
	],
	["a cycle", createCyclic],
	[
		"a throwing toJSON",
		() => ({
			padding: "x".repeat(4096),
			toJSON() {
				throw new RangeError("boom");
			},
		}),
	],
];

const createLimited = (threshold?: number) =>
	new Cudenix(
		new Module()
			.middleware(compress(threshold === undefined ? {} : { threshold }))
			.route("GET", "/text/:size", (context) =>
				ok("x".repeat(Number(context.request.params.size))),
			)
			.route("GET", "/bytes/:size", (context) => {
				context.response.headers.set("content-type", "text/plain");

				return ok(
					new Uint8Array(Number(context.request.params.size)).fill(
						120,
					),
				);
			})
			.route("GET", "/utf8/:size", (context) => {
				const size = Number(context.request.params.size);

				return ok(
					"€".repeat(Math.floor(size / 3)) + "x".repeat(size % 3),
				);
			})
			.route("GET", "/blob/:size", (context) =>
				ok(
					new Blob(
						[
							new Uint8Array(
								Number(context.request.params.size),
							).fill(120),
						],
						{ type: "text/plain" },
					),
				),
			)
			.route("GET", "/declared/:length", (context) => {
				context.response.headers.set(
					"content-length",
					context.request.params.length,
				);

				return ok(BIG);
			})
			.route("GET", "/typed/:type", (context) => {
				context.response.headers.set(
					"content-type",
					decodeURIComponent(context.request.params.type),
				);

				return ok(HTML);
			})
			.route("GET", "/event-stream", () =>
				ok(
					new Response(HTML, {
						headers: { "content-type": "text/event-stream" },
					}),
				),
			),
	);
const encodingOf = async (
	limited: ReturnType<typeof createLimited>,
	path: string,
): Promise<null | string> => {
	const response = await limited.fetch(
		new Request(`http://localhost${path}`, {
			headers: { "accept-encoding": "gzip" },
		}),
	);

	await response.arrayBuffer();

	return response.headers.get("content-encoding");
};

const withGuard = (plugin: boolean) => {
	const base = new Module().middleware(guarded);

	return plugin ? base.middleware(compress()) : base;
};

const createSocketModule = () =>
	new Module()
		.middleware(compress())
		.store((context) =>
			context.request.raw.headers.get("authorization") === "secret"
				? { user: "u1" }
				: fail(BIG, { status: 401 }),
		)
		.ws("/socket", {});

describe("ecosystem/plugins/compress/compress", () => {
	describe("negotiation", () => {
		it.each([
			[CHROME_ACCEPT_ENCODING, "zstd"],
			[SAFARI_ACCEPT_ENCODING, "br"],
			["gzip", "gzip"],
			["gzip;q=1, zstd;q=0.5", "gzip"],
			["*", "zstd"],
		])("should negotiate %p as %p", async (header, encoding) => {
			const { body, headers } = await read(
				await fetchEncoded("/big", header),
			);

			expect(headers.get("content-encoding")).toBe(encoding);
			expect(headers.get("vary")).toBe("Accept-Encoding");
			expect(headers.get("content-length")).toBeNull();
			expect(headers.get("content-type")).toBe(
				"application/json;charset=utf-8",
			);
			expect(body).toBe(BIG_JSON);
		});

		it.each([
			["no accept-encoding", undefined],
			["identity only", "identity"],
			["deflate only", "deflate"],
			["every encoding refused", "zstd;q=0, br;q=0, gzip;q=0"],
		])(
			"should not compress with %s but still vary on accept-encoding",
			async (_, header) => {
				const response = await fetchEncoded("/big", header);

				expect(response.headers.get("content-encoding")).toBeNull();
				expect(response.headers.get("vary")).toBe("Accept-Encoding");
				expect(response.headers.get("content-type")).toBe(
					"application/json;charset=utf-8",
				);
				expect(await response.text()).toBe(BIG_JSON);
			},
		);

		it.each([
			"/text",
			"/bytes",
			"/search-params",
			"/html",
			"/blob",
			"/file",
			"/wasm",
		])(
			"should vary on accept-encoding for %s that it would compress",
			async (path) => {
				for (const header of [undefined, "identity", "gzip;q=0"]) {
					const response = await fetchEncoded(path, header);

					expect(response.headers.get("content-encoding")).toBeNull();
					expect(response.headers.get("vary")).toBe(
						"Accept-Encoding",
					);

					await response.arrayBuffer();
				}
			},
		);

		it("should add Accept-Encoding once to a staged vary without accept-encoding", async () => {
			for (const path of ["/vary-cookie", "/vary-star"]) {
				const response = await fetchEncoded(path);

				expect(response.headers.get("content-encoding")).toBeNull();
				expect(response.headers.get("vary")).toBe(
					path === "/vary-star" ? "*" : "Origin, Accept-Encoding",
				);
				expect(await response.text()).toBe(BIG_JSON);
			}
		});

		it("should not vary a JSON body under the threshold on accept-encoding", async () => {
			for (const header of [undefined, "identity", "gzip"]) {
				const response = await fetchEncoded("/small", header);

				expect(response.headers.get("vary")).toBeNull();
				expect(await response.json()).toEqual({ a: 1 });
			}
		});

		it("should leave the vary of a raw Response as it is", async () => {
			const module = new Module()
				.middleware(compress())
				.route("GET", "/raw", () =>
					ok(
						new Response(BIG_JSON, {
							headers: {
								"content-type": "application/json",
								vary: "Origin",
							},
						}),
					),
				)
				.route("GET", "/raw-vary", () =>
					ok(
						new Response(BIG_JSON, {
							headers: {
								"content-type": "application/json",
								vary: "accept-encoding",
							},
						}),
					),
				);
			const local = new Cudenix(module);
			const fetchLocal = (path: string) =>
				local.fetch(new Request(`http://localhost${path}`));
			const raw = await fetchLocal("/raw");
			const declared = await fetchLocal("/raw-vary");

			expect(raw.headers.get("vary")).toBe("Origin");
			expect(raw.headers.get("content-encoding")).toBeNull();
			expect(declared.headers.get("vary")).toBe("accept-encoding");
			expect(await raw.text()).toBe(BIG_JSON);
			expect(await declared.text()).toBe(BIG_JSON);
		});

		it("should negotiate each request when accept-encoding alternates", async () => {
			const sequence = [
				CHROME_ACCEPT_ENCODING,
				SAFARI_ACCEPT_ENCODING,
				"identity",
				CHROME_ACCEPT_ENCODING,
				"zstd;q=0.5, br;q=0.9",
				"*;q=0",
				SAFARI_ACCEPT_ENCODING,
			];
			const apps = [
				compress(),
				compress({ encodings: ["gzip"] }),
				compress({ encodings: ["br", "zstd"] }),
			].map(
				(plugin) =>
					new Cudenix(
						new Module()
							.middleware(plugin)
							.route("GET", "/big", () => ok(BIG)),
					),
			);
			const seen: (null | string)[][] = [];

			for (const local of apps) {
				const row: (null | string)[] = [];

				for (const header of sequence) {
					const { body, headers } = await read(
						await local.fetch(
							new Request("http://localhost/big", {
								headers: { "accept-encoding": header },
							}),
						),
					);

					expect(body).toBe(BIG_JSON);
					row.push(headers.get("content-encoding"));
				}

				seen.push(row);
			}

			expect(seen).toEqual([
				["zstd", "br", null, "zstd", "br", null, "br"],
				["gzip", "gzip", null, "gzip", null, null, "gzip"],
				["br", "br", null, "br", "br", null, "br"],
			]);
		});

		it("should refuse an empty list of encodings", () => {
			// @ts-expect-error - encodings must name at least one coding
			expect(() => compress({ encodings: [] })).toThrow(
				new TypeError(
					"compress: encodings must name at least one coding",
				),
			);
		});

		it("should follow the server order of the encodings option", async () => {
			const module = new Module()
				.middleware(compress({ encodings: ["gzip", "br"] }))
				.route("GET", "/big", () => ok(BIG));
			const { body, headers } = await read(
				await new Cudenix(module).fetch(
					new Request("http://localhost/big", {
						headers: { "accept-encoding": CHROME_ACCEPT_ENCODING },
					}),
				),
			);

			expect(headers.get("content-encoding")).toBe("gzip");
			expect(body).toBe(BIG_JSON);
		});

		it.each(["/big", "/etag", "/text", "/blob", "/stream"])(
			"should answer HEAD %s with the metadata of GET in memory",
			async (path) => {
				for (const header of ["gzip", undefined]) {
					const get = await fetchEncoded(path, header);
					const head = await fetchEncoded(path, header, {
						method: "HEAD",
					});

					for (const name of ["content-encoding", "etag", "vary"]) {
						expect(head.headers.get(name)).toBe(
							get.headers.get(name),
						);
					}

					expect(head.status).toBe(get.status);
					expect(await head.text()).toBe("");

					await get.arrayBuffer();
				}
			},
		);
	});

	describe("in memory", () => {
		it.each(["zstd", "br", "gzip"])(
			"should compress JSON, text, bytes and URLSearchParams with %s",
			async (encoding) => {
				const json = await read(await fetchEncoded("/big", encoding));
				const text = await read(await fetchEncoded("/text", encoding));
				const bytes = await read(
					await fetchEncoded("/bytes", encoding),
				);
				const search = await read(
					await fetchEncoded("/search-params", encoding),
				);

				for (const result of [json, text, bytes, search]) {
					expect(result.headers.get("content-encoding")).toBe(
						encoding,
					);
					expect(result.size).toBeLessThan(result.body.length);
				}

				expect(json.body).toBe(BIG_JSON);
				expect(text.body).toBe(HTML);
				expect(text.headers.get("content-type")).toBe(
					"text/plain;charset=utf-8",
				);
				expect(bytes.body).toBe(HTML);
				expect(bytes.headers.get("content-type")).toBe("text/plain");
				expect(search.body).toBe(
					new URLSearchParams({ data: HTML }).toString(),
				);
				expect(search.headers.get("content-type")).toBe(
					"application/x-www-form-urlencoded;charset=UTF-8",
				);
			},
		);

		it("should count the UTF-8 bytes of a string against the threshold", async () => {
			const { body, headers } = await read(
				await fetchEncoded("/multibyte", "gzip"),
			);

			expect(headers.get("content-encoding")).toBe("gzip");
			expect(body).toBe("€".repeat(400));
		});

		it("should compress a string with a staged type", async () => {
			const { body, headers } = await read(
				await fetchEncoded("/html", "br"),
			);

			expect(headers.get("content-encoding")).toBe("br");
			expect(headers.get("content-type")).toBe(
				"text/html; charset=utf-8",
			);
			expect(body).toBe(HTML);
		});

		it("should compress an async handler", async () => {
			const { body, headers } = await read(
				await fetchEncoded("/async", "gzip"),
			);

			expect(headers.get("content-encoding")).toBe("gzip");
			expect(body).toBe(BIG_JSON);
		});

		it("should compress a body whose staged headers allow it", async () => {
			for (const path of ["/cacheable", "/declared-large"]) {
				const { body, headers } = await read(
					await fetchEncoded(path, "gzip"),
				);

				expect(headers.get("content-encoding")).toBe("gzip");
				expect(body).toBe(BIG_JSON);
			}
		});
	});

	describe("streams", () => {
		it("should stream-compress a Blob", async () => {
			const { body, headers } = await read(
				await fetchEncoded("/blob", "gzip"),
			);

			expect(headers.get("content-encoding")).toBe("gzip");
			expect(headers.get("content-length")).toBeNull();
			expect(body).toBe(BIG_JSON);
		});

		it.each([
			["application/wasm", "/wasm"],
			["a staged font/ttf", "/font-bytes"],
		])("should compress %s", async (_, path) => {
			const { body, headers } = await read(
				await fetchEncoded(path, CHROME_ACCEPT_ENCODING),
			);

			expect(headers.get("content-encoding")).toBe("zstd");
			expect(headers.get("vary")).toBe("Accept-Encoding");
			expect(body).toBe(HTML);
		});

		it("should stream-compress a file", async () => {
			const { body, headers } = await read(
				await fetchEncoded("/file", "zstd"),
			);

			expect(headers.get("content-encoding")).toBe("zstd");
			expect(headers.get("content-type")).toBe(
				"text/javascript;charset=utf-8",
			);
			expect(body).toBe(await Bun.file(import.meta.path).text());
		});

		it("should pass an async iterable body through without losing chunks", async () => {
			const { body, headers } = await read(
				await fetchEncoded("/iterable", "gzip"),
			);

			expect(headers.get("content-encoding")).toBeNull();
			expect(headers.get("vary")).toBeNull();
			expect(body).toBe(
				`${"a".repeat(800)}${"b".repeat(800)}${"c".repeat(800)}`,
			);
		});

		it.each(LIVE_BODIES)(
			"should hand over the first chunk of %s before the second exists",
			async (_, create) => {
				for (const header of ["gzip", CHROME_ACCEPT_ENCODING]) {
					const { promise: gate, resolve: release } =
						Promise.withResolvers<void>();
					const local = new Cudenix(
						new Module()
							.middleware(compress())
							.route("GET", "/live", (context) =>
								create(context.response.headers, gate),
							),
					);
					const response = await local.fetch(
						new Request("http://localhost/live", {
							headers: { "accept-encoding": header },
						}),
					);

					expect(response.headers.get("content-encoding")).toBeNull();
					expect(response.headers.get("vary")).toBeNull();

					const reader = (
						response.body as ReadableStream<Uint8Array>
					).getReader();
					const decoder = new TextDecoder();

					let first = "";

					while (first.length < LIVE_FIRST.length) {
						const { value } = await reader.read();

						first += decoder.decode(value, { stream: true });
					}

					expect(first).toBe(LIVE_FIRST);

					release();

					let rest = "";

					for (
						let chunk = await reader.read();
						!chunk.done;
						chunk = await reader.read()
					) {
						rest += decoder.decode(chunk.value, { stream: true });
					}

					expect(rest).toBe(LIVE_SECOND);
				}
			},
		);

		it.each([
			[SAFARI_ACCEPT_ENCODING, "br"],
			["br, zstd", "zstd"],
			["br", "br"],
		])(
			"should stream the coding negotiated for %p",
			async (header, encoding) => {
				const { body, headers } = await read(
					await fetchEncoded("/blob", header),
				);

				expect(headers.get("content-encoding")).toBe(encoding);
				expect(body).toBe(BIG_JSON);
			},
		);

		it("should leave a file body alone when the request has a Range", async () => {
			const response = await fetchEncoded("/file", "gzip", {
				headers: { range: "bytes=0-99" },
			});

			expect(response.headers.get("content-encoding")).toBeNull();
			expect(response.headers.get("vary")).toBe("Accept-Encoding");

			await response.arrayBuffer();
		});
	});

	describe("left alone", () => {
		it.each([
			["a body under the threshold", "/small"],
			["a short string", "/short-text"],
			["a string under the threshold in bytes", "/text-under-bytes"],
			["untyped bytes", "/untyped-bytes"],
			["a non-compressible staged type", "/png"],
			["a staged no-transform", "/no-transform"],
			["a staged content-encoding", "/staged-encoding"],
			["a staged content-range", "/staged-range"],
			["a declared length under the threshold", "/declared-length"],
			["a partial reply", "/partial"],
			["an inner no-transform", "/inner-no-transform"],
			["an inner partial Response", "/inner-partial"],
			["an inner 204 Response", "/inner-no-content"],
			["an inner 304 Response", "/inner-not-modified"],
			["an inner Response without a body", "/inner-empty"],
			["an inner Response without a type", "/inner-untyped"],
			[
				"an inner Response under a staged compressible type",
				"/inner-staged",
			],
			["an untyped ReadableStream", "/untyped-stream"],
			["a streamed Response", "/stream"],
			["a ReadableStream with a staged type", "/raw-stream"],
			["an async iterable with a staged type", "/iterable"],
			["a raw Response with a compressible type", "/raw-json"],
			["JSON with a staged font type", "/json-as-font"],
			["a non-compressible Blob", "/image-blob"],
			["a small Blob", "/small-blob"],
			["a FormData body", "/form"],
			["an event stream", "/sse"],
			["an empty reply", "/empty"],
		])("should not compress %s nor vary it", async (_, path) => {
			for (const header of ["gzip", undefined]) {
				const response = await fetchEncoded(path, header);

				expect(response.headers.get("content-encoding")).not.toBe(
					"gzip",
				);
				expect(response.headers.get("vary")).toBeNull();
				expect(response.status).not.toBe(500);

				await response.arrayBuffer();
			}
		});

		it("should keep every frame of an event stream intact for any accepted encoding", async () => {
			const response = await fetchEncoded("/sse", "br, gzip, zstd");

			expect(response.headers.get("content-encoding")).toBeNull();
			expect(response.headers.get("content-type")).toBe(
				"text/event-stream",
			);
			expect(await response.text()).toBe(
				`data: "${"x".repeat(4000)}"\n\nevent: return\ndata: null\n\n`,
			);
		});

		it("should not encode an already encoded body twice", async () => {
			const response = await fetchEncoded("/pre-encoded", "gzip");
			const bytes = new Uint8Array(await response.arrayBuffer());

			expect(response.headers.get("content-encoding")).toBe("gzip");
			expect(new TextDecoder().decode(Bun.gunzipSync(bytes))).toBe(
				BIG_JSON,
			);
		});

		it.each(["gzip", CHROME_ACCEPT_ENCODING, SAFARI_ACCEPT_ENCODING])(
			"should keep the reply and the staged headers of what it does not compress for %p",
			async (encoding) => {
				const seen: { same: boolean; staged: [string, string][] }[] =
					[];
				const replies = new Map<string, AnyFail | AnyOk>();
				const module = new Module()
					.middleware(async (context, next) => {
						const done = await next();

						const staged = context.response as StagedResponse;

						seen.push({
							same:
								context.response.content ===
								replies.get(context.route),
							staged: [...(staged.stagedHeaders ?? [])],
						});

						return done;
					})
					.middleware(compress())
					.route("GET", "/png", (context) => {
						context.response.headers.append("vary", "Origin");
						context.response.headers.set(
							"content-type",
							"image/png",
						);

						const reply = ok(BIG);

						replies.set("/png", reply);

						return reply;
					})
					.route("GET", "/under", (context) => {
						context.response.headers.append("vary", "Origin");

						const reply = ok("x".repeat(400));

						replies.set("/under", reply);

						return reply;
					});
				const local = new Cudenix(module);

				for (const path of ["/png", "/under"]) {
					const response = await local.fetch(
						new Request(`http://localhost${path}`, {
							headers: { "accept-encoding": encoding },
						}),
					);

					expect(response.headers.get("vary")).toBe("Origin");
					expect(response.headers.get("content-encoding")).toBeNull();
				}

				expect(seen).toEqual([
					{
						same: true,
						staged: [
							["content-type", "image/png"],
							["vary", "Origin"],
						],
					},
					{ same: true, staged: [["vary", "Origin"]] },
				]);
			},
		);

		it("should hand back the same raw Response with its staged headers applied once", async () => {
			const raw = new Response(new Uint8Array(2000), {
				headers: { "content-type": "image/png" },
			});
			const module = new Module()
				.middleware(compress({ threshold: 1 }))
				.route("GET", "/png", (context) => {
					context.response.headers.append("vary", "Origin");
					context.response.cookies.set("a", "1");

					return ok(raw);
				});
			const response = await new Cudenix(module).fetch(
				new Request("http://localhost/png", {
					headers: { "accept-encoding": "gzip" },
				}),
			);

			expect(response).toBe(raw);
			expect(response.headers.get("vary")).toBe("Origin");
			expect(response.headers.get("content-encoding")).toBeNull();
			expect(response.headers.getSetCookie()).toEqual([
				"a=1; Path=/; SameSite=Lax",
			]);
		});
	});

	describe("headers", () => {
		it("should keep the status and success of a failure", async () => {
			outer.length = 0;

			const { body, headers, status } = await read(
				await fetchEncoded("/fail", "gzip"),
			);

			expect(status).toBe(404);
			expect(headers.get("content-encoding")).toBe("gzip");
			expect(body).toBe(BIG_JSON);
			expect(outer).toEqual([{ status: 404, success: false }]);
		});

		it.each([
			["/etag", 'W/"v1"'],
			["/weak-etag", 'W/"v1"'],
		])("should weaken the ETag of %s", async (path, etag) => {
			const response = await fetchEncoded(path, "gzip");

			expect(response.headers.get("etag")).toBe(etag);

			await response.arrayBuffer();
		});

		it("should keep staged vary values and cookies once", async () => {
			const response = await fetchEncoded("/vary-cookie", "gzip");

			expect(response.headers.get("vary")).toBe(
				"Origin, Accept-Encoding",
			);
			expect(response.headers.getSetCookie()).toEqual([
				"session=abc; Path=/; SameSite=Lax",
			]);

			await response.arrayBuffer();
		});

		it("should not add Accept-Encoding to a vary of *", async () => {
			const response = await fetchEncoded("/vary-star", "gzip");

			expect(response.headers.get("content-encoding")).toBe("gzip");
			expect(response.headers.get("vary")).toBe("*");

			await response.arrayBuffer();
		});

		it("should apply the staged headers of a raw Response once without compressing it", async () => {
			const module = new Module()
				.middleware(compress({ threshold: 1 }))
				.route("GET", "/json", (context) => {
					context.response.headers.append("vary", "Origin");
					context.response.headers.set("x-id", "1");
					context.response.cookies.set("a", "1");

					return ok(
						new Response(BIG_JSON, {
							headers: { "content-type": "application/json" },
							statusText: "Fine",
						}),
					);
				});
			const response = await new Cudenix(module).fetch(
				new Request("http://localhost/json", {
					headers: { "accept-encoding": "gzip" },
				}),
			);
			const { body, headers } = await read(response);

			expect(headers.get("content-encoding")).toBeNull();
			expect(headers.get("vary")).toBe("Origin");
			expect(headers.get("x-id")).toBe("1");
			expect(headers.getSetCookie()).toEqual([
				"a=1; Path=/; SameSite=Lax",
			]);
			expect(response.statusText).toBe("Fine");
			expect(body).toBe(BIG_JSON);
		});

		it.each([
			[
				"URLSearchParams",
				() => new URLSearchParams({ data: HTML }),
				"application/x-www-form-urlencoded;charset=UTF-8",
			],
			[
				"Blob",
				() => new Blob([HTML], { type: "text/html" }),
				"text/html",
			],
			[
				"FormData",
				() => {
					const form = new FormData();

					form.set("data", HTML);

					return form;
				},
				"multipart/form-data; boundary=",
			],
		] as const)(
			"should keep the implicit type of a raw Response with a %s body",
			async (_, create, type) => {
				const module = new Module()
					.middleware(compress({ threshold: 1 }))
					.route("GET", "/raw", () => ok(new Response(create())));
				const response = await new Cudenix(module).fetch(
					new Request("http://localhost/raw", {
						headers: { "accept-encoding": "gzip" },
					}),
				);

				expect(response.headers.get("content-type")).toStartWith(type);
				expect(response.headers.get("content-encoding")).toBeNull();

				await response.arrayBuffer();
			},
		);
	});

	describe("links outside compress", () => {
		const ORIGIN = "https://app.example";

		const BODIES: readonly [string, (headers: StagedHeaders) => unknown][] =
			[
				["JSON", () => BIG],
				["text", () => HTML],
				[
					"typed bytes",
					(headers) => {
						headers.set("content-type", "text/plain");

						return new TextEncoder().encode(HTML);
					},
				],
				["URLSearchParams", () => new URLSearchParams({ data: HTML })],
				["a Blob", () => new Blob([HTML], { type: "text/html" })],
				["a file", () => Bun.file(import.meta.path)],
				[
					"JSON with an ETag and a length",
					(headers) => {
						headers.set("etag", '"v1"');
						headers.set("content-length", "999999");

						return BIG;
					},
				],
			];

		const ENCODINGS = [
			undefined,
			"identity",
			CHROME_ACCEPT_ENCODING,
			SAFARI_ACCEPT_ENCODING,
			"gzip",
		];

		it.each(BODIES)(
			"should let an outer link read and edit the staged headers of %s whatever the accept-encoding",
			async (_, create) => {
				const seen: string[][] = [];
				const results = [];
				const module = new Module()
					.middleware(async (context, next) => {
						const done = await next();
						const { headers } = context.response;

						seen.push(
							[...headers.keys()].filter(
								(name) =>
									name !== "etag" &&
									name !== "content-length",
							),
						);
						headers.delete("x-internal");

						if (!headers.has("cache-control")) {
							headers.set("cache-control", "public");
						}

						return done;
					})
					.middleware(compress())
					.route("GET", "/a", (context) => {
						context.response.headers.set(
							"cache-control",
							"no-store",
						);
						context.response.headers.set("x-internal", "secret");

						return ok(create(context.response.headers));
					});

				for (const encoding of ENCODINGS) {
					const response = await new Cudenix(module).fetch(
						new Request("http://localhost/a", {
							headers:
								encoding === undefined
									? {}
									: { "accept-encoding": encoding },
						}),
					);

					results.push({
						cacheControl: response.headers.get("cache-control"),
						internal: response.headers.get("x-internal"),
						status: response.status,
					});

					await response.arrayBuffer();
				}

				expect(new Set(seen.map((names) => names.join(","))).size).toBe(
					1,
				);
				expect(results).toEqual(
					ENCODINGS.map(() => ({
						cacheControl: "no-store",
						internal: null,
						status: 200,
					})),
				);
			},
		);

		it.each(["text/html", "application/javascript", "image/svg+xml"])(
			"should send a %s Blob with the type Bun gives it whatever the accept-encoding",
			async (type) => {
				const module = new Module()
					.middleware(compress())
					.route("GET", "/a", () => ok(new Blob([HTML], { type })));
				const types = [];

				for (const encoding of ENCODINGS) {
					const response = await new Cudenix(module).fetch(
						new Request("http://localhost/a", {
							headers:
								encoding === undefined
									? {}
									: { "accept-encoding": encoding },
						}),
					);

					types.push(response.headers.get("content-type"));

					await response.arrayBuffer();
				}

				expect(new Set(types)).toEqual(
					new Set([
						new Response(new Blob([], { type })).headers.get(
							"content-type",
						),
					]),
				);
			},
		);

		it.each(ENCODINGS)(
			"should keep the cors headers on a failure an outer link returns for %p",
			async (encoding) => {
				const module = new Module()
					.middleware(cors({ origin: ORIGIN }))
					.middleware(async (_, next) => {
						await next();

						return fail("quota", { status: 429 });
					})
					.middleware(compress())
					.route("GET", "/a", () => ok(BIG));
				const response = await new Cudenix(module).fetch(
					new Request("http://localhost/a", {
						headers: {
							origin: ORIGIN,
							...(encoding === undefined
								? {}
								: { "accept-encoding": encoding }),
						},
					}),
				);

				expect(response.status).toBe(429);
				expect(response.headers.get("content-encoding")).toBeNull();
				expect(
					response.headers.get("access-control-allow-origin"),
				).toBe(ORIGIN);
				expect(await response.text()).toBe("quota");
			},
		);

		it("should revalidate its weak ETag with a weak comparison and answer 304 with the ETag and Vary of the 200", async () => {
			const module = new Module()
				.middleware(compress())
				.route("GET", "/a", (context) => {
					context.response.headers.set("etag", '"v1"');

					const condition =
						context.request.raw.headers.get("if-none-match");

					return condition !== null &&
						condition
							.split(",")
							.some(
								(tag) =>
									tag.trim() === "*" ||
									tag.trim().replace(/^W\//u, "") === '"v1"',
							)
						? ok(null, { status: 304 })
						: ok(BIG);
				});
			const revalidated = new Cudenix(module);
			const fetchWith = (headers: Record<string, string>) =>
				revalidated.fetch(
					new Request("http://localhost/a", { headers }),
				);
			const fresh = await fetchWith({
				"accept-encoding": CHROME_ACCEPT_ENCODING,
			});

			await fresh.arrayBuffer();

			const cached = await fetchWith({
				"accept-encoding": CHROME_ACCEPT_ENCODING,
				"if-none-match": fresh.headers.get("etag")!,
			});
			const plain = await fetchWith({ "if-none-match": '"v1"' });

			expect(fresh.headers.get("etag")).toBe('W/"v1"');
			expect(cached.status).toBe(304);
			expect(cached.headers.get("etag")).toBe('W/"v1"');
			expect(cached.headers.get("vary")).toBe(fresh.headers.get("vary"));
			expect(await cached.text()).toBe("");
			expect(plain.status).toBe(304);
			expect(plain.headers.get("etag")).toBe('"v1"');
			expect(plain.headers.get("vary")).toBe("Accept-Encoding");
		});

		it.each(
			[
				["JSON", undefined],
				["PNG bytes", "image/png"],
				["no-transform JSON", "application/json"],
			].flatMap(([body, type]) =>
				ENCODINGS.map((encoding) => [body, encoding, type] as const),
			),
		)(
			"should answer a 304 to %s with the ETag and Vary of its 200 for %p",
			async (body, encoding, type) => {
				const module = new Module()
					.middleware(compress())
					.route("GET", "/a", (context) => {
						const { headers } = context.response;

						headers.set("etag", '"v1"');

						if (type !== undefined) {
							headers.set("content-type", type);
						}

						if (body === "no-transform JSON") {
							headers.set("cache-control", "no-transform");
						}

						return context.request.raw.headers.has("if-none-match")
							? ok(null, { status: 304 })
							: ok(
									body === "PNG bytes"
										? new Uint8Array(4096)
										: BIG,
								);
					});
				const local = new Cudenix(module);
				const headers: Record<string, string> =
					encoding === undefined
						? {}
						: { "accept-encoding": encoding };
				const full = await local.fetch(
					new Request("http://localhost/a", { headers }),
				);
				const revalidated = await local.fetch(
					new Request("http://localhost/a", {
						headers: { ...headers, "if-none-match": '"v1"' },
					}),
				);

				await full.arrayBuffer();

				expect(revalidated.status).toBe(304);
				expect([
					revalidated.headers.get("etag"),
					revalidated.headers.get("vary"),
				]).toEqual([
					full.headers.get("etag"),
					full.headers.get("vary"),
				]);
			},
		);
	});

	describe("under the threshold", () => {
		it.each([
			["/small", CHROME_ACCEPT_ENCODING],
			["/missing", CHROME_ACCEPT_ENCODING],
			["/problem", CHROME_ACCEPT_ENCODING],
			["/small", undefined],
			["/missing", undefined],
		])(
			"should answer %s with %p exactly as without compress",
			async (path, header) => {
				const init: RequestInit = {
					headers:
						header === undefined
							? {}
							: { "accept-encoding": header },
				};
				const compressed = new Cudenix(createSmall(true));
				const plain = new Cudenix(createSmall(false));
				const memory = await snapshot(
					await compressed.fetch(
						new Request(`http://localhost${path}`, init),
					),
				);

				expect(memory).toEqual(
					await snapshot(
						await plain.fetch(
							new Request(`http://localhost${path}`, init),
						),
					),
				);
				expect(
					memory.headers.filter(
						([name]) => name === "vary" || name === "set-cookie",
					),
				).toEqual(
					path === "/small"
						? [
								["vary", "Origin"],
								["set-cookie", "a=1; Path=/; SameSite=Lax"],
							]
						: [],
				);

				await using served = serveApp(createSmall(true));
				await using reference = serveApp(createSmall(false));

				expect(
					await snapshot(
						await served.fetch(path as `/${string}`, init),
					),
				).toEqual(
					await snapshot(
						await reference.fetch(path as `/${string}`, init),
					),
				);
			},
		);

		it.each(["gzip", CHROME_ACCEPT_ENCODING, SAFARI_ACCEPT_ENCODING])(
			"should hand an outer middleware the serialized JSON with its status and success for %p",
			async (encoding) => {
				const seen: unknown[] = [];
				const local = new Cudenix(
					new Module()
						.middleware(async (context, next) => {
							const done = await next();

							const content = context.response.content as
								| AnyFail
								| AnyOk;
							const inner = content.content as Response;

							seen.push({
								inner: inner instanceof Response,
								staged: [
									...((context.response as StagedResponse)
										.stagedHeaders ?? []),
								],
								status: content.status as number,
								success: content.success,
								type: inner.headers.get("content-type"),
							});

							return done;
						})
						.middleware(compress())
						.route("GET", "/missing", (context) => {
							context.response.headers.set("x-id", "1");

							return fail({ reason: "missing" }, { status: 404 });
						}),
				);
				const response = await local.fetch(
					new Request("http://localhost/missing", {
						headers: { "accept-encoding": encoding },
					}),
				);

				expect(seen).toEqual([
					{
						inner: true,
						staged: [["x-id", "1"]],
						status: 404,
						success: false,
						type: "application/json;charset=utf-8",
					},
				]);
				expect(response.headers.get("x-id")).toBe("1");
				expect(await response.json()).toEqual({ reason: "missing" });
			},
		);

		it("should hand an outer middleware the serialized JSON without accept-encoding", async () => {
			const seen: unknown[] = [];
			const local = new Cudenix(
				new Module()
					.middleware(async (context, next) => {
						const done = await next();

						const inner = (context.response.content as AnyOk)
							.content as Response;

						seen.push(
							inner instanceof Response,
							inner.headers.get("content-type"),
							await inner.clone().text(),
						);

						return done;
					})
					.middleware(compress())
					.route("GET", "/small", () => ok({ a: 1 })),
			);
			const response = await local.fetch(
				new Request("http://localhost/small"),
			);

			expect(seen).toEqual([
				true,
				"application/json;charset=utf-8",
				'{"a":1}',
			]);
			expect(await response.json()).toEqual({ a: 1 });
		});
	});

	describe("thresholds and media types", () => {
		it("should gzip a body below and above 32 KiB into a stream every gzip reader inflates", async () => {
			const gzipped = new Cudenix(
				new Module()
					.middleware(compress())
					.route("GET", "/text/:size", (context) =>
						ok(
							"a1b2".repeat(
								Number(context.request.params.size) / 4,
							),
						),
					),
			).compile();

			for (const size of [32_764, 32_768, 65_536]) {
				const response = await gzipped.fetch(
					new Request(`http://localhost/text/${String(size)}`, {
						headers: { "accept-encoding": "gzip" },
					}),
				);
				const bytes = new Uint8Array(await response.arrayBuffer());
				const text = "a1b2".repeat(size / 4);

				expect(response.headers.get("content-encoding")).toBe("gzip");
				expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
				expect(new TextDecoder().decode(Bun.gunzipSync(bytes))).toBe(
					text,
				);
				expect(gunzipSync(bytes).toString()).toBe(text);
			}
		});

		it("should compress from 1024 bytes by default", async () => {
			const limited = createLimited();

			expect(await encodingOf(limited, "/text/1023")).toBeNull();
			expect(await encodingOf(limited, "/text/1024")).toBe("gzip");
		});

		it("should compress a body of exactly the threshold", async () => {
			const limited = createLimited(64);

			expect(await encodingOf(limited, "/bytes/63")).toBeNull();
			expect(await encodingOf(limited, "/bytes/64")).toBe("gzip");
			expect(await encodingOf(limited, "/text/63")).toBeNull();
			expect(await encodingOf(limited, "/text/64")).toBe("gzip");
			expect(await encodingOf(limited, "/utf8/63")).toBeNull();
			expect(await encodingOf(limited, "/utf8/64")).toBe("gzip");
			expect(await encodingOf(limited, "/blob/63")).toBeNull();
			expect(await encodingOf(limited, "/blob/64")).toBe("gzip");
		});

		it("should compress a declared length of exactly the threshold", async () => {
			const limited = createLimited(100);

			expect(await encodingOf(limited, "/declared/99")).toBeNull();
			expect(await encodingOf(limited, "/declared/100")).toBe("gzip");
		});

		it("should drop a declared length from what it compresses", async () => {
			const response = await createLimited(100).fetch(
				new Request("http://localhost/declared/5000", {
					headers: { "accept-encoding": "gzip" },
				}),
			);
			const { body, headers } = await read(response);

			expect(headers.get("content-encoding")).toBe("gzip");
			expect(headers.get("content-length")).toBeNull();
			expect(body).toBe(BIG_JSON);
		});

		it.each([
			["image/svg+xml", "gzip"],
			["application/ld+json", "gzip"],
			["application/vnd.api+yaml", "gzip"],
			["application/yaml", "gzip"],
			["application/x-yaml", "gzip"],
			["application/toml", "gzip"],
			["application/x-ndjson", "gzip"],
			["application/jsonl", "gzip"],
			["application/atom+text", "gzip"],
			["Application/JSON", "gzip"],
			["TEXT/HTML; charset=utf-8", "gzip"],
			["text/event-stream", null],
			["text/event-stream;charset=utf-8", null],
			["image/png", null],
			["a/b/c+json", null],
			["a/b+c+json", "gzip"],
			["application/msgpack", "gzip"],
			["application/x-msgpack", "gzip"],
			["application/vnd.msgpack", "gzip"],
			["application/vnd.example+msgpack; v=2", "gzip"],
			["application/tar", "gzip"],
			["application/x-tar", "gzip"],
			["application/rtf", "gzip"],
			["application/postscript", "gzip"],
			["application/vnd.ms-opentype", "gzip"],
			["application/x-virtualbox-vdi", "gzip"],
			["image/vnd.adobe.photoshop", "gzip"],
			["image/vnd.ms-dds", "gzip"],
			["image/x-ms-bmp", "gzip"],
			["message/rfc822", "gzip"],
			["model/gltf-binary", "gzip"],
			["application/xml-dtd", "gzip"],
			["application/ecmascript", "gzip"],
			["application/dart", "gzip"],
			["application/vnd.dart", "gzip"],
			["application/x-javascript", "gzip"],
			["application/x-httpd-php", "gzip"],
			["application/x-ns-proxy-autoconfig", "gzip"],
			["application/x-sh", "gzip"],
			["x-shader/x-fragment", "gzip"],
			["x-shader/x-vertex", "gzip"],
			["application/msgpackx", null],
			["application/x-msgpack-lite", null],
			["application/zip+msgpack.v2", null],
			["msgpack", null],
		])("should treat %s as compressible: %p", async (type, encoding) => {
			expect(
				await encodingOf(
					createLimited(),
					`/typed/${encodeURIComponent(type)}`,
				),
			).toBe(encoding);
		});

		it.each([
			["several slashes", `${"a/".repeat(131_072)}a`, null],
			[
				"several slashes and a suffix",
				`${"a/".repeat(131_072)}a+json`,
				null,
			],
			["several plus signs", `a/${"b+".repeat(131_072)}json`, "gzip"],
			["a long subtype", `text/${"a".repeat(262_144)}`, "gzip"],
		])(
			// a type split at any of its slashes takes about 14 s here, so a second only fails on the quadratic shape
			"should match a long type with %s in linear time",
			async (_, type, encoding) => {
				const limited = createLimited();
				const path = `/typed/${encodeURIComponent(type)}`;

				await encodingOf(limited, "/typed/text%2Fplain");

				const started = Bun.nanoseconds();

				expect(await encodingOf(limited, path)).toBe(encoding);
				expect((Bun.nanoseconds() - started) / 1e6).toBeLessThan(1000);
			},
		);

		it.each([
			"application/x-javascript",
			"application/ecmascript",
			"application/xml-dtd",
			"x-shader/x-vertex",
		])(
			"should compress a JSON reply staged as %s, like the other compressible types",
			async (type) => {
				const typed = new Cudenix(
					new Module()
						.middleware(compress())
						.route("GET", "/typed-json", (context) => {
							context.response.headers.set("content-type", type);

							return ok(BIG);
						}),
				);
				const response = await typed.fetch(
					new Request("http://localhost/typed-json", {
						headers: { "accept-encoding": "gzip" },
					}),
				);

				await response.arrayBuffer();

				expect(response.headers.get("content-encoding")).toBe("gzip");
			},
		);

		it.each([
			["plus signs", `a/${"+".repeat(200_000)}`],
			["slashes", "a/".repeat(20_000)],
		])(
			"should judge a long content-type of %s in linear time",
			async (_, type) => {
				const adversarial = new Cudenix(
					new Module()
						.middleware(compress())
						.route("GET", "/adversarial", (context) => {
							context.response.headers.set("content-type", type);

							return ok(HTML);
						}),
				);
				const started = performance.now();
				const response = await adversarial.fetch(
					new Request("http://localhost/adversarial", {
						headers: { "accept-encoding": "gzip" },
					}),
				);

				await response.arrayBuffer();

				expect(response.headers.get("content-encoding")).toBeNull();
				expect(performance.now() - started).toBeLessThan(250);
			},
		);

		it("should not compress a raw Response of an event stream", async () => {
			expect(
				await encodingOf(createLimited(), "/event-stream"),
			).toBeNull();
		});

		it("should leave a raw Response without a body intact", async () => {
			const response = await fetchEncoded("/inner-empty", "gzip");

			expect(response.status).toBe(200);
			expect(response.headers.get("content-encoding")).toBeNull();
			expect(await response.text()).toBe("");
		});

		it("should send a forced 304 where it goes without compress", async () => {
			const results = [];

			for (const plugin of [true, false]) {
				const forced = withGuard(plugin).route("GET", "/forced", () =>
					ok(BIG, { status: 304 } as never),
				);
				const response = await new Cudenix(forced).fetch(
					new Request("http://localhost/forced", {
						headers: { "accept-encoding": "gzip" },
					}),
				);

				results.push(await outcome(response));
			}

			expect(results[0]).toEqual(results[1]);
		});
	});

	describe("errors", () => {
		it.each(UNSERIALIZABLE)(
			"should send JSON with %s where it goes without compress",
			async (_, create) => {
				const errors = spyOn(console, "error").mockImplementation(
					() => undefined,
				);

				try {
					const results = [];

					for (const plugin of [true, false]) {
						const local = new Cudenix(
							withGuard(plugin).route("GET", "/json", () =>
								ok(create()),
							),
						);

						for (const header of ["gzip", undefined]) {
							errors.mockClear();

							const response = await local.fetch(
								new Request("http://localhost/json", {
									headers:
										header === undefined
											? {}
											: { "accept-encoding": header },
								}),
							);

							results.push({
								...(await outcome(response)),
								logged: errors.mock.calls.length,
							});
						}
					}

					expect(results.slice(0, 2)).toEqual(results.slice(2));
					expect(results[0]).toEqual({
						body: "",
						encoding: null,
						logged: 1,
						status: 500,
					});
				} finally {
					errors.mockRestore();
				}
			},
		);

		it("should leave a missing file to the core with a threshold of 0", async () => {
			const errors = spyOn(console, "error").mockImplementation(
				() => undefined,
			);

			try {
				for (const plugin of [true, false]) {
					const base = new Module().middleware(guarded);
					const module = (
						plugin
							? base.middleware(compress({ threshold: 0 }))
							: base
					).route("GET", "/missing", () =>
						ok(Bun.file(`${import.meta.path}.missing.json`)),
					);
					const init = { headers: { "accept-encoding": "gzip" } };
					const request = new Request(
						"http://localhost/missing",
						init,
					);

					IN_MEMORY_REQUESTS.add(request);

					expect(
						await outcome(await new Cudenix(module).fetch(request)),
					).toEqual({ body: "", encoding: null, status: 500 });

					await using served = serveApp(module);

					expect(
						await outcome(await served.fetch("/missing", init)),
					).toEqual({ body: "", encoding: null, status: 500 });
				}
			} finally {
				errors.mockRestore();
			}
		});

		it("should hand a consumed raw Response to the core as without compress", async () => {
			const results = [];

			for (const plugin of [true, false]) {
				const local = new Cudenix(
					withGuard(plugin).route("GET", "/used", async () => {
						const used = new Response(HTML, {
							headers: { "content-type": "text/html" },
						});

						await used.text();

						return ok(used);
					}),
				);

				results.push(
					await outcome(
						await local.fetch(
							new Request("http://localhost/used", {
								headers: { "accept-encoding": "gzip" },
							}),
						),
					),
				);
			}

			expect(results[0]).toEqual(results[1]);
			expect(results[0]!.encoding).toBeNull();
		});
	});

	describe("served", () => {
		it("should answer HEAD with the metadata of GET", async () => {
			await using server = serveApp(
				new Module()
					.middleware(compress())
					.route("GET", "/big", (context) => {
						context.response.headers.set("etag", '"v1"');

						return ok(BIG);
					}),
			);

			for (const header of ["gzip", "identity"]) {
				const init = {
					decompress: false,
					headers: { "accept-encoding": header },
				};
				const get = await server.fetch("/big", init);
				const head = await server.fetch("/big", {
					...init,
					method: "HEAD",
				});

				for (const name of [
					"content-encoding",
					"content-length",
					"etag",
					"vary",
				]) {
					expect(head.headers.get(name)).toBe(get.headers.get(name));
				}

				expect(head.headers.get("vary")).toBe("Accept-Encoding");

				await get.arrayBuffer();
				await head.arrayBuffer();
			}
		});

		it.each(["gzip", "br", "zstd"])(
			"should be decoded by fetch with %s",
			async (encoding) => {
				await using server = serveApp(
					new Module()
						.middleware(compress())
						.route("GET", "/big", () => ok(BIG)),
				);

				const response = await server.fetch("/big", {
					headers: { "accept-encoding": encoding },
				});

				expect(response.headers.get("content-encoding")).toBe(encoding);
				expect(response.headers.get("vary")).toBe("Accept-Encoding");
				expect(await response.text()).toBe(BIG_JSON);
			},
		);

		it("should answer a Range on a file with a 206 when served", async () => {
			await using server = serveApp(
				new Module()
					.middleware(compress())
					.route("GET", "/file", () =>
						ok(Bun.file(import.meta.path)),
					),
			);

			const response = await server.fetch("/file", {
				headers: { "accept-encoding": "gzip", range: "bytes=0-9" },
			});

			const source = await Bun.file(import.meta.path).text();

			expect(response.status).toBe(206);
			expect(response.headers.get("content-encoding")).toBeNull();
			expect(await response.text()).toBe(source.slice(0, 10));
		});
	});

	describe("websocket", () => {
		it("should leave a 101 without content-encoding or vary", async () => {
			await using server = serveApp(createSocketModule());

			const response = await rawRequest(server.port, "/socket", {
				...HANDSHAKE,
				"accept-encoding": "br, gzip, zstd",
				authorization: "secret",
			});

			expect(response.status).toBe(101);
			expect(response.headers.get("upgrade")).toBe("websocket");
			expect(response.headers.get("content-encoding")).toBeNull();
			expect(response.headers.get("vary")).toBeNull();
		});

		it("should compress a refused handshake when served", async () => {
			await using server = serveApp(createSocketModule());

			const response = await rawRequest(server.port, "/socket", {
				...HANDSHAKE,
				"accept-encoding": "br, gzip, zstd",
			});
			const encoding = response.headers.get("content-encoding");

			expect(response.status).toBe(401);
			expect(encoding).toBe("zstd");
			expect(response.headers.get("vary")).toBe("Accept-Encoding");
			expect(
				new TextDecoder().decode(decode(encoding, response.body)),
			).toBe(BIG_JSON);
		});

		it("should compress a refused handshake in memory", async () => {
			const response = await read(
				await new Cudenix(createSocketModule()).fetch(
					new Request("http://localhost/socket", {
						headers: {
							...HANDSHAKE,
							"accept-encoding": "br, gzip, zstd",
						},
					}),
				),
			);

			expect(response.status).toBe(401);
			expect(response.headers.get("content-encoding")).toBe("zstd");
			expect(response.headers.get("vary")).toBe("Accept-Encoding");
			expect(response.body).toBe(BIG_JSON);
		});
	});
});
