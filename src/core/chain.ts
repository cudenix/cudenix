import type { EndpointChain } from "@/core/compile/flatten";
import type { Endpoint } from "@/core/compile/router";
import type {
	AnyContext,
	ContextRequest,
	StagedResponse,
} from "@/core/context";
import { discard } from "@/core/discard";
import {
	type AnyFail,
	type AnyOk,
	Reply,
	withContent,
	withResponse,
} from "@/core/reply";
import {
	type ResponseStandards,
	validateReply,
} from "@/core/response-validator";
import type { SSEGenerator } from "@/core/route";
import { BUN_IDLE_TIMEOUT, LISTEN_SERVERS } from "@/core/servers";
import { UPGRADE } from "@/core/socket";
import {
	type Begin,
	encodeFirst,
	endedStream,
	type First,
	keepAliveFor,
	type Open,
	openWindow,
	type Place,
	type Release,
	serveStream,
	type SettleReturn,
	stream,
} from "@/core/sse";
import { validate } from "@/core/validator";
import { merge } from "@/utils/objects/merge";
import { IN_MEMORY_REQUESTS } from "@/utils/requests/in-memory-requests";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export type Run = (context: AnyContext) => MaybePromise<void>;

type Downstream = MaybePromise<void> | typeof NOT_CALLED | typeof THROWN;

const NOT_CALLED: unique symbol = Symbol("not called");

const THROWN: unique symbol = Symbol("thrown");

const DISCARDED_ON_FAILURE = new Set([
	"cache-control",
	"content-disposition",
	"content-encoding",
	"content-language",
	"content-length",
	"content-location",
	"content-range",
	"content-type",
	"etag",
	"expires",
	"last-modified",
	"set-cookie",
]);

const ABANDONED = new ReadableStream<Uint8Array>();

const RESOLVED = Promise.resolve();

const CUTS = new WeakMap<AnyContext, number>();

let abandoned = 0;

const ignore = (): void => undefined;

const settleAbandoned = (): void => {
	abandoned--;
};

const isCut = (context: AnyContext, depth: number): boolean => {
	const cut = CUTS.get(context);

	return cut !== undefined && cut < depth;
};

const holdsLive = (inner: unknown): boolean =>
	typeof inner === "function" ||
	(typeof inner === "object" &&
		inner !== null &&
		(inner instanceof ReadableStream ||
			inner instanceof Response ||
			Symbol.asyncIterator in inner));

const dropStaged = (
	staged: StagedResponse,
	kept: Bun.CookieMap | undefined,
	mark: number,
): void => {
	const { stagedHeaders } = staged;

	staged.content = undefined;
	staged.stagedCookies = kept;

	if (stagedHeaders !== undefined) {
		const { fieldNames, fieldValues } = stagedHeaders;

		for (let i = fieldNames.length - 1; i >= mark; i--) {
			if (DISCARDED_ON_FAILURE.has(fieldNames[i]!)) {
				fieldNames.splice(i, 1);
				fieldValues.splice(i, 1);
			}
		}
	}
};

const dropAttempt = (
	staged: StagedResponse,
	kept: Bun.CookieMap | undefined,
	mark: number,
): void => {
	const { stagedHeaders } = staged;

	staged.content = undefined;
	staged.stagedCookies = kept;

	if (stagedHeaders !== undefined) {
		stagedHeaders.fieldNames.length = mark;
		stagedHeaders.fieldValues.length = mark;
	}
};

const produce = (reply: AnyFail | AnyOk, value: unknown): AnyFail | AnyOk =>
	value instanceof Response ? withResponse(value) : withContent(reply, value);

const stageLater = (
	context: AnyContext,
	reply: AnyFail | AnyOk,
	produced: Promise<unknown>,
): Promise<void> => {
	const unstage = (error: unknown): never => {
		if (context.response.content === reply) {
			context.response.content = undefined;
		}

		throw error;
	};

	context.response.content = reply;

	// oxlint-disable-next-line promise/prefer-catch -- a catch would add a promise hop
	return produced.then((value) => {
		const late = produce(reply, value);

		if (context.response.content === reply) {
			context.response.content = late;
		} else {
			discard(late);
		}
	}, unstage);
};

const stageReply = (
	context: AnyContext,
	reply: AnyFail | AnyOk | undefined,
): MaybePromise<void> => {
	const content: unknown = reply?.content;

	if (typeof content !== "function") {
		context.response.content = reply;

		return;
	}

	const produced: unknown = (content as () => unknown)();

	if (produced instanceof Promise) {
		return stageLater(context, reply!, produced);
	}

	context.response.content = produce(reply!, produced);
};

const dropFailed = (
	context: AnyContext,
	reply: AnyFail | AnyOk,
	downstream: Downstream,
	kept: Bun.CookieMap | undefined,
	mark: number,
	depth: number,
): void => {
	const { content } = context.response;

	if (
		content instanceof Reply &&
		content !== reply &&
		content.content !== reply.content
	) {
		discard(content);
	}

	if (
		downstream instanceof Promise &&
		Bun.peek.status(downstream) === "pending"
	) {
		const cut = CUTS.get(context);

		if (cut === undefined || depth < cut) {
			CUTS.set(context, depth);
		}

		abandoned++;
		downstream.then(settleAbandoned).catch(settleAbandoned);
	}

	dropStaged(context.response, kept, mark);
};

const restage = (
	context: AnyContext,
	reply: AnyFail | AnyOk,
	downstream: Downstream,
	kept: Bun.CookieMap | undefined,
	mark: number,
	depth: number,
): MaybePromise<void> => {
	const staged = context.response;
	const { content } = staged;

	if (content instanceof ReadableStream) {
		staged.content = undefined;
		discard(content);
	}

	if (
		downstream === THROWN ||
		(downstream instanceof Promise &&
			Bun.peek.status(downstream) !== "fulfilled")
	) {
		dropFailed(context, reply, downstream, kept, mark, depth);
	} else if (
		content instanceof Reply &&
		content !== reply &&
		holdsLive(content.content) &&
		content.content !== reply.content &&
		!holdsLive(reply.content)
	) {
		discard(content);
	}

	return stageReply(context, reply);
};

const mergeStore = (
	context: AnyContext,
	returned: unknown,
	next: Run,
): MaybePromise<void> => {
	if (returned instanceof Reply && !returned.success) {
		return stageReply(context, returned);
	}

	const values = returned as Record<string, unknown> | undefined;

	if (values) {
		merge(context.store as Record<string, unknown>, values);
	}

	return next(context);
};

const stageValidated = (
	context: AnyContext,
	reply: AnyFail | AnyOk,
	responses: ResponseStandards,
): MaybePromise<void> => {
	const staged = stageReply(context, reply);

	return staged instanceof Promise
		? staged.then(() => validateReply(context, responses))
		: validateReply(context, responses);
};

const composeValidated =
	(
		handler: (context: AnyContext) => MaybePromise<AnyFail | AnyOk>,
		responses: ResponseStandards,
	): Run =>
	(context): MaybePromise<void> => {
		const returned = handler(context);

		if (!(returned instanceof Promise)) {
			return stageValidated(context, returned, responses);
		}

		if (Bun.peek.status(returned) === "fulfilled") {
			return stageValidated(
				context,
				Bun.peek(returned) as AnyFail | AnyOk,
				responses,
			);
		}

		return returned.then((reply): MaybePromise<void> => {
			if (context.response.content !== undefined) {
				discard(reply);

				return;
			}

			return stageValidated(context, reply, responses);
		});
	};

const stageEnd = (
	context: AnyContext,
	reply: AnyFail | AnyOk | undefined,
	responses: ResponseStandards | undefined,
): MaybePromise<void> =>
	responses === undefined || reply === undefined
		? stageReply(context, reply)
		: stageValidated(context, reply, responses);

const composeStream =
	(
		handler: (context: AnyContext) => SSEGenerator,
		responses: ResponseStandards | undefined,
	): Run =>
	(context): Promise<void> => {
		const { server } = context;
		const { raw } = context.response;
		const served = server !== undefined && !IN_MEMORY_REQUESTS.has(raw);
		const release: Release = served
			? (): void => {
					server.timeout(
						raw,
						LISTEN_SERVERS.get(server) ?? BUN_IDLE_TIMEOUT,
					);
				}
			: ignore;
		const iterator = handler(context);

		if (served) {
			server.timeout(raw, 0);
		}

		const settle: SettleReturn = (value) => {
			const scratch = {
				request: context.request as ContextRequest,
				response: { content: undefined },
				route: context.route,
			} as unknown as AnyContext;
			const read = (): AnyFail | AnyOk | undefined =>
				scratch.response.content as AnyFail | AnyOk | undefined;
			const staged = stageEnd(
				scratch,
				value as AnyFail | AnyOk,
				responses,
			);

			return staged instanceof Promise ? staged.then(read) : read();
		};
		const close = (reply: AnyFail | AnyOk | undefined): void => {
			const ended = endedStream(reply);

			release();
			context.response.content = ended;
		};
		const place: Place = (opened) => {
			if (context.response.content !== undefined) {
				void opened.cancel();

				return;
			}

			context.response.content = opened;
		};
		const begin: Begin = (first, open) => {
			if (context.response.content !== undefined) {
				release();
				iterator.return(undefined).catch(ignore);

				return;
			}

			if (first.done !== true) {
				const encoded = encodeFirst(iterator, first.value);

				return encoded instanceof Promise
					? encoded.then(open)
					: open(encoded);
			}

			const { value } = first;

			if (value instanceof Reply && !value.success) {
				const staged = stageEnd(context, value, responses);

				if (staged instanceof Promise) {
					return staged.then(release);
				}

				release();

				return;
			}

			const settled = settle(value);

			return settled instanceof Promise
				? settled.then(close)
				: close(settled);
		};

		if (!served) {
			const head = iterator.next();
			const open: Open = (chunk) => {
				place(stream(iterator, chunk, settle, release, raw));
			};

			// a generator that gives its first frame or fail without waiting has settled it a microtask later, so only a pending one opens the window
			return RESOLVED.then((): MaybePromise<void> =>
				Bun.peek.status(head) === "fulfilled"
					? begin(Bun.peek(head) as First, open)
					: openWindow(
							iterator,
							head,
							settle,
							release,
							raw,
							begin,
							open,
							place,
						),
			);
		}

		const rethrow = (error: unknown): never => {
			release();

			throw error;
		};

		return serveStream(
			iterator,
			settle,
			release,
			keepAliveFor(server),
			raw,
			begin,
			place,
		).catch(rethrow);
	};

const stageUpgrade: Run = (context): void => {
	context.response.content = UPGRADE;
};

const composeRoute = (
	{ handler, socket, sse }: Endpoint["route"],
	responses: ResponseStandards | undefined,
): Run => {
	if (socket !== undefined) {
		return stageUpgrade;
	}

	if (sse) {
		return composeStream(handler, responses);
	}

	if (responses !== undefined) {
		return composeValidated(handler, responses);
	}

	return (context): MaybePromise<void> => {
		const returned = handler(context) as MaybePromise<AnyFail | AnyOk>;

		if (!(returned instanceof Promise)) {
			return stageReply(context, returned);
		}

		if (Bun.peek.status(returned) === "fulfilled") {
			return stageReply(context, Bun.peek(returned) as AnyFail | AnyOk);
		}

		return returned.then((reply): MaybePromise<void> => {
			if (context.response.content !== undefined) {
				discard(reply);

				return;
			}

			return stageReply(context, reply);
		});
	};
};

const composeLink = (
	link: EndpointChain[number],
	next: Run,
	depth: number,
): Run => {
	if (link.type === "MIDDLEWARE") {
		const { handler } = link;

		return (context): MaybePromise<void> => {
			let downstream = NOT_CALLED as Downstream;
			let kept: Bun.CookieMap | undefined;
			let mark = 0;
			let returned = handler(context, ((): MaybePromise<void> => {
				if (abandoned !== 0 && isCut(context, depth + 1)) {
					return;
				}

				const staged = context.response;

				if (downstream === NOT_CALLED) {
					kept = staged.stagedCookies;
					mark = staged.stagedHeaders?.fieldNames.length ?? 0;
				} else {
					discard(staged.content);
					dropAttempt(staged, kept, mark);
				}

				downstream = THROWN;
				downstream = next(context);

				return downstream;
			}) as never) as MaybePromise<AnyFail | AnyOk | undefined>;

			if (returned instanceof Promise) {
				if (Bun.peek.status(returned) !== "fulfilled") {
					// a middleware that returns next() hands back the downstream run, which settles with no reply
					return returned === downstream
						? (returned as Promise<void>)
						: returned.then((reply): MaybePromise<void> => {
								if (!reply) {
									return;
								}

								if (abandoned !== 0 && isCut(context, depth)) {
									discard(reply);

									return;
								}

								return restage(
									context,
									reply,
									downstream,
									kept,
									mark,
									depth,
								);
							});
				}

				returned = Bun.peek(returned) as AnyFail | AnyOk | undefined;
			}

			if (returned) {
				return restage(
					context,
					returned,
					downstream,
					kept,
					mark,
					depth,
				);
			}
		};
	}

	if (link.type === "STORE") {
		const { handler } = link;

		return (context): MaybePromise<void> => {
			let returned: unknown = handler(context);

			if (returned instanceof Promise) {
				if (Bun.peek.status(returned) !== "fulfilled") {
					return returned.then((values): MaybePromise<void> =>
						context.response.content === undefined
							? mergeStore(context, values, next)
							: undefined,
					);
				}

				returned = Bun.peek(returned);
			}

			return mergeStore(context, returned, next);
		};
	}

	const slots = link.slots!;

	return (context): MaybePromise<void> => validate(context, slots, next);
};

// the last-resort 500 keeps what survives a failure, such as CORS, so a browser on another origin can read it
export const keepSurviving = (
	result: Response,
	staged: StagedResponse,
): Response => {
	const { stagedHeaders } = staged;

	if (stagedHeaders === undefined) {
		return result;
	}

	const { fieldNames, fieldValues } = stagedHeaders;

	for (let i = 0; i < fieldNames.length; i++) {
		const name = fieldNames[i]!;

		if (!DISCARDED_ON_FAILURE.has(name)) {
			result.headers.append(name, fieldValues[i]!);
		}
	}

	return result;
};

export const discardStaged = (context: AnyContext): void => {
	const staged = context.response;

	discard(staged.content);
	staged.content = ABANDONED;
};

export const compose = (
	endpoint: Pick<Endpoint, "chain" | "route">,
	responses?: ResponseStandards,
): Run => {
	let run = composeRoute(endpoint.route, responses);

	for (let i = endpoint.chain.length - 1; i >= 0; i--) {
		run = composeLink(endpoint.chain[i]!, run, i);
	}

	return run;
};
