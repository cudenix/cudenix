import { describe, expect, it } from "bun:test";

import { isEventStream, readReply } from "@/ecosystem/client/reply";
import type { Transport } from "@/ecosystem/client/transport";

import { collectFrames } from "../../helpers/collect-frames";
import { rejection } from "../../helpers/rejection";

const ENCODER = new TextEncoder();
const URL_TARGET = "http://localhost/feed";
const CUT = new Error("cut");

const unused: Transport = () => {
	throw new Error("unexpected request");
};

const stream = (text: string): Response =>
	new Response(
		new ReadableStream({
			start(controller): void {
				controller.enqueue(ENCODER.encode(text));
				controller.close();
			},
		}),
		{ headers: { "content-type": "text/event-stream; charset=utf-8" } },
	);

const cutStream = (text: string): Response =>
	new Response(
		new ReadableStream({
			pull(controller): void {
				controller.error(CUT);
			},
			start(controller): void {
				controller.enqueue(ENCODER.encode(text));
			},
		}),
		{ headers: { "content-type": "text/event-stream" } },
	);

describe("readReply", () => {
	it("should leave a HEAD reply without content and its body unread", () => {
		const response = new Response("x", {
			headers: { "content-type": "application/json" },
		});
		const reply = readReply(
			response,
			URL_TARGET,
			{ method: "HEAD" },
			unused,
		);

		expect(reply).toEqual({
			content: undefined,
			raw: response,
			status: 200,
			success: true,
		});
		expect(response.bodyUsed).toBe(false);
	});

	it("should answer a 204 synchronously and other contents asynchronously", async () => {
		const empty = readReply(
			new Response(undefined, { status: 204 }),
			URL_TARGET,
			{ method: "GET" },
			unused,
		);
		const json = readReply(
			Response.json({ a: 1 }, { status: 404 }),
			URL_TARGET,
			{ method: "GET" },
			unused,
		);

		expect(empty).not.toBeInstanceOf(Promise);
		expect(json).toBeInstanceOf(Promise);
		expect(await json).toMatchObject({
			content: { a: 1 },
			status: 404,
			success: false,
		});
	});

	it("should read a 200 event stream with parameters as frames", async () => {
		const reply = await readReply(
			stream("data: 1\n\nevent: return\ndata: null\n\n"),
			URL_TARGET,
			{ method: "POST" },
			unused,
		);

		expect(await collectFrames(reply.content)).toEqual([
			{ data: 1, event: "message", id: "" },
			{ data: undefined, event: "return", id: "" },
		]);
	});

	it("should parse an event-stream content type on another status as a body", async () => {
		const reply = await readReply(
			new Response("data: 1\n\n", {
				headers: { "content-type": "text/event-stream" },
				status: 201,
			}),
			URL_TARGET,
			{ method: "GET" },
			unused,
		);

		expect(reply.content).toBe("data: 1\n\n");
	});

	it.each(["DELETE", "GET", "PUT", "QUERY"])(
		"should reconnect a cut %s stream with the last event id and the call headers",
		async (method) => {
			const seen: Request[] = [];
			const transport: Transport = (request) => {
				seen.push(request);

				return stream(
					`data: "${request.headers.get("last-event-id")}"\n\nevent: return\ndata: null\n\n`,
				);
			};
			const reply = await readReply(
				cutStream("retry: 1\nid: 7\ndata: 1\n\n"),
				URL_TARGET,
				{ headers: { "x-a": "1" }, method },
				transport,
			);

			expect(await collectFrames(reply.content)).toEqual([
				{ data: 1, event: "message", id: "7" },
				{ data: "7", event: "message", id: "7" },
				{ data: undefined, event: "return", id: "7" },
			]);
			expect(seen.map((request) => request.method)).toEqual([method]);
			expect(seen[0]!.headers.get("x-a")).toBe("1");
		},
	);

	it("should reconnect without last-event-id when no id arrived", async () => {
		const seen: Request[] = [];
		const reply = await readReply(
			cutStream("retry: 1\ndata: 1\n\n"),
			URL_TARGET,
			{ method: "PUT" },
			(request) => {
				seen.push(request);

				return stream("event: return\ndata: null\n\n");
			},
		);

		await collectFrames(reply.content);

		expect(seen[0]!.headers.has("last-event-id")).toBe(false);
		expect(seen[0]!.method).toBe("PUT");
	});

	it("should rebuild the request init and pass the owner on to the stream", async () => {
		const owner = new AbortController();
		const seen: Request[] = [];
		const reply = await readReply(
			cutStream("retry: 1\nid: 2\ndata: 1\n\n"),
			URL_TARGET,
			{ headers: { authorization: "old" }, method: "GET" },
			(request) => {
				seen.push(request);

				return stream("event: return\ndata: null\n\n");
			},
			owner,
			() => ({ headers: { authorization: "new" }, method: "GET" }),
		);

		await collectFrames(reply.content);

		expect(seen[0]!.headers.get("authorization")).toBe("new");
		expect(seen[0]!.headers.get("last-event-id")).toBe("2");
		expect(seen[0]!.signal.aborted).toBe(false);

		owner.abort();

		expect(seen[0]!.signal.aborted).toBe(true);
	});

	it("should not reconnect a cut non-idempotent method or stream body", async () => {
		const seen: Request[] = [];
		const transport: Transport = (request) => {
			seen.push(request);

			return stream("event: return\ndata: null\n\n");
		};
		const post = await readReply(
			cutStream("retry: 1\ndata: 1\n\n"),
			URL_TARGET,
			{ method: "POST" },
			transport,
		);
		const streamed = await readReply(
			cutStream("retry: 1\ndata: 1\n\n"),
			URL_TARGET,
			{ body: new ReadableStream(), method: "PUT" },
			transport,
		);

		expect(await rejection(collectFrames(post.content))).toBe(CUT);
		expect(await rejection(collectFrames(streamed.content))).toBe(CUT);
		expect(seen).toEqual([]);
	});
});

describe("isEventStream", () => {
	it.each([
		["text/event-stream", 200, true],
		["Text/Event-Stream; charset=utf-8", 200, true],
		["text/event-stream\t;charset=utf-8", 200, true],
		["text/event-stream", 201, false],
		["text/event-streams", 200, false],
		["application/json", 200, false],
	])("should read %p with status %p as %p", (type, status, expected) => {
		expect(
			isEventStream(
				new Response("data: 1\n\n", {
					headers: { "content-type": type },
					status,
				}),
			),
		).toBe(expected);
	});

	it("should reject a missing content-type and a null body", () => {
		expect(
			isEventStream(new Response(new Uint8Array(1), { status: 200 })),
		).toBe(false);
		expect(
			isEventStream(
				new Response(null, {
					headers: { "content-type": "text/event-stream" },
				}),
			),
		).toBe(false);
	});
});
