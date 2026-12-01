import { describe, expect, expectTypeOf, it } from "bun:test";

import type { MiddlewareFn } from "@/core/middleware";
import { Module } from "@/core/module";
import { ok } from "@/core/reply";
import {
	compress,
	type CompressOptions,
} from "@/ecosystem/plugins/compress/compress";

describe("ecosystem/plugins/compress/compress types", () => {
	it("should return a middleware function", () => {
		expectTypeOf(compress()).toEqualTypeOf<MiddlewareFn>();
	});

	it("should not change the routes of the module it is added to", () => {
		const plain = new Module().route("GET", "/data", () => ok(1));
		const compressed = new Module()
			.middleware(compress())
			.route("GET", "/data", () => ok(1));

		expectTypeOf(compressed["~routes"]).toEqualTypeOf(plain["~routes"]);
	});

	it("should offer zstd, br and gzip only", () => {
		expectTypeOf<
			NonNullable<CompressOptions["encodings"]>[number]
		>().toEqualTypeOf<"br" | "gzip" | "zstd">();
		// @ts-expect-error - deflate is not offered
		compress({ encodings: ["deflate"] });
		// @ts-expect-error - a threshold is a number of bytes
		compress({ threshold: "1kb" });
	});

	it("should demand at least one encoding", () => {
		const encodings: readonly ("br" | "gzip" | "zstd")[] = ["gzip"];

		expect(() => {
			// @ts-expect-error - encodings must name at least one coding
			compress({ encodings: [] });
		}).toThrow(TypeError);
		// @ts-expect-error - a list that may be empty is refused too
		compress({ encodings });
		compress({ encodings: ["gzip"] });
		compress({ encodings: ["br", "zstd", "gzip"] });
	});
});
