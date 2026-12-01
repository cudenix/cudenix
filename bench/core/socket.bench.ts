import { existsSync } from "node:fs";
import path from "node:path";

import type { AnyModule } from "@/core/module";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

import {
	argument,
	type BenchFunction,
	type BenchScenario,
	type BenchVariant,
	connectRaw,
	currentRoot,
	httpFetch,
	importRoot,
	listenAddress,
	patchedRoot,
	type Replacement,
	runBench,
	socketUrl,
} from "../harness";

type Api = typeof import("@/index");

interface Closed {
	readonly code: number;
	readonly reason: string;
	readonly server: Bun.Server<unknown>;
}

interface FanOut {
	abort: ((error: Error) => void) | undefined;
	readonly counts: number[];
	finish: ((value: unknown[][]) => void) | undefined;
	readonly received: unknown[][];
	total: number;
}

interface Handshake {
	readonly user: string;
}

type Kind =
	| "bytes"
	| "fan-out"
	| "handshake"
	| "memory fallback"
	| "memory handshake"
	| "memory plain"
	| "native"
	| "served"
	| "text"
	| "validated";

interface Message {
	readonly id: number;
	readonly text: string;
}

type Payload = string | Uint8Array;

interface Scenario extends BenchScenario<number> {
	readonly kind: Kind;
}

type Subject =
	| {
			readonly api: Api;
			readonly kind: "cudenix" | "no websocket";
			readonly targets: Map<string, Target>;
	  }
	| { readonly kind: "raw"; readonly targets: Map<string, Target> };

type Target = BenchFunction<number>;

const SOCKET = "src/core/socket.ts";
const BATCH = 256;
const SUBSCRIBERS = 16;
const PUBLICATIONS = BATCH / SUBSCRIBERS;
const HANDSHAKES = 1;
const REQUESTS = 16;
const MEMORY_REQUESTS = 256;
const ECHO = "/echo";
const ROOM = "/room";
const HANDSHAKE = "/handshake";
const SOCKET_PATH = "/socket";
const PLAIN = "/plain";
const BOTH = "/both";
const SERVED = "/users/:id?";
const NATIVE = "/items/:id";
const ID = "7";
const TOPIC = "room";
const USER = "u";
const TIME = 500;
const WARMUP = 100;
const HANDSHAKE_ITERATIONS = 24;
const HANDSHAKE_WARMUP_ITERATIONS = 4;
const STALL_MS = 5000;
const NORMAL_CLOSURE = 1000;
const INVALID_MESSAGE_CODE = 1007;
const BAD_REQUEST = { status: 400 };
const MEMORY_STATUS: Readonly<Partial<Record<Kind, number>>> = {
	"memory fallback": 200,
	"memory handshake": 426,
	"memory plain": 200,
};

const TEXT = Array.from({ length: BATCH }, (_, id) =>
	JSON.stringify({ id, text: "hello" }),
);

const BYTES = Array.from({ length: BATCH }, (_, id) =>
	Uint8Array.from({ length: 1024 }, (_value, i) => (id + i) & 255),
);

const PUBLISHED = TEXT.slice(0, PUBLICATIONS);

const validateMessage = (value: unknown): StandardSchemaV1.Result<Message> =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Partial<Message>).id === "number" &&
	typeof (value as Partial<Message>).text === "string"
		? { value: value as Message }
		: { issues: [{ message: "invalid message" }] };

const MESSAGE: StandardSchemaV1<unknown, Message> = {
	"~standard": { validate: validateMessage, vendor: "bench", version: 1 },
};

const indices = (length: number): readonly number[] =>
	Array.from({ length }, (_, i) => i);

const requests = (
	pathname: string,
	headers?: Readonly<Record<string, string>>,
): readonly Request[] =>
	Array.from(
		{ length: MEMORY_REQUESTS },
		() => new Request(`http://localhost${pathname}`, { headers }),
	);

const MEMORY_REQUESTS_BY_KIND: Readonly<
	Partial<Record<Kind, () => readonly Request[]>>
> = {
	"memory fallback": () => requests(BOTH),
	"memory handshake": () =>
		requests(SOCKET_PATH, {
			connection: "Upgrade",
			"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
			"sec-websocket-version": "13",
			upgrade: "websocket",
		}),
	"memory plain": () => requests(PLAIN),
};

const freshRequests: Partial<Record<Kind, readonly Request[]>> = {};

const defineScenario = (
	name: string,
	kind: Kind,
	mode: string,
	length: number,
): Scenario => {
	const inputs = indices(length);

	if (mode !== "memory") {
		return { inputs: () => inputs, kind, modes: [mode], name };
	}

	return {
		inputs: () => {
			freshRequests[kind] = MEMORY_REQUESTS_BY_KIND[kind]!();

			return inputs;
		},
		kind,
		modes: [mode],
		name,
	};
};

const SCENARIOS: readonly Scenario[] = [
	defineScenario("text", "text", "echo", 1),
	defineScenario("bytes", "bytes", "echo", 1),
	defineScenario("validated", "validated", "echo", 1),
	defineScenario("fan-out 16", "fan-out", "pubsub", 1),
	defineScenario(
		"upgrade through chain",
		"handshake",
		"handshake",
		HANDSHAKES,
	),
	defineScenario("GET served", "served", "http", REQUESTS),
	defineScenario("GET native", "native", "http", REQUESTS),
	defineScenario("plain GET", "memory plain", "memory", MEMORY_REQUESTS),
	defineScenario(
		"fallback GET at a ws path",
		"memory fallback",
		"memory",
		MEMORY_REQUESTS,
	),
	defineScenario(
		"handshake in memory",
		"memory handshake",
		"memory",
		MEMORY_REQUESTS,
	),
];

const clients: WebSocket[] = [];
const servers: Bun.Server<unknown>[] = [];

const track = <Data>(server: Bun.Server<Data>): Bun.Server<Data> => {
	servers.push(server);

	return server;
};

const connect = (url: string): Promise<WebSocket> => {
	const { promise, reject, resolve } = Promise.withResolvers<WebSocket>();
	const client = new WebSocket(url);

	client.binaryType = "arraybuffer";
	clients.push(client);
	client.addEventListener(
		"open",
		() => {
			resolve(client);
		},
		{ once: true },
	);
	client.addEventListener(
		"error",
		() => {
			reject(new Error(`cannot connect to ${url}`));
		},
		{ once: true },
	);

	return promise;
};

const lazy = (open: () => Promise<Target>): Target => {
	let ready: Target | undefined;

	const start = async (input: number): Promise<unknown> => {
		ready = await open();

		return ready(input);
	};

	return (input) => (ready === undefined ? start(input) : ready(input));
};

const createEcho = async (
	url: string,
	payloads: readonly Payload[],
): Promise<Target> => {
	const client = await connect(url);
	const received: unknown[] = Array.from({ length: payloads.length });

	let count = 0;
	let sent = 0;
	let progressed = 0;
	let finish: ((value: unknown[]) => void) | undefined;
	let abort: ((error: Error) => void) | undefined;
	let watchdog: ReturnType<typeof setInterval> | undefined;

	const settle = (): void => {
		clearInterval(watchdog);
		watchdog = undefined;
	};

	client.addEventListener("message", (event: MessageEvent) => {
		received[count++] = event.data;
		progressed = performance.now();

		if (count === payloads.length) {
			settle();
			finish!(received);
		}
	});
	client.addEventListener("close", (event) => {
		settle();
		abort?.(new Error(`echo socket closed with ${String(event.code)}`));
	});

	return () => {
		const { promise, reject, resolve } = Promise.withResolvers<unknown[]>();

		count = 0;
		finish = resolve;
		abort = reject;
		progressed = performance.now();
		watchdog = setInterval(() => {
			if (performance.now() - progressed > STALL_MS) {
				settle();
				reject(
					new Error(
						`echo stalled for ${String(STALL_MS)} ms: received ${String(count)}/${String(payloads.length)}, sent ${String(sent)}, buffered ${String(client.bufferedAmount)}`,
					),
				);
			}
		}, STALL_MS / 5);

		for (sent = 0; sent < payloads.length; sent++) {
			client.send(payloads[sent]!);
		}

		return promise;
	};
};

const listenAsSubscriber = (
	subscriber: WebSocket,
	index: number,
	state: FanOut,
): void => {
	const list = state.received[index]!;

	subscriber.addEventListener("message", (event: MessageEvent) => {
		list[state.counts[index]!++] = event.data;

		if (++state.total === BATCH) {
			state.finish!(state.received);
		}
	});
	subscriber.addEventListener("close", (event) => {
		state.abort?.(new Error(`subscriber closed with ${event.code}`));
	});
};

const createFanOut = async (url: string): Promise<Target> => {
	const subscribers: WebSocket[] = [];

	for (let i = 0; i < SUBSCRIBERS; i++) {
		subscribers.push(await connect(url));
	}

	const emitter = await connect(url);
	const state: FanOut = {
		abort: undefined,
		counts: subscribers.map(() => 0),
		finish: undefined,
		received: subscribers.map(() =>
			Array.from<unknown>({ length: PUBLICATIONS }),
		),
		total: 0,
	};

	for (let i = 0; i < SUBSCRIBERS; i++) {
		listenAsSubscriber(subscribers[i]!, i, state);
	}

	return () => {
		const { promise, reject, resolve } =
			Promise.withResolvers<unknown[][]>();

		state.total = 0;
		state.counts.fill(0);
		state.finish = resolve;
		state.abort = reject;

		for (let i = 0; i < PUBLICATIONS; i++) {
			emitter.send(PUBLISHED[i]!);
		}

		return promise;
	};
};

const createHandshake =
	(server: Bun.Server<unknown>): Target =>
	() => {
		const { promise, reject, resolve } = Promise.withResolvers<Closed>();
		const url = socketUrl(server, HANDSHAKE);
		const client = new WebSocket(url);

		client.addEventListener("close", (event) => {
			resolve({ code: event.code, reason: event.reason, server });
		});
		client.addEventListener("error", () => {
			reject(new Error(`cannot connect to ${url}`));
		});

		return promise;
	};

const createGet =
	(server: Bun.Server<unknown>, pathname: string): Target =>
	async () => {
		const response = await httpFetch(server, pathname);

		return { body: await response.text(), status: response.status };
	};

const clientTarget = (server: Bun.Server<unknown>, kind: Kind): Target => {
	if (kind === "text") {
		return lazy(async () => createEcho(socketUrl(server, ECHO), TEXT));
	}

	if (kind === "bytes") {
		return lazy(async () => createEcho(socketUrl(server, ECHO), BYTES));
	}

	if (kind === "validated") {
		return lazy(async () => createEcho(socketUrl(server, ECHO), TEXT));
	}

	if (kind === "fan-out") {
		return lazy(async () => createFanOut(socketUrl(server, ROOM)));
	}

	if (kind === "handshake") {
		return createHandshake(server);
	}

	return createGet(
		server,
		kind === "served" ? `/users/${ID}` : `/items/${ID}`,
	);
};

const httpModule = ({ Module, ok }: Api) =>
	new Module()
		.route("GET", SERVED, (context) =>
			ok({ id: context.request.params.id }),
		)
		.route("GET", NATIVE, (context) =>
			ok({ id: context.request.params.id }),
		);

const memoryModule = (
	{ Module, ok }: Api,
	kind: Kind,
	hasSocket: boolean,
): AnyModule => {
	const module = hasSocket
		? new Module().ws(kind === "memory fallback" ? BOTH : SOCKET_PATH, {})
		: new Module();

	return kind === "memory fallback"
		? module.route("GET", BOTH, () => ok("page"))
		: module.route("GET", PLAIN, () => ok("plain"));
};

const memoryTarget = (module: AnyModule, kind: Kind, api: Api): Target => {
	const fetch = new api.Cudenix(module).compile().fetch as (
		request: Request,
	) => unknown;
	return (input) => fetch(freshRequests[kind]![input]!);
};

const isMemory = (kind: Kind): boolean => kind.startsWith("memory");

const cudenixModule = (api: Api, kind: Kind): AnyModule => {
	const { Module } = api;

	if (kind === "text" || kind === "bytes") {
		return new Module().ws(ECHO, {
			message: (socket, message) => {
				socket.send(message);
			},
		});
	}

	if (kind === "validated") {
		return new Module().ws(ECHO, {
			incoming: MESSAGE,
			message: (socket, message) => {
				socket.send(message);
			},
			outgoing: MESSAGE,
		});
	}

	if (kind === "fan-out") {
		// a base root before typed topics publishes by name
		const room = "topic" in api ? api.topic(TOPIC) : (TOPIC as never);

		return new Module().ws(ROOM, {
			message: (socket, message) => {
				socket.publish(room, message);
			},
			open: (socket) => {
				socket.subscribe(room);
			},
		});
	}

	if (kind === "handshake") {
		return new Module()
			.store(() => ({ user: USER }))
			.ws(HANDSHAKE, {
				open: (socket) => {
					socket.close(NORMAL_CLOSURE, socket.data.store.user);
				},
			});
	}

	return httpModule(api).ws(SOCKET_PATH, {
		message: (socket, message) => {
			socket.send(message);
		},
	});
};

const cudenixTarget = (api: Api, kind: Kind): Target => {
	if (isMemory(kind)) {
		return memoryTarget(memoryModule(api, kind, true), kind, api);
	}

	const app = new api.Cudenix(cudenixModule(api, kind));

	app.listen(listenAddress());

	return clientTarget(track(app.server!), kind);
};

const plainTarget = (api: Api, kind: Kind): Target | undefined => {
	if (kind === "memory plain" || kind === "memory fallback") {
		return memoryTarget(memoryModule(api, kind, false), kind, api);
	}

	if (kind !== "served" && kind !== "native") {
		return undefined;
	}

	const app = new api.Cudenix(httpModule(api));

	app.listen(listenAddress());

	return clientTarget(track(app.server!), kind);
};

const identify = (): Handshake => ({ user: USER });

const ignore = (): undefined => undefined;

const serveRaw = <Data>(
	upgrade: () => Data,
	websocket: Bun.WebSocketHandler<Data>,
): Bun.Server<unknown> =>
	track(
		Bun.serve<Data>({
			fetch: (request, server) =>
				(server as Bun.Server<unknown>).upgrade(request, {
					data: upgrade(),
				})
					? undefined
					: new Response(undefined, BAD_REQUEST),
			...listenAddress(),
			websocket,
		}) as Bun.Server<unknown>,
	);

const rawTarget = (kind: Kind): Target | undefined => {
	if (kind === "text" || kind === "bytes") {
		return clientTarget(
			serveRaw(ignore, {
				message: (socket, message) => {
					socket.send(
						typeof message === "string"
							? JSON.stringify(JSON.parse(message))
							: message,
					);
				},
			}),
			kind,
		);
	}

	if (kind === "validated") {
		return clientTarget(
			serveRaw(ignore, {
				message: (socket, message) => {
					const incoming = validateMessage(
						JSON.parse(message as string),
					);

					if (incoming.issues !== undefined) {
						socket.close(INVALID_MESSAGE_CODE, "invalid message");

						return;
					}

					const outgoing = validateMessage(incoming.value);

					if (outgoing.issues !== undefined) {
						throw new Error("outgoing message does not match");
					}

					socket.send(JSON.stringify(outgoing.value));
				},
			}),
			kind,
		);
	}

	if (kind === "fan-out") {
		return clientTarget(
			serveRaw(ignore, {
				message: (socket, message) => {
					socket.publish(
						TOPIC,
						JSON.stringify(JSON.parse(message as string)),
					);
				},
				open: (socket) => {
					socket.subscribe(TOPIC);
				},
			}),
			kind,
		);
	}

	if (kind === "handshake") {
		return clientTarget(
			serveRaw(identify, {
				message: ignore,
				open: (socket) => {
					socket.close(NORMAL_CLOSURE, socket.data.user);
				},
			}),
			kind,
		);
	}

	return undefined;
};

const loadSubject = async (root: string, copy: string): Promise<Subject> => ({
	api: await importRoot<Api>(root, "src/index.ts", copy),
	kind: "cudenix",
	targets: new Map(),
});

const loadPlain = async (root: string, copy: string): Promise<Subject> => ({
	api: await importRoot<Api>(root, "src/index.ts", copy),
	kind: "no websocket",
	targets: new Map(),
});

const variant = (
	name: string,
	replacements: readonly Replacement[],
): BenchVariant<Subject> => ({
	decided: true,
	load: loadSubject,
	name,
	root: () => patchedRoot(currentRoot, SOCKET, replacements),
});

const DEFINITION_HOP = [
	[
		`		outgoing: readStandard(definition.outgoing),
		subject: \`"\${name}"\`,
	};`,
		`		outgoing: readStandard(definition.outgoing),
		subject: \`"\${name}"\`,
		definition,
	};`,
	],
	[
		"	const { incoming, subject } = socket.route;",
		`	const { subject } = socket.route;
	const incoming = readStandard(socket.route.definition.incoming);`,
	],
	[
		`			const { outgoing, subject } = this.route;

			return this.raw.send(`,
		`			const { subject } = this.route;
			const outgoing = readStandard(this.route.definition.outgoing);

			return this.raw.send(`,
	],
	[
		"		const handler = socket.route.message;",
		"		const handler = socket.route.definition.message;",
	],
] as const satisfies readonly Replacement[];

const BINARY_PASSTHROUGH = [
	[
		"	const decoded = decodeMessage(message);",
		`	const decoded =
		typeof message === "string" ? decodeMessage(message) : message;`,
	],
] as const satisfies readonly Replacement[];

const VARIANTS: BenchVariant<Subject>[] = [
	{ load: loadSubject, name: "current" },
	{
		load: (): Subject => ({ kind: "raw", targets: new Map() }),
		name: "bun raw",
	},
	{ load: loadPlain, name: "no websocket" },
	variant("definition hop", DEFINITION_HOP),
	variant("binary passthrough", BINARY_PASSTHROUGH),
];

const handshakeStatus = async (
	server: Bun.Server<unknown>,
	pathname: string,
): Promise<number> => {
	const { promise, reject, resolve } = Promise.withResolvers<number>();

	await connectRaw(server, {
		data: (socket, data) => {
			resolve(Number(data.toString("latin1").split(" ", 2)[1]));
			socket.end();
		},
		error: (_socket, error) => {
			reject(error);
		},
		open: (socket) => {
			socket.write(
				`GET ${pathname} HTTP/1.1\r\nhost: localhost\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
			);
		},
	});

	return promise;
};

const shutdown = async (): Promise<void> => {
	for (const client of clients) {
		client.close();
	}

	await Promise.all(servers.map(async (server) => server.stop(true)));
};

const base = argument("base");
const isHandshake = argument("mode") === "handshake";

if (base !== undefined && !existsSync(path.resolve(base, SOCKET))) {
	console.error("base root has no websocket routes");
	process.exitCode = 1;
} else {
	try {
		await runBench<Subject, number>({
			async: true,
			check: (output, target) => {
				const { kind } = target as Scenario;

				if (kind === "text" || kind === "validated") {
					return Bun.deepEquals(output, TEXT)
						? undefined
						: "echoes differ from the sent text";
				}

				if (kind === "bytes") {
					return Bun.deepEquals(output, BYTES)
						? undefined
						: "echoes differ from the sent bytes";
				}

				if (kind === "fan-out") {
					return (output as unknown[][]).every((list) =>
						Bun.deepEquals(list, PUBLISHED),
					)
						? undefined
						: "a subscriber missed a publication";
				}

				const memoryStatus = MEMORY_STATUS[kind];

				if (memoryStatus !== undefined) {
					const { status } = output as { status: number };

					return status === memoryStatus
						? undefined
						: `answered ${status} instead of ${memoryStatus}`;
				}

				if (kind === "handshake") {
					const { code, reason, status } = output as {
						code: number;
						reason: string;
						status: number;
					};

					return status === 101 &&
						code === NORMAL_CLOSURE &&
						reason === USER
						? undefined
						: `handshake answered ${status}, closed ${code} ${reason}`;
				}

				const { body, status } = output as {
					body: string;
					status: number;
				};

				return status === 200 && body.includes(`"${ID}"`)
					? undefined
					: `answered ${status} ${body.slice(0, 80)}`;
			},
			iterations: isHandshake ? HANDSHAKE_ITERATIONS : undefined,
			modes: ["echo", "pubsub", "handshake", "http", "memory"],
			network: { modes: ["echo", "pubsub", "handshake", "http"] },
			normalize: async (output, target) => {
				const { kind } = target as Scenario;

				if (kind === "bytes") {
					return (output as ArrayBuffer[]).map(
						(data) => new Uint8Array(data),
					);
				}

				if (kind === "text" || kind === "validated") {
					return [...(output as unknown[])];
				}

				if (kind === "fan-out") {
					const copies: unknown[][] = [];

					for (const list of output as unknown[][]) {
						copies.push([...list]);
					}

					return copies;
				}

				if (isMemory(kind)) {
					const response = output as Response;

					return {
						body: await response.text(),
						status: response.status,
					};
				}

				if (kind === "handshake") {
					const { code, reason, server } = output as Closed;

					return {
						code,
						reason,
						status: await handshakeStatus(server, HANDSHAKE),
					};
				}

				return output;
			},
			scenarios: SCENARIOS,
			target: (subject, target) => {
				const { kind, name } = target as Scenario;
				const cached = subject.targets.get(name);

				if (cached !== undefined) {
					return cached;
				}

				let created: Target | undefined;

				if (subject.kind === "raw") {
					created = rawTarget(kind);
				} else if (subject.kind === "no websocket") {
					created = plainTarget(subject.api, kind);
				} else {
					created = cudenixTarget(subject.api, kind);
				}

				if (created !== undefined) {
					subject.targets.set(name, created);
				}

				return created;
			},
			// over tcp each handshake leaves a TIME_WAIT for 30 s, so the mode runs a fixed handful of them
			time: isHandshake ? 0 : TIME,
			title: "cudenix sockets",
			variants: VARIANTS,
			warmupIterations: isHandshake
				? HANDSHAKE_WARMUP_ITERATIONS
				: undefined,
			warmupTime: isHandshake ? 0 : WARMUP,
		});
	} finally {
		await shutdown();
	}
}
