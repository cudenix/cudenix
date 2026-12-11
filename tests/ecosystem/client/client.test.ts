import { afterEach, beforeEach, describe, expect, it, type Mock, spyOn } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { brotliCompressSync, deflateSync } from "node:zlib";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { publish, topic } from "@/core/socket";
import { client, type ClientRequestInit, routeUrl } from "@/ecosystem/client/client";
import type { AnyClientReply } from "@/ecosystem/client/reply";

import { rejection } from "../../helpers/rejection";
import { schema } from "../../helpers/schema";
import { CLIENT_MODES, serveClient } from "../../helpers/serve-client";
import { socketPath } from "../../helpers/socket-path";

const PROTO = "__proto__";

const echo = ({ request }: { request: { raw: Request } }): Promise<ReturnType<typeof ok>> => {
	const { raw } = request;
	const headers: Record<string, string> = {};

	for (const [name, value] of raw.headers) {
		headers[name] = value;
	}

	return raw
		.text()
		.then((body) =>
			ok({
				body,
				headers,
				method: raw.method,
				url: raw.url.slice(raw.url.indexOf("/", "http://".length)),
			}),
		);
};

const routes = new Module()
	.route("GET", "/", () => ok("root" as const))
	.route("GET", "/index", () => ok("index" as const))
	.route("GET", "/get", () => ok("get" as const))
	.route("GET", "/users", () => ok("users" as const))
	.route("GET", "/users/get", () => ok("users/get" as const))
	.route("GET", "/users/", () => ok("users/" as const))
	.route("GET", "/constructor", () => ok("constructor" as const))
	.route("GET", "/toString", () => ok("toString" as const))
	.route("GET", "/__proto__/x", () => ok("__proto__/x" as const))
	.route("QUERY", "/search", ({ request }) => ok(request.raw.method))
	.route("PATCH", "/search", ({ request }) => ok(request.raw.method))
	.route("GET", "/echo/...path", echo)
	.route("POST", "/echo/...path", echo)
	.route("PUT", "/echo/...path", echo)
	.route("GET", "/params/:id", ({ request }) => ok(request.params.id))
	.route("GET", "/rest/...parts", ({ request }) => ok(request.params.parts))
	.route("GET", "/optional/:id?", ({ request }) => ok(request.params.id ?? "none"))
	.route("GET", "/query", ({ request }) => ok(request.query), {
		validator: { request: { query: schema<Record<string, unknown>>() } },
	});

const contents = new Module()
	.route("GET", "/json", () => ok({ at: new Date(0), list: [1] }))
	.route("GET", "/number", () => ok(42))
	.route("GET", "/boolean", () => ok(false))
	.route("GET", "/null", () => ok(null))
	.route("GET", "/empty", () => ok(""))
	.route("GET", "/text", () => ok("plain"))
	.route("GET", "/bytes", () => ok(new Uint8Array([1, 2])))
	.route("GET", "/form", () => {
		const form = new FormData();

		form.append("a", "1");

		return ok(form);
	})
	.route("GET", "/search-params", () => ok(new URLSearchParams("a=1&b=2")))
	.route("GET", "/blob", () => ok(new Blob(["{}"], { type: "image/png" })))
	.route("POST", "/created", () => ok({ id: 1 }, { status: 201 }))
	.route("DELETE", "/gone", () => ok(undefined, { status: 204 }))
	.route("GET", "/unauthorized", () => fail("unauthorized" as const, { status: 401 }))
	.route("GET", "/throws", () => {
		throw new Error("boom");
	})
	.route("HEAD", "/probe", () => ok("ignored"))
	.route("GET", "/validated", () => ok({ id: "1", secret: "s" }), {
		validator: {
			response: {
				200: schema<{ id: string }, { id: string; secret: string }>({
					map: ({ id }) => ({ id }),
				}),
			},
		},
	})
	.route("POST", "/body", ({ request }) => ok(request.body), {
		validator: {
			request: {
				body: schema<{ name: string }>({
					check: (value) =>
						typeof value === "object" &&
						value !== null &&
						typeof (value as { name?: unknown }).name === "string",
				}),
			},
		},
	});

const boundary = new Module()
	.middleware(async (_context, next) => {
		try {
			return await next();
		} catch {
			return fail("internal" as const, { status: 500 });
		}
	})
	.route("GET", "/guarded", () => {
		throw new Error("boom");
	});

const redirects = new Module()
	.route("GET", "/target", ({ request }) => ok(request.raw.method))
	.route("POST", "/target", async ({ request }) =>
		ok(`${request.raw.method} ${await request.raw.text()}`),
	)
	.route("PUT", "/target", async ({ request }) =>
		ok(`${request.raw.method} ${await request.raw.text()}`),
	)
	.route("POST", "/moved/:status", ({ request }) =>
		ok(
			new Response(undefined, {
				headers: { location: "/target" },
				status: Number(request.params.status),
			}),
		),
	)
	.route("PUT", "/moved/:status", ({ request }) =>
		ok(
			new Response(undefined, {
				headers: { location: "/target" },
				status: Number(request.params.status),
			}),
		),
	)
	.route("GET", "/loop/:n", ({ request }) =>
		ok(
			new Response(undefined, {
				headers: { location: `/loop/${Number(request.params.n) + 1}` },
				status: 302,
			}),
		),
	)
	.route("GET", "/hops/:n", ({ request }) => {
		const n = Number(request.params.n);

		return n === 0
			? ok("landed")
			: ok(new Response(undefined, { headers: { location: `/hops/${n - 1}` }, status: 302 }));
	});

const HELLO = new TextEncoder().encode("hello");
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade"];
const BODILESS = "fetch() request with GET/HEAD method cannot have body.";
const LOCAL_MODES = ["app", "unix"] as const;

const encoded = new Module()
	.route("GET", "/encoded/:coding", ({ request }) => {
		const { coding } = request.params;
		const bytes =
			coding === "gzip" || coding === "x-gzip"
				? Bun.gzipSync(HELLO)
				: coding === "deflate"
					? deflateSync(HELLO)
					: coding === "br"
						? brotliCompressSync(HELLO)
						: Bun.zstdCompressSync(HELLO);

		return ok(
			new Response(bytes, {
				headers: { "content-encoding": coding, "content-type": "text/plain" },
			}),
		);
	})
	.route("GET", "/listed", () =>
		ok(
			new Response(brotliCompressSync(Bun.gzipSync(HELLO)), {
				headers: {
					"content-encoding": "gzip, br",
					"content-type": "application/octet-stream",
				},
			}),
		),
	)
	.route("GET", "/encoded-async", async () => {
		await Bun.sleep(1);

		return ok(
			new Response(Bun.gzipSync(HELLO), {
				headers: { "content-encoding": "gzip", "content-type": "text/plain" },
			}),
		);
	})
	.route("GET", "/encoded-redirect", () =>
		ok(new Response(null, { headers: { location: "/encoded/gzip" }, status: 302 })),
	)
	.route("GET", "/raw-gzip", () =>
		ok(
			new Response(Bun.gzipSync(HELLO), {
				headers: { "content-encoding": "gzip", "content-type": "application/octet-stream" },
			}),
		),
	)
	.route("DELETE", "/encoded-empty", () =>
		ok(new Response(null, { headers: { "content-encoding": "gzip" }, status: 204 })),
	)
	.route("POST", "/raw", async ({ request }) => ok(await request.raw.text()));

const gzipUpstream = () => {
	const unix = socketPath();
	const server = Bun.serve({
		fetch: (request) =>
			request.headers.get("accept-encoding")?.includes("gzip") === true
				? new Response(Bun.gzipSync(HELLO), {
						headers: {
							connection: "keep-alive",
							"content-encoding": "gzip",
							"content-type": "text/plain",
							"keep-alive": "timeout=5",
							vary: "accept-encoding",
						},
					})
				: new Response(HELLO, {
						headers: { "content-type": "text/plain", vary: "accept-encoding" },
					}),
		unix,
	});

	return {
		async [Symbol.asyncDispose]() {
			await server.stop(true);
			await rm(unix, { force: true });
		},
		unix,
	};
};

const TRUNCATED_CUTS = [8, 12];

const truncatedGzip = (cut: number): Uint8Array => {
	const bytes = Bun.gzipSync(HELLO);

	return bytes.subarray(0, bytes.length - cut);
};

const proxyModule = (upstream: string) =>
	new Module()
		.route("GET", "/proxy", async ({ request }) => {
			const forwarded = await fetch("http://localhost/", {
				decompress: false,
				headers: {
					"accept-encoding": request.raw.headers.get("accept-encoding") ?? "identity",
				},
				unix: upstream,
			});

			for (const name of HOP_BY_HOP) {
				forwarded.headers.delete(name);
			}

			return ok(forwarded);
		})
		.route("GET", "/broken", async () =>
			ok(await fetch("http://localhost/", { unix: upstream })),
		);

const serveLocal = <const App extends AnyModule>(
	mode: (typeof LOCAL_MODES)[number],
	tree: App,
	init?: ClientRequestInit,
) => {
	const app = new Cudenix(tree);
	const unix = mode === "unix" ? socketPath() : undefined;
	const server = unix === undefined ? undefined : app.listen({ unix });

	return {
		api:
			unix === undefined
				? client(app, init)
				: client<typeof app>("http://localhost", { ...init, unix }),
		app,
		async [Symbol.asyncDispose]() {
			await server?.stop(true);

			if (unix !== undefined) {
				await rm(unix, { force: true });
			}
		},
	};
};

const bytesOf = async (pending: Promise<AnyClientReply>): Promise<number[]> => {
	const { content } = await pending;

	return [...new Uint8Array(await (content as Blob).arrayBuffer())];
};

const module = new Module().use(routes).use(contents).use(boundary).use(redirects);

const contentOf = async <Content>(
	pending: Promise<{ readonly content: Content }>,
): Promise<Content> => {
	const reply = await pending;

	return reply.content;
};

const successOf = async <Reply extends { readonly success: boolean }>(
	pending: Promise<Reply>,
): Promise<
	Extract<Reply, { success: true }> extends { content: infer Content } ? Content : never
> => {
	const reply = await pending;

	if (!reply.success) {
		throw new Error("expected a success");
	}

	return (reply as unknown as { content: never }).content;
};

const loose = (call: unknown): ((options?: Record<string, unknown>) => Promise<AnyClientReply>) =>
	call as (options?: Record<string, unknown>) => Promise<AnyClientReply>;

let spies: { mockRestore: () => void }[] = [];

const spyFetch = (): Mock<typeof fetch> => {
	const spy = spyOn(globalThis, "fetch");

	spies.push(spy);

	return spy;
};

beforeEach(() => {
	spies.push(spyOn(console, "error").mockImplementation(() => undefined));
});

afterEach(() => {
	for (const spy of spies) {
		spy.mockRestore();
	}

	spies = [];
});

describe.each(CLIENT_MODES)("client (%s)", (mode) => {
	describe("tree", () => {
		it("should call the root, /index, a leaf and its subtree", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;

			expect(await contentOf(api.get())).toBe("root");
			expect(await contentOf(api.index.get())).toBe("index");
			expect(await contentOf(api.get.get())).toBe("get");
			expect(await contentOf(api.users.get())).toBe("users");
			expect(await contentOf(api.users.get.get())).toBe("users/get");
			expect(await contentOf(api.users[""].get())).toBe("users/");
		});

		it("should reach segments named like inherited keys and keep their cache apart", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;

			expect(await contentOf(api.constructor.get())).toBe("constructor");
			expect(await contentOf(api.toString.get())).toBe("toString");
			expect(await contentOf(api[PROTO].x.get())).toBe("__proto__/x");
			expect(api.constructor).toBe(api.constructor);
			expect(api[PROTO].x).toBe(api[PROTO].x);
			expect(await contentOf(api.constructor.get())).toBe("constructor");
		});

		it("should send custom and lowercase-keyed methods in upper case", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;

			expect(await contentOf(api.search.query())).toBe("QUERY");
			expect(await contentOf(api.search.patch())).toBe("PATCH");
		});

		it("should get the empty 501, or 400, of a method Bun does not know, without running a route", async () => {
			let calls = 0;

			await using served = serveClient(
				mode,
				new Module().route("GET", "/a", () => {
					calls++;

					return ok("a");
				}),
			);
			const node = (
				served.api as unknown as {
					a: Record<
						string,
						() => Promise<{ content: unknown; status: number; success: boolean }>
					>;
				}
			).a;

			for (const [key, status] of [
				["foo", 501],
				["constructor", 501],
				["x-custom", 501],
				["__proto__", 400],
			] as const) {
				const reply = await node[key]!();

				expect([key, reply.status, reply.success, reply.content]).toStrictEqual([
					key,
					status,
					false,
					undefined,
				]);
			}

			expect(calls).toBe(0);
		});
	});

	describe("url", () => {
		it("should encode params, rest params and optional params", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;

			for (const id of ["a/b", "a?b#c", "100%", "a b", "ñ", "😀"]) {
				expect(await contentOf(api.params[":id"].get({ params: { id } }))).toBe(id);
			}

			expect(
				await contentOf(api.rest["...parts"].get({ params: { parts: ["a", "b c"] } })),
			).toEqual(["a", "b c"]);
			expect(await contentOf(api.optional[":id?"].get())).toBe("none");
			expect(await contentOf(api.optional[":id?"].get({ params: { id: "x" } }))).toBe("x");
		});

		it("should reject dot segments and unsafe rest elements without a request", async () => {
			const spy = spyFetch();

			await using served = serveClient(mode, module);
			const { api } = served;

			expect(
				((await rejection(api.params[":id"].get({ params: { id: ".." } }))) as Error)
					.message,
			).toBe('path param "id" cannot be "." or ".."');

			for (const part of ["a/b", String.raw`a\b`, "a\0b"]) {
				expect(
					await rejection(api.rest["...parts"].get({ params: { parts: [part] } })),
				).toBeInstanceOf(Error);
			}

			expect(
				await rejection(loose(api.rest["...parts"].get)({ params: { parts: [] } })),
			).toEqual(new Error('path param "parts" cannot be empty'));
			expect(await rejection(loose(api.params[":id"].get)({ params: { id: null } }))).toEqual(
				new Error('path param "id" cannot be empty'),
			);
			expect(spy).not.toHaveBeenCalled();
		});

		it("should serialize the query", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;
			const reply = await api.query.get({
				query: {
					at: new Date(0),
					many: ["a", "b"],
					missing: undefined,
					nested: { a: 1 },
					none: null,
					one: ["x"],
					zero: [],
				},
			});

			expect(reply.content).toEqual({
				at: "1970-01-01T00:00:00.000Z",
				many: ["a", "b"],
				nested: { a: 1 },
				one: ["x"],
				zero: [],
			});
		});
	});

	describe("body", () => {
		it.each([
			[{ a: 1 }, '{"a":1}', "application/json"],
			[0, "0", "application/json"],
			[false, "false", "application/json"],
			[null, "null", "application/json"],
			["text", "text", "text/plain;charset=utf-8"],
			[new URLSearchParams("a=1"), "a=1", "application/x-www-form-urlencoded"],
		] as const)("should serialize %p", async (body, text, type) => {
			await using served = serveClient(mode, module);
			const reply = await loose(served.api.echo["...path"].post)({
				body,
				params: { path: ["x"] },
			});
			const content = reply.content as { body: string; headers: Record<string, string> };

			expect(content.body).toBe(text);
			expect(content.headers["content-type"]).toStartWith(type);
		});

		it("should send blobs, buffers and streams as they are", async () => {
			await using served = serveClient(mode, module);
			const post = loose(served.api.echo["...path"].post);
			const params = { path: ["x"] };
			const read = async (body: unknown): Promise<string> =>
				((await contentOf(post({ body, params }))) as { body: string }).body;

			expect(await read(new Blob(["blob"]))).toBe("blob");
			expect(await read(new TextEncoder().encode("bytes").buffer)).toBe("bytes");
			expect(
				await read(
					new ReadableStream({
						start(controller): void {
							controller.enqueue(new TextEncoder().encode("stream"));
							controller.close();
						},
					}),
				),
			).toBe("stream");
		});

		it("should send files and form data as multipart", async () => {
			await using served = serveClient(mode, module);
			const post = loose(served.api.echo["...path"].post);
			const params = { path: ["x"] };
			const form = new FormData();

			form.append("a", "1");

			const withFile = (await contentOf(
				post({ body: { file: new File(["f"], "f.txt"), meta: '{"a":1}' }, params }),
			)) as { body: string; headers: Record<string, string> };
			const withForm = (await contentOf(post({ body: form, params }))) as {
				body: string;
				headers: Record<string, string>;
			};

			expect(withFile.headers["content-type"]).toStartWith("multipart/form-data");
			expect(withFile.body).toContain('{"a":1}');
			expect(withFile.body).toContain('filename="f.txt"');
			expect(withForm.headers["content-type"]).toStartWith("multipart/form-data");
		});

		it("should reject a body that cannot be serialized", async () => {
			await using served = serveClient(mode, module);

			expect(
				await rejection(
					loose(served.api.echo["...path"].post)({
						body: { n: 1n },
						params: { path: ["x"] },
					}),
				),
			).toBeInstanceOf(TypeError);
		});
	});

	describe("headers and init", () => {
		it("should merge global and call headers by name and append cookies", async () => {
			await using served = serveClient(mode, module);
			const init = { headers: { cookie: "a=1", "x-a": "global", "x-b": "b" } };
			const api =
				mode === "app"
					? client(served.app, init)
					: client<typeof served.app>(served.origin, init);
			const headers = { "x-a": "call" };
			const cookies = { s: "a b;" };
			const reply = await api.echo["...path"].get({
				cookies,
				headers,
				params: { path: ["x"] },
			});
			const seen = (reply.content as { headers: Record<string, string> }).headers;

			expect(seen["x-a"]).toBe("call");
			expect(seen["x-b"]).toBe("b");
			expect(seen.cookie).toBe("a=1; s=a%20b%3B");
			expect(init).toEqual({ headers: { cookie: "a=1", "x-a": "global", "x-b": "b" } });
			expect(headers).toEqual({ "x-a": "call" });
			expect(cookies).toEqual({ s: "a b;" });

			const next = await api.echo["...path"].get({ params: { path: ["x"] } });
			const nextSeen = (next.content as { headers: Record<string, string> }).headers;

			expect(nextSeen["x-a"]).toBe("global");
			expect(nextSeen.cookie).toBe("a=1");
		});

		it("should let a call cookie replace a global cookie of the same name", async () => {
			await using served = serveClient(mode, module);
			const init = { headers: { cookie: "s=global; a=1;" } };
			const api =
				mode === "app"
					? client(served.app, init)
					: client<typeof served.app>(served.origin, init);
			const reply = await api.echo["...path"].get({
				cookies: { s: "call" },
				params: { path: ["x"] },
			});

			expect((reply.content as { headers: Record<string, string> }).headers.cookie).toBe(
				"a=1; s=call",
			);
		});

		it("should pass global headers through untouched when the call adds none", async () => {
			await using served = serveClient(mode, module);
			const headers = new Headers({ "accept-encoding": "identity", "x-a": "global" });
			const api =
				mode === "app"
					? client(served.app, { headers })
					: client<typeof served.app>(served.origin, { headers });
			const reply = await api.echo["...path"].get({ params: { path: ["x"] } });
			const seen = (reply.content as { headers: Record<string, string> }).headers;

			expect(seen["x-a"]).toBe("global");
			expect(seen["accept-encoding"]).toBe(mode === "app" ? undefined : "identity");
			expect([...headers]).toEqual([
				["accept-encoding", "identity"],
				["x-a", "global"],
			]);
		});

		it("should call an init function on every request, sync or async", async () => {
			await using served = serveClient(mode, module);

			let calls = 0;

			const make = (asynchronous: boolean) => {
				const init = () => {
					calls++;

					const value = { headers: { "x-call": String(calls) } };

					return asynchronous ? Promise.resolve(value) : value;
				};

				return mode === "app"
					? client(served.app, init)
					: client<typeof served.app>(served.origin, init);
			};
			const read = async (api: ReturnType<typeof make>): Promise<string> =>
				(
					(await contentOf(api.echo["...path"].get({ params: { path: ["x"] } }))) as {
						headers: Record<string, string>;
					}
				).headers["x-call"]!;

			expect(await read(make(true))).toBe("1");
			expect(await read(make(false))).toBe("2");
			expect(calls).toBe(2);
		});

		it("should reject when the init function throws or rejects", async () => {
			await using served = serveClient(mode, module);
			const make = (init: () => never) =>
				mode === "app"
					? client(served.app, init)
					: client<typeof served.app>(served.origin, init);
			const thrown = new Error("init");

			expect(
				await rejection(
					make(() => {
						throw thrown;
					}).get(),
				),
			).toBe(thrown);
			expect(await rejection(make(() => Promise.reject(thrown) as never).get())).toBe(thrown);
		});
	});

	describe("replies", () => {
		it("should return every status with success by status < 400", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;
			const created = await api.created.post();
			const gone = await api.gone.delete();
			const unauthorized = await api.unauthorized.get();
			const thrown = await api.throws.get();
			const guarded = await api.guarded.get();
			const invalid = await api.body.post({ body: { name: 1 as never } });

			expect([created.status, created.success, created.content]).toEqual([
				201,
				true,
				{ id: 1 },
			]);
			expect([gone.status, gone.success, gone.content]).toEqual([204, true, undefined]);
			expect([unauthorized.status, unauthorized.success]).toEqual([401, false]);
			expect(unauthorized.content).toBe("unauthorized");
			expect([thrown.status, thrown.success]).toEqual([500, false]);
			expect([guarded.status, guarded.content]).toEqual([500, "internal"]);
			expect([invalid.status, invalid.success]).toEqual([422, false]);
			expect(invalid.content).toEqual({ body: [{ message: "invalid", path: [] }] });
			expect(created.raw).toBeInstanceOf(Response);
		});

		it("should return a 400 for a malformed body and a 404 for an unknown route", async () => {
			await using served = serveClient(mode, module);
			const malformed = await served.api.body.post({
				body: "{" as never,
				headers: { "content-type": "application/json" },
			});
			const missing = await (
				served.api as never as {
					nowhere: { get: () => Promise<{ status: number; success: boolean }> };
				}
			).nowhere.get();

			expect([malformed.status, malformed.success]).toEqual([400, false]);
			expect([missing.status, missing.success]).toEqual([404, false]);
		});

		it("should read each content as it arrives", async () => {
			await using served = serveClient(mode, module);
			const { api } = served;
			const form = await successOf(api.form.get());
			const blob = (await contentOf(api.blob.get())) as Blob;
			const bytes = await successOf(api.bytes.get());

			expect(await contentOf(api.json.get())).toEqual({
				at: "1970-01-01T00:00:00.000Z",
				list: [1],
			});
			expect(await contentOf(api.number.get())).toBe(42);
			expect(await contentOf(api.boolean.get())).toBe(false);
			expect(await contentOf(api.null.get())).toBeUndefined();
			expect(await contentOf(api.empty.get())).toBeUndefined();
			expect(await contentOf(api.text.get())).toBe("plain");
			expect(bytes).toBeInstanceOf(Blob);
			expect([...new Uint8Array(await bytes.arrayBuffer())]).toEqual([1, 2]);
			expect(form).toBeInstanceOf(FormData);
			expect(form.get("a")).toBe("1");
			expect(String(await contentOf(api["search-params"].get()))).toBe("a=1&b=2");
			expect(blob.type).toBe("image/png");
			expect(await contentOf(api.validated.get())).toEqual({ id: "1" });
		});

		it("should leave a declared HEAD without content and its body unread", async () => {
			await using served = serveClient(mode, module);
			const reply = await served.api.probe.head();

			expect(reply.content).toBeUndefined();
			expect(reply.raw.bodyUsed).toBe(false);
		});

		it("should send a normal request once, without retrying failures", async () => {
			await using served = serveClient(mode, module);

			await served.api.number.get();

			let calls = 0;

			const original = served.app.fetch;

			served.app.fetch = (request, server) => {
				calls++;

				return original(request, server);
			};

			const spy = spyFetch();

			const thrown = await served.api.throws.get();

			expect(thrown.status).toBe(500);
			expect(mode === "app" ? calls : spy.mock.calls.length).toBe(1);
		});
	});

	describe("signal", () => {
		const slow = new Module().route("GET", "/slow", async () => {
			await Bun.sleep(10_000);

			return ok("late");
		});

		it("should reject with the reason when aborted before, during or through the global signal", async () => {
			await using served = serveClient(mode, slow);
			const before = new AbortController();
			const reason = new Error("stop");

			before.abort(reason);

			expect(await rejection(served.api.slow.get({ signal: before.signal }))).toBe(reason);

			const during = new AbortController();
			const pending = served.api.slow.get({ signal: during.signal });

			await Bun.sleep(5);
			during.abort(reason);

			expect(await rejection(pending)).toBe(reason);

			const global = new AbortController();
			const api =
				mode === "app"
					? client(served.app, { signal: global.signal })
					: client<typeof served.app>(served.origin, { signal: global.signal });
			const own = new AbortController();
			const both = api.slow.get({ signal: own.signal });

			await Bun.sleep(5);
			global.abort(reason);

			expect(await rejection(both)).toBe(reason);
		});

		it("should reject through the global signal alone", async () => {
			const delayed = new Module().route("GET", "/delayed", async () => {
				await Bun.sleep(300);

				return ok("late");
			});

			await using served = serveClient(mode, delayed);
			const global = new AbortController();
			const api =
				mode === "app"
					? client(served.app, { signal: global.signal })
					: client<typeof served.app>(served.origin, { signal: global.signal });
			const pending = api.delayed.get();

			setTimeout(() => {
				global.abort(new Error("stop"));
			}, 20);

			expect(((await rejection(pending)) as Error).message).toBe("stop");
		});

		it("should abort the handler's request signal with the call signal", async () => {
			const started = Promise.withResolvers<void>();
			const seen = Promise.withResolvers<boolean>();
			const watched = new Module().route("GET", "/watched", async ({ request }) => {
				const { signal } = request.raw;
				const aborted = Promise.withResolvers<void>();

				signal.addEventListener("abort", () => {
					aborted.resolve();
				});
				started.resolve();
				await aborted.promise;
				seen.resolve(signal.aborted);

				return ok("aborted");
			});

			await using served = serveClient(mode, watched);
			const controller = new AbortController();
			const reason = new Error("stop");
			const pending = served.api.watched.get({ signal: controller.signal });

			await started.promise;
			controller.abort(reason);

			expect(await rejection(pending)).toBe(reason);
			expect(await seen.promise).toBe(true);
		});

		it("should resolve normally when the signal aborts after the reply", async () => {
			await using served = serveClient(mode, module);
			const controller = new AbortController();
			const reply = await served.api.number.get({ signal: controller.signal });

			controller.abort();

			expect(reply.content).toBe(42);
		});
	});

	describe("redirects", () => {
		it.each([
			[301, "POST", "GET"],
			[302, "POST", "GET"],
			[303, "POST", "GET"],
			[307, "POST", "POST body"],
			[308, "POST", "POST body"],
			[301, "PUT", "PUT body"],
			[303, "PUT", "GET"],
		] as const)(
			"should follow a %d after a %s like fetch",
			async (status, method, expected) => {
				await using served = serveClient(mode, module);
				const call =
					method === "POST"
						? loose(served.api.moved[":status"].post)
						: loose(served.api.moved[":status"].put);
				const reply = await call({ body: "body", params: { status: String(status) } });

				expect(reply.content).toBe(expected);
			},
		);

		it("should stop at the redirect with manual and reject with error or after 20 hops", async () => {
			await using served = serveClient(mode, module);
			const manual = await served.api.loop[":n"].get({
				params: { n: "0" },
				redirect: "manual",
			});

			expect(manual.status).toBe(302);
			expect(manual.success).toBe(true);
			expect(manual.raw.headers.get("location")).toBe("/loop/1");
			expect(
				await rejection(
					served.api.loop[":n"].get({ params: { n: "0" }, redirect: "error" }),
				),
			).toBeInstanceOf(TypeError);
			expect(
				await rejection(served.api.loop[":n"].get({ params: { n: "0" } })),
			).toBeInstanceOf(TypeError);
			const landed = await served.api.hops[":n"].get({ params: { n: "20" } });

			expect(landed.content).toBe("landed");
			expect(landed.raw.redirected).toBe(true);
			expect(new URL(landed.raw.url).pathname).toBe("/hops/0");
		});

		it("should let the redirect mode of a call win over the global one", async () => {
			await using served = serveClient(mode, module);
			const init = { redirect: "error" } as const;
			const api =
				mode === "app"
					? client(served.app, init)
					: client<typeof served.app>(served.origin, init);
			const manual = await api.hops[":n"].get({ params: { n: "1" }, redirect: "manual" });

			expect([manual.status, manual.raw.redirected]).toEqual([302, false]);
			expect(await rejection(api.hops[":n"].get({ params: { n: "1" } }))).toBeInstanceOf(
				TypeError,
			);
		});

		it.each(["object", "function"] as const)(
			"should keep what a global %s init sets for a call option given as undefined",
			async (shape) => {
				await using served = serveClient(mode, module);
				const global = { headers: { "x-a": "global" }, redirect: "manual" } as const;
				const init = shape === "object" ? global : () => global;
				const api =
					mode === "app"
						? client(served.app, init)
						: client<typeof served.app>(served.origin, init);
				const reply = await api.hops[":n"].get({
					cookies: undefined,
					headers: undefined,
					params: { n: "1" },
					redirect: undefined,
					signal: undefined,
				});

				expect([reply.status, reply.raw.redirected]).toEqual([302, false]);
			},
		);
	});
});

describe("client", () => {
	describe("conversions", () => {
		it("should describe nodes without any request", () => {
			const app = new Cudenix(module);
			const api = client(app);
			const spy = spyOn(app, "fetch");

			spies.push(spy);

			expect(String(api as unknown)).toBe("[client /]");
			expect(String(api.users as unknown)).toBe("[client /users]");
			expect(JSON.stringify({ api: api.users.get })).toBe('{"api":"[client /users/get]"}');
			expect(api.users.valueOf()).toBe("[client /users]");
			expect(typeof Bun.inspect(api)).toBe("string");
			expect(spy).not.toHaveBeenCalled();
		});

		it("should not be thenable and answer symbols with undefined", async () => {
			const api = client(new Cudenix(module));

			expect(await Promise.resolve(api.users)).toBe(api.users);
			expect((api as never as Record<symbol, unknown>)[Symbol.iterator]).toBe(undefined);
		});
	});

	describe("app", () => {
		it("should compile the app on the first call and reject with its configuration error", async () => {
			const broken = new Module().route("GET", "/x/:a/:a" as "/x", () => ok("x"));

			expect(((await rejection(client(new Cudenix(broken)).x.get())) as Error).message).toBe(
				'route path "/x/:a/:a" repeats the param name "a"',
			);
		});

		it("should pass the listening server to handlers, so publish reaches real sockets", async () => {
			const Text = schema<{ text: string }>();
			const room = topic("room", Text);
			const app = new Cudenix(
				new Module()
					.route("POST", "/broadcast", ({ server }) =>
						ok(publish(server, room, { text: "hi" })),
					)
					.ws("/live", {
						open(socket) {
							socket.subscribe(room);
						},
						outgoing: Text,
					}),
			);
			const live = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				const api = client(app);
				const socket = api.live.ws();
				const opened = Promise.withResolvers<undefined>();
				const received = Promise.withResolvers<unknown>();

				socket.onopen = () => {
					opened.resolve(undefined);
				};
				socket.onmessage = (event) => {
					received.resolve(event.data);
				};
				await opened.promise;

				expect(await contentOf(api.broadcast.post())).toBeGreaterThan(0);
				expect(await received.promise).toEqual({ text: "hi" });
				socket.close();
			} finally {
				await live.stop(true);
			}
		});

		it("should follow a redirect to another origin with fetch and drop credentials", async () => {
			const other = Bun.serve({
				fetch: (request) =>
					Response.json({
						authorization: request.headers.get("authorization"),
						cookie: request.headers.get("cookie"),
						path: new URL(request.url).pathname,
					}),
				hostname: "127.0.0.1",
				port: 0,
			});

			try {
				const api = client(
					new Cudenix(
						new Module().route("GET", "/away", () =>
							ok(
								new Response(undefined, {
									headers: { location: `${other.url.origin}/there` },
									status: 302,
								}),
							),
						),
					),
				);
				const reply = await api.away.get({
					cookies: { s: "1" },
					headers: { authorization: "secret" },
				});

				expect(reply.content).toEqual({
					authorization: null,
					cookie: null,
					path: "/there",
				});
			} finally {
				await other.stop(true);
			}
		});

		it("should refuse to replay a stream body through a redirect", async () => {
			const api = client(new Cudenix(module));

			expect(
				await rejection(
					loose(api.moved[":status"].post)({
						body: new ReadableStream({
							start(controller): void {
								controller.close();
							},
						}) as never,
						params: { status: "307" },
					}),
				),
			).toBeInstanceOf(TypeError);
		});
	});

	describe("url", () => {
		it("should drop trailing slashes of the base and pass request init to fetch", async () => {
			const app = new Cudenix(module);
			const server = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				const spy = spyFetch();
				const api = client<typeof app>(`${server.url.origin}///`, {
					credentials: "include",
				});

				expect(await contentOf(api.users.get())).toBe("users");

				const request = spy.mock.calls[0]![0] as Request;

				expect(request.url).toBe(`${server.url.origin}/users`);
				expect(request.credentials).toBe("include");
			} finally {
				await server.stop(true);
			}
		});

		it.each([
			"http://localhost/api?k=1",
			"http://localhost/api#frag",
			"http://localhost/?",
			"http://localhost#",
		])("should throw for a base %p that carries a query or a fragment", (base) => {
			expect(() => client<Cudenix<typeof module>>(base)).toThrow(
				new TypeError(`a client base url cannot carry a query or a fragment: ${base}`),
			);
		});

		it("should send requests over the unix socket of the init", async () => {
			const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;
			const app = new Cudenix(module);
			const server = app.listen({ unix });

			try {
				const api = client<typeof app>("http://localhost", { unix });

				expect(await contentOf(api.users.get())).toBe("users");
				expect(await contentOf(api.params[":id"].get({ params: { id: "a b" } }))).toBe(
					"a b",
				);
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should pass the tls options of the init to fetch", async () => {
			const app = new Cudenix(module);
			const server = app.listen({
				hostname: "127.0.0.1",
				port: 0,
				tls: {
					cert: Bun.file(`${import.meta.dir}/../../fixtures/tls/cert.pem`),
					key: Bun.file(`${import.meta.dir}/../../fixtures/tls/key.pem`),
				},
			});

			try {
				const { origin } = server.url;

				expect(await rejection(client<typeof app>(origin).users.get())).toBeInstanceOf(
					Error,
				);
				expect(
					await contentOf(
						client<typeof app>(origin, {
							tls: { rejectUnauthorized: false },
						}).users.get(),
					),
				).toBe("users");
			} finally {
				await server.stop(true);
			}
		});

		it("should reject with the network error when nothing listens", async () => {
			const app = new Cudenix(module);
			const server = app.listen({ hostname: "127.0.0.1", port: 0 });
			const { origin } = server.url;

			await server.stop(true);

			expect(await rejection(client<typeof app>(origin).users.get())).toBeInstanceOf(Error);
		});
	});

	describe("untyped content", () => {
		const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 255];
		const binary = new Module()
			.route("GET", "/blob", () => ok(new Blob([new Uint8Array(PNG)])))
			.route("GET", "/file", () => ok(new File([new Uint8Array(PNG)], "image")))
			.route("GET", "/raw", () => ok(new Response(new Uint8Array(PNG))))
			.route("GET", "/text", () => ok(new Blob(["abc"])));

		it.each(LOCAL_MODES)(
			"should keep the bytes of an untyped Blob, File and raw Response with %s",
			async (mode) => {
				await using served = serveLocal(mode, binary);

				expect(await bytesOf(served.api.blob.get())).toEqual(PNG);
				expect(await bytesOf(served.api.file.get())).toEqual(PNG);
				expect(await bytesOf(served.api.raw.get())).toEqual(PNG);
				expect(await contentOf(served.api.text.get())).toBe("abc");
			},
		);
	});

	describe("content-encoding", () => {
		it.each(LOCAL_MODES)(
			"should decode one known coding like fetch and keep its headers with %s",
			async (mode) => {
				await using served = serveLocal(mode, encoded);

				for (const coding of ["gzip", "x-gzip", "deflate", "br", "zstd"]) {
					const reply = await served.api.encoded[":coding"].get({ params: { coding } });

					expect(reply.content).toBe("hello");
					expect(reply.raw.headers.get("content-encoding")).toBe(coding);
				}
			},
		);

		it.each(LOCAL_MODES)(
			"should decode a coded body under a signal and after a redirect with %s",
			async (mode) => {
				await using served = serveLocal(mode, encoded);
				const { signal } = new AbortController();
				const replies = [
					await served.api.encoded[":coding"].get({ params: { coding: "gzip" }, signal }),
					await served.api["encoded-async"].get({ signal }),
					await served.api["encoded-redirect"].get(),
				];

				expect(
					replies.map((reply) => [
						reply.content,
						reply.raw.headers.get("content-encoding"),
					]),
				).toEqual([
					["hello", "gzip"],
					["hello", "gzip"],
					["hello", "gzip"],
				]);
			},
		);

		it.each(LOCAL_MODES)(
			"should leave a list of codings and a bodiless reply as they are with %s",
			async (mode) => {
				await using served = serveLocal(mode, encoded);
				const empty = await served.api["encoded-empty"].delete();

				expect(await bytesOf(served.api.listed.get())).toEqual([
					...brotliCompressSync(Bun.gzipSync(HELLO)),
				]);
				expect(empty.status).toBe(204);
				expect(empty.content).toBeUndefined();
			},
		);

		it.each(LOCAL_MODES)(
			"should decode the coded body even when an untyped init asks for decompress false with %s",
			async (mode) => {
				const init = { decompress: false } as ClientRequestInit;

				await using served = serveLocal(mode, encoded, init);
				const pending = served.api["raw-gzip"].get();
				const reply = await pending;

				expect(await bytesOf(pending)).toEqual([...HELLO]);
				expect(reply.raw.headers.get("content-encoding")).toBe("gzip");
			},
		);

		it("should serve a proxy whose fetch keeps the coded body and drops hop-by-hop headers in memory, served and through both clients", async () => {
			await using upstream = gzipUpstream();
			const proxy = proxyModule(upstream.unix);
			const app = new Cudenix(proxy);
			const memory = await app.fetch(
				new Request("http://localhost/proxy", { headers: { "accept-encoding": "gzip" } }),
			);

			expect(memory.headers.get("content-encoding")).toBe("gzip");
			expect(memory.headers.get("connection")).toBeNull();
			expect(memory.headers.get("keep-alive")).toBeNull();
			expect(Bun.gunzipSync(new Uint8Array(await memory.arrayBuffer()))).toEqual(HELLO);

			for (const mode of LOCAL_MODES) {
				await using served = serveLocal(mode, proxy);

				expect(await contentOf(served.api.proxy.get())).toBe("hello");
			}

			const unix = socketPath();
			const server = app.listen({ unix });

			try {
				const response = await fetch("http://localhost/proxy", { unix });

				expect(response.headers.get("content-encoding")).toBe("gzip");
				expect(response.headers.get("keep-alive")).toBeNull();
				expect(await response.text()).toBe("hello");
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should read a served proxy of a body its fetch already decoded as plain, without content-encoding, with unix", async () => {
			await using upstream = gzipUpstream();
			await using served = serveLocal("unix", proxyModule(upstream.unix));
			const broken = await served.api.broken.get();

			expect([broken.content, broken.raw.headers.get("content-encoding")]).toEqual([
				"hello",
				null,
			]);
		});

		it("should still reject an in-memory proxy of a body its fetch already decoded, which keeps content-encoding, with app: documented limit", async () => {
			await using upstream = gzipUpstream();
			await using served = serveLocal("app", proxyModule(upstream.unix));

			expect(await rejection(served.api.broken.get())).toBeInstanceOf(Error);
		});

		it("should see Bun.serve drop the content-encoding of a body its fetch already decoded", async () => {
			await using upstream = gzipUpstream();
			const relayPath = socketPath();
			const kept = Promise.withResolvers<null | string>();
			const relay = Bun.serve({
				fetch: async () => {
					const fetched = await fetch("http://localhost/", { unix: upstream.unix });

					kept.resolve(fetched.headers.get("content-encoding"));

					return fetched;
				},
				unix: relayPath,
			});

			try {
				const response = await fetch("http://localhost/", {
					decompress: false,
					unix: relayPath,
				});

				expect([
					await kept.promise,
					response.headers.get("content-encoding"),
					await response.text(),
				]).toEqual(["gzip", null, "hello"]);
			} finally {
				await relay.stop(true);
				await rm(relayPath, { force: true });
			}
		});

		it("should see Bun's fetch resolve a truncated gzip body that DecompressionStream rejects", async () => {
			const server = Bun.serve({
				fetch: (request) =>
					new Response(
						truncatedGzip(Number(new URL(request.url).searchParams.get("cut"))),
						{ headers: { "content-encoding": "gzip" } },
					),
				hostname: "127.0.0.1",
				port: 0,
			});

			try {
				for (const cut of TRUNCATED_CUTS) {
					const [fetched] = await Promise.allSettled([
						fetch(`${server.url.origin}/?cut=${cut}`).then(async (response) =>
							response.text(),
						),
					]);
					const streamed = await rejection(
						new Response(
							new Blob([truncatedGzip(cut)])
								.stream()
								.pipeThrough(new DecompressionStream("gzip")),
						).text(),
					);

					expect(fetched.status).toBe("fulfilled");
					expect(streamed).toBeInstanceOf(TypeError);
					expect((streamed as Error).message).toBe("unexpected end of file");
				}
			} finally {
				await server.stop(true);
			}
		});

		it("should read a truncated gzip body with url and unix, like Bun's fetch, and reject it with app: documented limit", async () => {
			const truncated = new Module().route("GET", "/truncated/:cut", ({ request }) =>
				ok(
					new Response(truncatedGzip(Number(request.params.cut)), {
						headers: { "content-encoding": "gzip", "content-type": "text/plain" },
					}),
				),
			);
			const listened = new Cudenix(truncated);
			const server = listened.listen({ hostname: "127.0.0.1", port: 0 });
			await using app = serveLocal("app", truncated);
			await using unix = serveLocal("unix", truncated);

			try {
				const url = client<typeof listened>(server.url.origin);

				for (const cut of TRUNCATED_CUTS) {
					const params = { cut: String(cut) };
					const settled = await Promise.allSettled([
						url.truncated[":cut"].get({ params }),
						unix.api.truncated[":cut"].get({ params }),
					]);
					const error = await rejection(app.api.truncated[":cut"].get({ params }));

					expect(settled.map(({ status }) => status)).toEqual(["fulfilled", "fulfilled"]);
					expect(error).toBeInstanceOf(TypeError);
					expect((error as Error).message).toBe("unexpected end of file");
				}
			} finally {
				await server.stop(true);
			}
		});
	});

	describe("bodies", () => {
		it.each(LOCAL_MODES)(
			"should reject a GET or HEAD body like fetch, without a request, with %s",
			async (mode) => {
				await using served = serveLocal(mode, module);
				const spy = spyOn(served.app, "fetch");

				spies.push(spy);

				for (const call of [served.api.echo["...path"].get, served.api.probe.head]) {
					const error = await rejection(
						loose(call)({ body: "x", params: { path: ["x"] } }),
					);

					expect(error).toBeInstanceOf(TypeError);
					expect((error as Error).message).toBe(BODILESS);
				}

				expect(spy).not.toHaveBeenCalled();
			},
		);

		it.each(LOCAL_MODES)(
			"should reject a TRACE body like fetch, without a request, with %s",
			async (mode) => {
				await using served = serveLocal(
					mode,
					new Module().route("TRACE", "/trace", () => ok("trace")),
				);
				const spy = spyOn(served.app, "fetch");

				spies.push(spy);

				const error = await rejection(loose(served.api.trace.trace)({ body: "x" }));

				expect(error).toBeInstanceOf(TypeError);
				expect((error as Error).message).toBe(BODILESS);
				expect(spy).not.toHaveBeenCalled();
			},
		);

		it.each(["GET", "TRACE"])(
			"should pin that Bun builds a %s Request with a body that its fetch rejects",
			async (method) => {
				const init = { body: "x", method };

				expect(new Request("http://localhost/", init).method).toBe(method);
				expect(
					(
						(await rejection(
							fetch("http://localhost/", { ...init, unix: socketPath() }),
						)) as Error
					).message,
				).toBe(BODILESS);
			},
		);

		it.each(LOCAL_MODES)(
			"should send a raw body to a route without a body schema with %s",
			async (mode) => {
				await using served = serveLocal(mode, encoded);
				const stream = new ReadableStream<Uint8Array>({
					start(controller): void {
						controller.enqueue(HELLO);
						controller.close();
					},
				});

				expect(await contentOf(served.api.raw.post({ body: new Blob(["blob"]) }))).toBe(
					"blob",
				);
				expect(await contentOf(served.api.raw.post({ body: stream }))).toBe("hello");
			},
		);
	});

	describe("routeUrl", () => {
		const spa = new Cudenix(
			new Module()
				.route("GET", "/files/:id", () => ok("file"))
				.route("GET", "/search", () => ok("search"))
				.route("GET", "/rest/...parts", () => ok("rest"))
				.ws("/live", {}),
		);

		it("should build the url of a route without any request", () => {
			const spy = spyFetch();
			const api = client<typeof spa>("https://example.com/api/");

			expect(routeUrl(api.files[":id"].get, { params: { id: "a/b c" } })).toBe(
				"https://example.com/api/files/a%2Fb%20c",
			);
			expect(routeUrl(api.search.get, { query: { many: ["a", "b"], q: "x y" } })).toBe(
				"https://example.com/api/search?many=[%22a%22%2C%22b%22%5D&q=x%20y",
			);
			expect(routeUrl(api.search.get)).toBe("https://example.com/api/search");
			expect(routeUrl(api.rest["...parts"].get, { params: { parts: ["a", "b"] } })).toBe(
				"https://example.com/api/rest/a/b",
			);
			expect(routeUrl(api.live.ws)).toBe("wss://example.com/api/live");
			expect(routeUrl(client<typeof spa>("http://example.com").live.ws)).toBe(
				"ws://example.com/live",
			);
			expect(spy).not.toHaveBeenCalled();
		});

		it("should throw the param errors of the path and refuse a function that is not a route", () => {
			const api = client<typeof spa>("http://example.com");

			expect(() => routeUrl(api.files[":id"].get, { params: { id: ".." } })).toThrow(
				'path param "id" cannot be "." or ".."',
			);
			expect(() =>
				routeUrl(api.rest["...parts"].get, {
					params: { parts: [] as unknown as [string] },
				}),
			).toThrow('path param "parts" cannot be empty');
			expect(() => routeUrl(() => undefined)).toThrow(
				new TypeError("routeUrl takes a route of a client"),
			);
		});

		it("should use the origin of a listening app and the local origin otherwise", async () => {
			const api = client(spa);

			expect(routeUrl(api.files[":id"].get, { params: { id: "1" } })).toBe(
				"http://localhost/files/1",
			);
			expect(routeUrl(api.live.ws)).toBe("ws://localhost/live");

			const unix = socketPath();
			const local = spa.listen({ unix });

			expect(routeUrl(api.search.get)).toBe("http://localhost/search");
			expect(routeUrl(api.live.ws)).toBe(`ws+unix://${unix}:/live`);
			expect(routeUrl(client<typeof spa>("http://localhost/api/", { unix }).live.ws)).toBe(
				`ws+unix://${unix}:/api/live`,
			);
			expect(routeUrl(client<typeof spa>("http://localhost", () => ({ unix })).live.ws)).toBe(
				"ws://localhost/live",
			);

			const opened = Promise.withResolvers<string>();
			const raw = new WebSocket(routeUrl(api.live.ws));

			raw.onopen = (): void => {
				opened.resolve("open");
				raw.close();
			};
			raw.onerror = (): void => {
				opened.resolve("error");
			};

			expect(await opened.promise).toBe("open");

			await local.stop(true);
			await rm(unix, { force: true });

			const server = spa.listen({ hostname: "127.0.0.1", port: 0 });
			const { origin } = server.url;

			try {
				expect(routeUrl(api.search.get)).toBe(`${origin}/search`);
				expect(routeUrl(api.live.ws)).toBe(`${origin.replace("http", "ws")}/live`);
			} finally {
				await server.stop(true);
			}

			expect(routeUrl(api.search.get)).toBe("http://localhost/search");
		});
	});
});
