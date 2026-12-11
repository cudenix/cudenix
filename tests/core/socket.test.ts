import { describe, expect, it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { Cudenix, type ListenOptions } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import { publish, type Socket, SOCKET_HANDLERS, type SocketHandlers, topic } from "@/core/socket";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import { HANDSHAKE, rawRequest } from "../helpers/raw-request";
import { schema, textSchema } from "../helpers/schema";
import { serveApp } from "../helpers/serve-app";
import { connect, type SocketClient } from "../helpers/socket-client";
import { socketPath } from "../helpers/socket-path";

const handshake = (path: string, headers?: Record<string, string>): Request =>
	new Request(`http://localhost${path}`, { headers: { ...HANDSHAKE, ...headers } });

const spyErrors = () => {
	const logged: unknown[] = [];
	const waiting: [expected: unknown, resolve: () => void][] = [];
	const spy = spyOn(console, "error").mockImplementation((value: unknown) => {
		logged.push(value);

		for (const [expected, resolve] of waiting) {
			if (Bun.deepEquals(value, expected)) {
				resolve();
			}
		}
	});
	const count = (expected: unknown): number =>
		logged.filter((value) => Bun.deepEquals(value, expected)).length;

	return {
		calls: (): unknown[] => logged,
		count,
		logged: (expected: unknown): Promise<void> => {
			if (count(expected) > 0) {
				return Promise.resolve();
			}

			const pending = Promise.withResolvers<void>();

			waiting.push([expected, pending.resolve]);

			return pending.promise;
		},
		[Symbol.dispose]() {
			spy.mockRestore();
		},
	};
};

type RawSocket = Parameters<NonNullable<SocketHandlers["drain"]>>[0];

const drainSocket = (socket: Socket<unknown, unknown>): unknown =>
	SOCKET_HANDLERS.drain!(socket.raw as RawSocket);

const echo = new Module().ws("/echo", {
	message(socket, message) {
		socket.send(message);
	},
});

const Text = textSchema();

const ROOM = topic("room");

const TEXT_ROOM = topic("room", Text);

const A = topic("a");

const Shout = schema<{ text: string }, { text: string }>({
	map: ({ text }) => ({ text: text.toUpperCase() }),
});

const closeCode = (code: string): number => Number.parseInt(code, 10);

const LONG_MESSAGE = "x".repeat(200);

const DEFLATE_HANDSHAKE = Object.entries({
	...HANDSHAKE,
	"sec-websocket-extensions": "permessage-deflate",
})
	.map(([name, value]) => `${name}: ${value}\r\n`)
	.join("");

const frameStart = (frame: Buffer): number | undefined => {
	if (frame.length < 2) {
		return undefined;
	}

	// a server never masks its frames, so the second byte is the length alone
	const length = frame[1]!;

	if (length < 126) {
		return 2 + length;
	}

	return frame.length < 4 ? undefined : 4 + frame.readUInt16BE(2);
};

const firstBytesOf = async (unix: string, path: `/${string}`, count: number): Promise<number[]> => {
	const { promise, reject, resolve } = Promise.withResolvers<number[]>();
	const firsts: number[] = [];

	let buffered = Buffer.alloc(0);
	let upgraded = false;

	await Bun.connect({
		socket: {
			data(socket, chunk) {
				buffered = Buffer.concat([buffered, chunk]);

				if (!upgraded) {
					const end = buffered.indexOf("\r\n\r\n");

					if (end === -1) {
						return;
					}

					upgraded = true;
					buffered = buffered.subarray(end + 4);
				}

				let next = frameStart(buffered);

				while (next !== undefined && buffered.length >= next) {
					firsts.push(buffered[0]!);
					buffered = buffered.subarray(next);
					next = frameStart(buffered);
				}

				if (firsts.length >= count) {
					resolve(firsts);
					socket.end();
				}
			},
			error(_socket, error) {
				reject(error);
			},
			open(socket) {
				socket.write(`GET ${path} HTTP/1.1\r\nhost: localhost\r\n${DEFLATE_HANDSHAKE}\r\n`);
			},
		},
		unix,
	});

	return promise;
};

const MEGABYTE = 1_048_576;

const codeOf = async (client: SocketClient): Promise<number> => {
	const { code } = await client.closed;

	return code;
};

const statusOf = async (pending: Promise<{ status: number }>): Promise<number> => {
	const { status } = await pending;

	return status;
};

const textOf = async (pending: MaybePromise<Response>): Promise<string> => {
	const response = await pending;

	return response.text();
};

const sentOf = async (pending: MaybePromise<Response>): Promise<number> => {
	const response = await pending;
	const { sent } = (await response.json()) as { sent: number };

	return sent;
};

const shared = (): AnyModule =>
	new Module()
		.ws("/shared/:id", {
			open(socket) {
				socket.send(`ws ${socket.data.request.params.id}`);
			},
		})
		.route("GET", "/shared/:id", ({ request }) => ok(`http ${request.params.id}`))
		.ws("/files/...path", {})
		.route("GET", "/files/...path", ({ request }) => ok(request.params.path.join("+")))
		.ws("/alone", {})
		.route("GET", "/plain", ok("plain"));

const room = (options?: ListenOptions) =>
	serveApp(
		new Module()
			.ws("/room", {
				message(socket, message) {
					socket.publish(ROOM, message);
				},
				open(socket) {
					const subscribed = socket.subscribe(ROOM);

					socket.send({
						isSubscribed: socket.isSubscribed(ROOM),
						subscribed,
						subscriptions: socket.subscriptions,
					});
				},
			})
			.route("POST", "/announce", ({ server }) =>
				ok({ sent: publish(server, TEXT_ROOM, { text: "hi" }) }),
			)
			.route("POST", "/invalid", ({ server }) =>
				ok({ sent: publish(server, TEXT_ROOM, { text: 1 } as never) }),
			),
		options === undefined ? undefined : { listen: options },
	);

describe("core/socket", () => {
	describe("upgrade", () => {
		it("should upgrade from a native route without params", async () => {
			await using server = serveApp(echo);

			const client = connect(server.port, "/echo");

			client.send({ a: 1 });

			expect(await client.next()).toEqual({ a: 1 });
			expect(server.fallbackCalls()).toBe(0);

			client.raw.close();
		});

		it("should upgrade after a middleware replaces request.raw, as a per-route body limit does", async () => {
			await using server = serveApp(
				new Module()
					.middleware((context, next) => {
						const { raw } = context.request;

						context.request.raw = new Request(raw);

						return next();
					})
					.ws("/echo", {
						message(socket, message) {
							socket.send(message);
						},
					}),
			);

			const client = connect(server.port, "/echo");

			client.send({ a: 1 });

			expect(await client.next()).toEqual({ a: 1 });

			client.raw.close();
		});

		it("should upgrade from a native route with params and guard dot segments", async () => {
			await using server = serveApp(
				new Module().ws("/rooms/:room", {
					open(socket) {
						socket.send(socket.data.request.params.room);
					},
				}),
			);

			const client = connect(server.port, "/rooms/lobby");

			expect(await client.next()).toBe("lobby");
			expect(server.fallbackCalls()).toBe(0);

			const dotted = await rawRequest(server.port, "/rooms/..");

			expect(dotted.status).toBe(404);

			client.raw.close();
		});

		it("should upgrade from the served table for a rest route", async () => {
			await using server = serveApp(
				new Module().ws("/files/...path", {
					open(socket) {
						socket.send(socket.data.request.params.path);
					},
				}),
			);

			const client = connect(server.port, "/files/a/b%20c");

			expect(await client.next()).toEqual(["a", "b c"]);
			expect(server.fallbackCalls()).toBe(1);

			const unsafe = await rawRequest(server.port, "/files/a%2Fb");

			expect(unsafe.status).toBe(404);

			client.raw.close();
		});

		it("should upgrade after an async chain with validated request data and the store", async () => {
			await using server = serveApp(
				new Module()
					.validator({
						request: {
							cookies: schema<{ session: string }>(),
							headers: schema<{ "x-user": string }>(),
							query: schema<{ page: number }, { page: string }>({
								map: ({ page }) => ({ page: Number(page) }),
							}),
						},
					})
					.store(async ({ request }) => {
						await Promise.resolve();

						return { user: request.headers["x-user"] };
					})
					.ws("/data/:id", {
						open(socket) {
							const { data } = socket;

							socket.send({
								cookie: data.request.cookies.session,
								hasBody: "body" in data.request,
								hasRaw: "raw" in data.request,
								id: data.request.params.id,
								page: data.request.query.page,
								user: data.store.user,
							});
						},
					}),
			);

			const response = await rawRequest(server.port, "/data/7?page=2", {
				...HANDSHAKE,
				cookie: "session=abc",
				"x-user": "ana",
			});

			expect(response.status).toBe(101);

			const client = new WebSocket(`ws://127.0.0.1:${server.port}/data/7?page=2`, {
				headers: { cookie: "session=abc", "x-user": "ana" },
			});
			const received = Promise.withResolvers<string>();

			client.addEventListener("message", (event) => {
				received.resolve(event.data as string);
			});

			const message = await received.promise;

			expect(JSON.parse(message)).toEqual({
				cookie: "abc",
				hasBody: false,
				hasRaw: false,
				id: "7",
				page: 2,
				user: "ana",
			});

			client.close();
		});

		it("should give each connection its own data and store container", async () => {
			const seen: Socket<unknown, unknown>["data"][] = [];

			await using server = serveApp(
				new Module()
					.store(() => ({ hits: new Set<number>() }))
					.ws("/count", {
						message(socket) {
							const { hits } = socket.data.store;

							seen.push(socket.data);
							hits.add(hits.size);
							socket.send(hits.size);
						},
					}),
			);

			const first = connect(server.port, "/count");
			const second = connect(server.port, "/count");

			first.send(1);
			expect(await first.next()).toBe(1);
			first.send(1);
			expect(await first.next()).toBe(2);
			second.send(1);
			expect(await second.next()).toBe(1);

			expect(seen[0]).toBe(seen[1]);
			expect(seen[2]).not.toBe(seen[0]);
			expect(Object.keys(seen[0]!)).toEqual(["request", "store"]);

			first.raw.close();
			second.raw.close();
		});

		it("should refuse the handshake before the 101 and never open", async () => {
			let opened = 0;

			await using server = serveApp(
				new Module()
					.store(({ request }) =>
						request.raw.headers.get("authorization") === "secret"
							? { user: "u1" }
							: fail("unauthorized", { status: 401 }),
					)
					.ws("/private", {
						open() {
							opened++;
						},
					}),
			);

			const client = connect(server.port, "/private");

			expect(await client.errored).toBe(true);
			expect(await codeOf(client)).toBe(1006);

			const raw = await rawRequest(server.port, "/private");

			expect(raw.status).toBe(401);
			expect(new TextDecoder().decode(raw.body)).toBe("unauthorized");
			expect(opened).toBe(0);
		});

		it("should reject a foreign origin and a query that does not validate", async () => {
			await using server = serveApp(
				new Module()
					.middleware(({ request }, next) =>
						request.raw.headers.get("origin") === "https://good.test"
							? next()
							: fail("forbidden origin", { status: 403 }),
					)
					.ws(
						"/guarded",
						{},
						{
							validator: {
								request: {
									query: schema<{ ok: string }>({
										check: (value) => (value as { ok?: string }).ok === "1",
									}),
								},
							},
						},
					),
			);

			const good = { ...HANDSHAKE, origin: "https://good.test" };

			expect(await statusOf(rawRequest(server.port, "/guarded?ok=1", good))).toBe(101);
			expect(
				await statusOf(
					rawRequest(server.port, "/guarded?ok=1", {
						...HANDSHAKE,
						origin: "https://evil.test",
					}),
				),
			).toBe(403);
			expect(await statusOf(rawRequest(server.port, "/guarded?ok=0", good))).toBe(422);
		});

		it("should send a store error to the user boundary or to the guard", async () => {
			const throwing = new Module().store((): { never: true } => {
				throw new Error("store failed");
			});
			const bounded = new Module()
				.middleware(async (_context, next) => {
					try {
						return await next();
					} catch {
						return fail("caught", { status: 503 });
					}
				})
				.use(throwing)
				.ws("/bounded", {});
			const unbounded = new Module().use(throwing).ws("/unbounded", {});

			await using boundedServer = serveApp(bounded);

			const caught = await rawRequest(boundedServer.port, "/bounded");

			expect(caught.status).toBe(503);
			expect(new TextDecoder().decode(caught.body)).toBe("caught");

			using errors = spyErrors();
			await using unboundedServer = serveApp(unbounded);

			const guarded = await rawRequest(unboundedServer.port, "/unbounded");

			expect(guarded.status).toBe(500);
			expect(guarded.body.byteLength).toBe(0);
			expect(errors.count(new Error("store failed"))).toBe(1);
		});

		it("should send staged headers, cookies and the chosen protocol in the 101", async () => {
			await using server = serveApp(
				new Module()
					.middleware(async (context, next) => {
						context.response.headers.set("x-before", "1");
						context.response.cookies.set("early", "1");
						const done = await next();
						context.response.headers.set("sec-websocket-protocol", "chat.v1");
						context.response.cookies.set("late", "2");

						return done;
					})
					.store(({ request, server: bun }) => ({
						ip: bun?.requestIP(request.raw)?.address,
					}))
					.ws("/staged", {
						open(socket) {
							socket.send(socket.data.store.ip);
						},
					}),
			);

			const response = await rawRequest(server.port, "/staged", {
				...HANDSHAKE,
				"sec-websocket-protocol": "chat.v1",
			});

			expect(response.status).toBe(101);
			expect(response.headers.get("x-before")).toBe("1");
			expect(response.headers.get("sec-websocket-protocol")).toBe("chat.v1");
			expect(response.headers.getSetCookie()).toEqual([
				"early=1; Path=/; SameSite=Lax",
				"late=2; Path=/; SameSite=Lax",
			]);

			const client = connect(server.port, "/staged", "chat.v1");

			expect(await client.next()).toContain("127.0.0.1");
			expect(client.raw.protocol).toBe("chat.v1");

			client.raw.close();
		});

		it("should send in the 101 a staged cookie without staged headers, and a staged header without cookies", async () => {
			await using server = serveApp(
				new Module()
					.group((module) =>
						module
							.middleware((context, next) => {
								context.response.cookies.set("session", "1");

								return next();
							})
							.ws("/cookie", {}),
					)
					.group((module) =>
						module
							.middleware((context, next) => {
								context.response.headers.set("x-only", "1");

								return next();
							})
							.ws("/header", {}),
					),
			);

			const cookie = await rawRequest(server.port, "/cookie", HANDSHAKE);
			const header = await rawRequest(server.port, "/header", HANDSHAKE);

			expect([cookie.status, cookie.headers.getSetCookie()]).toEqual([
				101,
				["session=1; Path=/; SameSite=Lax"],
			]);
			expect([header.status, header.headers.get("x-only")]).toEqual([101, "1"]);
		});

		it("should answer 426 without running the chain when the upgrade header is missing or foreign", async () => {
			let calls = 0;

			await using server = serveApp(
				new Module()
					.store(() => {
						calls++;

						return { user: "u1" };
					})
					.ws("/only", {}),
			);

			const { connection: _connection, ...withoutConnection } = HANDSHAKE;

			for (const response of [
				await server.fetch("/only"),
				await server.fetch("/only", { headers: { upgrade: "h2c" } }),
				await server.app.fetch(new Request("http://localhost/only")),
				await server.app.fetch(handshake("/only", { upgrade: "notwebsocket" })),
				await server.app.fetch(
					new Request("http://localhost/only", { headers: withoutConnection }),
				),
				await server.app.fetch(handshake("/only", { connection: "keep-alive" })),
			]) {
				expect(response.status).toBe(426);
				expect(response.headers.get("upgrade")).toBe("websocket");
				expect(response.headers.get("connection")).toBe("Upgrade");
				expect(await response.text()).toBe("");
			}

			expect(calls).toBe(0);
		});

		it("should upgrade a served handshake whose tokens differ in case or sit in lists", async () => {
			await using server = serveApp(echo);

			const response = await rawRequest(server.port, "/echo", {
				...HANDSHAKE,
				connection: "keep-alive, upgrade",
				upgrade: "WebSocket",
			});

			expect(response.status).toBe(101);
		});

		it("should answer 400 to a served handshake that Bun cannot upgrade", async () => {
			await using server = serveApp(echo);

			const { "sec-websocket-key": _key, ...headers } = HANDSHAKE;
			const response = await rawRequest(server.port, "/echo", headers);

			expect(response.status).toBe(400);
			expect(response.body.byteLength).toBe(0);
		});

		it("should see Bun hand its server to fetch through server.fetch() and refuse to upgrade a handshake that did not come over the wire, while it upgrades one that did", async () => {
			const seen: [string, boolean, boolean][] = [];
			const bun = Bun.serve({
				fetch(request: Request, server: Bun.Server<undefined>) {
					const upgraded = server.upgrade(request);

					seen.push([new URL(request.url).pathname, server === bun, upgraded]);

					return upgraded ? undefined : new Response(undefined, { status: 418 });
				},
				hostname: "127.0.0.1",
				port: 0,
				websocket: {
					message(socket, message) {
						socket.send(message);
					},
				},
			});

			try {
				const handed = await bun.fetch(handshake("/handed"));
				const wire = await rawRequest(bun.port!, "/wire");

				expect([handed.status, wire.status]).toEqual([418, 101]);
				expect(seen).toEqual([
					["/handed", true, false],
					["/wire", true, true],
				]);
			} finally {
				await bun.stop(true);
			}
		});

		it("should answer 400 to a handshake handed to the fetch of its listen() server, which Bun refuses to upgrade, where app.fetch in memory answers 426 and the wire 101", async () => {
			using errors = spyErrors();

			await using server = serveApp(echo);

			const handed = await server.app.server!.fetch(handshake("/echo"));
			const memory = await server.app.fetch(handshake("/echo"));
			const wire = await rawRequest(server.port, "/echo");

			expect([handed.status, memory.status, wire.status]).toEqual([400, 426, 101]);
			expect(await handed.text()).toBe("");
			expect(errors.calls()).toEqual([]);
		});

		it("should run the chain in memory and answer 426 instead of upgrading", async () => {
			const module = new Module()
				.store(({ request }) =>
					request.raw.headers.get("authorization") === "secret"
						? { user: "u1" }
						: fail("unauthorized", { status: 401 }),
				)
				.ws("/mem", {});
			const app = new Cudenix(module);

			const refused = await app.fetch(handshake("/mem"));
			const passed = await app.fetch(handshake("/mem", { authorization: "secret" }));

			expect(refused.status).toBe(401);
			expect(passed).toBeInstanceOf(Response);
			expect(passed.status).toBe(426);

			await using server = serveApp(module);

			const listening = await server.app.fetch(
				handshake("/mem", { authorization: "secret" }),
			);

			expect(listening.status).toBe(426);
		});

		it("should answer 500 and log when Bun.serve hands a handshake to app.fetch", async () => {
			using errors = spyErrors();

			const unix = socketPath();
			const app = new Cudenix(new Module().ws("/plain", {}));

			try {
				const server = Bun.serve({ fetch: app.fetch, unix });

				try {
					const response = await fetch("http://localhost/plain", {
						headers: HANDSHAKE,
						unix,
					});

					expect(response.status).toBe(500);
					expect(await response.text()).toBe("");
					expect(errors.calls()).toEqual([
						new Error(
							'websocket route "GET /plain" needs app.listen(): Bun.serve({ fetch: app.fetch }) cannot upgrade',
						),
					]);
				} finally {
					await server.stop(true);
				}
			} finally {
				await rm(unix, { force: true });
			}

			const memory = await app.fetch(handshake("/plain"));

			expect(memory.status).toBe(426);
		});
	});

	describe("http on a websocket path", () => {
		it("should send a GET without upgrade to the fallback route in memory, served and native", async () => {
			const app = new Cudenix(shared());

			expect(await textOf(app.fetch(new Request("http://localhost/shared/1")))).toBe(
				"http 1",
			);

			await using server = serveApp(shared());

			expect(await textOf(server.fetch("/shared/2"))).toBe("http 2");
			expect(await textOf(server.fetch("/files/a/b"))).toBe("a+b");

			const client = connect(server.port, "/shared/3");

			expect(await client.next()).toBe("ws 3");

			client.raw.close();
		});

		it("should answer HEAD with the fallback HEAD or a bodyless 426", async () => {
			const app = new Cudenix(shared());
			const head = { method: "HEAD" };

			const memoryShared = await app.fetch(new Request("http://localhost/shared/1", head));
			const memoryAlone = await app.fetch(new Request("http://localhost/alone", head));

			expect(memoryShared.status).toBe(200);
			expect(await memoryShared.text()).toBe("");
			expect(memoryAlone.status).toBe(426);
			expect(memoryAlone.headers.get("upgrade")).toBe("websocket");
			expect(await memoryAlone.text()).toBe("");

			await using server = serveApp(shared());

			const servedShared = await server.fetch("/shared/1", head);
			const servedAlone = await server.fetch("/alone", head);
			const servedRest = await server.fetch("/files/a", head);
			const servedPlain = await server.fetch("/plain", head);

			expect(servedShared.status).toBe(200);
			expect(servedShared.headers.get("content-type")).toBe("text/plain;charset=utf-8");
			expect(servedAlone.status).toBe(426);
			expect(servedRest.status).toBe(200);
			expect(servedPlain.status).toBe(200);
		});

		it("should answer OPTIONS and other methods with GET, HEAD and OPTIONS allowed", async () => {
			const app = new Cudenix(shared());

			for (const path of ["/alone", "/shared/1"]) {
				const options = await app.fetch(
					new Request(`http://localhost${path}`, { method: "OPTIONS" }),
				);
				const post = await app.fetch(
					new Request(`http://localhost${path}`, { method: "POST" }),
				);

				expect(options.status).toBe(204);
				expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
				expect(post.status).toBe(405);
				expect(post.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
			}

			await using server = serveApp(shared());

			const served = await server.fetch("/alone", { method: "OPTIONS" });

			expect(served.status).toBe(204);
			expect(served.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
		});

		it("should reject two sockets or a GET with other param names on the same pattern", () => {
			expect(() => new Cudenix(new Module().ws("/x", {}).ws("/x", {})).compile()).toThrow(
				'duplicate route "GET /x": "GET /x" already matches it',
			);
			expect(() =>
				new Cudenix(new Module().ws("/a/:x", {}).route("GET", "/a/:y", ok("y"))).compile(),
			).toThrow(
				'route "GET /a/:y" and websocket "/a/:x" share a path, so they must name its params the same',
			);
		});
	});

	describe("messages", () => {
		it("should echo text messages as JSON", async () => {
			await using server = serveApp(echo);

			const client = connect(server.port, "/echo");

			for (const message of [{ a: [1, 2] }, 'say "hi"', 3, null, true]) {
				client.send(JSON.stringify(message));

				expect(await client.next()).toEqual(message);
			}

			client.raw.close();
		});

		it("should hand binary messages over as bytes and send bytes, blobs and buffers", async () => {
			await using server = serveApp(
				new Module().ws("/bytes", {
					message(socket, message) {
						const bytes = message as Uint8Array;

						socket.send(bytes instanceof Uint8Array);
						socket.send(bytes);
						socket.send(new Blob([bytes]));
						socket.send(new Uint8Array(bytes).buffer);
					},
				}),
			);

			const client = connect(server.port, "/bytes");

			client.send(new Uint8Array([1, 2, 3]));

			expect(await client.next()).toBe(true);
			expect(await client.next()).toEqual(new Uint8Array([1, 2, 3]));
			expect(await client.next()).toEqual(new Uint8Array([1, 2, 3]));
			expect(await client.next()).toEqual(new Uint8Array([1, 2, 3]));

			client.raw.close();
		});

		it("should hand binary messages over as plain Uint8Arrays, not Buffers", async () => {
			await using server = serveApp(
				new Module().ws("/plain", {
					message(socket, message) {
						const bytes = message as Uint8Array;
						const copy = bytes.slice(0, 1);

						copy[0] = 9;

						socket.send({
							buffer: Buffer.isBuffer(bytes),
							chunk: bytes,
							plain: bytes.constructor === Uint8Array,
							sliced: bytes[0],
						});
					},
				}),
			);

			const client = connect(server.port, "/plain");

			client.send(new Uint8Array([255, 2, 3]));

			expect(await client.next()).toEqual({
				buffer: false,
				chunk: { 0: 255, 1: 2, 2: 3 },
				plain: true,
				sliced: 255,
			});

			client.raw.close();
		});

		it("should validate incoming messages and send the outgoing schema output", async () => {
			await using server = serveApp(
				new Module().ws("/typed", {
					incoming: Text,
					message(socket, message) {
						socket.send({ text: message.text });
					},
					outgoing: Shout,
				}),
			);

			const client = connect(server.port, "/typed");

			client.send({ text: "hi" });

			expect(await client.next()).toEqual({ text: "HI" });

			client.raw.close();
		});

		it("should hand the handler the output of a transforming incoming schema", async () => {
			await using server = serveApp(
				new Module().ws("/transform", {
					incoming: schema<number, { n: string }>({ map: ({ n }) => Number(n) }),
					message(socket, message) {
						socket.send({ received: message, type: typeof message });
					},
				}),
			);

			const client = connect(server.port, "/transform");

			client.send({ n: "7" });

			expect(await client.next()).toEqual({ received: 7, type: "number" });

			client.raw.close();
		});

		it("should accept schemas that resolve right away", async () => {
			await using server = serveApp(
				new Module().ws("/resolved", {
					incoming: schema<number>({ async: "resolved" }),
					message(socket, message) {
						socket.send(message + 1);
					},
					outgoing: schema<number>({ async: "resolved" }),
				}),
			);

			const client = connect(server.port, "/resolved");

			client.send(1);

			expect(await client.next()).toBe(2);

			client.raw.close();
		});

		it("should close with 1007 on broken JSON or an invalid message, without logging", async () => {
			using errors = spyErrors();

			let untypedCalls = 0;

			await using server = serveApp(
				new Module()
					.ws("/typed", { incoming: Text, message: () => undefined })
					.ws("/untyped", {
						message: () => {
							untypedCalls++;
						},
					}),
			);

			const broken = connect(server.port, "/typed");
			const invalid = connect(server.port, "/typed");
			const untyped = connect(server.port, "/untyped");

			broken.send("{not json");
			invalid.send({ text: 1 });
			untyped.send("{not json");

			expect(await broken.closed).toEqual({ code: 1007, reason: "invalid message" });
			expect(await invalid.closed).toEqual({ code: 1007, reason: "invalid message" });
			expect(await untyped.closed).toEqual({ code: 1007, reason: "invalid message" });
			expect(untypedCalls).toBe(0);
			expect(errors.calls()).toEqual([]);
		});

		it("should ignore messages on a socket without a message handler", async () => {
			const closed = Promise.withResolvers<number>();

			await using server = serveApp(
				new Module().ws("/quiet", {
					close(_socket, code) {
						closed.resolve(code);
					},
				}),
			);

			const client = connect(server.port, "/quiet");

			await client.opened;
			client.send("{not json");
			client.raw.close(4000);

			expect(await codeOf(client)).toBe(4000);
			expect(await closed.promise).toBe(4000);
		});

		it("should close with 1011 and log when a schema does not validate synchronously", async () => {
			using errors = spyErrors();

			const rejecting: StandardSchemaV1<number> = {
				"~standard": {
					validate: () => Promise.reject(new Error("late")),
					vendor: "test",
					version: 1,
				},
			};

			await using server = serveApp(
				new Module()
					.ws("/slow", {
						incoming: schema<number>({ async: "suspended" }),
						message: () => undefined,
					})
					.ws("/rejecting", { incoming: rejecting, message: () => undefined }),
			);

			for (const path of ["/slow", "/rejecting"] as const) {
				const client = connect(server.port, path);

				client.send(1);

				expect(await client.closed).toEqual({ code: 1011, reason: "internal error" });
			}

			for (const path of ["/slow", "/rejecting"]) {
				expect(
					errors.count(
						new TypeError(
							`incoming schema of "GET ${path}" must validate synchronously`,
						),
					),
				).toBe(1);
			}
		});

		it("should close with 1011 and log when an outgoing message is invalid", async () => {
			using errors = spyErrors();

			const Strict = schema<{ text: string }>({
				check: (value) => typeof (value as { text?: unknown }).text === "string",
			});

			await using server = serveApp(
				new Module()
					.ws("/send", {
						message(socket) {
							socket.send({ text: 1 } as never);
						},
						outgoing: Strict,
					})
					.ws("/publish", {
						message(socket) {
							socket.publish(topic("room", Strict), { text: 1 } as never);
						},
						outgoing: Strict,
					})
					.ws("/pending", {
						message(socket) {
							socket.send(1);
						},
						outgoing: schema<number>({ async: "suspended" }),
					}),
			);

			for (const path of ["/send", "/publish", "/pending"] as const) {
				const client = connect(server.port, path);

				client.send(1);

				expect(await codeOf(client)).toBe(1011);
			}

			const issues = [{ message: "invalid", path: [] }];

			for (const subject of ['"GET /send"', 'topic "room"']) {
				expect(
					errors.count(
						new Error(`outgoing message of ${subject} does not match its schema`, {
							cause: issues,
						}),
					),
				).toBe(1);
			}

			expect(
				errors.count(
					new TypeError('outgoing schema of "GET /pending" must validate synchronously'),
				),
			).toBe(1);
		});

		it("should let an app model recoverable errors in its outgoing messages", async () => {
			await using server = serveApp(
				new Module().ws("/rooms", {
					incoming: schema<{ join: string }>(),
					message(socket, message) {
						socket.send(
							message.join === ""
								? { error: "room required" }
								: { joined: message.join },
						);
					},
					outgoing: schema<{ error: string } | { joined: string }>(),
				}),
			);

			const client = connect(server.port, "/rooms");

			client.send({ join: "" });
			expect(await client.next()).toEqual({ error: "room required" });
			client.send({ join: "a" });
			expect(await client.next()).toEqual({ joined: "a" });

			client.raw.close();
		});
	});

	describe("handler errors", () => {
		it.each([
			["open", "throw"],
			["open", "reject"],
			["message", "throw"],
			["message", "reject"],
		] as const)(
			"should close with 1011 and log once when %s handlers %s",
			async (handler, mode) => {
				using errors = spyErrors();

				const fault = (): Promise<void> | undefined => {
					if (mode === "throw") {
						throw new Error("boom");
					}

					return Promise.reject(new Error("boom"));
				};

				await using server = serveApp(
					new Module().ws("/faulty", { [handler]: fault }).use(echo),
				);

				const faulty = connect(server.port, "/faulty");
				const healthy = connect(server.port, "/echo");

				faulty.send(1);

				expect(await faulty.closed).toEqual({ code: 1011, reason: "internal error" });
				await errors.logged(new Error("boom"));
				expect(errors.count(new Error("boom"))).toBe(1);

				healthy.send(2);
				expect(await healthy.next()).toBe(2);

				healthy.raw.close();
			},
		);

		it.each(["throw", "reject"] as const)(
			"should close with 1011 and log once when drain handlers %s",
			async (mode) => {
				using errors = spyErrors();

				const opened = Promise.withResolvers<Socket<unknown, unknown>>();
				const drained: unknown[] = [];

				await using server = serveApp(
					new Module().ws("/drain", {
						drain(socket) {
							drained.push(socket);

							if (mode === "throw") {
								throw new Error("drained");
							}

							return Promise.reject(new Error("drained"));
						},
						open(socket) {
							opened.resolve(socket);
						},
					}),
				);

				const client = connect(server.port, "/drain");
				const socket = await opened.promise;

				expect(drainSocket(socket)).toBeUndefined();

				expect(await client.closed).toEqual({ code: 1011, reason: "internal error" });
				await errors.logged(new Error("drained"));
				expect(errors.count(new Error("drained"))).toBe(1);
				expect(drained).toHaveLength(1);
				expect(drained[0]).toBe(socket);
			},
		);

		it.each(["throw", "reject"] as const)(
			"should only log when close handlers %s",
			async (mode) => {
				using errors = spyErrors();

				await using server = serveApp(
					new Module().ws("/closing", {
						close() {
							if (mode === "throw") {
								throw new Error("closing");
							}

							return Promise.reject(new Error("closing"));
						},
					}),
				);

				const client = connect(server.port, "/closing");

				await client.opened;
				client.raw.close(4000);

				await errors.logged(new Error("closing"));
				expect(errors.count(new Error("closing"))).toBe(1);
			},
		);
	});

	describe("close", () => {
		it("should send application codes and reasons as they are", async () => {
			await using server = serveApp(
				new Module().ws("/close", {
					message(socket, message) {
						const [code, reason] = message as [number?, string?];

						socket.close(code, reason);
					},
				}),
			);

			for (const [sent, seen] of [
				[[4001, "bye"], { code: 4001, reason: "bye" }],
				[[1000], { code: 1000, reason: "" }],
				[[1014, "x"], { code: 1014, reason: "x" }],
				[[1003], { code: 1003, reason: "" }],
				[[1007], { code: 1007, reason: "" }],
				[[3000], { code: 3000, reason: "" }],
				[[4999], { code: 4999, reason: "" }],
				[[], { code: 1000, reason: "" }],
			] as const) {
				const client = connect(server.port, "/close");

				client.send(sent);

				expect(await client.closed).toEqual(seen);
			}
		});

		it("should throw a RangeError for an invalid code or a long reason", async () => {
			const thrown: unknown[] = [];

			await using server = serveApp(
				new Module().ws("/guard", {
					open(socket) {
						for (const [code, reason] of [
							[999],
							[1004],
							[1005],
							[1006],
							[1015],
							[2999],
							[5000],
							[3000.5],
							[1000, "é".repeat(62)],
						] as const) {
							try {
								socket.close(code, reason);
							} catch (error) {
								thrown.push(error);
							}
						}

						socket.close(4000, `${"é".repeat(61)}a`);
					},
				}),
			);

			const client = connect(server.port, "/guard");

			expect(await codeOf(client)).toBe(4000);
			expect(
				thrown.map((error) => [(error as Error).constructor, (error as Error).message]),
			).toEqual([
				[RangeError, "invalid close code 999"],
				[RangeError, "invalid close code 1004"],
				[RangeError, "invalid close code 1005"],
				[RangeError, "invalid close code 1006"],
				[RangeError, "invalid close code 1015"],
				[RangeError, "invalid close code 2999"],
				[RangeError, "invalid close code 5000"],
				[RangeError, "invalid close code 3000.5"],
				[RangeError, "a close reason cannot exceed 123 bytes"],
			]);
		});

		it("should close with 1011 when a handler closes with an invalid code", async () => {
			using errors = spyErrors();

			await using server = serveApp(
				new Module().ws("/bad", {
					message(socket, message) {
						socket.close(closeCode(String(message)));
					},
				}),
			);

			const client = connect(server.port, "/bad");

			client.send(999);

			expect(await codeOf(client)).toBe(1011);
			expect(errors.count(new RangeError("invalid close code 999"))).toBe(1);
		});

		it("should report the client code to close and return 0 when sending afterwards", async () => {
			const closed = Promise.withResolvers<[number, string, number]>();

			await using server = serveApp(
				new Module().ws("/bye", {
					close(socket, code, reason) {
						closed.resolve([code, reason, socket.send("late")]);
					},
				}),
			);

			const client = connect(server.port, "/bye");

			await client.opened;
			client.raw.close(4002, "done");

			expect(await closed.promise).toEqual([4002, "done", 0]);

			const silent = Promise.withResolvers<number>();

			await using other = serveApp(
				new Module().ws("/silent", {
					close(_socket, code) {
						silent.resolve(code);
					},
				}),
			);

			const quiet = connect(other.port, "/silent");

			await quiet.opened;
			quiet.raw.close();

			expect(await silent.promise).toBe(1005);
		});

		it("should terminate a connection without a close frame", async () => {
			await using server = serveApp(
				new Module().ws("/terminate", {
					message(socket) {
						socket.terminate();
					},
				}),
			);

			const client = connect(server.port, "/terminate");

			client.send(1);

			expect(await codeOf(client)).toBe(1006);
		});
	});

	describe("pub/sub", () => {
		it("should subscribe, publish to the others and leave the publisher out", async () => {
			await using server = room();

			const first = connect(server.port, "/room");
			const second = connect(server.port, "/room");
			const subscribed = { isSubscribed: true, subscribed: true, subscriptions: ["room"] };

			expect(await first.next()).toEqual(subscribed);
			expect(await second.next()).toEqual(subscribed);

			first.send({ from: "first" });

			expect(await second.next()).toEqual({ from: "first" });

			second.send({ from: "second" });

			expect(await first.next()).toEqual({ from: "second" });

			first.raw.close();
			second.raw.close();
		});

		it("should publish to the publisher with publishToSelf", async () => {
			await using server = room({ websocket: { publishToSelf: true } });

			const client = connect(server.port, "/room");

			await client.next();
			client.send({ self: true });

			expect(await client.next()).toEqual({ self: true });

			client.raw.close();
		});

		it("should publish from an http route served or through app.fetch", async () => {
			await using server = room();

			const client = connect(server.port, "/room");

			await client.next();

			const served = await sentOf(server.fetch("/announce", { method: "POST" }));

			expect(served).toBeGreaterThan(0);
			expect(await client.next()).toEqual({ text: "hi" });

			const memory = await sentOf(
				server.app.fetch(new Request("http://localhost/announce", { method: "POST" })),
			);

			expect(memory).toBeGreaterThan(0);
			expect(await client.next()).toEqual({ text: "hi" });

			using errors = spyErrors();

			expect(await statusOf(server.fetch("/invalid", { method: "POST" }))).toBe(500);
			expect(
				errors.count(
					new Error('outgoing message of topic "room" does not match its schema', {
						cause: [{ message: "invalid", path: [] }],
					}),
				),
			).toBe(1);

			client.raw.close();
		});

		it("should return 0 without subscribers or without a server", async () => {
			await using server = room();

			const sent = await sentOf(server.fetch("/announce", { method: "POST" }));

			expect(sent).toBe(0);
			expect(publish(undefined, TEXT_ROOM, { text: "hi" })).toBe(0);
			expect(() => publish(undefined, TEXT_ROOM, { text: 1 } as never)).toThrow(
				'outgoing message of topic "room" does not match its schema',
			);
			expect(publish(server.app.server, topic("t", schema<number>()), 1)).toBe(0);
		});

		it("should compress a publish() only when asked", async () => {
			const unix = socketPath();
			const opened = Promise.withResolvers<void>();

			try {
				const server = new Cudenix(
					new Module().ws("/deflate", {
						open(socket) {
							socket.subscribe(ROOM);
							opened.resolve();
						},
					}),
				).listen({ unix, websocket: { perMessageDeflate: true } });

				try {
					const firsts = firstBytesOf(unix, "/deflate", 2);

					await opened.promise;

					publish(server, ROOM, LONG_MESSAGE, false);
					publish(server, ROOM, LONG_MESSAGE, true);

					expect(await firsts).toEqual([0x81, 0xc1]);
				} finally {
					await server.stop(true);
				}
			} finally {
				await rm(unix, { force: true });
			}
		});

		it("should compress a socket publish only when asked", async () => {
			const unix = socketPath();
			const opened = Promise.withResolvers<void>();

			try {
				const server = new Cudenix(
					new Module().ws("/deflate", {
						message(socket, compress) {
							socket.publish(ROOM, LONG_MESSAGE, compress as boolean);
						},
						open(socket) {
							socket.subscribe(ROOM);
							opened.resolve();
						},
					}),
				).listen({ unix, websocket: { perMessageDeflate: true } });

				try {
					const firsts = firstBytesOf(unix, "/deflate", 2);

					await opened.promise;

					const publisher = new WebSocket(`ws+unix://${unix}:/deflate`);

					publisher.addEventListener("open", () => {
						publisher.send("false");
						publisher.send("true");
					});

					expect(await firsts).toEqual([0x81, 0xc1]);

					publisher.close();
				} finally {
					await server.stop(true);
				}
			} finally {
				await rm(unix, { force: true });
			}
		});

		it("should unsubscribe and expose cork and the buffered amount", async () => {
			await using server = serveApp(
				new Module().ws("/subs", {
					message(socket) {
						socket.subscribe(A);

						const unsubscribed = socket.unsubscribe(A);
						const corked = socket.cork((corkedSocket) => {
							corkedSocket.send("in cork");

							return 7;
						});

						socket.send({
							buffered: socket.getBufferedAmount(),
							corked,
							isSubscribed: socket.isSubscribed(A),
							raw: socket.raw.readyState,
							unsubscribed,
						});
					},
				}),
			);

			const client = connect(server.port, "/subs");

			client.send(1);

			expect(await client.next()).toBe("in cork");
			expect(await client.next()).toEqual({
				buffered: 0,
				corked: 7,
				isSubscribed: false,
				raw: 1,
				unsubscribed: true,
			});

			client.raw.close();
		});
	});

	describe("transport", () => {
		it("should report backpressure and hand drain to the handler", async () => {
			const opened = Promise.withResolvers<Socket<unknown, unknown>>();
			const sent: [result: number, buffered: number][] = [];
			const drained: [socket: unknown, buffered: number][] = [];
			const unix = `${tmpdir()}/cudenix-${crypto.randomUUID()}.sock`;

			try {
				await using server = serveApp(
					new Module().ws("/drain", {
						drain(socket) {
							drained.push([socket, socket.getBufferedAmount()]);
						},
						open(socket) {
							sent.push([
								socket.send(new Uint8Array(MEGABYTE)),
								socket.getBufferedAmount(),
							]);
							opened.resolve(socket);
						},
					}),
					{ listen: { unix, websocket: { backpressureLimit: 1024 } } },
				);

				expect(server.port).toBeUndefined();

				const client = new WebSocket(`ws+unix://${unix}:/drain`);
				const socket = await opened.promise;

				expect(sent).toHaveLength(1);
				expect(sent[0]![0]).toBe(-1);
				expect(sent[0]![1]).toBeGreaterThan(0);

				expect(drainSocket(socket)).toBeUndefined();

				const [drainedSocket, buffered] = drained.at(-1)!;

				expect(drainedSocket).toBe(socket);
				expect(buffered).toBeGreaterThanOrEqual(0);

				client.close();
			} finally {
				await rm(unix, { force: true });
			}
		});

		it("should keep a socket without a drain handler open on drain", async () => {
			const opened = Promise.withResolvers<Socket<unknown, unknown>>();

			await using server = serveApp(
				new Module().ws("/no-drain", {
					message(socket, message) {
						socket.send(message);
					},
					open(socket) {
						opened.resolve(socket);
					},
				}),
			);

			const client = connect(server.port, "/no-drain");
			const socket = await opened.promise;

			expect(drainSocket(socket)).toBeUndefined();
			expect(socket.raw.readyState).toBe(1);

			client.send({ after: "drain" });

			expect(await client.next()).toEqual({ after: "drain" });

			client.raw.close();
		});

		it("should close with 1009 past maxPayloadLength", async () => {
			await using server = serveApp(echo, {
				listen: { websocket: { maxPayloadLength: 64 } },
			});

			const client = connect(server.port, "/echo");

			client.send("x".repeat(65));

			expect(await codeOf(client)).toBe(1009);
		});

		it("should pass the transport options and the shared handlers to Bun.serve", () => {
			const { serve } = Bun;
			const captured: Bun.Serve.Options<unknown>[] = [];

			Bun.serve = ((options: Bun.Serve.Options<unknown>) => {
				captured.push(options);

				return serve(options);
			}) as typeof Bun.serve;

			const websocket = { idleTimeout: 30, sendPings: false };

			try {
				const plain = new Cudenix(new Module().route("GET", "/", ok("x"))).listen({
					hostname: "127.0.0.1",
					port: 0,
					websocket,
				});
				const sockets = new Cudenix(echo).listen({
					hostname: "127.0.0.1",
					port: 0,
					websocket,
				});

				void plain.stop(true);
				void sockets.stop(true);
			} finally {
				Bun.serve = serve;
			}

			expect("websocket" in captured[0]!).toBe(false);
			expect(Object.keys(captured[1]!.websocket!).toSorted()).toEqual([
				"close",
				"drain",
				"idleTimeout",
				"maxPayloadLength",
				"message",
				"open",
				"sendPings",
			]);
			expect(captured[1]!.websocket!.idleTimeout).toBe(30);
		});

		it("should close open sockets with 1001 on stop and run their close handlers", async () => {
			const closed = Promise.withResolvers<[number, string]>();
			const server = serveApp(
				new Module().ws("/stop", {
					close(_socket, code, reason) {
						closed.resolve([code, reason]);
					},
				}),
			);
			const client = connect(server.port, "/stop");

			await client.opened;
			await server.app.server!.stop(true);

			expect(await client.closed).toEqual({ code: 1001, reason: "Server closed" });
			expect(await closed.promise).toEqual([1001, "Server closed"]);
		});
	});

	describe("declaration", () => {
		it.each(["incoming", "outgoing"] as const)(
			"should reject a %s schema that is not a Standard Schema when the route is declared",
			(key) => {
				const message = `${key} schema of websocket route "/x" must be a Standard Schema`;

				for (const value of [
					{ parse: () => 1 },
					null,
					{ "~standard": {} },
					{ "~standard": { vendor: "test", version: 1 } },
				]) {
					expect(() =>
						new Module().ws("/x", { [key]: value as unknown as StandardSchemaV1 }),
					).toThrow(message);
				}
			},
		);

		it("should accept callable Standard Schemas", async () => {
			const callable = Object.assign(() => undefined, Text);

			await using server = serveApp(
				new Module().ws("/x", {
					incoming: callable,
					message(socket, message) {
						socket.send(message);
					},
					outgoing: callable,
				}),
			);

			const client = connect(server.port, "/x");

			client.send({ text: "hi" });

			expect(await client.next()).toEqual({ text: "hi" });

			client.raw.close();
		});

		it("should throw naming the route when a websocket follows a body validator", () => {
			const body = schema<{ name: string }>();
			const headers = schema<{ "x-user": string }>();
			const direct = new Module()
				.validator({ request: { body } })
				.ws("/chat", {}) as unknown as AnyModule;
			const inherited = new Module({ prefix: "/v1" })
				.validator({ request: { body, headers } })
				.use(new Module().ws("/chat", {})) as unknown as AnyModule;

			expect(() => new Cudenix(direct).compile()).toThrow(
				'websocket route "GET /chat" cannot follow a body validator: a handshake has no body',
			);
			expect(() =>
				new Cudenix(inherited).fetch(new Request("http://localhost/v1/chat")),
			).toThrow(
				'websocket route "GET /v1/chat" cannot follow a body validator: a handshake has no body',
			);
		});

		it("should accept a websocket after a validator without body and after a route with a body validator", async () => {
			const app = new Cudenix(
				new Module()
					.validator({ request: { headers: schema() } })
					.route("POST", "/chat", () => ok("posted"), {
						validator: { request: { body: schema() } },
					})
					.ws("/chat", {}),
			);

			const result = await app.fetch(new Request("http://localhost/chat"));

			expect(result.status).toBe(426);
		});
	});

	describe("upgrades outside a ws() route", () => {
		it("should close a socket that a handler upgraded outside a ws() route with 1011, and log it once", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);
			const unix = socketPath();

			try {
				const server = new Cudenix(
					new Module()
						.ws("/typed", { message: (socket, message) => socket.send(message) })
						.route("GET", "/own", (context) =>
							context.server?.upgrade(context.request.raw, { data: {} }) === true
								? ok("upgraded")
								: fail("refused", { status: 400 }),
						),
				).listen({ unix });

				try {
					const closed = Promise.withResolvers<number>();
					const client = new WebSocket(`ws+unix://${unix}:/own`);

					client.addEventListener("open", () => {
						client.send("hi");
					});
					client.addEventListener("close", (event) => {
						closed.resolve(event.code);
					});

					expect(await closed.promise).toBe(1011);
					expect(errors).toHaveBeenCalledTimes(1);
				} finally {
					await server.stop(true);
				}
			} finally {
				errors.mockRestore();
				await rm(unix, { force: true });
			}
		});
	});
});
