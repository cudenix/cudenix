import { describe, expect, it, spyOn } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { BUN_IDLE_TIMEOUT, LISTEN_SERVERS, untimedBody } from "@/core/servers";
import {
	IN_MEMORY_REQUESTS,
	UNSERVED,
	type UnservedRequest,
} from "@/utils/requests/in-memory-requests";

interface FakeServer {
	server: Bun.Server<unknown>;
	timeouts: number[];
}

const fakeServer = (): FakeServer => {
	const timeouts: number[] = [];

	return {
		server: {
			timeout: (_request: Request, seconds: number): void => {
				timeouts.push(seconds);
			},
		} as unknown as Bun.Server<unknown>,
		timeouts,
	};
};

const chunks = async function* (): AsyncGenerator<string> {
	yield "a";
	yield "b";
};

const collect = async (body: AsyncIterable<unknown>): Promise<unknown[]> => {
	const collected: unknown[] = [];

	for await (const chunk of body) {
		collected.push(chunk);
	}

	return collected;
};

describe("core/servers", () => {
	it("should register every server that listen creates with its idle timeout or the default of Bun", async () => {
		const app = new Cudenix(new Module().route("GET", "/", () => ok("a")));
		const plain = app.listen({ hostname: "127.0.0.1", port: 0 });
		const disabled = app.listen({
			hostname: "127.0.0.1",
			idleTimeout: 0,
			port: 0,
		});
		const timed = app.listen({
			hostname: "127.0.0.1",
			idleTimeout: 30,
			port: 0,
		});

		try {
			expect(LISTEN_SERVERS.get(plain)).toBe(BUN_IDLE_TIMEOUT);
			expect(BUN_IDLE_TIMEOUT).toBe(10);
			expect(LISTEN_SERVERS.get(disabled)).toBe(0);
			expect(LISTEN_SERVERS.get(timed)).toBe(30);
			expect(app.server).toBe(timed);
		} finally {
			await plain.stop(true);
			await disabled.stop(true);
			await timed.stop(true);
		}
	});

	it("should not know a server that listen did not create", async () => {
		const app = new Cudenix(new Module().route("GET", "/", () => ok("a")));
		const server = Bun.serve({
			fetch: app.fetch,
			hostname: "127.0.0.1",
			port: 0,
		});

		try {
			expect(LISTEN_SERVERS.has(server)).toBe(false);
		} finally {
			await server.stop(true);
		}
	});

	describe("untimedBody", () => {
		it("should hand back the body itself without a request, without a server, for the in-memory transport, or for a request the server never received", () => {
			const { server, timeouts } = fakeServer();
			const body = chunks();
			const request = new Request("http://localhost/");
			const unserved: UnservedRequest = new Request("http://localhost/");

			IN_MEMORY_REQUESTS.add(request);
			unserved[UNSERVED] = true;

			expect(untimedBody(body, undefined, server)).toBe(body);
			expect(
				untimedBody(body, new Request("http://localhost/"), undefined),
			).toBe(body);
			expect(untimedBody(body, request, server)).toBe(body);
			expect(untimedBody(body, unserved, server)).toBe(body);
			expect(timeouts).toEqual([]);
		});

		it.each([
			["a server that listen created", 30, 30],
			["a server that Bun.serve created", undefined, BUN_IDLE_TIMEOUT],
		] as const)(
			"should hold the idle timeout off on %s until the body ends and then restore %p",
			async (_, registered, restored) => {
				const { server, timeouts } = fakeServer();

				if (registered !== undefined) {
					LISTEN_SERVERS.set(server, registered);
				}

				const body = untimedBody(
					chunks(),
					new Request("http://localhost/"),
					server,
				);

				expect(timeouts).toEqual([0]);
				expect(await collect(body)).toEqual(["a", "b"]);
				expect(timeouts).toEqual([0, restored]);
			},
		);

		it("should restore the idle timeout, stop the source, and log nothing when the body is cancelled", async () => {
			const logged = spyOn(console, "error").mockReturnValue(undefined);
			const { server, timeouts } = fakeServer();
			const events: string[] = [];
			const source = (async function* (): AsyncGenerator<string> {
				try {
					yield "a";
					yield "b";
				} finally {
					events.push("source finally");
				}
			})();
			const body = untimedBody(
				source,
				new Request("http://localhost/"),
				server,
			)[Symbol.asyncIterator]();

			expect(await body.next()).toEqual({ done: false, value: "a" });

			try {
				await body.return?.(undefined);

				expect(events).toEqual(["source finally"]);
				expect(timeouts).toEqual([0, BUN_IDLE_TIMEOUT]);
				expect(logged).not.toHaveBeenCalled();
			} finally {
				logged.mockRestore();
			}
		});

		it("should log once, restore the idle timeout, and pass the error on when the body fails", async () => {
			const logged = spyOn(console, "error").mockReturnValue(undefined);
			const { server, timeouts } = fakeServer();
			const failure = new Error("source failed");
			const source = (async function* (): AsyncGenerator<string> {
				yield "a";

				throw failure;
			})();

			try {
				const settled = await collect(
					untimedBody(
						source,
						new Request("http://localhost/"),
						server,
					),
				).catch((error: unknown) => error);

				expect(settled).toBe(failure);
				expect(timeouts).toEqual([0, BUN_IDLE_TIMEOUT]);
				expect(logged.mock.calls).toEqual([[failure]]);
			} finally {
				logged.mockRestore();
			}
		});

		it("should restore the idle timeout once when a body that ended is cancelled, and cancel a source without return", async () => {
			const { server, timeouts } = fakeServer();
			const ended = untimedBody(
				chunks(),
				new Request("http://localhost/"),
				server,
			)[Symbol.asyncIterator]();
			const values = [1, 2];
			const bare: AsyncIterable<number> = {
				[Symbol.asyncIterator]: () => ({
					next: async () =>
						values.length === 0
							? { done: true, value: undefined }
							: { done: false, value: values.shift()! },
				}),
			};
			const cancelled = untimedBody(
				bare,
				new Request("http://localhost/"),
				server,
			)[Symbol.asyncIterator]();

			expect(
				await collect({ [Symbol.asyncIterator]: () => ended }),
			).toEqual(["a", "b"]);
			expect(await ended.return?.("x")).toEqual({
				done: true,
				value: "x",
			});
			expect(await cancelled.next()).toEqual({ done: false, value: 1 });
			expect(await cancelled.return?.(undefined)).toEqual({
				done: true,
				value: undefined,
			});
			expect(timeouts).toEqual([
				0,
				0,
				BUN_IDLE_TIMEOUT,
				BUN_IDLE_TIMEOUT,
			]);
		});

		it("should pass every chunk of a ReadableStream through", async () => {
			const { server } = fakeServer();
			const encoder = new TextEncoder();
			const stream = new ReadableStream<Uint8Array>({
				start(controller): void {
					controller.enqueue(encoder.encode("a"));
					controller.enqueue(encoder.encode("b"));
					controller.close();
				},
			});
			const collected = await collect(
				untimedBody(stream, new Request("http://localhost/"), server),
			);

			expect(collected).toEqual([
				encoder.encode("a"),
				encoder.encode("b"),
			]);
		});
	});
});
