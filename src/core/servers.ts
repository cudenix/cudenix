import { logError } from "@/core/guard";
import {
	IN_MEMORY_REQUESTS,
	UNSERVED,
	type UnservedRequest,
} from "@/utils/requests/in-memory-requests";

export const BUN_IDLE_TIMEOUT = 10;

export const LISTEN_SERVERS = new WeakMap<Bun.Server<unknown>, number>();

// a plain iterator costs one then per chunk where an async generator delegating with yield* costs several promises
const untimed = (
	body: AsyncIterable<unknown>,
	raw: Request,
	server: Bun.Server<unknown>,
): AsyncIterable<unknown> => {
	let isTimed = false;

	const restore = (): void => {
		if (!isTimed) {
			isTimed = true;
			server.timeout(raw, LISTEN_SERVERS.get(server) ?? BUN_IDLE_TIMEOUT);
		}
	};
	const settle = (
		result: IteratorResult<unknown>,
	): IteratorResult<unknown> => {
		if (result.done === true) {
			restore();
		}

		return result;
	};
	const fail = (error: unknown): never => {
		// the status already left, so the error only reaches the log before Bun cuts the connection
		logError(error);
		restore();

		throw error;
	};

	return {
		[Symbol.asyncIterator]: (): AsyncIterator<unknown> => {
			const iterator = body[Symbol.asyncIterator]();

			return {
				next: () => iterator.next().then(settle).catch(fail),
				return: async (value?: unknown) => {
					restore();
					await iterator.return?.(value);

					return { done: true, value };
				},
			};
		},
	};
};

// Bun closes a connection whose response stays quiet past idleTimeout, so a served stream holds it off until it ends and then hands it back, since it outlives the response
export const untimedBody = (
	body: AsyncIterable<unknown>,
	raw: Request | undefined,
	server: Bun.Server<unknown> | undefined,
): AsyncIterable<unknown> => {
	if (
		raw === undefined ||
		server === undefined ||
		IN_MEMORY_REQUESTS.has(raw) ||
		(raw as UnservedRequest)[UNSERVED] === true
	) {
		return body;
	}

	server.timeout(raw, 0);

	return untimed(body, raw, server);
};
