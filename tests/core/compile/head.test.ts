import { describe, expect, it, spyOn } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import type { CompiledRoute } from "@/core/compile/compile";
import { deriveHeadRoutes, toHead } from "@/core/compile/head";
import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { type Fail, fail, ok } from "@/core/reply";
import type { HttpMethod } from "@/utils/types/http-method";

import { formData } from "../../helpers/form-data";
import { rawRequest } from "../../helpers/raw-request";
import { appState, serveApp } from "../../helpers/serve-app";

const TEXT_TYPE = "text/plain;charset=utf-8";

const IMF_FIXDATE =
	/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u;

const headersBesidesTypeAndDate = (headers: Headers): [string, string][] =>
	[...headers].filter(([name]) => name !== "date" && name !== "content-type");

const FILE = `${import.meta.dir}/../../fixtures/small.txt`;

const oneChunkStream = (): ReadableStream =>
	new ReadableStream({
		start(controller): void {
			controller.enqueue(new Uint8Array([1]));
			controller.close();
		},
	});

const compiledRoute = (path: string, pattern = path): CompiledRoute =>
	({ path, pattern }) as CompiledRoute;

interface SSEProbe {
	finished: PromiseWithResolvers<void>;
	module: AnyModule;
	started: number;
}

const sseProbe = (): SSEProbe => {
	const probe: SSEProbe = {
		finished: Promise.withResolvers<void>(),
		module: new Module(),
		started: 0,
	};
	const events = async function* ({
		request,
	}: {
		request: { raw: Request };
	}): AsyncGenerator<
		{ data: number },
		Fail<"unauthorized", 401> | undefined
	> {
		probe.started++;

		try {
			if (request.raw.headers.get("authorization") === null) {
				return fail("unauthorized", { status: 401 });
			}

			yield { data: 1 };
			yield { data: 2 };
		} finally {
			probe.finished.resolve();
		}
	};

	probe.module = new Module()
		.sse("GET", "/events", events)
		.sse("GET", "/rest/...path", events);

	return probe;
};

const expectSSEHead = async (
	head: Response,
	probe: SSEProbe,
	status: number,
): Promise<void> => {
	expect(head.status).toBe(status);
	expect(await head.text()).toBe("");

	if (status === 200) {
		expect(head.headers.get("content-type")).toBe("text/event-stream");
	}

	await probe.finished.promise;
	expect(probe.started).toBe(1);
};

describe("core/compile/head", () => {
	describe("deriveHeadRoutes", () => {
		it("should derive a HEAD route from every GET route", () => {
			const get = compiledRoute("/a");
			const compiled: Partial<Record<HttpMethod, CompiledRoute[]>> = {
				GET: [get],
			};

			deriveHeadRoutes(compiled);

			expect(compiled.HEAD).toEqual([{ ...get, synthetic: true }]);
			expect(compiled.HEAD![0]).not.toBe(get);
			expect(compiled.GET).toEqual([get]);
		});

		it("should keep a declared HEAD route instead of a GET route with the same pattern", () => {
			const head = compiledRoute("/u/:uid", "u-pattern");
			const compiled: Partial<Record<HttpMethod, CompiledRoute[]>> = {
				GET: [
					compiledRoute("/u/:id", "u-pattern"),
					compiledRoute("/b"),
				],
				HEAD: [head],
			};

			deriveHeadRoutes(compiled);

			expect(compiled.HEAD!.map((route) => route.path)).toEqual([
				"/u/:uid",
				"/b",
			]);
			expect(compiled.HEAD![0]).toBe(head);
		});

		it("should leave the routes untouched without GET routes", () => {
			const compiled: Partial<Record<HttpMethod, CompiledRoute[]>> = {
				POST: [compiledRoute("/a")],
			};

			deriveHeadRoutes(compiled);

			expect(compiled.HEAD).toBeUndefined();
		});
	});

	describe("toHead", () => {
		it("should strip the body in memory and keep the status, status text, and headers", async () => {
			const response = new Response("hello", {
				headers: { "x-custom": "v1" },
				status: 201,
				statusText: "Made",
			});

			const head = toHead(response, "hello", false);

			expect(head).not.toBe(response);
			expect(head.status).toBe(201);
			expect(head.statusText).toBe("Made");
			expect(head.headers.get("x-custom")).toBe("v1");
			expect(head.headers.get("content-type")).toBe(TEXT_TYPE);
			expect(await head.text()).toBe("");
		});

		it("should return the same response when served", () => {
			const response = new Response("hello");

			const head = toHead(response, "hello", true);

			expect(head).toBe(response);
			expect(head.headers.get("content-type")).toBe(TEXT_TYPE);
		});

		it("should make the implicit content type explicit", () => {
			for (const [create, type] of [
				[() => new Blob(["abc"], { type: "image/png" }), "image/png"],
				[
					() => new URLSearchParams("a=1"),
					"application/x-www-form-urlencoded;charset=UTF-8",
				],
				[formData, "multipart/form-data; boundary="],
			] as const) {
				const served = toHead(new Response(create()), create(), true);
				const memory = toHead(new Response(create()), create(), false);

				expect(served.headers.get("content-type")).toStartWith(type);
				expect(memory.headers.get("content-type")).toStartWith(type);
			}
		});

		it("should leave an untyped Blob without the type Bun only picks while it sends a GET", () => {
			for (const served of [false, true]) {
				const content = new Blob(["abc"]);
				const head = toHead(new Response(content), content, served);

				expect(head.headers.get("content-type")).toBeNull();
			}
		});

		it("should answer an empty 500 for a missing file, in memory and served", () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);

			try {
				for (const served of [false, true]) {
					const content = Bun.file(
						`${tmpdir()}/cudenix-missing-${crypto.randomUUID()}.txt`,
					);
					const response = new Response(content, {
						headers: { "x-custom": "v1" },
					});

					const head = toHead(response, content, served);

					expect(head).not.toBe(response);
					expect(head.status).toBe(500);
					expect([...head.headers]).toEqual([]);
					expect(head.body).toBeNull();
				}

				expect(errors).toHaveBeenCalledTimes(2);
				const error: unknown = errors.mock.calls[0]![0];

				expect(error).toMatchObject({ code: "ENOENT" });
				expect(String(error)).toContain("no such file or directory");
			} finally {
				errors.mockRestore();
			}
		});

		it("should keep the HEAD of an existing file", () => {
			for (const served of [false, true]) {
				const content = Bun.file(FILE);

				const head = toHead(new Response(content), content, served);

				expect(head.status).toBe(200);
				expect(head.headers.get("content-type")).toBe(content.type);
			}
		});

		it("should keep the type of a typed Blob behind a Response", () => {
			const content = new Response(
				new Blob(["abc"], { type: "image/png" }),
			);

			expect(
				toHead(content.clone(), content, false).headers.get(
					"content-type",
				),
			).toBe("image/png");
		});

		it("should keep an explicit content type for string content", () => {
			const response = new Response("{}", {
				headers: { "content-type": "application/json" },
			});

			expect(
				toHead(response, "{}", false).headers.get("content-type"),
			).toBe("application/json");
		});

		it("should not add a content type to non-string content without one", () => {
			const head = toHead(
				new Response(null, { status: 204 }),
				null,
				false,
			);

			expect(head.status).toBe(204);
			expect(head.headers.get("content-type")).toBeNull();
		});

		it("should cancel the body of the original response in memory", async () => {
			const { promise, resolve } = Promise.withResolvers<unknown>();
			const response = new Response(
				new ReadableStream({
					cancel: resolve,
					pull(controller) {
						controller.enqueue(new Uint8Array([1]));
					},
				}),
			);

			const head = toHead(response, undefined, false);

			await promise;

			expect(await head.text()).toBe("");
		});

		it("should cancel the body of a stream or raw response content in memory", async () => {
			for (const wrap of [
				(stream: ReadableStream) => stream,
				(stream: ReadableStream) => new Response(stream),
			]) {
				const { promise, resolve } = Promise.withResolvers<unknown>();
				const content = wrap(
					new ReadableStream({
						cancel: resolve,
						pull(controller) {
							controller.enqueue(new Uint8Array([1]));
						},
					}),
				);
				const response =
					content instanceof Response
						? content
						: new Response(content);

				const head = toHead(response, content, false);

				await promise;

				expect(head.body).toBeNull();
			}
		});

		it("should survive a stream whose cancel rejects in memory", async () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			const content = new ReadableStream({
				cancel: async () => {
					resolve();
					await Promise.resolve();

					throw new Error("release failed");
				},
				pull(controller) {
					controller.enqueue(new Uint8Array([1]));
				},
			});

			const head = toHead(new Response(content), content, false);

			await promise;
			await Bun.sleep(1);

			expect(head.body).toBeNull();
		});

		it.each([
			["a Bun.file", () => Bun.file(FILE)],
			["a Blob", () => new Blob(["hello"])],
		])(
			"should leave the body of %s unread in memory",
			async (_, create) => {
				const content = create();
				const response = new Response(content);

				const head = toHead(response, content, false);

				expect(head.body).toBeNull();
				expect(response.bodyUsed).toBe(false);
				expect(await response.text()).toBe(await create().text());
			},
		);

		it("should not cancel an in-memory body", async () => {
			for (const [content, create] of [
				[{ a: "v1" }, () => Response.json({ a: "v1" })],
				["hello", () => new Response("hello")],
				[
					new Uint8Array([1, 2, 3]),
					() => new Response(new Uint8Array([1, 2, 3])),
				],
			] as const) {
				const response = create();

				const head = toHead(response, content, false);

				expect(head.body).toBeNull();
				expect(response.bodyUsed).toBe(false);
				expect(new Uint8Array(await response.arrayBuffer())).toEqual(
					new Uint8Array(await create().arrayBuffer()),
				);
			}
		});
	});

	describe("in memory", () => {
		it("should answer HEAD without a body and with the GET status and headers", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/derived", (context) => {
						context.response.headers.set("x-custom", "derived");

						return ok("derived", { status: 201 });
					})
					.route("GET", "/failed", () =>
						fail("failed", { status: 418 }),
					)
					.route("GET", "/static", ok("static"))
					.route("HEAD", "/declared", (context) => {
						context.response.headers.set("x-custom", "declared");

						return ok("declared", { status: 202 });
					}),
			);

			for (const [path, status, custom] of [
				["/derived", 201, "derived"],
				["/failed", 418, null],
				["/static", 200, null],
			] as const) {
				const get = await app.fetch(
					new Request(`http://localhost${path}`),
				);
				const head = await app.fetch(
					new Request(`http://localhost${path}`, { method: "HEAD" }),
				);

				expect(head.status).toBe(status);
				expect(head.status).toBe(get.status);
				expect(head.headers.get("x-custom")).toBe(custom);
				expect(head.headers.get("content-type")).toBe(TEXT_TYPE);
				expect(await head.text()).toBe("");
				expect(await get.text()).not.toBe("");
			}

			const declared = await app.fetch(
				new Request("http://localhost/declared", { method: "HEAD" }),
			);

			expect(declared.status).toBe(202);
			expect(declared.headers.get("x-custom")).toBe("declared");
			expect(await declared.text()).toBe("");
		});

		it("should answer HEAD of a static route repeatedly", async () => {
			const app = new Cudenix(new Module().route("GET", "/a", ok("a")));

			const first = await app.fetch(
				new Request("http://localhost/a", { method: "HEAD" }),
			);
			const second = await app.fetch(
				new Request("http://localhost/a", { method: "HEAD" }),
			);

			expect(first).not.toBe(second);
			expect(first.status).toBe(200);
			expect(second.status).toBe(200);
			expect(await first.text()).toBe("");
			expect(await second.text()).toBe("");
		});

		it("should answer HEAD of an async chain with params", async () => {
			const app = new Cudenix(
				new Module()
					.middleware(async (_, next) => next())
					.route("GET", "/users/:id", (context) => {
						context.response.headers.set(
							"x-id",
							context.request.params.id,
						);

						return ok(context.request.params.id);
					}),
			);

			const head = await app.fetch(
				new Request("http://localhost/users/a%20b", { method: "HEAD" }),
			);

			expect(head.status).toBe(200);
			expect(head.headers.get("x-id")).toBe("a b");
			expect(await head.text()).toBe("");
		});

		it("should answer HEAD of a rejected rest param with 404", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module().route("GET", "/files/...path", () => {
					calls++;

					return ok("file");
				}),
			);

			const live = await server.fetch("/files/a%2F..%2Fsecret", {
				method: "HEAD",
			});
			const direct = await server.app.fetch(
				new Request(server.url("/files/a%2F..%2Fsecret"), {
					method: "HEAD",
				}),
			);

			expect(live.status).toBe(404);
			expect(direct.status).toBe(404);
			expect(calls).toBe(0);
		});

		it.each([
			["/events", 200],
			["/events", 401],
			["/rest/a/b", 200],
		] as const)(
			"should answer HEAD of the SSE route %s with %i, no body and the generator closed",
			async (path, status) => {
				const probe = sseProbe();
				const head = await new Cudenix(probe.module).fetch(
					new Request(`http://localhost${path}`, {
						headers: status === 200 ? { authorization: "a" } : {},
						method: "HEAD",
					}),
				);

				await expectSSEHead(head, probe, status);
			},
		);

		it("should still cancel stream and raw response content", async () => {
			const cancelled: string[] = [];
			const source = (name: string): ReadableStream =>
				new ReadableStream({
					cancel: () => {
						cancelled.push(name);
					},
					pull(controller) {
						controller.enqueue(new Uint8Array([1]));
					},
				});
			const app = new Cudenix(
				new Module()
					.route("GET", "/stream", () => ok(source("stream")))
					.route("GET", "/raw", () =>
						ok(new Response(source("raw"))),
					),
			);

			for (const path of ["/stream", "/raw"]) {
				const head = await app.fetch(
					new Request(`http://localhost${path}`, { method: "HEAD" }),
				);

				expect(head.status).toBe(200);
				expect(head.body).toBeNull();
			}

			await Bun.sleep(0);

			expect(cancelled).toEqual(["stream", "raw"]);
		});

		it("should answer HEAD of JSON, text, and bytes content with the GET status and headers", async () => {
			const app = new Cudenix(
				new Module()
					.route("GET", "/json", (context) => {
						context.response.headers.set("x-custom", "v1");
						context.response.cookies.set("session", "s1");

						return ok({ a: "v1" }, { status: 201 });
					})
					.route("GET", "/text", () => ok("hello"))
					.route("GET", "/bytes", () => ok(new Uint8Array([1, 2, 3])))
					.route("GET", "/failed", () =>
						fail({ reason: "no" }, { status: 409 }),
					)
					.route("GET", "/static", ok({ a: "static" })),
			);

			for (const [path, status, headers] of [
				[
					"/json",
					201,
					[
						["content-type", "application/json;charset=utf-8"],
						["set-cookie", "session=s1; Path=/; SameSite=Lax"],
						["x-custom", "v1"],
					],
				],
				["/text", 200, [["content-type", TEXT_TYPE]]],
				["/bytes", 200, [["content-type", "application/octet-stream"]]],
				[
					"/failed",
					409,
					[["content-type", "application/json;charset=utf-8"]],
				],
				[
					"/static",
					200,
					[["content-type", "application/json;charset=utf-8"]],
				],
			] as const) {
				const head = await app.fetch(
					new Request(`http://localhost${path}`, { method: "HEAD" }),
				);

				expect(head.status).toBe(status);
				expect(
					[...head.headers].toSorted(([left], [right]) =>
						left.localeCompare(right),
					),
				).toEqual(headers.map(([name, value]) => [name, value]));
				expect(head.body).toBeNull();
				expect(await head.text()).toBe("");
			}
		});
	});

	describe("over the network", () => {
		it.each([
			["/events", 200, 0],
			["/events", 401, 0],
			["/rest/a/b", 200, 1],
		] as const)(
			"should answer HEAD of the SSE route %s with %i, no body and the generator closed",
			async (path, status, fallbackCalls) => {
				const probe = sseProbe();

				await using server = serveApp(probe.module);

				const head = await server.fetch(path, {
					headers: status === 200 ? { authorization: "a" } : {},
					method: "HEAD",
				});

				await expectSSEHead(head, probe, status);
				expect(server.fallbackCalls()).toBe(fallbackCalls);
			},
		);

		it("should keep the GET content type and content length", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/text", () => ok("hello"))
					.route("GET", "/blob", () =>
						ok(new Blob(["abc"], { type: "image/png" })),
					)
					.route("GET", "/form", () => ok(formData()))
					.route("GET", "/search", () =>
						ok(new URLSearchParams("a=1&b=2")),
					)
					.route("GET", "/static", ok("static")),
			);

			for (const [path, type] of [
				["/text", TEXT_TYPE],
				["/blob", "image/png"],
				["/form", "multipart/form-data; boundary="],
				["/search", "application/x-www-form-urlencoded;charset=UTF-8"],
				["/static", TEXT_TYPE],
			] as const) {
				const get = await server.fetch(path);
				const body = await get.text();
				const head = await server.fetch(path, { method: "HEAD" });

				expect(head.status).toBe(200);
				expect(get.headers.get("content-type")).toStartWith(type);
				expect(head.headers.get("content-type")).toStartWith(type);
				expect(head.headers.get("content-length")).toBe(
					String(body.length),
				);
				expect(await head.text()).toBe("");
			}

			expect(server.fallbackCalls()).toBe(0);
		});

		it("should keep the staged headers and cookies of the GET", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("x-custom", "v1");
					context.response.cookies.set("session", "s1");

					return ok("a");
				}),
			);

			const get = await server.fetch("/a");

			for (const head of [
				await server.fetch("/a", { method: "HEAD" }),
				await server.app.fetch(
					new Request(server.url("/a"), { method: "HEAD" }),
				),
			]) {
				expect(head.status).toBe(200);
				expect(head.headers.get("x-custom")).toBe("v1");
				expect(head.headers.getSetCookie()).toEqual(
					get.headers.getSetCookie(),
				);
				expect(head.headers.getSetCookie()).toHaveLength(1);
			}
		});

		it("should register a native HEAD that runs the derived endpoint once", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module()
					.route("GET", "/fn", () => {
						calls++;

						return ok("hello");
					})
					.route("GET", "/static", ok("static")),
			);

			const { routes } = appState(server.app);

			expect(routes["/fn"]?.HEAD).toBeFunction();
			expect(routes["/static"]?.GET).toBeInstanceOf(Response);
			expect(routes["/static"]?.HEAD).toBeFunction();

			const head = await server.fetch("/fn", { method: "HEAD" });

			expect(head.status).toBe(200);
			expect(head.headers.get("content-type")).toBe(TEXT_TYPE);
			expect(head.headers.get("content-length")).toBe("5");
			expect(calls).toBe(1);
			expect(server.fallbackCalls()).toBe(0);
		});

		it("should derive the HEAD of a static GET with the headers Bun gives its GET, and a date", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/text", ok("hello"))
					.route("GET", "/json", ok({ a: 1 }))
					.route("GET", "/created", ok("c", { status: 201 }))
					.route(
						"GET",
						"/headers",
						ok(
							new Response("h", {
								headers: {
									"content-type": "text/plain;charset=utf-8",
									"set-cookie": "a=1",
									"x-custom": "1",
								},
							}),
						),
					),
			);

			for (const path of [
				"/text",
				"/json",
				"/created",
				"/headers",
			] as const) {
				const get = await server.fetch(path);
				const head = await server.fetch(path, { method: "HEAD" });

				await get.arrayBuffer();

				expect(head.status).toBe(get.status);
				expect(
					[...head.headers].filter(([name]) => name !== "date"),
				).toEqual([...get.headers].filter(([name]) => name !== "date"));
			}

			expect(server.fallbackCalls()).toBe(0);
		});

		it("should close the connection of an unknown method instead of answering it as GET", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module()
					.route("GET", "/static", ok("static"))
					.route("HEAD", "/head-only", ok("declared"))
					.route("GET", "/users/:id", () => {
						calls++;

						return ok("user");
					})
					.ws("/chat", {}),
			);

			for (const method of ["FOO", "get", "constructor"]) {
				const error = await rawRequest(
					server.port,
					"/users/1",
					{ connection: "close" },
					method,
				).catch((error_: unknown) => error_);

				expect(error).toEqual(
					new Error("connection closed before the response"),
				);
			}

			const head = await server.fetch("/head-only", { method: "HEAD" });
			const chat = await server.fetch("/chat", { method: "HEAD" });

			expect(typeof appState(server.app).routes["/head-only"]?.HEAD).toBe(
				"function",
			);
			expect(typeof appState(server.app).routes["/chat"]?.HEAD).toBe(
				"function",
			);
			expect(head.status).toBe(200);
			expect(chat.status).toBe(426);
			expect(calls).toBe(0);
		});

		it("should still see Bun answer an unknown method as GET when a static Response sits under HEAD", async () => {
			const server = Bun.serve({
				fetch: (request) => new Response(`fetch saw ${request.method}`),
				hostname: "127.0.0.1",
				port: 0,
				routes: { "/x": { HEAD: new Response("x") } },
			});

			try {
				const response = await rawRequest(
					server.port!,
					"/anything",
					{ connection: "close" },
					"FOO",
				);

				expect(new TextDecoder().decode(response.body)).toBe(
					"fetch saw GET",
				);
			} finally {
				await server.stop(true);
			}
		});

		it("should never give the HEAD of an untyped Blob a type its GET contradicts", async () => {
			const png = new Uint8Array([
				0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
			]);

			await using server = serveApp(
				new Module()
					.route("GET", "/text/:id", () => ok(new Blob(["abc"])))
					.route("GET", "/png/:id", () => ok(new Blob([png]))),
			);

			for (const [path, sniffed, length] of [
				["/text/1", TEXT_TYPE, "3"],
				["/png/1", "image/png", "8"],
			] as const) {
				const get = await server.fetch(path);
				const head = await server.fetch(path, { method: "HEAD" });
				const memory = await server.app.fetch(
					new Request(server.url(path), { method: "HEAD" }),
				);

				await get.arrayBuffer();

				expect(get.headers.get("content-type")).toBe(sniffed);
				expect(head.headers.get("content-type")).toBeNull();
				expect(head.headers.get("content-length")).toBe(length);
				expect(memory.headers.get("content-type")).toBeNull();
			}
		});

		it("should still see Bun drop the implicit content type of a HEAD reply", async () => {
			const server = Bun.serve({
				fetch: () => new Response("fetch"),
				hostname: "127.0.0.1",
				port: 0,
				routes: { "/x": { HEAD: () => new Response("x") } },
			});

			try {
				const head = await fetch(`http://127.0.0.1:${server.port}/x`, {
					method: "HEAD",
				});

				expect(head.headers.get("content-type")).toBeNull();
			} finally {
				await server.stop(true);
			}
		});

		it("should date every served HEAD reply, as Bun dates a GET", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const probe = sseProbe();

			try {
				await using server = serveApp(
					new Module()
						.route("GET", "/dynamic", () => ok("dynamic"))
						.route("GET", "/static", ok("static"))
						.route("GET", "/static/:id", ok("param"))
						.route("GET", "/files/...rest", ok("rest"))
						.route("GET", "/live/...rest", () => ok("live"))
						.route("GET", "/fb/:id?", () => ok("fallback"))
						.route("HEAD", "/declared", ok("declared"))
						.route("POST", "/only-post", ok("post"))
						.route("GET", "/missing-file", () =>
							ok(
								Bun.file(
									`${tmpdir()}/cudenix-${crypto.randomUUID()}`,
								),
							),
						)
						.ws("/chat", {})
						.use(probe.module),
				);

				for (const [path, status] of [
					["/dynamic", 200],
					["/static", 200],
					["/static/1", 200],
					["/files/a", 200],
					["/files/a%2Fb", 404],
					["/live/a%2Fb", 404],
					["/fb/1", 200],
					["/declared", 200],
					["/only-post", 405],
					["/nowhere", 404],
					["/chat", 426],
					["/events", 401],
					["/missing-file", 500],
				] as const) {
					const head = await server.fetch(path, { method: "HEAD" });

					expect([path, head.status]).toEqual([path, status]);
					expect(head.headers.get("date")).toMatch(IMF_FIXDATE);
					expect(await head.text()).toBe("");
				}

				const get = await server.fetch("/dynamic");

				expect(get.headers.get("date")).toMatch(IMF_FIXDATE);
				expect(await get.text()).toBe("dynamic");
			} finally {
				errors.mockRestore();
			}
		});

		it("should keep a date that the route staged on its HEAD reply", async () => {
			const date = "Thu, 01 Jan 2026 00:00:00 GMT";

			await using server = serveApp(
				new Module().route("GET", "/a", (context) => {
					context.response.headers.set("date", date);

					return ok("a");
				}),
			);

			const head = await server.fetch("/a", { method: "HEAD" });

			expect(head.headers.get("date")).toBe(date);
		});

		it("should still see Bun send no date on a HEAD reply", async () => {
			const server = Bun.serve({
				fetch: () => new Response("fetch"),
				hostname: "127.0.0.1",
				port: 0,
				routes: {
					"/fn": () => new Response("fn"),
					"/static": new Response("static"),
				},
			});

			try {
				for (const path of ["/fn", "/static", "/fetch"]) {
					const url = `http://127.0.0.1:${server.port}${path}`;
					const get = await fetch(url);
					const head = await fetch(url, { method: "HEAD" });

					await get.arrayBuffer();

					expect(get.headers.get("date")).toMatch(IMF_FIXDATE);
					expect(head.headers.get("date")).toBeNull();
				}
			} finally {
				await server.stop(true);
			}
		});

		it("should answer the conditional HEAD of a static GET like Bun answers its GET", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/text", ok("hello"))
					.route("GET", "/created", ok("made", { status: 201 }))
					.route(
						"GET",
						"/tagged",
						ok(new Response("t", { headers: { etag: '"mine"' } })),
					)
					.route(
						"GET",
						"/listed",
						ok(
							new Response("l", {
								headers: {
									"content-type": TEXT_TYPE,
									etag: '"a,b"',
								},
							}),
						),
					)
					.route(
						"GET",
						"/untagged",
						ok(
							new Response(null, {
								headers: { "content-type": TEXT_TYPE },
							}),
						),
					),
			);

			for (const path of [
				"/text",
				"/created",
				"/tagged",
				"/listed",
				"/untagged",
			] as const) {
				const get = await server.fetch(path);
				const etag = get.headers.get("etag") ?? '"none"';

				await get.arrayBuffer();

				const conditionsList: Record<string, string>[] = [
					{ "if-none-match": etag },
					{ "if-none-match": `W/${etag}` },
					{ "if-none-match": '"other"' },
					{ "if-none-match": "*" },
					{ "if-none-match": '*, "other"' },
					{ "if-none-match": `"other", ${etag}` },
					{ "if-match": etag },
					{ "if-match": `W/${etag}` },
					{ "if-match": '"other"' },
					{ "if-match": "*" },
					{ "if-match": '*, "other"' },
					{ "if-match": '"other"', "if-none-match": etag },
				];

				for (const conditions of conditionsList) {
					const conditionalGet = await server.fetch(path, {
						headers: conditions,
					});
					const conditionalHead = await server.fetch(path, {
						headers: conditions,
						method: "HEAD",
					});

					await conditionalGet.arrayBuffer();

					expect([
						path,
						conditions,
						conditionalHead.status,
						headersBesidesTypeAndDate(conditionalHead.headers),
					]).toEqual([
						path,
						conditions,
						conditionalGet.status,
						headersBesidesTypeAndDate(conditionalGet.headers),
					]);
					expect(conditionalHead.headers.get("content-type")).toBe(
						path === "/tagged"
							? null
							: conditionalGet.headers.get("content-type"),
					);
					expect(conditionalHead.headers.get("date")).toMatch(
						IMF_FIXDATE,
					);
				}
			}

			expect(server.fallbackCalls()).toBe(0);
		});

		it("should read whether the file of a static route exists on each HEAD, never at compile", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const file = `${tmpdir()}/cudenix-${crypto.randomUUID()}.txt`;

			try {
				await using server = serveApp(
					new Module()
						.route("GET", "/file", ok(Bun.file(file)))
						.route("HEAD", "/declared", ok(Bun.file(file))),
				);

				expect(errors).not.toHaveBeenCalled();

				const statuses = async (): Promise<number[]> => {
					const answers: number[] = [];

					for (const path of ["/file", "/declared"] as const) {
						const memory = await server.app.fetch(
							new Request(server.url(path), { method: "HEAD" }),
						);
						const served = await server.fetch(path, {
							method: "HEAD",
						});

						expect(served.headers.get("date")).toMatch(IMF_FIXDATE);
						answers.push(memory.status, served.status);
					}

					return answers;
				};

				expect(await statuses()).toEqual([500, 500, 500, 500]);

				writeFileSync(file, "hello");

				expect(await statuses()).toEqual([200, 200, 200, 200]);

				const head = await server.fetch("/file", { method: "HEAD" });

				expect(head.headers.get("content-length")).toBe("5");
				expect(head.headers.get("last-modified")).toMatch(IMF_FIXDATE);
				expect(
					typeof appState(server.app).routes["/declared"]?.HEAD,
				).toBe("function");
				expect(
					appState(server.app).routes["/file"]?.HEAD,
				).toBeUndefined();

				rmSync(file);

				expect(await statuses()).toEqual([500, 500, 500, 500]);
			} finally {
				rmSync(file, { force: true });
				errors.mockRestore();
			}
		});

		it("should still see Bun answer the HEAD of a missing file with 200 and no length", async () => {
			const missing = `${tmpdir()}/cudenix-${crypto.randomUUID()}.txt`;
			const server = Bun.serve({
				fetch: () => new Response("fetch"),
				hostname: "127.0.0.1",
				port: 0,
				routes: {
					"/x": { HEAD: () => new Response(Bun.file(missing)) },
				},
			});

			try {
				const head = await fetch(`http://127.0.0.1:${server.port}/x`, {
					method: "HEAD",
				});

				expect(head.status).toBe(200);
				expect(head.headers.get("content-length")).toBe("0");
			} finally {
				await server.stop(true);
			}
		});

		it("should serve HEAD of a fallback route with the GET content length", async () => {
			await using server = serveApp(
				new Module().route("GET", "/fb/:id?", () => ok("fallback")),
			);

			const head = await server.fetch("/fb/1", { method: "HEAD" });

			expect(head.status).toBe(200);
			expect(head.headers.get("content-type")).toBe(TEXT_TYPE);
			expect(head.headers.get("content-length")).toBe("8");
			expect(server.fallbackCalls()).toBe(1);
		});
	});

	describe("declared HEAD", () => {
		it("should win over the GET route with an equivalent pattern", async () => {
			let getCalls = 0;
			let headCalls = 0;

			await using server = serveApp(
				new Module()
					.route("GET", "/u/:id", () => {
						getCalls++;

						return ok("get");
					})
					.route("HEAD", "/u/:uid", (context) => {
						headCalls++;
						context.response.headers.set("x-route", context.route);

						return ok("head");
					})
					.route("GET", "/p", () => {
						getCalls++;

						return ok("get");
					})
					.route("HEAD", "/p", (context) => {
						headCalls++;
						context.response.headers.set("x-route", context.route);

						return ok("head");
					}),
			);

			for (const [path, route] of [
				["/u/1", "/u/:uid"],
				["/p", "/p"],
			] as const) {
				for (const head of [
					await server.fetch(path, { method: "HEAD" }),
					await server.app.fetch(
						new Request(server.url(path), { method: "HEAD" }),
					),
				]) {
					expect(head.status).toBe(200);
					expect(head.headers.get("x-route")).toBe(route);
					expect(await head.text()).toBe("");
				}
			}

			expect(getCalls).toBe(0);
			expect(headCalls).toBe(4);
		});
	});

	describe("guards of the HEAD a GET shadows and of a shared Response", () => {
		it("should let a declared HEAD win over the HEAD derived from a GET it shadows, in memory and served", async () => {
			const hits: string[] = [];

			await using server = serveApp(
				new Module()
					.route("GET", "/a", () => ok("get"))
					.route("GET", "/a/:y", () => ok("get"))
					.route("HEAD", "/a/:x?", (context) => {
						hits.push(String(context.request.params.x));

						return ok(undefined, { status: 204 });
					}),
			);

			for (const path of ["/a", "/a/1"] as const) {
				const memory = await server.app.fetch(
					new Request(server.url(path), { method: "HEAD" }),
				);
				const served = await server.fetch(path, { method: "HEAD" });

				expect([memory.status, served.status]).toEqual([204, 204]);
			}

			expect(hits).toEqual(["undefined", "undefined", "1", "1"]);
		});

		it("should let a declared HEAD that is native or starts with a param win over a derived one Bun ranks first, in memory and served", async () => {
			const hits: string[] = [];

			await using server = serveApp(
				new Module()
					.route("HEAD", "/a/:id", (context) => {
						hits.push(context.route);

						return ok(undefined, { status: 204 });
					})
					.route("GET", "/a/me", () => ok("get"))
					.route("GET", "/a/file", ok("static"))
					.ws("/a/chat", {})
					.route("HEAD", "/:x?", (context) => {
						hits.push(context.route);

						return ok(undefined, { status: 204 });
					})
					.route("GET", "/z", () => ok("get")),
			);

			for (const path of ["/a/me", "/a/file", "/a/chat", "/z"] as const) {
				const memory = await server.app.fetch(
					new Request(server.url(path), { method: "HEAD" }),
				);
				const served = await server.fetch(path, { method: "HEAD" });

				expect([path, memory.status, served.status]).toEqual([
					path,
					204,
					204,
				]);
			}

			expect(hits).toEqual([
				...Array.from({ length: 6 }, () => "/a/:id"),
				"/:x?",
				"/:x?",
			]);
		});

		it.each([false, true])(
			"should leave a body-less Response that a route returns again intact through HEAD (served: %p)",
			async (isServed) => {
				const shared = new Response(undefined, {
					headers: { "x-shared": "1" },
					status: 202,
				});

				await using server = serveApp(
					new Module().route("GET", "/shared", () => ok(shared)),
				);

				for (let i = 0; i < 3; i++) {
					const head = isServed
						? await server.fetch("/shared", { method: "HEAD" })
						: await server.app.fetch(
								new Request(server.url("/shared"), {
									method: "HEAD",
								}),
							);

					expect([head.status, head.headers.get("x-shared")]).toEqual(
						[202, "1"],
					);
				}

				expect([...shared.headers]).toEqual([["x-shared", "1"]]);
			},
		);

		it.each([false, true])(
			"should clone no Response for the HEAD of content the framework wraps itself, and still copy a raw one (served: %p)",
			async (isServed) => {
				await using server = serveApp(
					new Module()
						.route("GET", "/file", () => ok(Bun.file(FILE)))
						.route("GET", "/blob", () => ok(new Blob(["hello"])))
						.route("GET", "/text", () => ok("hello"))
						.route("GET", "/json", () => ok({ a: 1 }))
						.route("GET", "/bytes", () => ok(new Uint8Array([1])))
						.route("GET", "/stream", () => ok(oneChunkStream()))
						.route("GET", "/staged", (context) => {
							context.response.headers.set("x-staged", "1");

							return ok(Bun.file(FILE));
						})
						.route("GET", "/raw", (context) => {
							context.response.headers.set("x-staged", "1");

							return ok(new Response("hello"));
						}),
				);
				const clone = spyOn(Response.prototype, "clone");

				try {
					const head = async (
						path: `/${string}`,
					): Promise<number> => {
						const response = isServed
							? await server.fetch(path, { method: "HEAD" })
							: await server.app.fetch(
									new Request(server.url(path), {
										method: "HEAD",
									}),
								);

						expect(response.status).toBe(200);

						return clone.mock.calls.length;
					};

					for (const path of [
						"/file",
						"/blob",
						"/text",
						"/json",
						"/bytes",
						"/stream",
						"/staged",
					] as const) {
						expect([path, await head(path)]).toEqual([path, 0]);
					}

					expect(await head("/raw")).toBe(1);
				} finally {
					clone.mockRestore();
				}
			},
		);
	});
});
