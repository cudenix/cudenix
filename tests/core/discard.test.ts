import { describe, expect, it } from "bun:test";

import { discard } from "@/core/discard";
import { ok } from "@/core/reply";

import { tick } from "../helpers/tick";

const watched = () => {
	const state = {
		cancelled: 0,
		stream: undefined as never as ReadableStream,
	};

	state.stream = new ReadableStream({
		cancel() {
			state.cancelled++;
		},
	});

	return state;
};

describe("core/discard", () => {
	it.each([
		["a stream", (stream: ReadableStream): unknown => stream],
		[
			"a reply of a stream",
			(stream: ReadableStream): unknown => ok(stream),
		],
		[
			"a Response body",
			(stream: ReadableStream): unknown => new Response(stream),
		],
		[
			"a reply of a Response body",
			(stream: ReadableStream): unknown => ok(new Response(stream)),
		],
	] as const)("should cancel %s", async (_, wrap) => {
		const state = watched();

		discard(wrap(state.stream));
		await tick();

		expect(state.cancelled).toBe(1);
	});

	it("should swallow a cancel that rejects", async () => {
		const rejections: unknown[] = [];
		const onRejection = (error: unknown): void => {
			rejections.push(error);
		};

		process.on("unhandledRejection", onRejection);

		try {
			discard(
				new ReadableStream({
					cancel() {
						throw new Error("cancel failed");
					},
				}),
			);
			await tick();
			await tick();

			expect(rejections).toEqual([]);
		} finally {
			process.off("unhandledRejection", onRejection);
		}
	});

	it("should leave a locked stream to whoever reads it", async () => {
		const state = watched();
		const reader = state.stream.getReader();

		discard(state.stream);
		await tick();

		expect(state.cancelled).toBe(0);
		reader.releaseLock();
	});

	it("should leave a Response whose body was already read", async () => {
		const read = new Response("body");

		await read.text();

		expect(() => {
			discard(read);
		}).not.toThrow();
	});

	it("should return an async iterator", async () => {
		let returned = 0;
		const iterable = {
			next: async (): Promise<IteratorResult<string>> => ({
				done: true,
				value: undefined,
			}),
			return: async (): Promise<IteratorResult<string>> => {
				returned++;

				return { done: true, value: undefined };
			},
			[Symbol.asyncIterator]: () => iterable,
		};

		discard(ok(iterable));
		await tick();
		await tick();

		expect(returned).toBe(1);
	});

	it.each([undefined, "text", { a: 1 }, ok({ a: 1 })])(
		"should ignore %p",
		(content) => {
			expect(() => {
				discard(content);
			}).not.toThrow();
		},
	);
});
