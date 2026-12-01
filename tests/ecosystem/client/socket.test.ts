import { describe, expect, it, spyOn } from "bun:test";
import { exists, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail } from "@/core/reply";
import {
	client,
	type ClientInit,
	type ClientRequestInit,
} from "@/ecosystem/client/client";
import {
	ClientSocket,
	connectSocket,
	failSocket,
} from "@/ecosystem/client/socket";

import { schema, textSchema } from "../../helpers/schema";
import { CLIENT_MODES, type ClientMode } from "../../helpers/serve-client";
import { socketPath } from "../../helpers/socket-path";
import { TLS } from "../../helpers/tls";

interface Watchable<Receive> {
	onclose: ((event: CloseEvent) => unknown) | undefined;
	onerror: ((event: Event) => unknown) | undefined;
	onmessage: ((event: MessageEvent<Receive>) => unknown) | undefined;
	onopen: ((event: Event) => unknown) | undefined;
}

interface Watched<Receive> {
	readonly closed: Promise<CloseEvent>;
	readonly errors: Event[];
	readonly messages: Receive[];
	next: () => Promise<Receive>;
	readonly opened: Promise<Event>;
}

const CLOSED = 3;
const CONNECTING = 0;
const OPEN = 1;
const FAILED = 1006;
const LINK_NAME = /^cudenix-[\da-f]{8}-[\da-f]{4}\.sock$/u;
const LINK = /^ws\+unix:\/\/(?<path>.+?):\//u;

const Text = textSchema();

const listen = <const App extends AnyModule>(
	mode: ClientMode,
	module: App,
	init?: ClientInit,
) => {
	const app = new Cudenix(module);
	const server = app.listen({ hostname: "127.0.0.1", port: 0 });

	return {
		api:
			mode === "app"
				? client(app, init)
				: client<typeof app>(server.url.origin, init),
		server,
		async [Symbol.asyncDispose]() {
			await server.stop(true);
		},
	};
};

const watch = <Receive>(socket: Watchable<Receive>): Watched<Receive> => {
	const opened = Promise.withResolvers<Event>();
	const closed = Promise.withResolvers<CloseEvent>();
	const errors: Event[] = [];
	const messages: Receive[] = [];
	const waiting: ((message: Receive) => void)[] = [];

	socket.onopen = (event): void => {
		opened.resolve(event);
	};
	socket.onclose = (event): void => {
		closed.resolve(event);
	};
	socket.onerror = (event): void => {
		errors.push(event);
	};
	socket.onmessage = (event): void => {
		const resolve = waiting.shift();

		if (resolve === undefined) {
			messages.push(event.data);
		} else {
			resolve(event.data);
		}
	};

	return {
		closed: closed.promise,
		errors,
		messages,
		next: (): Promise<Receive> => {
			if (messages.length > 0) {
				return Promise.resolve(messages.shift()!);
			}

			const pending = Promise.withResolvers<Receive>();

			waiting.push(pending.resolve);

			return pending.promise;
		},
		opened: opened.promise,
	};
};

const codeOf = async (closed: Promise<CloseEvent>): Promise<number> => {
	const { code } = await closed;

	return code;
};

const echo = () =>
	new Module().ws("/echo", {
		message(socket, message) {
			socket.send(message);
		},
	});

const guarded = () =>
	new Module()
		.validator({ request: { query: schema<{ page: string }>() } })
		.store(({ request }) =>
			request.raw.headers.get("authorization") === "secret"
				? {
						cookie: request.raw.headers.get("cookie"),
						token: request.raw.headers.get("x-token"),
					}
				: fail("unauthorized", { status: 401 }),
		)
		.ws("/chat/:room", {
			open(socket) {
				socket.send({
					...socket.data.store,
					page: socket.data.request.query.page,
					room: socket.data.request.params.room,
				});
			},
		});

const rawShape = new Cudenix(new Module().ws("/raw", {}));

const errorOf = (event: Event | undefined): unknown =>
	(event as ErrorEvent | undefined)?.error;

const BROWSER_COOKIES =
	"a browser cannot send the cookies of a call, only those of its own cookie jar";
const BROWSER_HEADERS = "a browser WebSocket cannot send headers";
const TOKEN = /^[!#$%&'*+\-.^_`|~\w]+$/u;

const browserWebSocket = (seen: unknown[][]) =>
	class BrowserWebSocket extends EventTarget {
		binaryType = "blob";
		onclose: unknown = null;
		onerror: unknown = null;
		onmessage: unknown = null;
		onopen: unknown = null;

		constructor(url: string, protocols?: unknown) {
			super();
			seen.push([url, protocols]);

			const list =
				protocols === undefined
					? []
					: typeof protocols === "string"
						? [protocols]
						: [...(protocols as Iterable<unknown>)];

			for (const protocol of list) {
				if (typeof protocol !== "string" || !TOKEN.test(protocol)) {
					throw new DOMException(
						`The subprotocol '${String(protocol)}' is invalid.`,
						"SyntaxError",
					);
				}
			}
		}

		close(): void {
			seen.push(["close"]);
		}
	};

describe("ecosystem/client/socket", () => {
	describe.each(CLIENT_MODES)("with %s", (mode) => {
		it("should open and echo JSON text and binary messages", async () => {
			await using served = listen(mode, echo());

			const socket = served.api.echo.ws();
			const watched = watch(socket);

			await watched.opened;

			expect(socket.readyState).toBe(OPEN);
			expect(socket.raw).toBeInstanceOf(WebSocket);

			socket.send({ a: [1, "b"] });

			expect(await watched.next()).toEqual({ a: [1, "b"] });

			socket.send(new Uint8Array([1, 2, 3]));

			const binary = await watched.next();

			expect(binary).toBeInstanceOf(Uint8Array);
			expect(binary).toEqual(new Uint8Array([1, 2, 3]));

			socket.close();
		});

		it("should throw InvalidStateError when sending before the socket opens", async () => {
			await using served = listen(mode, echo());

			const socket = served.api.echo.ws();
			const watched = watch(socket);

			expect(socket.readyState).toBe(CONNECTING);
			expect(() => {
				socket.send(1);
			}).toThrow(
				expect.objectContaining({ name: "InvalidStateError" }) as Error,
			);

			await watched.opened;
			socket.close();
		});

		it("should close with a code and reason the server sees", async () => {
			const seen = Promise.withResolvers<[number, string]>();

			await using served = listen(
				mode,
				new Module().ws("/bye", {
					close(_socket, code, reason) {
						seen.resolve([code, reason]);
					},
				}),
			);

			const socket = served.api.bye.ws();
			const watched = watch(socket);

			await watched.opened;
			socket.close(4001, "bye");

			expect(await seen.promise).toEqual([4001, "bye"]);
			expect(await codeOf(watched.closed)).toBe(4001);
			expect(socket.readyState).toBe(CLOSED);
		});

		it("should report the 1007 the server sends for a message its schema rejects", async () => {
			await using served = listen(
				mode,
				new Module().ws("/typed", {
					incoming: Text,
					message(socket, message) {
						socket.send(message);
					},
				}),
			);

			const socket = served.api.typed.ws();
			const watched = watch(socket);

			await watched.opened;
			socket.send({ text: 1 } as never);

			const closed = await watched.closed;

			expect(closed.code).toBe(1007);
			expect(closed.reason).toBe("invalid message");
		});

		it("should report the 1011 of a handler that throws", async () => {
			const errors = spyOn(console, "error").mockReturnValue(undefined);

			try {
				await using served = listen(
					mode,
					new Module().ws("/broken", {
						message() {
							throw new Error("broken");
						},
					}),
				);

				const socket = served.api.broken.ws();
				const watched = watch(socket);

				await watched.opened;
				socket.send(1);

				expect(await codeOf(watched.closed)).toBe(1011);
			} finally {
				errors.mockRestore();
			}
		});

		it("should report the 1001 of a server that stops", async () => {
			await using served = listen(mode, echo());

			const socket = served.api.echo.ws();
			const watched = watch(socket);

			await watched.opened;
			await served.server.stop(true);

			expect(await codeOf(watched.closed)).toBe(1001);
		});

		it("should fire onerror and a 1006 close for a refused handshake", async () => {
			await using served = listen(mode, guarded());

			const socket = served.api.chat[":room"].ws({
				params: { room: "a" },
				query: { page: "1" },
			});
			const watched = watch(socket);
			const closed = await watched.closed;

			expect(closed.code).toBe(FAILED);
			expect(watched.errors.length).toBe(1);
			expect(socket.readyState).toBe(CLOSED);
		});

		it("should send headers, cookies, params and query in the handshake", async () => {
			await using served = listen(mode, guarded(), {
				headers: { authorization: "secret" },
			});

			const socket = served.api.chat[":room"].ws({
				cookies: { session: "a b;c" },
				headers: { "x-token": "t1" },
				params: { room: "lobby" },
				query: { page: "2" },
			});
			const watched = watch(socket);

			expect(await watched.next()).toEqual({
				cookie: "session=a%20b%3Bc",
				page: "2",
				room: "lobby",
				token: "t1",
			});

			socket.close();
		});

		it("should negotiate the first protocol", async () => {
			await using served = listen(mode, echo());

			const socket = served.api.echo.ws({ protocols: ["chat", "v2"] });
			const watched = watch(socket);

			await watched.opened;

			expect(socket.protocol).toBe("chat");

			socket.close();
		});

		it("should connect once an async init resolves", async () => {
			const gate = Promise.withResolvers<{
				headers: Record<string, string>;
			}>();

			await using served = listen(
				mode,
				guarded(),
				async () => gate.promise,
			);

			const socket = served.api.chat[":room"].ws({
				params: { room: "late" },
				query: { page: "3" },
			});
			const watched = watch(socket);

			expect(socket.raw).toBeUndefined();
			expect(socket.readyState).toBe(CONNECTING);
			expect(socket.protocol).toBe("");
			expect(() => {
				socket.send(undefined);
			}).toThrow(
				expect.objectContaining({ name: "InvalidStateError" }) as Error,
			);

			gate.resolve({ headers: { authorization: "secret" } });

			expect(await watched.next()).toEqual({
				cookie: null,
				page: "3",
				room: "late",
				token: null,
			});
			expect(socket.raw).toBeInstanceOf(WebSocket);

			socket.close();
		});

		it("should connect with a sync init function", async () => {
			await using served = listen(mode, guarded(), () => ({
				headers: { authorization: "secret" },
			}));

			const socket = served.api.chat[":room"].ws({
				params: { room: "now" },
				query: { page: "4" },
			});
			const watched = watch(socket);

			expect(await watched.next()).toEqual({
				cookie: null,
				page: "4",
				room: "now",
				token: null,
			});

			socket.close();
		});

		it("should fail with 1006 when closed before an async init resolves", async () => {
			const gate = Promise.withResolvers<ClientRequestInit>();

			await using served = listen(mode, echo(), async () => gate.promise);

			const socket = served.api.echo.ws();
			const watched = watch(socket);

			socket.close();

			expect(socket.readyState).toBe(CLOSED);

			gate.resolve({});

			expect(await codeOf(watched.closed)).toBe(FAILED);
			expect(watched.errors.length).toBe(1);
			expect(socket.raw).toBeUndefined();
		});

		it("should fail with 1006 when an async init rejects", async () => {
			await using served = listen(mode, echo(), async () => {
				throw new Error("no token");
			});

			const socket = served.api.echo.ws();
			const watched = watch(socket);

			expect(await codeOf(watched.closed)).toBe(FAILED);
			expect(watched.errors.length).toBe(1);
			expect(errorOf(watched.errors[0])).toEqual(new Error("no token"));
			expect(socket.readyState).toBe(CLOSED);
		});

		it("should report an init that throws as an error event, not a throw", async () => {
			const thrown = new Error("token store down");

			await using served = listen(mode, echo(), () => {
				throw thrown;
			});

			const socket = served.api.echo.ws();
			const watched = watch(socket);
			const closed = await watched.closed;

			expect([closed.code, closed.wasClean]).toEqual([FAILED, false]);
			expect(watched.errors.length).toBe(1);
			expect(watched.errors[0]).toBeInstanceOf(ErrorEvent);
			expect(errorOf(watched.errors[0])).toBe(thrown);
			expect((watched.errors[0] as ErrorEvent).message).toBe(
				"token store down",
			);
			expect(socket.raw).toBeUndefined();
		});

		it.each([
			["sync", (init: ClientRequestInit) => () => init],
			["async", (init: ClientRequestInit) => async () => init],
			["static", (init: ClientRequestInit) => init],
		] as const)(
			"should report an invalid header of a %s init as an error event",
			async (_, make) => {
				await using served = listen(
					mode,
					echo(),
					make({ headers: { "x-token": "a\nb" } }),
				);

				const socket = served.api.echo.ws();
				const watched = watch(socket);

				expect(await codeOf(watched.closed)).toBe(FAILED);
				expect(errorOf(watched.errors[0])).toBeInstanceOf(TypeError);
			},
		);
	});

	it("should throw synchronously for an app that does not listen", () => {
		const api = client(new Cudenix(echo()));

		expect(() => api.echo.ws()).toThrow(
			new Error("client(app) needs app.listen() for WebSockets"),
		);
	});

	it("should throw synchronously for an app whose server stopped", async () => {
		const app = new Cudenix(echo());
		const server = app.listen({ hostname: "127.0.0.1", port: 0 });

		await server.stop(true);

		expect(server.port).toBe(0);
		expect(() => client(app).echo.ws()).toThrow(
			new Error("client(app) needs app.listen() for WebSockets"),
		);
	});

	it("should throw param errors synchronously, before the init runs", async () => {
		let calls = 0;

		const app = new Cudenix(guarded());
		const api = client(app, () => {
			calls++;

			return {};
		});
		const server = app.listen({ hostname: "127.0.0.1", port: 0 });

		try {
			expect(() =>
				api.chat[":room"].ws({
					params: { room: ".." },
					query: { page: "1" },
				}),
			).toThrow(new Error('path param "room" cannot be "." or ".."'));
			expect(calls).toBe(0);
		} finally {
			await server.stop(true);
		}
	});

	describe("unix", () => {
		it("should connect client(app) to a server on a unix socket", async () => {
			const unix = socketPath();
			const app = new Cudenix(guarded());
			const server = app.listen({ unix });

			try {
				const socket = client(app, {
					headers: { authorization: "secret" },
				}).chat[":room"].ws({
					params: { room: "u" },
					query: { page: "5" },
				});
				const watched = watch(socket);

				expect(await watched.next()).toEqual({
					cookie: null,
					page: "5",
					room: "u",
					token: null,
				});
				expect(socket.raw!.url).toStartWith("ws+unix://");

				socket.close();
				await watched.closed;
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should connect client(url) through the unix socket of an async init", async () => {
			const unix = socketPath();
			const app = new Cudenix(echo());
			const server = app.listen({ unix });

			try {
				const socket = client<typeof app>(
					"http://localhost",
					async () => ({ unix }),
				).echo.ws();
				const watched = watch(socket);

				await watched.opened;
				socket.send({ a: 1 });

				expect(await watched.next()).toEqual({ a: 1 });

				socket.close();
				await watched.closed;
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should keep the path of the base on the unix socket of the init", async () => {
			const unix = socketPath();
			const paths: string[] = [];
			const server = Bun.serve({
				fetch(request, bunServer) {
					paths.push(new URL(request.url).pathname);

					return bunServer.upgrade(request)
						? undefined
						: new Response(null, { status: 400 });
				},
				unix,
				websocket: {
					message(): void {
						// the socket closes as it opens
					},
					open(socket): void {
						socket.close(1000);
					},
				},
			});

			try {
				for (const base of [
					"http://localhost/api",
					"http://localhost/api/",
					"http://localhost",
				]) {
					await watch(
						client<typeof rawShape>(base, { unix }).raw.ws(),
					).closed;
				}

				expect(paths).toEqual(["/api/raw", "/api/raw", "/raw"]);
			} finally {
				await server.stop(true);
				await rm(unix, { force: true });
			}
		});

		it("should connect through a socket path that ws+unix cannot carry, and remove the link once settled", async () => {
			const directory = `${tmpdir()}/cudenix-${crypto.randomUUID()} ñ?#:`;

			await mkdir(directory);

			const unix = `${directory}/s.sock`;
			const app = new Cudenix(echo());
			const server = app.listen({ unix });

			try {
				for (const connect of [
					() => client(app).echo.ws(),
					() => {
						const previous = process.env.TMPDIR;

						process.env.TMPDIR = directory;

						try {
							return client<typeof app>("http://localhost", {
								unix,
							}).echo.ws();
						} finally {
							process.env.TMPDIR = previous;
						}
					},
				]) {
					const socket = connect();
					const watched = watch(socket);

					await watched.opened;
					socket.send({ a: 1 });

					expect(await watched.next()).toEqual({ a: 1 });

					const link = LINK.exec(socket.raw!.url)!.groups!.path!;

					expect(link).not.toBe(unix);
					expect(await exists(link)).toBe(false);

					socket.close();
					await watched.closed;
				}

				const links = async (): Promise<string[]> => {
					const names = await readdir(tmpdir());

					return names.filter((name) => LINK_NAME.test(name));
				};
				const before = await links();

				for (const connect of [
					() =>
						client<typeof app>("http://localhost", async () => ({
							unix,
						})).echo.ws(),
					() => client(app).echo.ws(),
				]) {
					const early = connect();
					const watched = watch(early);

					early.close();

					expect(early.raw).toBeUndefined();
					expect(await codeOf(watched.closed)).toBe(FAILED);
					expect(watched.errors.length).toBe(1);
					expect(await links()).toEqual(before);
				}
			} finally {
				await server.stop(true);
				await rm(directory, { force: true, recursive: true });
			}
		});

		it("should still see Bun encode the socket path of ws+unix and only report it raw in server.address", async () => {
			const directory = `${tmpdir()}/cudenix-${crypto.randomUUID()} ñ`;

			await mkdir(directory);

			const unix = `${directory}/s.sock`;
			const server = Bun.serve({
				fetch: (request, bunServer) =>
					bunServer.upgrade(request)
						? undefined
						: new Response(null, { status: 400 }),
				unix,
				websocket: {
					message(): void {
						// the socket only has to open
					},
				},
			});

			try {
				const raw = new WebSocket(`ws+unix://${unix}:/x`);
				const settled = Promise.withResolvers<string>();

				raw.onerror = (): void => {
					settled.resolve("error");
				};
				raw.onopen = (): void => {
					settled.resolve("open");
					raw.close();
				};

				expect(await settled.promise).toBe("error");
				// @ts-expect-error bun-types omits Server#address, so unixPathOf reads it through a cast
				expect(server.address).toBe(unix);
				expect(server.url.pathname).not.toBe(unix);
				expect(
					() => new WebSocket("ws+unix:///tmp/a#b.sock:/x"),
				).toThrow();
			} finally {
				await server.stop(true);
				await rm(directory, { force: true, recursive: true });
			}
		});

		it("should fail asynchronously against a unix server that stopped, which Bun cannot tell apart", async () => {
			const unix = socketPath();
			const app = new Cudenix(echo());
			const server = app.listen({ unix });

			await server.stop(true);
			await rm(unix, { force: true });

			expect(server.port).toBeUndefined();

			const watched = watch(client(app).echo.ws());

			expect(await codeOf(watched.closed)).toBe(FAILED);
			expect(watched.errors.length).toBe(1);
		});
	});

	it("should pass the protocols, proxy and tls of the init beside the headers", async () => {
		const seen: unknown[] = [];
		const Original = globalThis.WebSocket;

		globalThis.WebSocket = class extends Original {
			constructor(url: string | URL, options?: Bun.WebSocketOptions) {
				seen.push(options);
				super(url, options);
			}
		} as typeof WebSocket;

		try {
			const socket = client<typeof rawShape>("http://127.0.0.1:9", {
				headers: { "x-a": "1" },
				proxy: "http://127.0.0.1:9",
				tls: { rejectUnauthorized: false },
			}).raw.ws({ protocols: ["chat"] });
			const watched = watch(socket);

			socket.close();
			await watched.closed;

			expect(seen).toEqual([
				{
					headers: { "x-a": "1" },
					protocols: ["chat"],
					proxy: "http://127.0.0.1:9",
					tls: { rejectUnauthorized: false },
				},
			]);
		} finally {
			globalThis.WebSocket = Original;
		}
	});

	describe("tls", () => {
		it.each(CLIENT_MODES)(
			"should pass the tls options of the init to the WebSocket with %s",
			async (mode) => {
				const app = new Cudenix(echo());
				const server = app.listen({
					hostname: "127.0.0.1",
					port: 0,
					tls: TLS,
				});

				try {
					const init = { tls: { rejectUnauthorized: false } };
					const api =
						mode === "app"
							? client(app, init)
							: client<typeof app>(server.url.origin, init);
					const socket = api.echo.ws();
					const watched = watch(socket);

					await watched.opened;

					expect(socket.raw!.url).toStartWith("wss://");

					socket.send("x");

					expect(await watched.next()).toBe("x");

					socket.close();
					await watched.closed;

					const refused = watch(
						mode === "app"
							? client(app).echo.ws()
							: client<typeof app>(server.url.origin).echo.ws(),
					);

					expect(await codeOf(refused.closed)).toBe(FAILED);
				} finally {
					await server.stop(true);
				}
			},
		);
	});

	it("should fire onerror and close with a reason for a text message that is not JSON", async () => {
		const seen = Promise.withResolvers<[number, string]>();
		const server = Bun.serve({
			fetch(request, upgrader): Response | undefined {
				return upgrader.upgrade(request)
					? undefined
					: new Response(null, { status: 400 });
			},
			hostname: "127.0.0.1",
			port: 0,
			websocket: {
				close(_socket, code, reason): void {
					seen.resolve([code, reason]);
				},
				message(): void {
					// the client never sends
				},
				open(socket): void {
					socket.send("{oops");
					socket.send("1");
				},
			},
		});

		try {
			const socket = client<typeof rawShape>(server.url.origin).raw.ws();
			const watched = watch(socket);

			await watched.closed;

			expect(watched.errors.length).toBe(1);
			expect(errorOf(watched.errors[0])).toEqual(
				new TypeError("a socket message is not JSON"),
			);
			expect(watched.messages).toEqual([]);
			expect(socket.readyState).toBe(CLOSED);
			expect(await seen.promise).toEqual([1000, "invalid message"]);
		} finally {
			await server.stop(true);
		}
	});

	it("should fail a socket without handlers and refuse to connect it afterwards", () => {
		const socket = new ClientSocket();

		failSocket(socket);

		expect(socket.readyState).toBe(CLOSED);

		const watched = watch(socket);

		connectSocket(
			socket,
			"ws://127.0.0.1:1/",
			undefined,
			undefined,
			undefined,
		);

		expect(socket.raw).toBeUndefined();
		expect(watched.errors.length).toBe(1);
		expect(errorOf(watched.errors[0])).toBeUndefined();
	});

	it("should close a failed socket as not clean", async () => {
		const socket = new ClientSocket();
		const watched = watch(socket);

		failSocket(socket);

		const closed = await watched.closed;

		expect([closed.code, closed.wasClean]).toEqual([FAILED, false]);
	});

	describe("browser", () => {
		it("should construct a WebSocket from the url and protocols alone, leaving the init out", () => {
			const seen: unknown[][] = [];
			const Original = globalThis.WebSocket;

			globalThis.WebSocket = browserWebSocket(seen) as never;

			try {
				const socket = new ClientSocket();

				connectSocket(
					socket,
					"wss://api.example/raw",
					new Headers({ authorization: "secret" }),
					{ protocols: ["v1"] },
					{
						proxy: "http://127.0.0.1:9",
						tls: { rejectUnauthorized: false },
					},
					true,
				);
				socket.close();

				expect(seen).toEqual([
					["wss://api.example/raw", ["v1"]],
					["close"],
				]);
				expect(socket.raw!.binaryType).toBe("arraybuffer");
			} finally {
				globalThis.WebSocket = Original;
			}
		});

		it("should throw instead of dropping the call's headers", () => {
			const call = { headers: { authorization: "secret" } };
			const seen: unknown[][] = [];
			const Original = globalThis.WebSocket;

			globalThis.WebSocket = browserWebSocket(seen) as never;

			try {
				expect(() =>
					connectSocket(
						new ClientSocket(),
						"wss://api.example/raw",
						undefined,
						call,
						undefined,
						true,
					),
				).toThrow(new TypeError(BROWSER_HEADERS));
				expect(seen).toEqual([]);
			} finally {
				globalThis.WebSocket = Original;
			}
		});

		it("should connect a browser bundle of the client, where Bun and process are undefined, whatever the init sends", async () => {
			const build = await Bun.build({
				entrypoints: [
					`${import.meta.dir}/../../../src/ecosystem/client/index.ts`,
				],
				format: "cjs",
				target: "browser",
			});
			const file = `${tmpdir()}/cudenix-${crypto.randomUUID()}.cjs`;

			try {
				await Bun.write(
					file,
					`const load = (Bun, WebSocket, process) => {
const module = { exports: {} };
const exports = module.exports;
${await build.outputs[0]!.text()}
return module.exports;
};
const seen = [];
class BrowserWebSocket extends EventTarget {
	constructor(url, protocols) {
		super();
		seen.push([url, protocols]);
		for (const protocol of protocols === undefined ? [] : typeof protocols === "string" ? [protocols] : [...protocols]) {
			if (typeof protocol !== "string" || !${TOKEN.toString()}.test(protocol)) {
				throw new DOMException("The subprotocol '" + String(protocol) + "' is invalid.", "SyntaxError");
			}
		}
	}
	close() {}
}
const { client } = load(undefined, BrowserWebSocket, undefined);
const raw = (init) => client("https://api.example", init).raw;
const failed = (call) =>
	new Promise((resolve) => {
		const socket = raw().ws(call);
		let message;
		socket.onerror = (event) => {
			message = event.error?.message;
		};
		socket.onclose = (event) => {
			resolve([event.code, message]);
		};
	});
raw().ws({ protocols: ["v1"] });
raw({ headers: { authorization: "secret" }, proxy: "http://127.0.0.1:9" }).ws({ protocols: ["v1"] });
raw(async () => ({ headers: { authorization: "secret" } })).ws();
await new Promise((resolve) => setTimeout(resolve, 0));
const opened = [...seen];
const failures = [await failed({ headers: { authorization: "secret" } }), await failed({ cookies: { session: "s" } })];
const cookies = await raw().get({ cookies: { session: "s" } }).then(() => "sent", (error) => error.message);
process.stdout.write(JSON.stringify({ cookies, failures, opened, seen: seen.length }));
`,
				);

				const child = Bun.spawn([process.execPath, file], {
					stderr: "pipe",
					stdout: "pipe",
				});
				const [output, errors, code] = await Promise.all([
					new Response(child.stdout).text(),
					new Response(child.stderr).text(),
					child.exited,
				]);

				expect([code, errors]).toEqual([0, ""]);
				expect(JSON.parse(output)).toEqual({
					cookies: BROWSER_COOKIES,
					failures: [
						[FAILED, BROWSER_HEADERS],
						[FAILED, BROWSER_COOKIES],
					],
					opened: [
						["wss://api.example/raw", ["v1"]],
						["wss://api.example/raw", ["v1"]],
						["wss://api.example/raw", null],
					],
					seen: 3,
				});
			} finally {
				await rm(file, { force: true });
			}
		});
	});
});
