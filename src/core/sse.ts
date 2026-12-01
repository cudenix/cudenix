import type { AsyncLocalStorage } from "node:async_hooks";

import { logError } from "@/core/guard";
import type { AnyFail, AnyOk } from "@/core/reply";
import type { SSEGenerator } from "@/core/route";
import { BUN_IDLE_TIMEOUT, LISTEN_SERVERS } from "@/core/servers";
import { isAbort } from "@/utils/requests/is-abort";
import { serializeFrame, serializeReturn } from "@/utils/sse/serialize-frame";
import { createTicker, type Ticker } from "@/utils/timers/create-ticker";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { AnySSEFrame } from "@/utils/types/sse-frame";

export type Begin = (first: First, open: Open) => MaybePromise<void>;

export type First = IteratorResult<AnySSEFrame, AnyFail | AnyOk | void>;

export type Open = (chunk: Uint8Array) => void;

export type Place = (body: ReadableStream<Uint8Array>) => void;

export type Release = () => void;

export type SettleReturn = (
	value: AnyFail | AnyOk | void,
) => MaybePromise<AnyFail | AnyOk | undefined>;

type Aborted = Pick<Request, "signal">;

let ENCODER: TextEncoder;
let KEEP_ALIVE: Uint8Array;
let FAILED: Uint8Array;
const KEEP_ALIVE_INTERVAL = 15_000;
const IDLE_TICK = 4;
const WINDOW_TICKS = 2;

// node:async_hooks would cost every import of the root 0.1 ms, so the first served stream loads it
let asyncStorage: typeof AsyncLocalStorage | undefined;

export const keepAlive = createTicker(KEEP_ALIVE_INTERVAL);

let tickers: Map<number, Ticker>;
let serverTickers: WeakMap<Bun.Server<unknown>, Ticker>;
// nothing reads a stream inside its first-frame window, so the window pins its beat until it ends
let OPENING: Set<DirectBeat>;

// only an app that streams events needs these, so the first stream builds them instead of every import
const prepare = (): void => {
	if (ENCODER !== undefined) {
		return;
	}

	ENCODER = new TextEncoder();
	KEEP_ALIVE = ENCODER.encode(":\n\n");
	FAILED = ENCODER.encode(
		'event: return\ndata: {"status":500,"success":false}\n\n',
	);
	tickers = new Map([[KEEP_ALIVE_INTERVAL, keepAlive]]);
	serverTickers = new WeakMap();
	OPENING = new Set();
};

export const unixKeepAliveInterval = (idleTimeout: number): number => {
	const ticks = Math.ceil(idleTimeout / IDLE_TICK);

	// Bun ignores server.timeout on a unix socket and closes it on the 4 s tick that ends ceil(T / 4) ticks after the last write; a comment goes out within two intervals, with a second to spare
	return ticks < 2
		? KEEP_ALIVE_INTERVAL
		: Math.min(KEEP_ALIVE_INTERVAL, ((ticks - 1) * IDLE_TICK - 1) * 500);
};

const tickerFor = (interval: number): Ticker => {
	let ticker = tickers.get(interval);

	if (ticker === undefined) {
		ticker = createTicker(interval);
		tickers.set(interval, ticker);
	}

	return ticker;
};

export const keepAliveFor = (server: Bun.Server<unknown>): Ticker => {
	prepare();

	let ticker = serverTickers.get(server);

	if (ticker === undefined) {
		ticker =
			server.port === undefined
				? tickerFor(
						unixKeepAliveInterval(
							LISTEN_SERVERS.get(server) ?? BUN_IDLE_TIMEOUT,
						),
					)
				: keepAlive;
		serverTickers.set(server, ticker);
	}

	return ticker;
};

const ignore = (): void => undefined;

interface DirectBeat {
	controller: ReadableStreamDirectController | undefined;
	window: (() => void) | undefined;
	wrote: boolean;
}

interface PulledBeat {
	controller: ReadableStreamDefaultController<Uint8Array> | undefined;
	wrote: boolean;
}

const pulledBeat = (beat: PulledBeat): void => {
	if (!beat.wrote && (beat.controller!.desiredSize ?? 0) > 0) {
		beat.controller!.enqueue(KEEP_ALIVE);
	}

	beat.wrote = false;
};

const directBeat = (beat: DirectBeat): void => {
	if (beat.window !== undefined) {
		beat.window();

		return;
	}

	if (!beat.wrote && beat.controller !== undefined) {
		void beat.controller.write(KEEP_ALIVE);
	}

	beat.wrote = false;
};

// the ticker outlives every stream, so from its first tick on it holds the beat weakly and a stream nobody reads can be collected
const weakTick = <Beat extends object>(
	ticker: Ticker,
	beat: Beat,
	run: (beat: Beat) => void,
): (() => void) => {
	let held: undefined | WeakRef<Beat>;
	let strong: Beat | undefined = beat;

	const tick = (): void => {
		if (strong !== undefined) {
			held = new WeakRef(strong);
			strong = undefined;
		}

		const live = held!.deref();

		if (live === undefined) {
			ticker.unwatch(tick);
		} else {
			run(live);
		}
	};

	return tick;
};

export const encodeFirst = (
	iterator: SSEGenerator,
	frame: AnySSEFrame,
): MaybePromise<Uint8Array> => {
	prepare();

	try {
		return ENCODER.encode(serializeFrame(frame));
	} catch (error) {
		return iterator
			.return(undefined)
			.catch(logError)
			.then((): never => {
				throw error;
			});
	}
};

export const endedStream = (
	reply: AnyFail | AnyOk | undefined,
): ReadableStream<Uint8Array> => {
	prepare();

	const chunk = ENCODER.encode(serializeReturn(reply));

	return new ReadableStream<Uint8Array>({
		start(controller): void {
			controller.enqueue(chunk);
			controller.close();
		},
	});
};

export const stream = (
	iterator: SSEGenerator,
	first: Uint8Array,
	settle: SettleReturn,
	release: Release,
	request: Aborted | undefined,
	head?: Promise<First>,
): ReadableStream<Uint8Array> => {
	prepare();

	const beat: PulledBeat = { controller: undefined, wrote: true };
	const tick = weakTick(keepAlive, beat, pulledBeat);

	let controller: ReadableStreamDefaultController<Uint8Array>;
	let finished = false;
	let pending = head;
	const fail = (error: unknown): Promise<void> | undefined => {
		const aborted = isAbort(error, request);

		if (!aborted) {
			logError(error);
		}

		if (finished) {
			return;
		}

		finished = true;
		keepAlive.unwatch(tick);
		release();

		if (!aborted) {
			controller.enqueue(FAILED);
		}

		controller.close();

		return iterator.return(undefined).then(ignore).catch(logError);
	};
	const end = (reply: AnyFail | AnyOk | undefined): MaybePromise<void> => {
		if (finished) {
			return;
		}

		let chunk: Uint8Array;

		try {
			chunk = ENCODER.encode(serializeReturn(reply));
		} catch (error) {
			return fail(error);
		}

		finished = true;
		keepAlive.unwatch(tick);
		release();
		controller.enqueue(chunk);
		controller.close();
	};
	const step = (result: First): MaybePromise<void> => {
		if (finished) {
			return;
		}

		try {
			if (result.done === true) {
				const settled = settle(result.value);

				return settled instanceof Promise
					? settled.then(end).catch(fail)
					: end(settled);
			}

			controller.enqueue(ENCODER.encode(serializeFrame(result.value)));
			beat.wrote = true;
		} catch (error) {
			return fail(error);
		}
	};

	return new ReadableStream<Uint8Array>({
		cancel(): Promise<void> {
			finished = true;
			keepAlive.unwatch(tick);
			release();

			return iterator.return(undefined).then(ignore).catch(logError);
		},
		pull(): Promise<void> {
			const next = pending ?? iterator.next();

			pending = undefined;

			return next.then(step).catch(fail);
		},
		start(created): void {
			controller = created;
			beat.controller = created;
			created.enqueue(first);
			keepAlive.watch(tick);
		},
	});
};

export const openWindow = (
	iterator: SSEGenerator,
	head: Promise<First>,
	settle: SettleReturn,
	release: Release,
	request: Aborted | undefined,
	begin: Begin,
	open: Open,
	place: Place,
): Promise<void> => {
	prepare();

	const window = Promise.withResolvers<void>();

	let ticks = 0;

	const tick = (): void => {
		ticks++;

		if (ticks === WINDOW_TICKS) {
			keepAlive.unwatch(tick);
			place(stream(iterator, KEEP_ALIVE, settle, release, request, head));
			window.resolve();
		}
	};
	const shut = (): boolean => {
		if (ticks >= WINDOW_TICKS) {
			return false;
		}

		ticks = WINDOW_TICKS;
		keepAlive.unwatch(tick);

		return true;
	};
	const dropped = (error: unknown): void => {
		if (shut()) {
			window.reject(error);
		}
	};
	const settled = (first: First): void => {
		if (!shut()) {
			return;
		}

		let begun: MaybePromise<void>;

		try {
			begun = begin(first, open);
		} catch (error) {
			window.reject(error);

			return;
		}

		if (begun instanceof Promise) {
			// oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
			void begun.then(window.resolve, window.reject);
		} else {
			window.resolve();
		}
	};

	keepAlive.watch(tick);
	// oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
	void head.then(settled, dropped);

	return window.promise;
};

export const serveStream = (
	iterator: SSEGenerator,
	settle: SettleReturn,
	release: Release,
	ticker: Ticker,
	request: Aborted | undefined,
	begin: Begin,
	place: Place,
): Promise<void> => {
	prepare();

	const window = Promise.withResolvers<void>();
	asyncStorage ??=
		process.getBuiltinModule("node:async_hooks").AsyncLocalStorage;

	const restore = asyncStorage.snapshot();

	const beat: DirectBeat = {
		controller: undefined,
		window: undefined,
		wrote: true,
	};
	const tick = weakTick(ticker, beat, directBeat);

	let controller: ReadableStreamDirectController | undefined;
	let done: (() => void) | undefined;
	let finished = false;
	let first: Uint8Array = KEEP_ALIVE;
	let head: Promise<First> | undefined = iterator.next();
	let opened = false;
	let ticks = 0;

	const fail = (error: unknown): Promise<void> | undefined => {
		const aborted = isAbort(error, request);

		if (!aborted) {
			logError(error);
		}

		if (finished) {
			return;
		}

		finished = true;
		ticker.unwatch(tick);
		release();

		if (!aborted) {
			void controller!.write(FAILED);
		}

		controller!.close();
		done!();

		return iterator.return(undefined).then(ignore).catch(logError);
	};
	const end = (reply: AnyFail | AnyOk | undefined): MaybePromise<void> => {
		if (finished) {
			return;
		}

		let chunk: string;

		try {
			chunk = serializeReturn(reply);
		} catch (error) {
			return fail(error);
		}

		finished = true;
		ticker.unwatch(tick);
		release();
		void controller!.write(chunk);
		controller!.close();
		done!();
	};
	const next = (): void => {
		if (!finished) {
			void iterator.next().then(step).catch(fail);
		}
	};
	const step = (result: First): MaybePromise<void> => {
		if (finished) {
			return;
		}

		let written: number | Promise<number>;

		try {
			if (result.done === true) {
				const settled = settle(result.value);

				return settled instanceof Promise
					? settled.then(end).catch(fail)
					: end(settled);
			}

			written = controller!.write(serializeFrame(result.value));
			beat.wrote = true;
		} catch (error) {
			return fail(error);
		}

		if (written instanceof Promise) {
			return written.then(next);
		}

		next();
	};
	const resume = (): void => {
		if (head === undefined) {
			next();
		} else {
			void head.then(step).catch(fail);
		}
	};
	const open = (chunk: Uint8Array): void => {
		first = chunk;
		opened = true;
		beat.wrote = true;
		place(
			new ReadableStream<Uint8Array>({
				cancel(): Promise<void> {
					finished = true;
					ticker.unwatch(tick);
					release();
					done?.();

					return iterator
						.return(undefined)
						.then(ignore)
						.catch(logError);
				},
				pull(created): Promise<void> {
					const pending = Promise.withResolvers<void>();

					controller = created;
					beat.controller = created;
					done = pending.resolve;
					void created.write(first);
					restore(resume);

					return pending.promise;
				},
				type: "direct",
			}),
		);
	};
	const shut = (): void => {
		ticks = WINDOW_TICKS;
		beat.window = undefined;
		OPENING.delete(beat);
	};
	const resolved = (): void => {
		if (!opened) {
			ticker.unwatch(tick);
		}

		window.resolve();
	};
	const rejected = (error: unknown): void => {
		ticker.unwatch(tick);
		window.reject(error);
	};
	const dropped = (error: unknown): void => {
		if (ticks < WINDOW_TICKS) {
			shut();
			rejected(error);
		} else if (
			finished &&
			controller === undefined &&
			!isAbort(error, request)
		) {
			logError(error);
		}
	};

	beat.window = (): void => {
		ticks++;

		if (ticks === WINDOW_TICKS) {
			shut();
			open(KEEP_ALIVE);
			window.resolve();
		}
	};
	OPENING.add(beat);
	ticker.watch(tick);
	void head
		.then((result): void => {
			if (ticks >= WINDOW_TICKS) {
				return;
			}

			shut();
			head = undefined;

			let begun: MaybePromise<void>;

			try {
				begun = begin(result, open);
			} catch (error) {
				rejected(error);

				return;
			}

			if (begun instanceof Promise) {
				void begun.then(resolved).catch(rejected);
			} else {
				resolved();
			}
		})
		.catch(dropped);

	return window.promise;
};
