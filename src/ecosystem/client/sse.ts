import type { AnyFail, AnyOk } from "@/core/reply";
import type { Rebuild } from "@/ecosystem/client/reply";
import type { Transport } from "@/ecosystem/client/transport";
import {
	type EventStreamState,
	parseEventStream,
} from "@/utils/sse/parse-event-stream";
import type { Jsonify, JsonifyElement } from "@/utils/types/jsonify";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { AnySSEFrame } from "@/utils/types/sse-frame";

export type ClientSSEFrame<Frame> = Frame extends AnySSEFrame
	? {
			readonly data: JsonifyElement<Frame["data"]>;
			readonly event: Frame extends { event: infer Event extends string }
				? Event
				: "event" extends keyof Frame
					? "message" | Exclude<Frame["event"], undefined>
					: "message";
			readonly id: string;
		}
	: never;

export interface ClientSSEReturnFrame<
	Result,
	Rejected = UnhandledErrorFrameData,
> {
	readonly data:
		| Rejected
		| (Result extends AnyFail | AnyOk ? Jsonify<Result> : undefined);
	readonly event: "return";
	readonly id: string;
}

export type ClientSSEStream<
	Frame,
	Result,
	Rejected = UnhandledErrorFrameData,
> = AsyncIterable<
	ClientSSEFrame<Frame> | ClientSSEReturnFrame<Result, Rejected>
>;

export interface DecodedFrame {
	readonly data: unknown;
	readonly event: string;
	readonly id: string;
}

// the reader takes these from the reply module, so the lazy chunk shares no module with the entry
export interface Reconnect {
	readonly init: BunFetchRequestInit;
	readonly isEventStream: (response: Response) => boolean;
	readonly parseContent: (response: Response) => unknown;
	readonly rebuild: Rebuild | undefined;
	readonly transport: Transport;
	readonly url: string;
}

export interface StreamOwner {
	abort: () => void;
	readonly signal: AbortSignal;
}

type Send = () => MaybePromise<Response>;

type UnhandledErrorFrameData =
	| {
			readonly content: undefined;
			readonly raw: Response;
			readonly status: 413 | 431;
			readonly success: false;
	  }
	| {
			readonly content: undefined;
			readonly raw: Response;
			readonly status: 500;
			readonly success: false;
	  };

const DEFAULT_RETRY = 3000;
const ENDED = "the event stream ended without a return frame";
const MAX_DELAY = 2_147_483_647;
const MIN_BACKOFF = 250;
const MAX_BACKOFF = 30_000;
const RETURN_EVENT = "return";
// oxlint-disable-next-line eslint/require-unicode-regexp -- with u the range must reach \u{10FFFF}, which tests 1.18x slower
const NON_ASCII = /[\u0080-\uFFFF]/;
const ENCODER = new TextEncoder();

const isUnhandledError = (data: unknown): boolean =>
	typeof data === "object" &&
	data !== null &&
	(data as { status?: unknown }).status === 500 &&
	(data as { success?: unknown }).success === false &&
	!("content" in data);

const wait = (ms: number, signal: AbortSignal | undefined): Promise<void> => {
	const { promise, reject, resolve } = Promise.withResolvers<void>();

	if (signal === undefined) {
		setTimeout(resolve, ms);

		return promise;
	}

	const abort = (): void => {
		clearTimeout(timer);
		reject(signal.reason as Error);
	};
	const timer = setTimeout(() => {
		signal.removeEventListener("abort", abort);
		resolve();
	}, ms);

	signal.addEventListener("abort", abort, { once: true });

	return promise;
};

const byteString = (value: string): string => {
	if (!NON_ASCII.test(value)) {
		return value;
	}

	const bytes = ENCODER.encode(value);

	let encoded = "";

	for (let i = 0; i < bytes.length; i++) {
		encoded += String.fromCharCode(bytes[i]!);
	}

	return encoded;
};

const prepareRetry = async (
	reconnect: Reconnect,
	lastEventId: string,
	owner: StreamOwner | undefined,
): Promise<Send> => {
	const fresh =
		reconnect.rebuild === undefined
			? reconnect.init
			: await reconnect.rebuild();
	const headers = new Headers(fresh.headers);

	if (lastEventId === "") {
		headers.delete("last-event-id");
	} else {
		headers.set("last-event-id", byteString(lastEventId));
	}

	const retried: BunFetchRequestInit = { ...fresh, headers };
	const user = fresh.signal ?? undefined;
	const request = new Request(
		reconnect.url,
		owner === undefined
			? retried
			: {
					...retried,
					signal:
						user === undefined
							? owner.signal
							: AbortSignal.any([user, owner.signal]),
				},
	);

	return () => reconnect.transport(request, retried);
};

const reopen = async (
	reconnect: Reconnect,
	state: EventStreamState,
	signal: AbortSignal | undefined,
	owner: StreamOwner | undefined,
): Promise<Response> => {
	for (let failures = 0; ; failures++) {
		const { retry } = state;
		const delay =
			failures === 0
				? retry
				: Math.min(
						Math.max(retry, MIN_BACKOFF) * 2 ** (failures - 1),
						Math.max(retry, MAX_BACKOFF),
					);

		// oxlint-disable-next-line eslint/no-await-in-loop -- reconnections are sequential by definition
		await wait(delay < MAX_DELAY ? delay : MAX_DELAY, signal);

		// oxlint-disable-next-line eslint/no-await-in-loop -- reconnections are sequential by definition
		const send = await prepareRetry(reconnect, state.lastEventId, owner);

		try {
			// oxlint-disable-next-line eslint/no-await-in-loop -- reconnections are sequential by definition
			return await send();
		} catch {
			if (signal?.aborted === true) {
				throw signal.reason as Error;
			}
		}
	}
};

export const readEventStream = async function* (
	first: Response,
	signal: AbortSignal | undefined,
	reconnect: Reconnect | undefined,
	owner: StreamOwner | undefined,
): AsyncGenerator<DecodedFrame, void, undefined> {
	const state: EventStreamState = {
		lastEventId:
			reconnect === undefined
				? ""
				: (new Headers(reconnect.init.headers).get("last-event-id") ??
					""),
		retry: DEFAULT_RETRY,
	};

	let response = first;
	let ended = false;

	try {
		while (true) {
			try {
				// oxlint-disable-next-line eslint/no-await-in-loop -- each connection is read to its end before the next one opens
				for await (const frame of parseEventStream(
					response.body!,
					state,
					signal,
				)) {
					const data: unknown = JSON.parse(frame.data);

					if (frame.event === RETURN_EVENT) {
						ended = true;

						yield {
							data: isUnhandledError(data)
								? {
										content: undefined,
										raw: response,
										status: 500,
										success: false,
									}
								: data === null
									? undefined
									: data,
							event: RETURN_EVENT,
							id: frame.id,
						};

						return;
					}

					yield { data, event: frame.event, id: frame.id };
				}
			} catch (error) {
				if (signal?.aborted === true) {
					throw signal.reason as Error;
				}

				if (reconnect === undefined || error instanceof SyntaxError) {
					throw error;
				}

				// oxlint-disable-next-line eslint/no-await-in-loop -- reconnections are sequential by definition
				response = await reopen(reconnect, state, signal, owner);

				if (reconnect.isEventStream(response)) {
					continue;
				}

				const { status } = response;
				// oxlint-disable-next-line eslint/no-await-in-loop -- the stream ends right after this frame
				const content: unknown = await reconnect.parseContent(response);

				ended = true;

				yield {
					data: {
						content,
						raw: response,
						status,
						success: status < 400,
					},
					event: RETURN_EVENT,
					id: state.lastEventId,
				};

				return;
			}

			throw new TypeError(ENDED);
		}
	} finally {
		// a server whose stream ended is not aborted when served either
		if (!ended) {
			owner?.abort();
		}
	}
};
