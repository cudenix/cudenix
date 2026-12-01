import { describe, expect, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { fail, ok, Reply, withContent, withResponse } from "@/core/reply";

import { request } from "../helpers/request";
import { withBoundary } from "../helpers/with-boundary";

describe("core/reply", () => {
	describe("ok", () => {
		it("should default to 200 with content", () => {
			const reply = ok({ a: 1 });

			expect(reply.status).toBe(200);
			expect(reply.content).toEqual({ a: 1 });
			expect(reply.success).toBe(true);
		});

		it("should default to 204 when the content is null or undefined", () => {
			expect(ok(null).status).toBe(204);
			expect(ok(undefined).status).toBe(204);
		});

		it("should keep 200 for falsy content that is not empty", () => {
			expect(ok(0).status).toBe(200);
			expect(ok("").status).toBe(200);
			expect(ok(false).status).toBe(200);
		});

		it("should use an explicit status", () => {
			expect(ok("a", { status: 201 }).status).toBe(201);
			expect(ok(null, { status: 304 }).status).toBe(304);
		});

		it.each([
			[201, true],
			[399, true],
			[400, false],
			[404, false],
			[503, false],
		])(
			"should take status %d and its success from a Response",
			(status, success) => {
				const response = new Response(null, { status });
				const reply = ok(response);

				expect(reply.content).toBe(response);
				expect(reply.status).toBe(status);
				expect(reply.success).toBe(success);
			},
		);

		it("should throw for a network error Response, which has no status", () => {
			expect(() => ok(Response.error())).toThrow(
				new TypeError(
					"a route returned Response.error(), which has no status",
				),
			);
		});

		it("should let a boundary catch a network error Response from a handler or deferred content", async () => {
			const caught: unknown[] = [];
			const app = new Cudenix(
				withBoundary(new Module(), caught)
					.route("GET", "/a", () => ok(Response.error()))
					.route("GET", "/b", () => ok(() => Response.error())),
			);
			const handled = await app.fetch(request("/a"));
			const deferred = await app.fetch(request("/b"));
			const error = new TypeError(
				"a route returned Response.error(), which has no status",
			);

			expect([handled.status, deferred.status]).toEqual([500, 500]);
			expect(caught).toEqual([error, error]);
		});
	});

	describe("fail", () => {
		it("should default to 400", () => {
			const reply = fail("a");

			expect(reply.status).toBe(400);
			expect(reply.content).toBe("a");
			expect(reply.success).toBe(false);
		});

		it("should use an explicit status, even without content", () => {
			expect(fail("a", { status: 409 }).status).toBe(409);
			expect(fail(undefined, { status: 401 }).status).toBe(401);
		});
	});

	describe("Reply", () => {
		it("should be the prototype of every reply", () => {
			expect(ok("a")).toBeInstanceOf(Reply);
			expect(fail("a")).toBeInstanceOf(Reply);
		});

		it("should build a reply from the status of a Response", () => {
			const response = new Response(null, { status: 418 });

			expect(withResponse(response)).toMatchObject({
				content: response,
				status: 418,
				success: false,
			});
		});

		it("should store the content, status, and success it receives", () => {
			const reply = withContent(ok("b", { status: 202 }), "a");

			expect(reply).toMatchObject({
				content: "a",
				status: 202,
				success: true,
			});
		});
	});
});
