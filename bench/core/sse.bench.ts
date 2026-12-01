import type { AnyModule } from "@/core/module";

import {
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	httpFetch,
	importRoot,
	type ListenAddress,
	listenAddress,
	patch,
	patchedRoot,
	type Replacement,
	runBench,
} from "../harness";

type Api = typeof import("@/index");

interface App {
	fetch: (request: Request) => Promise<Response> | Response;
	listen: (options: ListenAddress) => unknown;
	readonly server?: Bun.Server<unknown> | undefined;
}

type Handler = (request: Request) => Promise<Output>;

interface Output {
	readonly body: string;
	readonly status: number;
}

interface Scenario extends BenchScenario<Request> {
	readonly batch: number;
	readonly frames: readonly unknown[];
	readonly legacy: boolean;
	readonly method: "GET" | "HEAD";
	readonly status: number;
	readonly unauthorized?: boolean;
}

interface Subject {
	readonly api: Api;
	readonly handlers: Map<string, Handler>;
	readonly legacy: boolean;
}

const ORIGIN = "http://localhost/events";
const CHAIN = "src/core/chain.ts";
const SSE = "src/core/sse.ts";
const SERVED = "served";

const defineScenario = (
	name: string,
	options: Omit<Scenario, "inputs" | "name">,
): Scenario => ({
	...options,
	inputs: () =>
		Array.from(
			{ length: options.batch },
			() => new Request(ORIGIN, { method: options.method }),
		),
	name,
});

const objects = Array.from({ length: 64 }, (_, id) => ({ id, text: "hello" }));

const SCENARIOS: readonly Scenario[] = [
	defineScenario("64 object frames", {
		batch: 8,
		frames: objects,
		legacy: true,
		method: "GET",
		status: 200,
	}),
	defineScenario("1000 token frames", {
		batch: 1,
		frames: Array.from({ length: 1000 }, (_, i) => `t${i % 10}`),
		legacy: true,
		method: "GET",
		status: 200,
	}),
	defineScenario("16 frames of 10 KB", {
		batch: 4,
		frames: Array.from({ length: 16 }, () => "x".repeat(10_240)),
		legacy: true,
		method: "GET",
		status: 200,
	}),
	defineScenario("1 frame", {
		batch: 32,
		frames: [{ id: 0, text: "hello" }],
		legacy: true,
		method: "GET",
		status: 200,
	}),
	defineScenario("early fail 401", {
		batch: 32,
		frames: objects,
		legacy: false,
		method: "GET",
		status: 401,
		unauthorized: true,
	}),
	defineScenario("HEAD 64 frames", {
		batch: 8,
		frames: objects,
		legacy: false,
		method: "HEAD",
		status: 200,
	}),
];

const servers: Bun.Server<unknown>[] = [];

const createApp = (subject: Subject, scenario: Scenario): App => {
	const { Cudenix, fail, Module, ok } = subject.api;
	const { frames } = scenario;
	let module: AnyModule = new Module();

	if (subject.legacy) {
		module = (module as unknown as { route: AnyModule["route"] }).route(
			"GET",
			"/events",
			async function* () {
				for (let i = 0; i < frames.length; i++) {
					yield { data: ok(frames[i]) };
				}
			} as never,
		);
	} else if (scenario.unauthorized === true) {
		module = module.sse("GET", "/events", async function* () {
			if (frames.length > 0) {
				return fail("unauthorized", { status: 401 });
			}

			yield { data: 0 };
		});
	} else {
		module = module.sse("GET", "/events", async function* () {
			for (let i = 0; i < frames.length; i++) {
				yield { data: frames[i] };
			}
		});
	}

	return new Cudenix(module).compile();
};

const readAll = async (
	body: null | ReadableStream<Uint8Array>,
): Promise<string> => {
	if (body === null) {
		return "";
	}

	const reader = body.getReader();
	const decoder = new TextDecoder();

	let text = "";

	for (;;) {
		const { done, value } = await reader.read();

		if (done) {
			return text + decoder.decode();
		}

		text += decoder.decode(value, { stream: true });
	}
};

const createHandler = (app: App, mode: string): Handler => {
	if (mode === SERVED) {
		app.listen(listenAddress());

		const server = app.server!;

		servers.push(server);

		return async (request) => {
			const response = await httpFetch(server, "/events", {
				method: request.method,
			});

			return { body: await response.text(), status: response.status };
		};
	}

	if (mode === "reader") {
		return async (request) => {
			const response = await app.fetch(request);

			return {
				body: await readAll(response.body),
				status: response.status,
			};
		};
	}

	return async (request) => {
		const response = await app.fetch(request);

		return { body: await response.text(), status: response.status };
	};
};

const handlerFor = (
	subject: Subject,
	scenario: Scenario,
	mode: string,
): Handler => {
	const key = `${mode} ${scenario.name}`;
	const cached = subject.handlers.get(key);

	if (cached !== undefined) {
		return cached;
	}

	const handler = createHandler(createApp(subject, scenario), mode);

	subject.handlers.set(key, handler);

	return handler;
};

const loadSubject = async (root: string, copy: string): Promise<Subject> => {
	const api = await importRoot<Api>(root, "src/index.ts", copy);

	return {
		api,
		handlers: new Map(),
		legacy: typeof api.Module.prototype.sse !== "function",
	};
};

const variant = (
	name: string,
	replacements: readonly Replacement[],
	chain: readonly Replacement[] = [],
): BenchVariant<Subject> => ({
	decided: true,
	load: loadSubject,
	name,
	root: () => {
		const patched = patchedRoot(currentRoot, SSE, replacements);

		return chain.length === 0
			? patched
			: patchedRoot(patched, CHAIN, chain);
	},
});

const PULL = `		pull(): Promise<void> {
			const next = pending ?? iterator.next();

			pending = undefined;

			return next.then(step).catch(fail);
		},`;

const START = `			created.enqueue(first);
			keepAlive.watch(tick);
`;

const PULLED_BODY = `	return new ReadableStream<Uint8Array>({
		cancel(): Promise<void> {`;

const SERVED_KEEP_ALIVE = `	if (!beat.wrote && beat.controller !== undefined) {
		void beat.controller.write(KEEP_ALIVE);
	}

	beat.wrote = false;`;

const SELECT = "		if (!served) {";

const KEEP_ALIVE_FOR = `export const keepAliveFor = (server: Bun.Server<unknown>): Ticker => {
`;

const SHARED_TICKER =
	"export const keepAlive = createTicker(KEEP_ALIVE_INTERVAL);";

const TWO_ARGUMENT_THEN = [
	[PULL, patch(PULL, [[".then(step).catch(fail)", ".then(step, fail)"]])],
] as const satisfies readonly Replacement[];

const ASYNC_PULL = [
	[
		PULL,
		`		async pull(): Promise<void> {
			let result: IteratorResult<AnySSEFrame, AnyFail | AnyOk | void>;

			const next = pending ?? iterator.next();

			pending = undefined;

			try {
				result = await next;
			} catch (error) {
				await fail(error);

				return;
			}

			await step(result);
		},`,
	],
] as const satisfies readonly Replacement[];

const FIRST_CHUNK_IN_PULL = [
	[START, "			keepAlive.watch(tick);\n"],
	[
		PULL,
		`		pull(): Promise<void> | undefined {
			if (queued !== undefined) {
				controller.enqueue(queued);
				queued = undefined;

				return;
			}

			const next = pending ?? iterator.next();

			pending = undefined;

			return next.then(step).catch(fail);
		},`,
	],
	[
		"	let pending = head;\n",
		"	let pending = head;\n	let queued: Uint8Array | undefined = first;\n",
	],
] as const satisfies readonly Replacement[];

const NO_KEEP_ALIVE = [
	[START, "			created.enqueue(first);\n"],
	[SERVED_KEEP_ALIVE, "	beat.wrote = false;"],
] as const satisfies readonly Replacement[];

const ASYNC_GENERATOR_BODY = [
	[
		PULLED_BODY,
		`	const chunks = async function* (): AsyncGenerator<Uint8Array> {
		yield first;

		try {
			while (true) {
				const result = await iterator.next();

				if (result.done === true) {
					yield ENCODER.encode(serializeReturn(await settle(result.value)));

					return;
				}

				yield ENCODER.encode(serializeFrame(result.value));
			}
		} catch (error) {
			report(error);
		} finally {
			release();
		}
	};

	if (chunks !== undefined) {
		return ReadableStream.from(chunks()) as ReadableStream<Uint8Array>;
	}

${PULLED_BODY}`,
	],
] as const satisfies readonly Replacement[];

const PULLED_WHEN_SERVED = [
	[SELECT, "		if (true) {"],
] as const satisfies readonly Replacement[];

const DIRECT = [
	[SELECT, "		if (false) {"],
] as const satisfies readonly Replacement[];

const KEEP_ALIVE_IN_MEMORY = [
	KEEP_ALIVE_FOR,
	`${KEEP_ALIVE_FOR}	if (server === undefined) {
		return keepAlive;
	}

`,
] as const satisfies Replacement;

const DIRECT_IN_MEMORY = [
	KEEP_ALIVE_IN_MEMORY,
] as const satisfies readonly Replacement[];

const DIRECT_WITH_TIMERS = [
	KEEP_ALIVE_IN_MEMORY,
	[
		SHARED_TICKER,
		`const timers = new Map<() => void, ReturnType<typeof setInterval>>();

export const keepAlive = {
	unwatch: (tick: () => void): void => {
		clearInterval(timers.get(tick));
		timers.delete(tick);
	},
	watch: (tick: () => void): void => {
		const timer = setInterval(tick, KEEP_ALIVE_INTERVAL);

		timer.unref();
		timers.set(tick, timer);
	},
};`,
	],
] as const satisfies readonly Replacement[];

const FIRST_FRAME = "			return RESOLVED.then(";

const WINDOW_ON_EVERY_STREAM = [
	[
		FIRST_FRAME,
		`			return openWindow(
				iterator,
				head,
				settle,
				release,
				raw,
				begin,
				open,
				place,
			);
${FIRST_FRAME}`,
	],
] as const satisfies readonly Replacement[];

const NO_MEMORY_WINDOW = [
	[
		FIRST_FRAME,
		`			return head.then((first) => begin(first, open));
${FIRST_FRAME}`,
	],
] as const satisfies readonly Replacement[];

const STRONG_PULLED_TICK = [
	[
		"	const tick = weakTick(keepAlive, beat, pulledBeat);",
		`	const tick = (): void => {
		pulledBeat(beat);
	};`,
	],
] as const satisfies readonly Replacement[];

const WEAK_REF_AT_START = [
	[
		`	let held: undefined | WeakRef<Beat>;
	let strong: Beat | undefined = beat;

	const tick = (): void => {
		if (strong !== undefined) {
			held = new WeakRef(strong);
			strong = undefined;
		}

		const live = held!.deref();`,
		`	const held = new WeakRef(beat);
	const tick = (): void => {
		const live = held.deref();`,
	],
] as const satisfies readonly Replacement[];

const INLINE_CLOSE = [
	[
		`		const close = (reply: AnyFail | AnyOk | undefined): void => {
			const ended = endedStream(reply);

			release();
			context.response.content = ended;
		};
`,
		"",
	],
	[
		`			return settled instanceof Promise
				? settled.then(close)
				: close(settled);`,
		`			if (settled instanceof Promise) {
				return settled.then((reply): void => {
					const ended = endedStream(reply);

					release();
					context.response.content = ended;
				});
			}

			const ended = endedStream(settled);

			release();
			context.response.content = ended;`,
	],
] as const satisfies readonly Replacement[];

const SERVED_TWO_ARGUMENT_THEN = [
	[
		"			void iterator.next().then(step).catch(fail);",
		"			void iterator.next().then(step, fail);",
	],
	[
		"			return written.then(next);",
		"			return written.then(next, fail);",
	],
	[
		"			void head.then(step).catch(fail);",
		"			void head.then(step, fail);",
	],
] as const satisfies readonly Replacement[];

const VARIANTS: BenchVariant<Subject>[] = [
	{ load: loadSubject, name: "current" },
	variant("two-argument then", TWO_ARGUMENT_THEN),
	// 1.044 on 1000 token frames, 1.017 on 64 object frames and 0.999 on 16 frames of 10 KB: short of 1.053, so the catch form of oxlint stays
	variant("served two-argument then", SERVED_TWO_ARGUMENT_THEN),
	variant("async pull", ASYNC_PULL),
	variant("async generator body", ASYNC_GENERATOR_BODY),
	variant("first chunk in pull", FIRST_CHUNK_IN_PULL),
	variant("no keep-alive", NO_KEEP_ALIVE),
	variant("pulled when served", [], PULLED_WHEN_SERVED),
	variant("direct in memory", DIRECT_IN_MEMORY, DIRECT),
	variant("direct with a timer per stream", DIRECT_WITH_TIMERS, DIRECT),
	variant("window watched on every stream", [], WINDOW_ON_EVERY_STREAM),
	variant("no memory window", [], NO_MEMORY_WINDOW),
	variant("strong pulled tick", STRONG_PULLED_TICK),
	variant("weak ref at start", WEAK_REF_AT_START),
	variant("inline close", [], INLINE_CLOSE),
];

const dataLines = (body: string): string[] => {
	const lines: string[] = [];
	const frames = body.split("\n\n");

	for (let i = 0; i < frames.length; i++) {
		const frame = frames[i]!;

		if (frame.length > 0 && !frame.startsWith("event: return")) {
			lines.push(frame);
		}
	}

	return lines;
};

try {
	await runBench<Subject, Request>({
		async: true,
		check: (output, target) => {
			const { body, status } = output as {
				body: readonly string[];
				status: number;
			};
			const scenario = target as Scenario;
			const expected =
				scenario.method === "HEAD" ? 0 : scenario.frames.length;

			return status === scenario.status &&
				(status !== 200 || body.length === expected)
				? undefined
				: `answered ${status} with ${body.length} frames`;
		},
		modes: ["fetch", "reader", SERVED],
		network: { modes: [SERVED] },
		normalize: (output) => {
			const { body, status } = output as Output;

			return { body: status === 200 ? dataLines(body) : [body], status };
		},
		scenarios: SCENARIOS,
		target: (subject, target, mode) => {
			const scenario = target as Scenario;

			return subject.legacy && (!scenario.legacy || mode === SERVED)
				? undefined
				: handlerFor(subject, scenario, mode);
		},
		time: 300,
		title: "cudenix sse",
		variants: VARIANTS,
	});
} finally {
	await Promise.all(servers.map(async (server) => server.stop(true)));
}
