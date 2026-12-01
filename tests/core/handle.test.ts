import { describe, expect, expectTypeOf, it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";

import type { Endpoint } from "@/core/compile/router";
import { type AnyContext, Context } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import {
	handle,
	handleUpgrade,
	parseParams,
	respond,
	upgradeRequired,
} from "@/core/handle";
import { type AnyModule, Module } from "@/core/module";
import { ok } from "@/core/reply";
import { LISTEN_SERVERS } from "@/core/servers";
import { bindSocket, UPGRADE } from "@/core/socket";

import { HANDSHAKE } from "../helpers/raw-request";
import { request } from "../helpers/request";
import { appState, serveApp } from "../helpers/serve-app";
import { socketPath } from "../helpers/socket-path";

const FAKE_SERVER = {
	requestIP: () => ({ address: "10.0.0.1", family: "IPv4", port: 1 }),
} as unknown as Bun.Server<unknown>;

const endpointOf = (
	path: `/${string}`,
	url: string,
): { endpoint: Endpoint; match: RegExpExecArray } => {
	const app = new Cudenix(
		new Module().route("GET", path, () => ok("v1")),
	).compile();
	const methodData = appState(app).methods.GET!;

	return {
		endpoint: methodData.endpoints[0]!,
		match: methodData.regexp!.exec(url)!,
	};
};

const routeOf = async (
	module: AnyModule,
	path: `/${string}`,
	init?: RequestInit,
): Promise<string> => {
	const result = await new Cudenix(module).fetch(request(path, init));

	return result.headers.get("x-route") ?? (await result.text());
};

const stage = (context: AnyContext): void => {
	context.response.content = UPGRADE;
};
const upgrading = (upgraded: boolean): Bun.Server<unknown> =>
	({ upgrade: () => upgraded }) as unknown as Bun.Server<unknown>;
const fallbackResponse = (): Response => new Response("fallback");

const chunkedOverLimit = (): ReadableStream<Uint8Array> =>
	new ReadableStream({
		async pull(controller) {
			controller.enqueue(new Uint8Array(512));
			await Bun.sleep(1);
			controller.enqueue(new Uint8Array(4096));
			controller.close();
		},
	});

describe("core/handle", () => {
	describe("parseParams", () => {
		it("should return the params Bun already parsed", () => {
			const { endpoint } = endpointOf("/a/:id", "http://localhost/a/1");
			const params = { id: "native" };
			const native = Object.assign(request("/a/1"), { params });

			expect(parseParams(endpoint, native, undefined)).toBe(params);
		});

		it("should percent-decode a param captured by the regexp", () => {
			const url = "http://localhost/a/x%20y";
			const { endpoint, match } = endpointOf("/a/:id", url);

			expect(parseParams(endpoint, new Request(url), match)).toEqual({
				id: "x y",
			});
		});

		it("should split and decode a rest param", () => {
			const url = "http://localhost/f/a%20b/c";
			const { endpoint, match } = endpointOf("/f/...path", url);

			expect(parseParams(endpoint, new Request(url), match)).toEqual({
				path: ["a b", "c"],
			});
		});

		it("should omit an optional param that is missing", () => {
			const url = "http://localhost/o";
			const { endpoint, match } = endpointOf("/o/:a?", url);

			expect(
				parseParams(endpoint, new Request(url), match),
			).toStrictEqual({});
		});
	});

	describe("respond", () => {
		it("should apply the staged headers and cookies", () => {
			const context = new Context(
				request("/a"),
				undefined,
				"/a",
				undefined,
			);

			context.response.content = ok("v1");
			context.response.headers.set("x-a", "1");
			context.response.cookies.set("session", "s1");

			const result = respond(context);

			expect(result.headers.get("x-a")).toBe("1");
			expect(result.headers.get("set-cookie")).toContain("session=s1");
		});
	});

	describe("handle", () => {
		it("should answer synchronously when the chain is synchronous", async () => {
			const { endpoint } = endpointOf("/a", "http://localhost/a");
			const result = handle(
				endpoint,
				(context: AnyContext): void => {
					context.response.content = ok(context.route);
				},
				request("/a"),
				undefined,
			);

			expect(result).toBeInstanceOf(Response);
			expect(await (result as Response).text()).toBe("/a");
		});

		it("should answer with a promise when the chain suspends", async () => {
			const { endpoint } = endpointOf("/a", "http://localhost/a");
			const result = handle(
				endpoint,
				async (context: AnyContext): Promise<void> => {
					await Promise.resolve();

					context.response.content = ok("later");
				},
				request("/a"),
				undefined,
			);

			expect(result).toBeInstanceOf(Promise);

			const settled = await result;

			expect(await settled.text()).toBe("later");
		});
	});

	describe("failed", () => {
		it("should answer 413 without a log when a route reads raw a chunked body over maxRequestBodySize", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const unix = socketPath();
			const server = new Cudenix(
				new Module().route("POST", "/n", async (context) => {
					const body = await context.request.raw.arrayBuffer();

					return ok(body.byteLength);
				}),
			).listen({ maxRequestBodySize: 1024, unix });

			try {
				const rejected = await fetch("http://localhost/n", {
					body: chunkedOverLimit(),
					method: "POST",
					unix,
				});

				await Bun.sleep(10);
				expect(rejected.status).toBe(413);
				expect(errors).toHaveBeenCalledTimes(0);
			} finally {
				errors.mockRestore();
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should still see Bun reject a chunked body over maxRequestBodySize with a plain Error", async () => {
			const unix = socketPath();
			const seen = Promise.withResolvers<unknown>();
			const server = Bun.serve({
				async fetch(raw) {
					try {
						await raw.arrayBuffer();
					} catch (error) {
						seen.resolve(error);
					}

					return new Response("unreached");
				},
				maxRequestBodySize: 1024,
				unix,
			});

			try {
				const rejected = await fetch("http://localhost/n", {
					body: chunkedOverLimit(),
					method: "POST",
					unix,
				});
				const error = (await seen.promise) as Error;

				expect(rejected.status).toBe(413);
				expect(error.constructor).toBe(Error);
				expect(error.message).toBe(
					"Request body exceeded maxRequestBodySize",
				);
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it.each([
			[
				"the Error Bun rejects an oversized body with",
				new Error("Request body exceeded maxRequestBodySize"),
				413,
				0,
			],
			[
				"an Error whose message only starts the same",
				new Error("Request body exceeded maxRequestBodySize!"),
				500,
				1,
			],
			[
				"a plain object with the same message",
				{ message: "Request body exceeded maxRequestBodySize" },
				500,
				1,
			],
		] as const)(
			"should tell the body limit apart from a handler throwing %s",
			async (_, thrown, status, logs) => {
				const errors = spyOn(console, "error").mockReturnValue(
					undefined,
				);

				try {
					const result = await new Cudenix(
						new Module().route("POST", "/n", () => {
							// oxlint-disable-next-line typescript/only-throw-error -- a plain object carrying the message must not pass for the body limit
							throw thrown;
						}),
					).fetch(
						new Request("http://localhost/n", {
							body: "x",
							method: "POST",
						}),
					);

					expect(result.status).toBe(status);
					expect(await result.text()).toBe("");
					expect(errors).toHaveBeenCalledTimes(logs);
				} finally {
					errors.mockRestore();
				}
			},
		);
	});

	describe("context.route", () => {
		it("should be the declared path in a handler and a middleware", async () => {
			const module = new Module()
				.middleware(async (context, next) => {
					const done = await next();

					context.response.headers.set("x-route", context.route);

					return done;
				})
				.route("GET", "/users/:id", (context) => ok(context.route));

			expect(await routeOf(module, "/users/1")).toBe("/users/:id");
		});

		it("should carry the prefixes of a group and of a used module", async () => {
			const module = new Module()
				.group(
					(group) =>
						group.route("GET", "/x", (context) =>
							ok(context.route),
						),
					{ prefix: "/g" },
				)
				.use(
					new Module({ prefix: "/m" }).route("GET", "/y", (context) =>
						ok(context.route),
					),
				);

			expect(await routeOf(module, "/g/x")).toBe("/g/x");
			expect(await routeOf(module, "/m/y")).toBe("/m/y");
		});

		it("should be the GET path under a derived HEAD", async () => {
			const module = new Module().route("GET", "/a/:id", (context) => {
				context.response.headers.set("x-route", context.route);

				return ok("v1");
			});

			expect(await routeOf(module, "/a/1", { method: "HEAD" })).toBe(
				"/a/:id",
			);
		});

		it("should be the declared path on native and fallback routes", async () => {
			await using server = serveApp(
				new Module()
					.route("GET", "/n/:id", (context) => ok(context.route))
					.route("GET", "/f/...rest", (context) => ok(context.route)),
			);

			const native = await server.fetch("/n/1");
			const fallback = await server.fetch("/f/a/b");

			expect(await native.text()).toBe("/n/:id");
			expect(await fallback.text()).toBe("/f/...rest");
			expect(server.fallbackCalls()).toBe(1);
		});
	});

	describe("context.server", () => {
		it("should be undefined in memory and the injected server otherwise", async () => {
			const app = new Cudenix(
				new Module().route("GET", "/a", (context) =>
					ok(
						context.server?.requestIP(context.request.raw)
							?.address ?? "none",
					),
				),
			);

			const memory = await app.fetch(request("/a"));
			const injected = await app.fetch(request("/a"), FAKE_SERVER);

			expect(await memory.text()).toBe("none");
			expect(await injected.text()).toBe("10.0.0.1");
		});

		it("should serve a reply, a stream and an event stream through a stub server that implements requestIP and timeout, as Bun serves them", async () => {
			const timeouts: number[] = [];
			const stub = {
				requestIP: () => ({
					address: "10.0.0.1",
					family: "IPv4",
					port: 1,
				}),
				timeout: (_request: Request, seconds: number): void => {
					timeouts.push(seconds);
				},
			} as unknown as Bun.Server<unknown>;
			const app = new Cudenix(
				new Module()
					.route("GET", "/ip", (context) =>
						ok(
							context.server?.requestIP(context.request.raw)
								?.address ?? "none",
						),
					)
					.route("GET", "/stream", () =>
						ok(
							(async function* (): AsyncGenerator<string> {
								yield "a;";
								yield "b";
							})(),
						),
					)
					.sse("GET", "/events", async function* () {
						yield { data: 1 };
					}),
			);
			const bodies = [];

			for (const path of ["/ip", "/stream", "/events"] as const) {
				const result = await app.fetch(request(path), stub);

				bodies.push(`${result.status} ${await result.text()}`);
			}

			expect(bodies).toEqual([
				"200 10.0.0.1",
				"200 a;b",
				"200 data: 1\n\nevent: return\ndata: null\n\n",
			]);
			expect(timeouts).toContain(0);
		});
	});

	describe("context.request.raw", () => {
		it("should expose the signal of the request and reflect its abort", async () => {
			const controller = new AbortController();
			const raw = request("/a", { signal: controller.signal });
			const seen: AbortSignal[] = [];
			const app = new Cudenix(
				new Module().route("GET", "/a", (context) => {
					seen.push(context.request.raw.signal);

					return ok("v1");
				}),
			);

			await app.fetch(raw);
			controller.abort();

			expect(seen[0]).toBe(raw.signal);
			expect(seen[0]!.aborted).toBe(true);
		});

		it("should leave the raw body to a handler without a body validator", async () => {
			const app = new Cudenix(
				new Module()
					.route("POST", "/text", async (context) =>
						ok(await context.request.raw.text()),
					)
					.route("POST", "/chunks", async (context) => {
						let size = 0;

						for await (const chunk of context.request.raw
							.body! as ReadableStream<Uint8Array>) {
							size += chunk.byteLength;
						}

						return ok(String(size));
					}),
			);

			const text = await app.fetch(
				request("/text", { body: "raw body", method: "POST" }),
			);
			const chunks = await app.fetch(
				request("/chunks", { body: "x".repeat(1000), method: "POST" }),
			);

			expect(await text.text()).toBe("raw body");
			expect(await chunks.text()).toBe("1000");
		});

		it("should read the URL, host and forwarded protocol from the raw request", async () => {
			const module = new Module().route("GET", "/where", (context) => {
				const { headers, url } = context.request.raw;
				const parsed = new URL(url);

				return ok({
					host: parsed.host,
					path: parsed.pathname,
					protocol:
						headers.get("x-forwarded-proto") ??
						parsed.protocol.slice(0, -1),
				});
			});
			const app = new Cudenix(module);

			const proxied = await app.fetch(
				new Request("http://api.test:8080/where?x=1", {
					headers: { "x-forwarded-proto": "https" },
				}),
			);

			await using server = serveApp(module);

			const direct = await server.fetch("/where");

			expect(await proxied.json()).toEqual({
				host: "api.test:8080",
				path: "/where",
				protocol: "https",
			});
			expect(await direct.json()).toEqual({
				host: `127.0.0.1:${server.port}`,
				path: "/where",
				protocol: "http",
			});
		});

		it("should type the raw request as a Request", () => {
			new Module().route("GET", "/a", (context) => {
				expectTypeOf(context.request.raw).toEqualTypeOf<Request>();

				return ok("v1");
			});
		});
	});

	describe("handleUpgrade", () => {
		const route = bindSocket({}, "GET /a/:id");
		const url = "http://localhost/a/1";

		it("should answer a fresh 426 with the upgrade headers without a fallback", async () => {
			const { endpoint, match } = endpointOf("/a/:id", url);
			const first = upgradeRequired();
			const second = (await handleUpgrade(
				endpoint,
				stage,
				route,
				undefined,
				true,
				request("/a/1", { headers: { upgrade: "h2c" } }),
				undefined,
				match,
			))!;

			expect(first).not.toBe(second);
			expect(second.status).toBe(426);
			expect(second.headers.get("upgrade")).toBe("websocket");
			expect(second.headers.get("connection")).toBe("Upgrade");
		});

		it("should hand a request without upgrade to the fallback", async () => {
			const { endpoint, match } = endpointOf("/a/:id", url);
			const result = await handleUpgrade(
				endpoint,
				stage,
				route,
				fallbackResponse,
				true,
				request("/a/1"),
				undefined,
				match,
			);

			expect(await result!.text()).toBe("fallback");
		});

		it("should not treat an upgrade header without connection upgrade as a handshake", async () => {
			const { endpoint, match } = endpointOf("/a/:id", url);
			const { connection: _connection, ...headers } = HANDSHAKE;
			let runs = 0;
			const call = (
				fallback: Parameters<typeof handleUpgrade>[3],
				connection?: string,
			) =>
				handleUpgrade(
					endpoint,
					() => {
						runs++;
					},
					route,
					fallback,
					true,
					request("/a/1", {
						headers:
							connection === undefined
								? headers
								: { ...headers, connection },
					}),
					upgrading(true),
					match,
				);

			const fallback = await call(fallbackResponse);
			const required = await call(undefined, "keep-alive");

			expect(await fallback!.text()).toBe("fallback");
			expect(required!.status).toBe(426);
			expect(required!.headers.get("connection")).toBe("Upgrade");
			expect(runs).toBe(0);
		});

		it("should answer 404 to an unsafe rest param", async () => {
			const rest = "http://localhost/f/a%2Fb";
			const { endpoint, match } = endpointOf("/f/...rest", rest);
			const result = await handleUpgrade(
				endpoint,
				stage,
				route,
				undefined,
				true,
				new Request(rest, { headers: HANDSHAKE }),
				upgrading(true),
				match,
			);

			expect(result!.status).toBe(404);
		});

		it("should upgrade when served and answer 400 when Bun refuses", async () => {
			const { endpoint, match } = endpointOf("/a/:id", url);
			const call = (
				served: boolean,
				server: Bun.Server<unknown>,
				run: (context: AnyContext) => Promise<void> | void = stage,
			) =>
				handleUpgrade(
					endpoint,
					run,
					route,
					undefined,
					served,
					request("/a/1", { headers: HANDSHAKE }),
					server,
					match,
				);

			const upgraded = await call(true, upgrading(true));
			const refused = await call(true, upgrading(false));
			const asynchronous = await call(
				true,
				upgrading(true),
				async (context) => {
					await Promise.resolve();
					stage(context);
				},
			);
			const replaced = await call(true, upgrading(true), (context) => {
				context.response.content = ok("replaced");
			});

			expect(upgraded).toBeUndefined();
			expect(refused!.status).toBe(400);
			expect(await refused!.text()).toBe("");
			expect(asynchronous).toBeUndefined();
			expect(await replaced!.text()).toBe("replaced");
		});

		it("should answer 426 in memory without a server or with the server of listen", async () => {
			const { endpoint, match } = endpointOf("/a/:id", url);
			const listened = upgrading(true);
			const call = (server: Bun.Server<unknown> | undefined) =>
				handleUpgrade(
					endpoint,
					stage,
					route,
					undefined,
					false,
					request("/a/1", { headers: HANDSHAKE }),
					server,
					match,
				);

			LISTEN_SERVERS.set(listened, 10);

			for (const result of [
				await call(undefined),
				await call(listened),
			]) {
				expect(result!.status).toBe(426);
				expect(result!.headers.get("upgrade")).toBe("websocket");
			}
		});

		it("should answer 500 and log in memory with a server that listen did not create", async () => {
			const { endpoint, match } = endpointOf("/a/:id", url);
			const logged: unknown[] = [];
			const spy = spyOn(console, "error").mockImplementation(
				(value: unknown) => {
					logged.push(value);
				},
			);

			try {
				const result = await handleUpgrade(
					endpoint,
					stage,
					route,
					undefined,
					false,
					request("/a/1", { headers: HANDSHAKE }),
					upgrading(true),
					match,
				);

				expect(result!.status).toBe(500);
				expect(await result!.text()).toBe("");
				expect(logged).toEqual([
					new Error(
						'websocket route "GET /a/:id" needs app.listen(): Bun.serve({ fetch: app.fetch }) cannot upgrade',
					),
				]);
			} finally {
				spy.mockRestore();
			}
		});
	});
});
