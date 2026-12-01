import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import type { HttpMethod } from "@/utils/types/http-method";

import { appState } from "../helpers/serve-app";
import { socketPath } from "../helpers/socket-path";

describe("listen paths", () => {
	it("should leave the declared paths for a later serve when the first one skips them", () => {
		const app = new Cudenix(
			new Module()
				.route("GET", "/a", ok("a"))
				.route("POST", "/b/:id", () => ok("b")),
		).compile();
		const state = appState(app);

		state.serve!(true);

		expect(Object.keys(state.serverMethods).toSorted()).toEqual([
			"GET",
			"HEAD",
			"OPTIONS",
			"POST",
		]);
		expect(state.paths).toEqual(new Map());

		state.serve!(true);

		expect(state.paths).toEqual(new Map());

		state.serve!();

		expect(state.paths).toEqual(
			new Map<string, HttpMethod[]>([
				["/a", ["GET"]],
				["/b/:id", ["POST"]],
			]),
		);
		expect(state.serve).toBeUndefined();
	});

	it("should still cover the compiled paths on a listen with routes after one without them", async () => {
		const app = new Cudenix(
			new Module().route("GET", "/files/...path", ok("files")),
		);
		const first = socketPath();
		const second = socketPath();

		try {
			await app.listen({ unix: first }).stop(true);

			expect(() =>
				app.listen({
					routes: { "/files/*": new Response("x") },
					unix: second,
				}),
			).toThrow('listen route "/files/*" collides with a compiled route');
		} finally {
			await rm(first, { force: true });
			await rm(second, { force: true });
		}
	});
});
