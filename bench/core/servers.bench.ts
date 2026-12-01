import { readFileSync } from "node:fs";
import path from "node:path";

import {
	type BenchScenario,
	type BenchVariant,
	currentRoot,
	httpFetch,
	importRoot,
	listenAddress,
	patchedRoot,
	runBench,
} from "../harness";

type Api = typeof import("@/index");

type Handler = (input: number) => Promise<Output>;

interface Output {
	readonly body: string;
	readonly status: number;
}

interface Scenario extends BenchScenario<number> {
	readonly chunk: number;
	readonly chunks: number;
	readonly source: "generator" | "json" | "stream";
}

interface Subject {
	readonly api: Api;
	readonly handlers: Map<string, Handler>;
}

const SERVED = "served";
const SERVERS = "src/core/servers.ts";

const defineScenario = (
	name: string,
	options: { readonly batch: number } & Omit<Scenario, "inputs" | "name">,
): Scenario => {
	const inputs = Array.from({ length: options.batch }, (_, i) => i);

	return { ...options, inputs: () => inputs, name };
};

const SCENARIOS: readonly Scenario[] = [
	defineScenario("served json", {
		batch: 32,
		chunk: 0,
		chunks: 0,
		source: "json",
	}),
	defineScenario("served stream 1 chunk", {
		batch: 32,
		chunk: 16,
		chunks: 1,
		source: "stream",
	}),
	defineScenario("served stream 3 chunks", {
		batch: 32,
		chunk: 16,
		chunks: 3,
		source: "stream",
	}),
	defineScenario("served stream 64 chunks", {
		batch: 16,
		chunk: 16,
		chunks: 64,
		source: "stream",
	}),
	defineScenario("served stream 1000 chunks", {
		batch: 4,
		chunk: 16,
		chunks: 1000,
		source: "stream",
	}),
	defineScenario("served stream 16 chunks of 16 KB", {
		batch: 8,
		chunk: 16_384,
		chunks: 16,
		source: "stream",
	}),
	defineScenario("served generator 3 chunks", {
		batch: 32,
		chunk: 16,
		chunks: 3,
		source: "generator",
	}),
	defineScenario("served generator 1000 chunks", {
		batch: 4,
		chunk: 16,
		chunks: 1000,
		source: "generator",
	}),
];

const servers: Bun.Server<unknown>[] = [];

const createStream = (scenario: Scenario): ReadableStream<Uint8Array> => {
	const bytes = new Uint8Array(scenario.chunk).fill(97);

	let sent = 0;

	return new ReadableStream<Uint8Array>({
		pull: (controller): void => {
			controller.enqueue(bytes);

			if (++sent === scenario.chunks) {
				controller.close();
			}
		},
	});
};

const createGenerator = async function* (
	scenario: Scenario,
): AsyncGenerator<string> {
	const text = "a".repeat(scenario.chunk);

	for (let i = 0; i < scenario.chunks; i++) {
		yield text;
	}
};

const createHandler = (subject: Subject, scenario: Scenario): Handler => {
	const { Cudenix, Module, ok } = subject.api;
	const app = new Cudenix(
		new Module().route("GET", "/body", () => {
			if (scenario.source === "json") {
				return ok({ id: 1, name: "cudenix" });
			}

			return ok(
				scenario.source === "stream"
					? createStream(scenario)
					: createGenerator(scenario),
			);
		}),
	);

	app.listen(listenAddress());

	const server = app.server!;

	servers.push(server);

	return async () => {
		const response = await httpFetch(server, "/body");

		return { body: await response.text(), status: response.status };
	};
};

const handlerFor = (subject: Subject, scenario: Scenario): Handler => {
	let handler = subject.handlers.get(scenario.name);

	if (handler === undefined) {
		handler = createHandler(subject, scenario);
		subject.handlers.set(scenario.name, handler);
	}

	return handler;
};

const loadSubject = async (root: string, copy: string): Promise<Subject> => ({
	api: await importRoot<Api>(root, "src/index.ts", copy),
	handlers: new Map(),
});

const UNTIMED_START = "const untimed = (";

const UNTIMED_END = "\n};\n";

const CURRENT_UNTIMED = ((): string => {
	const source = readFileSync(path.join(currentRoot, SERVERS), "utf8");
	const start = source.indexOf(UNTIMED_START);

	return source.slice(start, source.indexOf(UNTIMED_END, start) + 3);
})();

const LOG_CALL = "\t\tlogError(error);\n";

const GENERATOR = `const untimed = async function* (
	body: AsyncIterable<unknown>,
	raw: Request,
	server: Bun.Server<unknown>,
): AsyncGenerator {
	try {
		yield* body;
	} catch (error) {
		logError(error);

		throw error;
	} finally {
		server.timeout(raw, LISTEN_SERVERS.get(server) ?? BUN_IDLE_TIMEOUT);
	}
};`;

const READ_MANY = `const untimed = async function* (
	body: AsyncIterable<unknown>,
	raw: Request,
	server: Bun.Server<unknown>,
): AsyncGenerator {
	if (!(body instanceof ReadableStream)) {
		try {
			yield* body;
		} catch (error) {
			logError(error);

			throw error;
		} finally {
			server.timeout(raw, LISTEN_SERVERS.get(server) ?? BUN_IDLE_TIMEOUT);
		}

		return;
	}

	const reader = body.getReader();

	let finished = false;

	try {
		for (;;) {
			let read = reader.readMany();

			if (read instanceof Promise) {
				read = await read;
			}

			if (read.done) {
				finished = true;

				return;
			}

			for (let i = 0; i < read.value.length; i++) {
				yield read.value[i];
			}
		}
	} catch (error) {
		logError(error);

		throw error;
	} finally {
		if (!finished) {
			await reader.cancel();
		}

		server.timeout(raw, LISTEN_SERVERS.get(server) ?? BUN_IDLE_TIMEOUT);
	}
};`;

const replaceUntimed = (form: string) => [[CURRENT_UNTIMED, form]] as const;

const VARIANTS: readonly BenchVariant<Subject>[] = [
	{ load: loadSubject, name: "current" },
	{
		// 0.998 to 1.001: logging the failure of a served stream is free
		decided: true,
		load: loadSubject,
		name: "no log catch",
		root: () => patchedRoot(currentRoot, SERVERS, [[LOG_CALL, ""]]),
	},
	{
		// the async generator O111 landed with: 0.94 on 1 000 chunks of a stream, 0.97 on 64, 1.00 to 1.02 on generators and 1 to 3 chunks
		decided: true,
		load: loadSubject,
		name: "async generator",
		root: () =>
			patchedRoot(currentRoot, SERVERS, replaceUntimed(GENERATOR)),
	},
	{
		decided: true,
		load: loadSubject,
		name: "readMany generator",
		root: () =>
			patchedRoot(currentRoot, SERVERS, replaceUntimed(READ_MANY)),
	},
	{
		// 1.034 on 1 000 chunks and 1.043 on a 1 000-chunk generator: within the 0.95 oxlint tie of prefer-catch, so the catch stays
		decided: true,
		load: loadSubject,
		name: "two-argument then",
		root: () =>
			patchedRoot(currentRoot, SERVERS, [
				[".then(settle).catch(fail)", ".then(settle, fail)"],
			]),
	},
];

try {
	await runBench<Subject, number>({
		async: true,
		check: (output, target) => {
			const { body, status } = output as Output;
			const scenario = target as Scenario;

			return status === 200 &&
				(scenario.source === "json" ||
					body.length === scenario.chunk * scenario.chunks)
				? undefined
				: `answered ${status} with ${body.length} characters`;
		},
		modes: [SERVED],
		network: { modes: [SERVED] },
		scenarios: SCENARIOS,
		target: (subject, target, mode) =>
			mode === SERVED
				? handlerFor(subject, target as Scenario)
				: undefined,
		time: 300,
		title: "served streams",
		variants: VARIANTS,
	});
} finally {
	await Promise.all(servers.map(async (server) => server.stop(true)));
}
