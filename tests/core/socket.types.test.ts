import { describe, expect, expectTypeOf, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { type AnyModule, Module } from "@/core/module";
import { fail, ok } from "@/core/reply";
import {
	publish,
	type Socket,
	type SocketMessages,
	type Topic,
	topic,
} from "@/core/socket";

import { schema } from "../helpers/schema";

const ChatIn = schema<{ text: string }, { draft?: boolean; text: string }>();
const ChatOut = schema<
	{ at: Date; text: string },
	{ at: string; text: string }
>();

const Room = topic("room", ChatOut);

const sendPong = (socket: Socket<"ping" | "pong", unknown>): number =>
	socket.send("pong");

const greet = (
	socket: Socket<
		string,
		{
			readonly request: { params: { room: string } };
			readonly store: NonNullable<unknown>;
		}
	>,
): number => socket.send(socket.data.request.params.room);

const auth = new Module().store(({ request }) =>
	request.raw.headers.get("authorization") === "secret"
		? { user: { id: "u1" } }
		: fail("unauthorized" as const, { status: 401 }),
);

describe("core/socket types", () => {
	describe("messages and connection data", () => {
		it("should infer the incoming output, the outgoing input, and the connection data", () => {
			new Module({ prefix: "/rooms" })
				.use(auth)
				.store(() => ({ seen: new Set<string>() }))
				.ws(
					"/:room",
					{
						close(socket, code, reason) {
							expectTypeOf(code).toEqualTypeOf<number>();
							expectTypeOf(reason).toEqualTypeOf<string>();
							expectTypeOf(
								socket.data.request.params.room,
							).toEqualTypeOf<string>();
						},
						drain(socket) {
							expectTypeOf(
								socket.getBufferedAmount(),
							).toEqualTypeOf<number>();
						},
						incoming: ChatIn,
						message(socket, message) {
							expectTypeOf(message).toEqualTypeOf<{
								text: string;
							}>();
							expectTypeOf(
								socket.data.request.params.room,
							).toEqualTypeOf<string>();
							expectTypeOf(
								socket.data.request.query.since,
							).toEqualTypeOf<number>();
							expectTypeOf(
								socket.data.store.user.id,
							).toEqualTypeOf<string>();
							expectTypeOf(socket.data.store.seen).toEqualTypeOf<
								Set<string>
							>();
							expectTypeOf(
								socket.send({ at: "x", text: message.text }),
							).toEqualTypeOf<number>();
							expectTypeOf(
								socket.publish(Room, { at: "x", text: "y" }),
							).toEqualTypeOf<number>();
							expectTypeOf(
								socket.cork(
									(corked) => corked.data.store.user.id,
								),
							).toEqualTypeOf<string>();
							expectTypeOf(socket.raw).toEqualTypeOf<
								Bun.ServerWebSocket<unknown>
							>();
							expectTypeOf(socket.subscriptions).toEqualTypeOf<
								string[]
							>();
							expectTypeOf(
								socket.subscribe(Room),
							).toEqualTypeOf<boolean>();
							expectTypeOf(
								socket.unsubscribe(Room),
							).toEqualTypeOf<boolean>();
							expectTypeOf(
								socket.isSubscribed(Room),
							).toEqualTypeOf<boolean>();
							expectTypeOf<
								Parameters<typeof socket.close>
							>().toEqualTypeOf<
								[
									code?: number | undefined,
									reason?: string | undefined,
								]
							>();
							expectTypeOf<
								ReturnType<typeof socket.terminate>
							>().toBeVoid();

							// @ts-expect-error - the outgoing input needs at as a string
							socket.send({ at: new Date(), text: "y" });
							socket.publish(Room, {
								// @ts-expect-error - the topic input needs at as a string
								at: new Date(),
								text: "y",
							});
							// @ts-expect-error - the connection data does not keep the request
							void socket.data.request.raw;
							// @ts-expect-error - a handshake has no body
							void socket.data.request.body;
						},
						open(socket) {
							expectTypeOf(socket).toExtend<
								Socket<
									{ at: string; text: string },
									unknown,
									{ at: Date; text: string }
								>
							>();
							expectTypeOf(socket.data.request).toEqualTypeOf<
								{ params: { room: string } } & {
									query: { since: number };
								}
							>();
							expectTypeOf(socket.data.store).toEqualTypeOf<
								{ seen: Set<string> } & { user: { id: string } }
							>();
						},
						outgoing: ChatOut,
					},
					{
						validator: {
							request: {
								query: schema<
									{ since: number },
									{ since: string }
								>(),
							},
						},
					},
				);
		});

		it("should leave untyped channels as unknown", () => {
			new Module().ws("/echo", {
				message(socket, message) {
					expectTypeOf(message).toEqualTypeOf<unknown>();
					expectTypeOf<
						Parameters<typeof socket.send>
					>().toEqualTypeOf<
						[message: unknown, compress?: boolean | undefined]
					>();
					expectTypeOf(socket.data.request).toEqualTypeOf<
						NonNullable<unknown>
					>();
				},
			});
		});
	});

	describe("route tree", () => {
		it("should keep the request from the path when open is declared apart and annotated", () => {
			const rooms = new Module().ws("/rooms/:room", { open: greet });

			expectTypeOf<
				NonNullable<
					(typeof rooms)["~routes"]
				>["rooms"][":room"]["ws"]["request"]
			>().toEqualTypeOf<{ params: { room: string } }>();
		});

		it("should add a ws leaf with the handshake inputs and no handshake failures", () => {
			const rooms = new Module({ prefix: "/rooms" })
				.use(auth)
				.ws(
					"/:room",
					{ incoming: ChatIn, outgoing: ChatOut },
					{
						validator: {
							request: {
								query: schema<
									{ since: number },
									{ since: string }
								>(),
							},
						},
					},
				);

			type Leaf = NonNullable<
				(typeof rooms)["~routes"]
			>["rooms"][":room"]["ws"];

			expectTypeOf<Leaf["method"]>().toEqualTypeOf<"WS">();
			expectTypeOf<Leaf["request"]>().toEqualTypeOf<
				{ params: { room: string } } & { query: { since: string } }
			>();
			expectTypeOf<Leaf["response"]>().toEqualTypeOf<
				SocketMessages<
					{ draft?: boolean; text: string },
					{ at: Date; text: string }
				>
			>();
		});

		it("should type an untyped socket as unknown messages", () => {
			const echo = new Module().ws("/echo", {});

			expectTypeOf<
				NonNullable<(typeof echo)["~routes"]>["echo"]["ws"]
			>().toEqualTypeOf<{
				method: "WS";
				request: NonNullable<unknown>;
				response: SocketMessages<unknown, unknown>;
			}>();
		});

		it("should share a branch with a GET on the same path", () => {
			const shared = new Module()
				.ws("/chat", {})
				.route("GET", "/chat", ok("history"));

			type Branch = NonNullable<(typeof shared)["~routes"]>["chat"];

			expectTypeOf<keyof Branch>().toEqualTypeOf<"get" | "ws">();
			expectTypeOf<Branch["ws"]["method"]>().toEqualTypeOf<"WS">();
			expectTypeOf<Branch["get"]["method"]>().toEqualTypeOf<"GET">();
		});

		it("should carry prefixes through groups and use", () => {
			const grouped = new Module({ prefix: "/api" }).group(
				(group) =>
					group.ws("/live/:id", {
						message(socket) {
							expectTypeOf(
								socket.data.request.params.id,
							).toEqualTypeOf<string>();
						},
					}),
				{ prefix: "/v1" },
			);
			const used = new Module({ prefix: "/outer" }).use(
				new Module({ prefix: "/inner" }).ws("/feed", {}),
			);

			expectTypeOf<
				NonNullable<
					(typeof grouped)["~routes"]
				>["api"]["v1"]["live"][":id"]["ws"]["request"]
			>().toEqualTypeOf<{ params: { id: string } }>();
			expectTypeOf<
				NonNullable<
					(typeof used)["~routes"]
				>["outer"]["inner"]["feed"]["ws"]["method"]
			>().toEqualTypeOf<"WS">();
		});
	});

	describe("publish", () => {
		it("should type the message by the schema input", () => {
			new Module().route("POST", "/announce", ({ server }) =>
				ok({ sent: publish(server, Room, { at: "now", text: "hi" }) }),
			);

			expectTypeOf(
				publish(undefined, Room, { at: "now", text: "hi" }),
			).toEqualTypeOf<number>();

			// @ts-expect-error - publish validates with the topic input
			publish(undefined, Room, { text: "y" });
		});

		it("should take the message type from the schema only", () => {
			// @ts-expect-error - the message cannot widen the topic input
			publish(undefined, Room, { at: 1, text: "y" });
			// @ts-expect-error - the schema must be a Standard Schema
			topic("room", { validate: () => true });

			expectTypeOf(Room).toEqualTypeOf<
				Topic<{ at: string; text: string }, { at: Date; text: string }>
			>();
			expectTypeOf(topic("room")).toEqualTypeOf<Topic<unknown>>();
			expectTypeOf<
				Parameters<typeof publish<{ a: string }>>[2]
			>().toEqualTypeOf<{ a: string }>();
		});
	});

	describe("topics", () => {
		const Price = schema<{ price: number }>();
		const Chat = schema<{ text: string }>();
		const Prices = topic("room", Price);
		const Chats = topic("room", Chat);

		it("should subscribe a socket only to topics whose messages its outgoing schema covers", () => {
			new Module()
				.ws("/prices", {
					open(socket) {
						socket.subscribe(Prices);
						socket.publish(Prices, { price: 1 });
						socket.publish(Chats, { text: "a" });
						// @ts-expect-error - a chat socket cannot receive prices
						socket.subscribe(Chats);
						// @ts-expect-error - the message follows the topic schema
						socket.publish(Prices, { text: "a" });
						socket.unsubscribe(Chats);
						socket.isSubscribed(Chats);
					},
					outgoing: Price,
				})
				.ws("/chat/:id", {
					open(socket) {
						socket.subscribe(Chats);
						socket.subscribe(
							topic(
								`room:${socket.data.request.params.id}`,
								Chat,
							),
						);
						// @ts-expect-error - a chat socket cannot receive prices
						socket.subscribe(Prices);
						// @ts-expect-error - an untyped topic carries unknown messages
						socket.subscribe(topic("room"));
						// @ts-expect-error - topics are objects, not names
						socket.subscribe("room");
					},
					outgoing: Chat,
				})
				.ws("/any", {
					open(socket) {
						socket.subscribe(Prices);
						socket.subscribe(Chats);
						socket.subscribe(topic("room"));
					},
				});
		});

		it("should subscribe to a topic of a narrower output", () => {
			new Module().ws("/kinds", {
				open(socket) {
					socket.subscribe(topic("a", schema<{ kind: "a" }>()));
					// @ts-expect-error - "c" is not a kind of this socket
					socket.subscribe(topic("c", schema<{ kind: "c" }>()));
				},
				outgoing: schema<{ kind: "a" | "b" }>(),
			});
		});
	});

	describe("parameter variance", () => {
		const Kinds = schema<{ kind: "a" | "b"; text: string }>();
		const Ping = schema<"ping">();

		it("should reject a message handler that narrows the incoming output", () => {
			new Module().ws("/method", {
				incoming: Kinds,
				// @ts-expect-error - the handler would miss the "b" messages the schema lets through
				message(_socket, message: { kind: "a"; text: string }) {
					return message.kind;
				},
			});
			new Module().ws("/arrow", {
				incoming: Kinds,
				// @ts-expect-error - the handler would miss the "b" messages the schema lets through
				message: (_socket, message: { kind: "a"; text: string }) =>
					message.kind,
			});
		});

		it("should reject handlers that widen the outgoing messages of their socket", () => {
			new Module().ws("/open", {
				// @ts-expect-error - the socket only declares "ping"
				open: sendPong,
				outgoing: Ping,
			});
			new Module().ws("/close", {
				// @ts-expect-error - the socket only declares "ping"
				close: sendPong,
				outgoing: Ping,
			});
			new Module().ws("/drain", {
				// @ts-expect-error - the socket only declares "ping"
				drain: sendPong,
				outgoing: Ping,
			});
		});

		it("should not pass a socket where one with more outgoing messages is expected", () => {
			const pingOnly = {} as Socket<"ping", unknown>;

			// @ts-expect-error - the socket only declares "ping"
			void (() => sendPong(pingOnly));
			void (() =>
				pingOnly.cork(
					// @ts-expect-error - the socket only declares "ping"
					(socket: Socket<"ping" | "pong", unknown>) =>
						socket.send("pong"),
				));
			expectTypeOf<Socket<"ping", unknown>>().not.toExtend<
				Socket<"ping" | "pong", unknown>
			>();
			expectTypeOf<Socket<"ping" | "pong", unknown>>().toExtend<
				Socket<"ping", unknown>
			>();
		});
	});

	describe("invalid declarations", () => {
		it("should reject a body validator, response schemas, and a backslash path", () => {
			expect(() =>
				new Module().ws(
					"/body",
					{},
					{
						validator: {
							// @ts-expect-error - a handshake has no body to validate
							request: { body: schema<{ a: string }>() },
						},
					},
				),
			).toThrow("a websocket handshake has no body to validate");
			expect(() =>
				new Module().ws(
					"/response",
					{},
					{
						validator: {
							// @ts-expect-error - response schemas belong to http routes
							response: { 200: schema<string>() },
						},
					},
				),
			).toThrow("a websocket route takes request schemas only");

			// @ts-expect-error - a route path cannot contain a backslash
			const backslash = new Cudenix(new Module().ws("/a\\b", {}));

			void backslash;

			new Module().ws("/typed", {
				incoming: ChatIn,
				// @ts-expect-error - the message is the incoming output
				message(_socket, message: { other: number }) {
					void message;
				},
			});
		});

		it("should reject a websocket route after a body validator, and only then", () => {
			expectTypeOf(
				new Module()
					.validator({
						request: { body: schema<{ name: string }>() },
					})
					.ws("/chat", {}),
			).toEqualTypeOf<{
				"a websocket route cannot follow a body validator": "/chat";
			}>();
			expectTypeOf(
				new Module()
					.validator({
						request: { headers: schema<{ a: string }>() },
					})
					.ws("/chat", {}),
			).not.toHaveProperty(
				"a websocket route cannot follow a body validator",
			);
			expectTypeOf(
				(new Module() as AnyModule).ws("/chat", {}),
			).not.toHaveProperty(
				"a websocket route cannot follow a body validator",
			);
		});

		it("should reject a used module whose websocket route follows a body validator", () => {
			const useError =
				"a GET, HEAD, TRACE or websocket route cannot follow a body validator";
			const withBody = new Module().validator({
				request: { body: schema<{ name: string }>() },
			});

			expectTypeOf(
				withBody.use(new Module({ prefix: "/live" }).ws("/chat", {})),
			).toEqualTypeOf<{ [useError]: "live" }>();
			expectTypeOf(
				new Module()
					.validator({
						request: { headers: schema<{ a: string }>() },
					})
					.use(new Module().ws("/chat", {})),
			).not.toHaveProperty(useError);
		});

		it("should reject a body beside other keys in the route validator", () => {
			expect(() =>
				new Module().ws(
					"/body-and-query",
					{},
					{
						validator: {
							request: {
								// @ts-expect-error - a handshake has no body to validate
								body: schema<{ a: string }>(),
								query: schema<{ page: string }>(),
							},
						},
					},
				),
			).toThrow("a websocket handshake has no body to validate");
		});

		it("should reject an incoming schema that the wire cannot deliver", () => {
			const wireError =
				"an incoming schema must accept the JSON or Uint8Array that a message arrives as";

			expectTypeOf(
				new Module().ws("/a", { incoming: schema<{ at: Date }>() }),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<{ at?: Date }>() }),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<ArrayBuffer>() }),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<Blob>() }),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<Map<string, string>>(),
				}),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<Set<string>>() }),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<{ n: bigint }>() }),
			).toHaveProperty(wireError);
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<undefined>() }),
			).toHaveProperty(wireError);
		});

		it("should accept an incoming schema that the wire can deliver", () => {
			interface Chat {
				tags?: string[];
				text: string;
			}

			expectTypeOf(
				new Module().ws("/a", { incoming: schema<Chat>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<Uint8Array>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<number, string>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<unknown>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<Date | string>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<ArrayBuffer | Uint8Array>(),
				}),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<Uint8Array<ArrayBuffer>>(),
				}),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<InstanceType<typeof Uint8Array>>(),
				}),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<
						{ kind: "a"; n: number } | { kind: "b" }
					>(),
				}),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", { incoming: schema<[string, number]>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<Record<string, number>>(),
				}),
			).toExtend<AnyModule>();
		});

		it("should reject an outgoing schema that carries a bigint", () => {
			expectTypeOf(
				new Module().ws("/a", { outgoing: schema<{ id: bigint }>() }),
			).toEqualTypeOf<{
				"an outgoing schema cannot carry a bigint: JSON has none": "/a";
			}>();
			expectTypeOf(
				new Module().ws("/a", {
					outgoing: schema<{ page: { ids: bigint[] } }>(),
				}),
			).toHaveProperty(
				"an outgoing schema cannot carry a bigint: JSON has none",
			);
			expectTypeOf(
				new Module().ws("/a", { outgoing: schema<{ at: Date }>() }),
			).toExtend<AnyModule>();
			expectTypeOf(
				new Module().ws("/a", { outgoing: schema<{ rows: any[] }>() }),
			).toExtend<AnyModule>();
		});

		it("should accept any as an incoming or outgoing schema", () => {
			expectTypeOf(
				new Module().ws("/a", {
					incoming: schema<any>(),
					outgoing: schema<any>(),
				}),
			).toExtend<AnyModule>();
		});

		it("should accept handlers that return what the socket methods return", () => {
			expectTypeOf(
				new Module().ws("/echo", {
					close: (socket) => socket.unsubscribe(Room),
					message: (socket, message) => socket.send(message),
					open: (socket) => socket.subscribe(topic("room")),
				}),
			).toExtend<AnyModule>();
		});

		it("should keep websocket handlers out of the listen options", () => {
			const app = new Cudenix(new Module().ws("/x", {}));

			void (() =>
				app.listen({
					port: 0,
					// @ts-expect-error - websocket handlers belong to the routes
					websocket: { message: () => undefined },
				}));
		});
	});
});
