import { describe, expect, it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";

import { Cudenix, type ListenOptions } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";

import { openRawConnection } from "../helpers/raw-connection";
import { serveApp, type ServedApp } from "../helpers/serve-app";
import { socketPath } from "../helpers/socket-path";
import { TLS } from "../helpers/tls";

const ROUTES: [string, `/${string}`, string, number][] = [
	["native", "/n", "/n", 0],
	["fallback", "/f/x", "/f/...rest", 1],
];

const inspect = new Module()
	.route("GET", "/n", (context) =>
		ok({ address: context.server?.requestIP(context.request.raw), route: context.route }),
	)
	.route("GET", "/f/...rest", (context) =>
		ok({ address: context.server?.requestIP(context.request.raw), route: context.route }),
	);

const read = async (pending: Promise<Response>): Promise<string> => {
	const result = await pending;

	return result.text();
};

const recordServers = (seen: (Bun.Server<unknown> | undefined)[]) =>
	new Module()
		.route("GET", "/n", (context) => {
			seen.push(context.server);

			return ok("n");
		})
		.route("GET", "/f/...rest", (context) => {
			seen.push(context.server);

			return ok("f");
		});

const MEBIBYTE = 1_048_576;

const closeCode = (unix: string, message: string): Promise<{ code: number; echoed: number }> => {
	const { promise, resolve } = Promise.withResolvers<{ code: number; echoed: number }>();
	const client = new WebSocket(`ws+unix://${unix}:/w`);

	let echoed = 0;

	client.addEventListener("open", () => {
		client.send(message);
	});
	client.addEventListener("message", (event) => {
		echoed = JSON.parse(String(event.data)) as number;
		client.close(1000);
	});
	client.addEventListener("close", (event) => {
		resolve({ code: event.code, echoed });
	});

	return promise;
};

const wildcardModule = () =>
	new Module()
		.route("GET", "/static", ok("static"))
		.route("GET", "/u/:id", (context) => ok(`user ${context.request.params.id}`))
		.route("GET", "/files/...path", (context) =>
			ok(`files ${context.request.params.path.join("|")}`),
		)
		.route("GET", "/opt/:id?", (context) => ok(`opt ${context.request.params.id}`))
		.route("GET", "/docs/...page?", () => ok("docs"))
		.route("GET", "/café/:id", () => ok("café"))
		.route("GET", '/a"b', () => ok("quote"))
		.route("GET", "/opens/:day/09:30", (context) => ok(`opens ${context.request.params.day}`))
		.route("OPTIONS", "/only-options", () => ok("options"))
		.route("POST", "/only-post", () => ok("post"));

const WILDCARD_TARGETS = [
	["GET", "/static"],
	["HEAD", "/static"],
	["POST", "/static"],
	["GET", "/u/7"],
	["DELETE", "/u/7"],
	["OPTIONS", "/u/7"],
	["GET", "/files/a/b"],
	["GET", "/opt"],
	["GET", "/opt/1"],
	["GET", "/docs"],
	["GET", "/docs/x/y"],
	["GET", "/caf%C3%A9/1"],
	["GET", "/caf%c3%a9/1"],
	["GET", "/a%22b"],
	["GET", "/opens/mon/09:30"],
	["GET", "/only-options"],
	["POST", "/only-options"],
	["OPTIONS", "/only-options"],
	["GET", "/only-post"],
	["OPTIONS", "/only-post"],
	["POST", "/only-post"],
] as const;

const expectParity = async (
	server: ServedApp,
	targets: readonly (readonly [string, `/${string}`])[],
): Promise<void> => {
	for (const [method, path] of targets) {
		const live = await server.fetch(path, { method });
		const direct = await server.app.fetch(new Request(server.url(path), { method }));

		expect({
			allow: live.headers.get("allow"),
			body: await live.text(),
			method,
			path,
			status: live.status,
		}).toEqual({
			allow: direct.headers.get("allow"),
			body: await direct.text(),
			method,
			path,
			status: direct.status,
		});
	}
};

const rawStatusAndBody = async (
	address: number | string,
	method: string,
	target: string,
): Promise<string> => {
	const { promise, resolve } = Promise.withResolvers<string>();

	let received = "";

	const socket: Bun.SocketHandler = {
		close() {
			resolve(received);
		},
		data(_, chunk) {
			received += chunk.toString();
		},
		open(opened) {
			opened.write(
				`${method} ${target} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n`,
			);
		},
	};

	await (typeof address === "number"
		? Bun.connect({ hostname: "127.0.0.1", port: address, socket })
		: Bun.connect({ socket, unix: address }));

	const raw = await promise;

	if (raw === "") {
		return "closed";
	}

	const separator = raw.indexOf("\r\n\r\n");

	return `${raw.split(" ", 2)[1]} ${raw.slice(separator + 4)}`;
};

const keyShape = (key: string): string => key.replaceAll(/\/:[^/]+/gu, "/:");

const answerOf = (raw: string): string => (raw.startsWith("200 ") ? raw.slice(4) : "none");

const nineMethods = (body: string): Record<string, () => Response> =>
	Object.fromEntries(
		["CONNECT", "DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT", "TRACE"].map(
			(method) => [method, () => new Response(body)],
		),
	);

describe("core/cudenix server", () => {
	describe("tls", () => {
		it.each(ROUTES)(
			"should serve a %s route over TLS",
			async (_, path, route, fallbackCalls) => {
				await using server = serveApp(inspect, { listen: { tls: TLS } });

				const result = await fetch(`https://127.0.0.1:${server.port}${path}`, {
					tls: { rejectUnauthorized: false },
				});

				expect(result.status).toBe(200);
				expect(await result.json()).toMatchObject({ route });
				expect(server.fallbackCalls()).toBe(fallbackCalls);
			},
		);
	});

	describe("unix", () => {
		it.each(ROUTES)(
			"should serve a %s route over a unix socket without a client address",
			async (_, path, route, fallbackCalls) => {
				const unix = socketPath();

				try {
					await using server = serveApp(inspect, { listen: { unix } });

					const result = await fetch(`http://localhost${path}`, { unix });

					expect(result.status).toBe(200);
					expect(await result.json()).toEqual({ address: null, route });
					expect(server.fallbackCalls()).toBe(fallbackCalls);
				} finally {
					await rm(unix, { force: true });
				}
			},
		);
	});

	describe("idle timeout of event streams over a unix socket", () => {
		const streams = new Module().sse("GET", "/events", async function* () {
			yield { data: 1 };
		});

		it.each([
			["idleTimeout 0 with an event stream", streams, 0, true],
			["idleTimeout 1 with an event stream", streams, 1, true],
			["idleTimeout 4 with an event stream", streams, 4, true],
			["idleTimeout 5 with an event stream", streams, 5, true],
			["idleTimeout 10 with an event stream", streams, 10, true],
			["the default idleTimeout with an event stream", streams, undefined, true],
			["idleTimeout 1 without an event stream", inspect, 1, true],
			["idleTimeout 1 over TCP with an event stream", streams, 1, false],
		] as const)("should listen with %s", async (_, module, idleTimeout, unix) => {
			const path = socketPath();
			const app = new Cudenix(module);

			try {
				const server = app.listen(
					unix
						? { idleTimeout, unix: path }
						: { hostname: "127.0.0.1", idleTimeout, port: 0 },
				);

				expect(app.server).toBe(server);

				await server.stop(true);
			} finally {
				await rm(path, { force: true });
			}
		});

		it("should listen with idleTimeout 1 and an event stream on an empty unix path, which Bun serves over TCP", async () => {
			const app = new Cudenix(streams);
			const server = app.listen({
				hostname: "127.0.0.1",
				idleTimeout: 1,
				port: 0,
				unix: "",
			} as never);

			try {
				expect(server.url.protocol).toBe("http:");
				expect(app.server).toBe(server);
			} finally {
				await server.stop(true);
			}
		});
	});

	describe("tcp", () => {
		it.each(ROUTES)(
			"should expose the client address on a %s route",
			async (_, path, route, fallbackCalls) => {
				await using server = serveApp(inspect, { listen: { hostname: "127.0.0.1" } });

				const result = await fetch(`http://127.0.0.1:${server.port}${path}`);

				expect(result.status).toBe(200);
				expect(await result.json()).toMatchObject({
					address: { address: "127.0.0.1", family: "IPv4" },
					route,
				});
				expect(server.fallbackCalls()).toBe(fallbackCalls);
			},
		);

		it("should bind the given hostname on an ephemeral port", async () => {
			const app = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const server = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				expect(server.hostname).toBe("127.0.0.1");
				expect(server.port).toBeGreaterThan(0);

				const result = await fetch(`http://127.0.0.1:${server.port}/n`);

				expect(await result.text()).toBe("n");
			} finally {
				await server.stop(true);
			}
		});

		it("should reject a body over maxRequestBodySize with 413", async () => {
			let runs = 0;

			await using server = serveApp(
				new Module().route("POST", "/n", async (context) => {
					runs++;

					return ok(await context.request.raw.text());
				}),
				{ listen: { maxRequestBodySize: 4 } },
			);

			const rejected = await server.fetch("/n", { body: "v1v2v3", method: "POST" });
			const accepted = await server.fetch("/n", { body: "v1v2", method: "POST" });

			expect(rejected.status).toBe(413);
			expect(accepted.status).toBe(200);
			expect(await accepted.text()).toBe("v1v2");
			expect(runs).toBe(1);
		});
	});

	describe("stop", () => {
		it("should drain an in-flight request before stopping", async () => {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const app = new Cudenix(
				new Module().route("GET", "/n", async () => {
					entered.resolve();

					await release.promise;

					return ok("drained");
				}),
			);
			const server = app.listen({ hostname: "127.0.0.1", port: 0 });

			let stopped = false;

			try {
				const pending = fetch(`http://127.0.0.1:${server.port}/n`);

				await entered.promise;

				const stop = async (): Promise<void> => {
					await server.stop();

					stopped = true;
				};
				const stopping = stop();

				expect(server.pendingRequests).toBe(1);
				expect(stopped).toBe(false);

				release.resolve();

				const result = await pending;

				expect(result.status).toBe(200);
				expect(await result.text()).toBe("drained");

				await stopping;

				expect(stopped).toBe(true);
				expect(server.pendingRequests).toBe(0);
			} finally {
				release.resolve();

				await server.stop(true);
			}
		});

		it("should stop the server when a using declaration disposes it", async () => {
			const app = new Cudenix(new Module().route("GET", "/n", ok("n")));

			let port: number;

			{
				using server = app.listen({ hostname: "127.0.0.1", port: 0 });

				port = server.port!;

				expect(await read(fetch(`http://127.0.0.1:${port}/n`))).toBe("n");
			}

			expect(await Promise.allSettled([fetch(`http://127.0.0.1:${port}/n`)])).toMatchObject([
				{ status: "rejected" },
			]);
		});

		it("should listen again on a new port after stop", async () => {
			const app = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const first = app.listen({ hostname: "127.0.0.1", port: 0 });

			await first.stop(true);

			const second = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				expect(app.server).toBe(second);
				expect(await read(fetch(`http://127.0.0.1:${second.port}/n`))).toBe("n");
			} finally {
				await second.stop(true);
			}
		});

		it("should listen again on the same unix socket after stop", async () => {
			const app = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const unix = socketPath();

			try {
				await app.listen({ unix }).stop(true);

				const second = app.listen({ unix });

				try {
					expect(app.server).toBe(second);
					expect(await read(fetch("http://localhost/n", { unix }))).toBe("n");
				} finally {
					await second.stop(true);
				}
			} finally {
				await rm(unix, { force: true });
			}
		});
	});

	describe("multiple listens", () => {
		it("should give each request the server it arrived on across two ports", async () => {
			const seen: (Bun.Server<unknown> | undefined)[] = [];
			const app = new Cudenix(recordServers(seen));
			const first = app.listen({ hostname: "127.0.0.1", port: 0 });
			const second = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				for (const server of [first, second]) {
					for (const path of ["/n", "/f/x"]) {
						await fetch(`http://127.0.0.1:${server.port}${path}`);
					}
				}

				expect(first.port).not.toBe(second.port);
				expect(seen).toHaveLength(4);
				expect(seen[0]).toBe(first);
				expect(seen[1]).toBe(first);
				expect(seen[2]).toBe(second);
				expect(seen[3]).toBe(second);
				expect(app.server).toBe(second);
			} finally {
				await first.stop(true);
				await second.stop(true);
			}
		});

		it("should give each request the server it arrived on across TCP and a unix socket", async () => {
			const seen: (Bun.Server<unknown> | undefined)[] = [];
			const app = new Cudenix(recordServers(seen));
			const unix = socketPath();
			const tcp = app.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				const socket = app.listen({ unix });

				try {
					for (const path of ["/n", "/f/x"]) {
						await fetch(`http://127.0.0.1:${tcp.port}${path}`);
						await fetch(`http://localhost${path}`, { unix });
					}

					expect(seen).toHaveLength(4);
					expect(seen[0]).toBe(tcp);
					expect(seen[1]).toBe(socket);
					expect(seen[2]).toBe(tcp);
					expect(seen[3]).toBe(socket);
					expect(app.server).toBe(socket);
				} finally {
					await socket.stop(true);
				}
			} finally {
				await tcp.stop(true);
				await rm(unix, { force: true });
			}
		});
	});

	describe("routes", () => {
		it("should serve the listen routes next to the compiled ones", async () => {
			await using server = serveApp(
				new Module().route("GET", "/n", ok("n")).route("GET", "/f/...rest", () => ok("f")),
				{ listen: { routes: { "/h": new Response("h"), "/x": new Response("x") } } },
			);

			const texts: string[] = [];

			for (const path of ["/x", "/h", "/n", "/f/y"] as const) {
				texts.push(await read(server.fetch(path)));
			}

			expect(texts).toEqual(["x", "h", "n", "f"]);

			const missing = await server.fetch("/z");

			expect(missing.status).toBe(404);
		});

		it.each([
			["a handler", () => new Response("h")],
			["a method map", { GET: () => new Response("h") }],
			["an empty method map", {}],
		] as const)(
			"should throw on a listen route given as %s without starting a server",
			(_, value) => {
				const serve = spyOn(Bun, "serve");
				const app = new Cudenix(new Module().route("GET", "/n", ok("n")));

				try {
					expect(() =>
						app.listen({
							hostname: "127.0.0.1",
							port: 0,
							routes: { "/h": value as unknown as Response },
						}),
					).toThrow(
						new TypeError(
							'listen route "/h" must be a static value: declare a handler with route()',
						),
					);
					expect(serve).toHaveBeenCalledTimes(0);
					expect(app.server).toBeUndefined();
				} finally {
					serve.mockRestore();
				}
			},
		);

		it("should throw on a listen route that collides with a compiled route without starting a server", () => {
			const serve = spyOn(Bun, "serve");
			const app = new Cudenix(new Module().route("GET", "/n", ok("n")));

			try {
				expect(() =>
					app.listen({
						hostname: "127.0.0.1",
						port: 0,
						routes: { "/n": new Response("x") },
					}),
				).toThrow('listen route "/n" collides with a compiled route');
				expect(serve).toHaveBeenCalledTimes(0);
				expect(app.server).toBeUndefined();
			} finally {
				serve.mockRestore();
			}
		});
	});

	describe("defaults", () => {
		it("should refuse a second listen on a port in use", async () => {
			const first = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const second = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const server = first.listen({ hostname: "127.0.0.1", port: 0 });

			try {
				expect(() =>
					second.listen({ hostname: "127.0.0.1", port: server.port! }),
				).toThrow();
				expect(second.server).toBeUndefined();
			} finally {
				await server.stop(true);
			}
		});

		it("should refuse a second listen on a port in use with an empty unix path, which Bun serves over TCP", async () => {
			const first = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const second = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const server = first.listen({ hostname: "127.0.0.1", port: 0, unix: "" } as never);

			try {
				expect(server.url.protocol).toBe("http:");
				expect(() =>
					second.listen({ hostname: "127.0.0.1", port: server.port!, unix: "" } as never),
				).toThrow();
				expect(second.server).toBeUndefined();
			} finally {
				await server.stop(true);
			}
		});

		it("should share a port when reusePort is asked for", async () => {
			const first = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const second = new Cudenix(new Module().route("GET", "/n", ok("n")));
			const server = first.listen({ hostname: "127.0.0.1", port: 0, reusePort: true });

			try {
				const shared = second.listen({
					hostname: "127.0.0.1",
					port: server.port!,
					reusePort: true,
				});

				expect(shared.port).toBe(server.port);

				await shared.stop(true);
			} finally {
				await server.stop(true);
			}
		});

		it("should still see Bun share a port in use when development is false", async () => {
			const options = { development: false, fetch: () => new Response("x") } as const;
			const first = Bun.serve({ ...options, hostname: "127.0.0.1", port: 0 });

			try {
				const second = Bun.serve({ ...options, hostname: "127.0.0.1", port: first.port! });

				expect(second.port).toBe(first.port);

				await second.stop(true);
			} finally {
				await first.stop(true);
			}
		});

		it.each([
			[undefined, MEBIBYTE, 200],
			[undefined, MEBIBYTE + 1, 413],
			[2 * MEBIBYTE, MEBIBYTE + 1, 200],
		] as const)(
			"should apply a body limit of %p to a body of %p bytes with %p",
			async (maxRequestBodySize, size, status) => {
				const unix = socketPath();

				try {
					await using server = serveApp(
						new Module().route("POST", "/n", async (context) => {
							const body = await context.request.raw.arrayBuffer();

							return ok(body.byteLength);
						}),
						{
							listen:
								maxRequestBodySize === undefined
									? { unix }
									: { maxRequestBodySize, unix },
						},
					);

					const result = await fetch("http://localhost/n", {
						body: new Uint8Array(size),
						method: "POST",
						unix,
					});

					expect(result.status).toBe(status);
					expect(server.port).toBeUndefined();
				} finally {
					await rm(unix, { force: true });
				}
			},
		);

		it.each([
			[undefined, MEBIBYTE, 1000],
			[undefined, MEBIBYTE + 1, 1009],
			[2 * MEBIBYTE, MEBIBYTE + 1, 1000],
		] as const)(
			"should apply a message limit of %p to a message of %p bytes with close code %p",
			async (maxPayloadLength, size, code) => {
				const unix = socketPath();

				try {
					await using server = serveApp(
						new Module().ws("/w", {
							message(socket, message) {
								socket.send(String(message).length);
							},
						}),
						{
							listen:
								maxPayloadLength === undefined
									? { unix }
									: { unix, websocket: { maxPayloadLength } },
						},
					);

					const closed = await closeCode(unix, JSON.stringify("x".repeat(size - 2)));

					expect(server.port).toBeUndefined();
					expect(closed.code).toBe(code);
					expect(closed.echoed).toBe(code === 1000 ? size - 2 : 0);
				} finally {
					await rm(unix, { force: true });
				}
			},
		);
	});

	describe("listen routes with wildcards", () => {
		it("should hand a request without a valid Host to the listen key that outranks the compiled route", async () => {
			const unix = socketPath();
			const app = new Cudenix(
				new Module().route("GET", "/api/...rest", (context) =>
					ok(`compiled ${context.request.params.rest.join("|")}`),
				),
			);
			const server = app.listen({ routes: { "/api/:x": new Response("listen") }, unix });
			const connection = await openRawConnection(unix);

			try {
				for (const [host, target, body] of [
					["localhost", "/api/foo", "listen"],
					["", "/api/foo", "listen"],
					["localhost/x", "/api/foo", "listen"],
					["a b", "/api/foo", "listen"],
					["", "/api/foo/bar", "compiled foo|bar"],
				] as const) {
					const { body: received } = await connection.send(
						`GET ${target} HTTP/1.1\r\nHost: ${host}\r\n\r\n`,
					);

					expect({ body: new TextDecoder().decode(received), host, target }).toEqual({
						body,
						host,
						target,
					});
				}
			} finally {
				connection.close();
				await server.stop(true);
			}
		});

		it.each([["a static Response", new Response("spa")]] as const)(
			'should keep the compiled routes ahead of "/*" given as %s',
			async (_, spa) => {
				await using server = serveApp(wildcardModule(), {
					listen: { routes: { "/*": spa } },
				});

				await expectParity(server, WILDCARD_TARGETS);

				for (const path of [
					"/nope",
					"/u",
					"/files",
					"/static/x",
					"/opens/mon/10:00",
				] as const) {
					const live = await server.fetch(path);

					expect({ body: await live.text(), path }).toEqual({ body: "spa", path });
				}
			},
		);

		it("should answer a method Bun cannot route under a compiled catch-all next to listen routes", async () => {
			const unix = socketPath();

			try {
				await using server = serveApp(
					new Module().route("GET", "/...path?", (context) =>
						ok(`any ${context.request.params.path?.join("|")}`),
					),
					{ listen: { routes: { "/x": new Response("x") }, unix } },
				);

				expect(server.port).toBeUndefined();
				expect(await rawStatusAndBody(unix, "PURGE", "/y")).toBe("405 ");
				expect(await rawStatusAndBody(unix, "GET", "/y/z")).toBe("200 any y|z");
				expect(await rawStatusAndBody(unix, "GET", "/x")).toBe("200 x");
			} finally {
				await rm(unix, { force: true });
			}
		});

		it("should rank a wildcard listen route ahead of a compiled catch-all, as Bun does", async () => {
			const unix = socketPath();

			try {
				await using server = serveApp(
					new Module().route("GET", "/...path?", (context) =>
						ok(`any ${context.request.params.path?.join("|")}`),
					),
					{ listen: { routes: { "/api/*": new Response("api") }, unix } },
				);

				expect(server.port).toBeUndefined();
				expect(await rawStatusAndBody(unix, "GET", "/y")).toBe("200 any y");
				expect(await rawStatusAndBody(unix, "GET", "/api/z")).toBe("200 api");
				expect(await rawStatusAndBody(unix, "POST", "/api/z")).toBe("200 api");
			} finally {
				await rm(unix, { force: true });
			}
		});

		it.each([
			["/09:30", "09:30"],
			["/v1/:id/books:batchGet", "books:batchGet"],
		] as const)(
			"should serve the compiled route %p, whose colon Bun reads literally, next to listen routes",
			async (path, segment) => {
				const target = path.replace(":id", "7");

				await using server = serveApp(
					new Module()
						.route("GET", path as "/x", ok("compiled"))
						.route("GET", "/v1/:id", ok("parent")),
					{ listen: { routes: { "/x": new Response("x") } } },
				);

				await expectParity(server, [
					["PURGE", target as "/x"],
					["DELETE", target as "/x"],
				]);

				const compiled = await server.fetch(target as "/x");
				const other = await server.fetch(target.replace(segment, "other") as "/x");
				const declared = await server.fetch("/x");

				expect(await compiled.text()).toBe("compiled");
				expect(other.status).toBe(404);
				expect(await declared.text()).toBe("x");
			},
		);

		it.each([["/*draft", "*draft"]] as const)(
			"should serve the compiled route %p, whose segment Bun reads as a pattern, next to listen routes",
			async (path, segment) => {
				const target = path.replace(":id", "7");

				await using server = serveApp(
					new Module()
						.route("GET", path as "/x", ok("compiled"))
						.route("GET", "/v1/:id", ok("parent")),
					{ listen: { routes: { "/x": new Response("x") } } },
				);

				await expectParity(server, [
					["PURGE", target as "/x"],
					["DELETE", target as "/x"],
				]);

				const compiled = await server.fetch(target as "/x");
				const other = await server.fetch(target.replace(segment, "other") as "/x");
				const declared = await server.fetch("/x");

				expect(await compiled.text()).toBe("compiled");
				expect(other.status).toBe(404);
				expect(await declared.text()).toBe("x");
			},
		);

		it.each([
			["/09:30", "/09:30", "/09:31"],
			["/v1/:id/books:batchGet", "/v1/7/books:batchGet", "/v1/7/books:other"],
		] as const)(
			'should serve "/*" next to the compiled route %p, whose literal key covers it',
			async (path, target, other) => {
				await using server = serveApp(
					new Module().route("GET", path as "/x", ok("compiled")),
					{ listen: { routes: { "/*": new Response("spa") } } },
				);

				await expectParity(server, [
					["GET", target],
					["HEAD", target],
					["DELETE", target],
				]);

				for (const [url, body] of [
					[target, "compiled"],
					[other, "spa"],
					["/nope", "spa"],
				] as const) {
					const live = await server.fetch(url);

					expect({ body: await live.text(), url }).toEqual({ body, url });
				}
			},
		);

		it.each([["/*draft", "*draft"]] as const)(
			'should throw when "/*" leaves no key to cover the compiled route %p',
			(path, segment) => {
				const app = new Cudenix(new Module().route("GET", path as "/x", ok("compiled")));

				expect(() =>
					app.listen({
						hostname: "127.0.0.1",
						port: 0,
						routes: { "/*": new Response("spa") },
					}),
				).toThrow(
					`listen routes cannot cover the compiled route "${path}": Bun reads its segment "${segment}" as a pattern`,
				);
				expect(app.server).toBeUndefined();
			},
		);

		it.each([
			["a static Response", new Response("x")],
			["a file", Bun.file(import.meta.path)],
		] as const)(
			"should throw on a listen route that renames the param of a compiled route, given as %s",
			(_, value) => {
				const serve = spyOn(Bun, "serve");
				const app = new Cudenix(new Module().route("GET", "/users/:id", ok("user")));

				try {
					expect(() =>
						app.listen({
							hostname: "127.0.0.1",
							port: 0,
							routes: { "/users/:uid": value },
						}),
					).toThrow('listen route "/users/:uid" collides with a compiled route');
					expect(serve).toHaveBeenCalledTimes(0);
				} finally {
					serve.mockRestore();
				}
			},
		);

		it("should leave the HEAD of a static GET to Bun next to listen routes", async () => {
			await using server = serveApp(new Module().route("GET", "/static", ok("static")), {
				listen: { routes: { "/*": new Response("spa") } },
			});

			const get = await server.fetch("/static");
			const head = await server.fetch("/static", { method: "HEAD" });

			await get.arrayBuffer();

			expect(head.status).toBe(200);
			expect(head.headers.get("content-length")).toBe("6");
			expect(head.headers.get("etag")).toBe(get.headers.get("etag"));
			expect(head.headers.get("etag")).not.toBeNull();
		});

		it("should throw when a wildcard listen route could shadow a method Bun cannot route", () => {
			const app = new Cudenix(new Module().route("PURGE", "/a", ok("a")));

			expect(() =>
				app.listen({
					hostname: "127.0.0.1",
					port: 0,
					routes: { "/*": new Response("spa") },
				}),
			).toThrow(
				'listen route "/*" can shadow the compiled route "PURGE /a", whose method Bun cannot route',
			);
			expect(app.server).toBeUndefined();
		});

		it("should serve a method Bun cannot route next to static listen routes", async () => {
			await using server = serveApp(new Module().route("PURGE", "/a", ok("purged")), {
				listen: { routes: { "/b": new Response("b") } },
			});

			const purged = await server.fetch("/a", { method: "PURGE" });
			const other = await server.fetch("/b");

			expect(await purged.text()).toBe("purged");
			expect(await other.text()).toBe("b");
		});

		it("should throw when a listen route takes the key that covers a compiled route", () => {
			const app = new Cudenix(new Module().route("GET", "/files/...path", ok("files")));

			expect(() =>
				app.listen({
					hostname: "127.0.0.1",
					port: 0,
					routes: { "/files/*": new Response("x") },
				}),
			).toThrow('listen route "/files/*" collides with a compiled route');
		});
	});

	describe("Bun routes", () => {
		it.each([
			[["/files/:dir/*", "/files/static/*"], "/files/static/a.png", "/files/static/*"],
			[["/files/:dir/*", "/files/static/*"], "/files/other/a", "/files/:dir/*"],
			[["/:dir/*", "/files/*"], "/files/static/a.png", "/files/*"],
			[["/a/*", "/:x/b"], "/a/b", "/a/*"],
			[["/a/*", "/:x/b"], "/c/b", "/:x/b"],
			[["/a/*", "/a/:x"], "/a/b", "/a/:x"],
			[["/a/*", "/a/:x"], "/a/b/c", "/a/*"],
			[["/a/*", "/a/b/*"], "/a/b/c", "/a/b/*"],
			[["/a/*", "/a/b"], "/a/b", "/a/b"],
			[["/:x/:y", "/a/*"], "/a/b", "/a/*"],
			[["/:x/c", "/a/:y"], "/a/c", "/a/:y"],
			[["/a/:x/c/d", "/a/b/*"], "/a/b/c/d", "/a/b/*"],
			[["/a/:x/c/d", "/a/b/:y"], "/a/b/c/d", "/a/:x/c/d"],
			[["/a/x", "/:y/b"], "/a/b", "/:y/b"],
			[["/*", "/:x"], "/a", "/:x"],
			[["/:p/*", "/*"], "/a", "/*"],
			[["/files/*", "/files"], "/files", "/files"],
			[["/files/*", "/files"], "/files/", "/files/*"],
		] as const)(
			"should still rank the keys %j for %p by their first segment of another kind, a literal before a param before a wildcard",
			async (keys, target, winner) => {
				for (const order of [keys, keys.toReversed()]) {
					const unix = socketPath();
					const server = Bun.serve({
						development: false,
						fetch: () => new Response("fetch"),
						routes: Object.fromEntries(
							order.map((key) => [key, () => new Response(key)]),
						),
						unix,
					});

					try {
						expect(await rawStatusAndBody(unix, "GET", target)).toBe(`200 ${winner}`);
					} finally {
						await server.stop(true);
						await rm(unix, { force: true });
					}
				}
			},
		);

		it("should still hand a method outside its nine to a wildcard Response, past the keys that declare the nine", async () => {
			const unix = socketPath();
			const server = Bun.serve({
				development: false,
				fetch: () => new Response("fetch"),
				routes: {
					"/*": new Response("spa"),
					"/api/:id": nineMethods("api"),
					"/only": { OPTIONS: () => new Response("only") },
				},
				unix,
			});

			try {
				expect(await rawStatusAndBody(unix, "PURGE", "/api/1")).toBe("200 spa");
				expect(await rawStatusAndBody(unix, "GET", "/only")).toBe("200 spa");
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it('should see Bun hand fetch a method outside its nine that reaches a method map under "/*", and answer a method it does not know with 501', async () => {
			const unix = socketPath();
			const server = Bun.serve({
				development: false,
				fetch: (request) => new Response(`fetch ${request.method}`),
				routes: { "/*": { GET: () => new Response("spa") } },
				unix,
			});

			try {
				expect(await rawStatusAndBody(unix, "PURGE", "/x")).toBe("200 fetch PURGE");
				expect(await rawStatusAndBody(unix, "PROPFIND", "/x")).toBe("200 fetch PROPFIND");
				expect(await rawStatusAndBody(unix, "POST", "/x")).toBe("200 fetch POST");
				expect(await rawStatusAndBody(unix, "GET", "/x")).toBe("200 spa");
				expect(await rawStatusAndBody(unix, "FOO", "/x")).toBe("501 ");
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should still match a trailing slash and an empty segment with a wildcard", async () => {
			const unix = socketPath();
			const server = Bun.serve({
				development: false,
				fetch: () => new Response("fetch"),
				routes: { "/files/*": new Response("files") },
				unix,
			});

			try {
				expect(await rawStatusAndBody(unix, "GET", "/files/")).toBe("200 files");
				expect(await rawStatusAndBody(unix, "GET", "/files//a")).toBe("200 files");
				expect(await rawStatusAndBody(unix, "GET", "/files/a/")).toBe("200 files");
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should still match the raw target, without dot segments removed or escapes of another case", async () => {
			const unix = socketPath();
			const server = Bun.serve({
				development: false,
				fetch: () => new Response("fetch"),
				routes: {
					"/*": new Response("spa"),
					"/caf%C3%A9": new Response("cafe"),
					"/static": new Response("static"),
				},
				unix,
			});

			try {
				expect(await rawStatusAndBody(unix, "GET", "/x/../static")).toBe("200 spa");
				expect(await rawStatusAndBody(unix, "GET", "/caf%c3%a9")).toBe("200 spa");
				expect(await rawStatusAndBody(unix, "GET", "/caf%C3%A9")).toBe("200 cafe");
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});
	});

	describe("event streams", () => {
		it.each([
			["suspended in a yield", false],
			["waiting for the request signal", true],
		] as const)(
			"should abort the signal and run the finally of a generator %s on stop(true)",
			async (_, waits) => {
				const aborted = Promise.withResolvers<void>();
				const cleaned = Promise.withResolvers<void>();
				const started = Promise.withResolvers<void>();
				const app = new Cudenix(
					new Module().sse("GET", "/events", async function* ({ request }) {
						const { signal } = request.raw;

						const abort = Promise.withResolvers<void>();

						signal.addEventListener("abort", () => {
							aborted.resolve();
							abort.resolve();
						});

						try {
							if (waits) {
								yield { data: 0 };

								started.resolve();

								await abort.promise;
							}

							for (let i = 0; ; i++) {
								yield { data: i };

								started.resolve();

								await Bun.sleep(5);
							}
						} finally {
							cleaned.resolve();
						}
					}),
				);
				const server = app.listen({ hostname: "127.0.0.1", port: 0 });
				const result = await fetch(`http://127.0.0.1:${server.port}/events`);
				const reader = result.body!.getReader();

				await reader.read();

				await started.promise;

				await server.stop(true);
				await aborted.promise;
				await cleaned.promise;
			},
		);

		it("should disable the idle timeout of the request before the first next", async () => {
			const order: string[] = [];
			const request = new Request("http://localhost/events");
			const fakeServer = {
				timeout(target: Request, seconds: number): void {
					order.push(`timeout ${seconds} ${target === request}`);
				},
			} as unknown as Bun.Server<unknown>;
			const app = new Cudenix(
				new Module().sse("GET", "/events", async function* () {
					order.push("next");

					yield { data: 1 };
				}),
			);

			const result = await app.fetch(request, fakeServer);

			expect(await result.text()).toBe("data: 1\n\nevent: return\ndata: null\n\n");
			expect(order).toEqual(["timeout 0 true", "next", "timeout 10 true"]);
		});

		it("should keep a stream open past idleTimeout", async () => {
			await using server = serveApp(
				new Module().sse("GET", "/events", async function* () {
					await Bun.sleep(1500);

					yield { data: 1 };

					await Bun.sleep(1500);

					yield { data: 2 };
				}),
				{ listen: { idleTimeout: 1 } },
			);

			const result = await server.fetch("/events");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("data: 1\n\ndata: 2\n\nevent: return\ndata: null\n\n");
		}, 30_000);

		it("should not throw when a listening app streams a request its server never received", async () => {
			await using server = serveApp(
				new Module().sse("GET", "/events", async function* () {
					yield { data: 1 };
				}),
			);

			const result = await server.app.fetch(
				new Request(server.url("/events")),
				server.app.server,
			);

			expect(await result.text()).toBe("data: 1\n\nevent: return\ndata: null\n\n");
		});
	});

	describe("streams that are not event streams", () => {
		const GAP = 5000;
		const encoder = new TextEncoder();
		const streams = new Module()
			.route("GET", "/start", () =>
				ok(
					new ReadableStream<Uint8Array>({
						async start(controller): Promise<void> {
							controller.enqueue(encoder.encode("a;"));
							await Bun.sleep(GAP);
							controller.enqueue(encoder.encode("b"));
							controller.close();
						},
					}),
				),
			)
			.route("GET", "/pull", () => {
				let pulls = 0;

				return ok(
					new ReadableStream<Uint8Array>({
						async pull(controller): Promise<void> {
							if (pulls++ > 0) {
								await Bun.sleep(GAP);
								controller.enqueue(encoder.encode("b"));
								controller.close();

								return;
							}

							controller.enqueue(encoder.encode("a;"));
						},
					}),
				);
			})
			.route("GET", "/generator", () =>
				ok(
					(async function* (): AsyncGenerator<string> {
						yield "a;";
						await Bun.sleep(GAP);
						yield "b";
					})(),
				),
			)
			.route("GET", "/late", () =>
				ok(
					(async function* (): AsyncGenerator<string> {
						await Bun.sleep(GAP);
						yield "a;b";
					})(),
				),
			)
			.route("GET", "/short", () =>
				ok(
					(async function* (): AsyncGenerator<string> {
						yield "a;b";
					})(),
				),
			);

		it("should disable the idle timeout of the request while a stream is read and restore it after", async () => {
			const order: string[] = [];
			const request = new Request("http://localhost/short");
			const fakeServer = {
				timeout(target: Request, seconds: number): void {
					order.push(`timeout ${seconds} ${target === request}`);
				},
			} as unknown as Bun.Server<unknown>;
			const result = await new Cudenix(streams).fetch(request, fakeServer);

			expect(order).toEqual(["timeout 0 true"]);
			expect(await result.text()).toBe("a;b");
			expect(order).toEqual(["timeout 0 true", "timeout 10 true"]);
		});

		it("should disable the idle timeout of a stream that a middleware stages a header for and restore it after", async () => {
			const order: string[] = [];
			const request = new Request("http://localhost/staged");
			const fakeServer = {
				timeout(target: Request, seconds: number): void {
					order.push(`timeout ${seconds} ${target === request}`);
				},
			} as unknown as Bun.Server<unknown>;
			const result = await new Cudenix(
				new Module()
					.middleware((context, next) => {
						context.response.headers.set("x-staged", "1");

						return next();
					})
					.route("GET", "/staged", () =>
						ok(
							(async function* (): AsyncGenerator<string> {
								yield "a;b";
							})(),
						),
					),
			).fetch(request, fakeServer);

			expect(result.headers.get("x-staged")).toBe("1");
			expect(order).toEqual(["timeout 0 true"]);
			expect(await result.text()).toBe("a;b");
			expect(order).toEqual(["timeout 0 true", "timeout 10 true"]);
		});

		it("should keep a stream quiet past idleTimeout open over TCP, and let its connection close when idle after it", async () => {
			await using server = serveApp(streams, { listen: { idleTimeout: 1 } });

			const idle = Promise.withResolvers<string>();
			const socket = await Bun.connect({
				hostname: "127.0.0.1",
				port: server.port,
				socket: {
					close(): void {
						idle.resolve("closed");
					},
					data(): undefined {
						return undefined;
					},
				},
			});
			const timer = setTimeout(() => {
				idle.resolve("open");
			}, 8000);

			socket.write("GET /short HTTP/1.1\r\nHost: localhost\r\n\r\n");

			const bodies = await Promise.all(
				["/start", "/pull", "/generator", "/late"].map(async (path) =>
					read(server.fetch(path as `/${string}`)),
				),
			);

			expect(bodies).toEqual(["a;b", "a;b", "a;b", "a;b"]);
			expect(await idle.promise).toBe("closed");

			clearTimeout(timer);
			socket.end();
		}, 20_000);

		it("should log once an error that a served stream throws after its first chunk, and leave it to the reader in memory", async () => {
			const failure = new Error("source failed");
			const failing = new Module()
				.route("GET", "/generator", () =>
					ok(
						(async function* (): AsyncGenerator<string> {
							yield "a;";
							await Bun.sleep(50);

							throw failure;
						})(),
					),
				)
				.route("GET", "/stream", () => {
					let pulls = 0;

					return ok(
						new ReadableStream<Uint8Array>({
							async pull(controller): Promise<void> {
								if (pulls++ > 0) {
									await Bun.sleep(50);
									controller.error(failure);

									return;
								}

								controller.enqueue(encoder.encode("a;"));
							},
						}),
					);
				});
			const unix = socketPath();
			const logged = spyOn(console, "error").mockReturnValue(undefined);

			try {
				await using server = serveApp(failing, { listen: { unix } });

				for (const path of ["/generator", "/stream"] as const) {
					const served = await fetch(`http://localhost${path}`, { unix });

					expect(served.status).toBe(200);
					expect(await served.text().catch((error: unknown) => error)).toBeInstanceOf(
						Error,
					);

					const local = await server.app.fetch(new Request(`http://localhost${path}`));

					expect(await local.text().catch((error: unknown) => error)).toBe(failure);
				}

				expect(logged.mock.calls).toEqual([[failure], [failure]]);
			} finally {
				logged.mockRestore();
				await rm(unix, { force: true });
			}
		});
	});

	describe("in memory after listen", () => {
		it("should answer 500 to a missing file that app.fetch serves in memory before, during and after listen", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const app = new Cudenix(
				new Module().route("GET", "/report", () =>
					ok(Bun.file("/nonexistent/cudenix-unserved-report.pdf")),
				),
			);
			const answer = async (): Promise<string> => {
				const result = await app.fetch(new Request("http://localhost/report"));

				return `${String(result.status)} ${await result.text()}`;
			};

			try {
				const before = await answer();
				const server = app.listen({ hostname: "127.0.0.1", port: 0 });
				const during = await answer();
				const served = await fetch(new URL("/report", server.url));

				await server.stop(true);

				expect([before, during, served.status, await answer()]).toEqual([
					"500 ",
					"500 ",
					500,
					"500 ",
				]);
			} finally {
				errors.mockRestore();
			}
		});

		it("should stream the event stream that app.fetch serves in memory after listen across a pause past idleTimeout", async () => {
			const errors = spyOn(console, "error");
			const app = new Cudenix(
				new Module().sse("GET", "/events", async function* () {
					yield { data: "a" };
					await Bun.sleep(1500);
					yield { data: "b" };
				}),
			);
			const server = app.listen({ hostname: "127.0.0.1", idleTimeout: 1, port: 0 });

			try {
				const result = await app.fetch(new Request("http://localhost/events"));

				expect(await result.text()).toBe(
					'data: "a"\n\ndata: "b"\n\nevent: return\ndata: null\n\n',
				);
				expect(errors).not.toHaveBeenCalled();
			} finally {
				await server.stop(true);
				errors.mockRestore();
			}
		});
	});

	describe("listen options, app.fetch served by Bun, and wildcards", () => {
		it("should hand a url to a listen key or a compiled route as Bun.serve ranks them", async () => {
			const listenKeys = [
				"/files/static/*",
				"/files/:dir/*",
				"/:x/*",
				"/files/*",
				"/:x/:y/*",
				"/files/static/a.png",
				"/*",
			];
			const compiledRoutes = [
				["/files/:dir/...p", "/files/:dir/*"],
				["/:dir/...p", "/:dir/*"],
				["/files/...p", "/files/*"],
				["/files/static/...p", "/files/static/*"],
				["/files/:dir/:name", "/files/:dir/:name"],
				["/files/other/a.png", "/files/other/a.png"],
			] as const;
			const targets = [
				"/files/static/a.png",
				"/files/other/a.png",
				"/files/static/x/y",
				"/files/static",
				"/other/a",
			];
			const mismatches: string[] = [];

			for (const key of listenKeys) {
				for (const [path, bunKey] of compiledRoutes) {
					if (keyShape(key) === keyShape(bunKey)) {
						continue;
					}

					const unix = socketPath();
					const app = new Cudenix(
						new Module().route("GET", path as "/x", () => ok("compiled")),
					).listen({ routes: { [key]: new Response("listen") }, unix });
					const bunUnix = socketPath();
					const bun = Bun.serve({
						development: false,
						fetch: () => new Response("none", { status: 404 }),
						routes: {
							[bunKey]: () => new Response("compiled"),
							[key]: new Response("listen"),
						},
						unix: bunUnix,
					});

					try {
						for (const target of targets) {
							const served = answerOf(await rawStatusAndBody(unix, "GET", target));
							const expected = answerOf(
								await rawStatusAndBody(bunUnix, "GET", target),
							);

							if (served !== expected) {
								mismatches.push(
									`${key} + ${path} ${target}: ${served}, Bun ${expected}`,
								);
							}
						}
					} finally {
						await app.stop(true);
						await bun.stop(true);
						await rm(unix, { force: true });
						await rm(bunUnix, { force: true });
					}
				}
			}

			expect(mismatches).toEqual([]);
		});

		it("should date a HEAD 404 through Bun.serve({ fetch: app.fetch }) in an app with a GET, also after an earlier miss", async () => {
			const unix = socketPath();
			const app = new Cudenix(new Module().route("GET", "/a", ok("a")));
			const server = Bun.serve({ fetch: app.fetch, unix });

			try {
				const dated: [number, boolean][] = [];

				for (let i = 0; i < 2; i++) {
					const head = await fetch("http://localhost/missing", { method: "HEAD", unix });

					dated.push([head.status, head.headers.has("date")]);
				}

				expect(dated).toEqual([
					[404, true],
					[404, true],
				]);
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should keep the 1 MiB limits and production mode when listen gets them as undefined", async () => {
			const unix = socketPath();

			try {
				const server = new Cudenix(
					new Module()
						.route("POST", "/n", async (context) => {
							const body = await context.request.raw.arrayBuffer();

							return ok(body.byteLength);
						})
						.ws("/w", {
							message(socket, message) {
								socket.send(String(message).length);
							},
						}),
				).listen({
					development: undefined,
					maxRequestBodySize: undefined,
					unix,
					websocket: { maxPayloadLength: undefined },
				});

				try {
					const result = await fetch("http://localhost/n", {
						body: new Uint8Array(MEBIBYTE + 1),
						method: "POST",
						unix,
					});
					const closed = Promise.withResolvers<number>();
					const client = new WebSocket(`ws+unix://${unix}:/w`);

					client.addEventListener("open", () => {
						client.send(JSON.stringify("x".repeat(MEBIBYTE)));
					});
					client.addEventListener("close", (event) => {
						closed.resolve(event.code);
					});

					expect(result.status).toBe(413);
					expect(server.development).toBe(false);
					expect(await closed.promise).toBe(1009);
				} finally {
					await server.stop(true);
				}
			} finally {
				await rm(unix, { force: true });
			}
		});

		it("should leave the body limit to the server: a body over 1 MiB passes in memory and gets 413 from listen", async () => {
			const unix = socketPath();
			const app = new Cudenix(
				new Module().route("POST", "/n", async (context) => {
					const body = await context.request.raw.arrayBuffer();

					return ok(body.byteLength);
				}),
			);

			try {
				const memory = await app.fetch(
					new Request("http://localhost/n", {
						body: new Uint8Array(MEBIBYTE + 1),
						method: "POST",
					}),
				);
				const server = app.listen({ unix });

				try {
					const served = await fetch("http://localhost/n", {
						body: new Uint8Array(MEBIBYTE + 1),
						method: "POST",
						unix,
					});

					expect([memory.status, served.status]).toEqual([200, 413]);
				} finally {
					await server.stop(true);
				}
			} finally {
				await rm(unix, { force: true });
			}
		});

		it.each(["listen", "Bun.serve({ fetch: app.fetch })"] as const)(
			"should answer a HEAD under %s as Bun does: the length of its GET with a body, none without one, and one Date",
			async (mount) => {
				const unix = socketPath();
				const app = new Cudenix(
					new Module()
						.route("GET", "/static", ok("hello"))
						.route("GET", "/dynamic/:id", (context) =>
							ok(`id ${context.request.params.id}`),
						)
						.route("GET", "/empty", () => ok(undefined, { status: 200 })),
				);
				const server =
					mount === "listen"
						? app.listen({ unix })
						: Bun.serve({ fetch: app.fetch, unix });
				const connection = await openRawConnection(unix);

				try {
					for (const [path, getLength, headLength] of [
						["/static", "5", "5"],
						["/dynamic/7", "4", "4"],
						["/missing", "0", null],
						["/empty", "0", null],
					] as const) {
						const get = await connection.send(
							`GET ${path} HTTP/1.1\r\nhost: localhost\r\n\r\n`,
						);
						const head = await connection.send(
							`HEAD ${path} HTTP/1.1\r\nhost: localhost\r\n\r\n`,
							true,
						);

						expect([
							path,
							get.headers.get("content-length"),
							head.status,
							head.headers.get("content-length"),
						]).toEqual([path, getLength, get.status, headLength]);
						expect(head.headers.get("date")).toMatch(
							/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u,
						);
					}

					const memory = await app.fetch(
						new Request("http://localhost/static", { method: "HEAD" }),
					);

					expect(memory.body).toBeNull();
				} finally {
					connection.close();
					await server.stop(true);
					await rm(unix, { force: true });
				}
			},
		);

		it("should see Bun hand its server to fetch through server.fetch(), which cudenix then answers as served", async () => {
			const seen: [number, boolean][] = [];
			const bun = Bun.serve({
				fetch(request: Request, ...rest: unknown[]) {
					seen.push([rest.length + 1, rest[0] === bun]);

					return new Response(new URL(request.url).pathname);
				},
				hostname: "127.0.0.1",
				port: 0,
			});
			const app = new Cudenix(
				new Module()
					.route("GET", "/static", ok("hello"))
					.route("GET", "/file", () => ok(Bun.file("/definitely/missing/file.txt"))),
			);
			const server = Bun.serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });

			try {
				const plain = await bun.fetch("/x");

				expect(await plain.text()).toBe("/x");
				expect(seen).toEqual([[2, true]]);

				const head = await server.fetch(
					new Request(`http://127.0.0.1:${server.port}/static`, { method: "HEAD" }),
				);
				const memory = await app.fetch(
					new Request(`http://127.0.0.1:${server.port}/static`, { method: "HEAD" }),
				);
				const file = await server.fetch("/file");

				expect([head.status, await head.text()]).toEqual([200, "hello"]);
				expect(memory.body).toBeNull();
				expect(file.status).toBe(200);
				expect(
					await file.text().catch((error: unknown) => (error as Error).message),
				).toContain("ENOENT");
			} finally {
				await bun.stop(true);
				await server.stop(true);
			}
		});

		it("should see Bun keep a method it does not know on a Request and hand it with its server to fetch through server.fetch(), while on the wire it answers 501 or 400 before fetch", async () => {
			const unix = socketPath();
			const seen: [string, boolean][] = [];
			const server = Bun.serve({
				fetch(request: Request, ...rest: unknown[]) {
					seen.push([request.method, rest[0] === server]);

					return new Response(`fetch ${request.method}`);
				},
				unix,
			});
			const methods = [
				["FOO", "501 "],
				["x-custom", "501 "],
				["constructor", "501 "],
				["toString", "501 "],
				["valueOf", "501 "],
				["__proto__", "400 "],
				["A1", "400 "],
				["A.B", "400 "],
			] as const;

			try {
				for (const [method, wire] of methods) {
					const request = new Request("http://localhost/x", { method });
					const handed = await server.fetch(request);

					expect([method, request.method, handed.status, await handed.text()]).toEqual([
						method,
						method,
						200,
						`fetch ${method}`,
					]);
					expect([method, await rawStatusAndBody(unix, method, "/x")]).toEqual([
						method,
						wire,
					]);
				}

				expect(seen).toEqual(methods.map(([method]) => [method, true]));
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it.each([
			["listen", "a unix socket"],
			["listen", "TCP"],
			["Bun.serve({ fetch: app.fetch })", "a unix socket"],
			["Bun.serve({ fetch: app.fetch })", "TCP"],
		] as const)(
			"should answer a method Bun does not know in memory and through server.fetch() as Bun answers it under %s on %s, without running a route, and leave one Bun knows without a route to the miss",
			async (mount, transport) => {
				const unix = socketPath();

				let calls = 0;

				const app = new Cudenix(
					new Module()
						.route("GET", "/a", () => {
							calls++;

							return ok("a");
						})
						.route("GET", "/b/...rest", () => {
							calls++;

							return ok("rest");
						}),
				);
				const options = transport === "TCP" ? { hostname: "127.0.0.1", port: 0 } : { unix };
				const server =
					mount === "listen"
						? app.listen(options)
						: Bun.serve({ fetch: app.fetch, ...options });
				const address = transport === "TCP" ? server.port! : unix;

				try {
					for (const method of [
						"FOO",
						"X-CUSTOM",
						"x-custom",
						"constructor",
						"toString",
						"valueOf",
						"hasOwnProperty",
						"__proto__",
						"A1",
						"A.B",
					]) {
						for (const path of ["/a", "/b/c", "/missing"]) {
							const memory = await app.fetch(
								new Request(`http://localhost${path}`, { method }),
							);
							const handed = await server.fetch(
								new Request(`http://localhost${path}`, { method }),
							);
							const answer = `${memory.status} ${await memory.text()}`;

							expect([
								method,
								path,
								await rawStatusAndBody(address, method, path),
								`${handed.status} ${await handed.text()}`,
							]).toEqual([method, path, answer, answer]);
							expect([method, memory.status]).toEqual([
								method,
								method === "__proto__" || method === "A1" || method === "A.B"
									? 400
									: 501,
							]);
						}
					}

					for (const method of ["PURGE", "PROPFIND", "M-SEARCH", "SOURCE"]) {
						for (const [path, status] of [
							["/a", 405],
							["/b/c", 405],
							["/missing", 404],
						] as const) {
							const memory = await app.fetch(
								new Request(`http://localhost${path}`, { method }),
							);
							const handed = await server.fetch(
								new Request(`http://localhost${path}`, { method }),
							);

							expect([
								method,
								path,
								await rawStatusAndBody(address, method, path),
								handed.status,
								handed.headers.get("allow"),
								await handed.text(),
							]).toEqual([
								method,
								path,
								`${status} `,
								memory.status,
								memory.headers.get("allow"),
								await memory.text(),
							]);
							expect([method, path, memory.status]).toEqual([method, path, status]);
						}
					}

					expect(calls).toBe(0);
				} finally {
					await server.stop(true);
					await rm(unix, { force: true });
				}
			},
		);

		it("should answer a HEAD with the Date of listen through Bun.serve({ fetch: app.fetch }) in an app without a GET", async () => {
			const unix = socketPath();
			const app = new Cudenix(new Module().route("POST", "/x", ok("x")));
			const server = Bun.serve({ fetch: app.fetch, unix });

			try {
				for (const [path, status] of [
					["/x", 405],
					["/missing", 404],
				] as const) {
					const head = await fetch(`http://localhost${path}`, { method: "HEAD", unix });

					expect([head.status, head.headers.has("date")]).toEqual([status, true]);
				}
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it.each([
			["no listen routes", undefined, ["GET", "HEAD", "OPTIONS"]],
			["a static key", { "/own": new Response("own") }, ["GET", "HEAD", "OPTIONS"]],
			[
				"a wildcard Response",
				{ "/*": new Response("own") },
				["CONNECT", "DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT", "TRACE"],
			],
		] as const)(
			"should give Bun the methods a compiled key lacks only next to a wildcard listen route, with %s",
			async (_, routes, methods) => {
				const unix = socketPath();
				const serve = spyOn(Bun, "serve");
				const app = new Cudenix(new Module().route("GET", "/a", () => ok("a")));

				try {
					const declared: ListenOptions["routes"] = routes;
					const server = app.listen(
						declared === undefined ? { unix } : { routes: declared, unix },
					);
					const given = serve.mock.calls[0]![0] as unknown as {
						routes: Record<string, Record<string, unknown>>;
					};

					expect(Object.keys(given.routes["/a"]!).toSorted()).toEqual([...methods]);
					expect(await rawStatusAndBody(unix, "DELETE", "/a")).toStartWith("405");

					await server.stop(true);
				} finally {
					serve.mockRestore();
					await rm(unix, { force: true });
				}
			},
		);
	});
});
