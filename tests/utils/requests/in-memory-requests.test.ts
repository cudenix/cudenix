import { describe, expect, it } from "bun:test";

import { Cudenix } from "@/core/cudenix";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import { client } from "@/ecosystem/client/client";
import * as mark from "@/utils/requests/in-memory-requests";
import {
	IN_MEMORY_REQUESTS,
	UNSERVED,
} from "@/utils/requests/in-memory-requests";

describe("IN_MEMORY_REQUESTS", () => {
	it("should hold only the requests that were added to it", () => {
		const marked = new Request("http://localhost/a");

		IN_MEMORY_REQUESTS.add(marked);

		expect(IN_MEMORY_REQUESTS.has(marked)).toBe(true);
		expect(IN_MEMORY_REQUESTS.has(new Request("http://localhost/a"))).toBe(
			false,
		);
	});

	it("should share one set between two instances of the module, as two installed copies of the package do", async () => {
		const second = (await import(
			`${import.meta.dir}/../../../src/utils/requests/in-memory-requests.ts?second`
		)) as typeof mark;

		expect(second).not.toBe(mark);
		expect(second.IN_MEMORY_REQUESTS).toBe(IN_MEMORY_REQUESTS);
		expect(second.UNSERVED).toBe(UNSERVED);
		expect(
			(globalThis as Record<symbol, unknown>)[
				Symbol.for("cudenix.in-memory-requests")
			],
		).toBe(IN_MEMORY_REQUESTS);
		expect(Symbol.for("cudenix.unserved-request")).toBe(UNSERVED);
	});

	it("should be the instance the in-memory client marks and the response checks", async () => {
		const seen: boolean[] = [];
		const app = new Cudenix(
			new Module().route("GET", "/a", ({ request }) => {
				seen.push(IN_MEMORY_REQUESTS.has(request.raw));

				return ok(new Uint8Array([1]));
			}),
		);

		const reply = await client(app).a.get();
		const bare = await app.fetch(new Request("http://localhost/a"));

		expect(seen).toEqual([true, false]);
		expect(reply.raw.headers.get("content-type")).toBe(
			"application/octet-stream",
		);
		expect(bare.headers.get("content-type")).toBeNull();
	});
});
