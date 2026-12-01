import { describe, expect, it, spyOn } from "bun:test";

import { Module } from "@/core/module";
import { fail, ok } from "@/core/reply";

import { serveApp } from "../helpers/serve-app";

describe("core/route", () => {
	describe("function handler", () => {
		it("should dispatch a synchronous function handler", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", () => ok("sync")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("sync");
		});

		it("should resolve an asynchronous function handler", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", async () => {
					await Promise.resolve();

					return ok("async");
				}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("async");
		});

		it("should resolve an asynchronous function handler that never suspends", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", async () => ok("async")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("async");
		});

		it("should surface a rejection from an asynchronous function handler that never suspends", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", async () => {
					throw new Error("v1");
				}),
			);
			const consoleError = spyOn(console, "error").mockReturnValue(
				undefined,
			);

			try {
				const result = await server.fetch("/a");

				expect(result.status).toBe(500);
				expect(consoleError).toHaveBeenCalledTimes(1);
			} finally {
				consoleError.mockRestore();
			}
		});

		it("should expose the raw request to the handler", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", (context) =>
					ok(context.request.raw.method),
				),
			);

			const result = await server.fetch("/a");

			expect(await result.text()).toBe("GET");
		});
	});

	describe("static handler", () => {
		it("should accept a static ok envelope as the handler", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", ok("static")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(await result.text()).toBe("static");
		});

		it("should accept a static fail envelope as the handler", async () => {
			await using server = serveApp(
				new Module().route("GET", "/a", fail("nope")),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(400);
			expect(await result.text()).toBe("nope");
		});
	});

	describe("equivalence", () => {
		it("should produce identical responses for a static and a function handler", async () => {
			await using fnServer = serveApp(
				new Module().route("GET", "/a", () => ok("v1")),
			);
			await using staticServer = serveApp(
				new Module().route("GET", "/a", ok("v1")),
			);

			const fnResult = await fnServer.fetch("/a");
			const staticResult = await staticServer.fetch("/a");

			expect(fnResult.status).toBe(staticResult.status);
			expect(await fnResult.text()).toBe(await staticResult.text());
		});
	});

	describe("sse handler", () => {
		it("should stream an sse handler as text/event-stream", async () => {
			await using server = serveApp(
				new Module().sse("GET", "/a", async function* () {
					yield { data: "frame1" };
					yield { data: "frame2" };

					return ok("final");
				}),
			);

			const result = await server.fetch("/a");

			expect(result.status).toBe(200);
			expect(result.headers.get("content-type")).toBe(
				"text/event-stream",
			);
			expect(await result.text()).toBe(
				'data: "frame1"\n\ndata: "frame2"\n\nevent: return\ndata: {"content":"final","status":200,"success":true}\n\n',
			);
		});
	});
});
