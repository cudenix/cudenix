import { describe, expectTypeOf, it } from "bun:test";

import type { MergeRoutes, ParseRoute } from "@/core/route";

interface Leaf<Method> {
	method: Method;
	request: { a: 1 };
	response: { b: 2 };
}

describe("core/route types", () => {
	describe("ParseRoute", () => {
		it("should put the root route on the method key, without an index segment", () => {
			expectTypeOf<
				ParseRoute<"GET", "/", { a: 1 }, { b: 2 }>
			>().toEqualTypeOf<Record<"get", Leaf<"GET">>>();
		});

		it("should keep /index as a segment of its own", () => {
			expectTypeOf<
				ParseRoute<"POST", "/index", { a: 1 }, { b: 2 }>
			>().toEqualTypeOf<Record<"index", Record<"post", Leaf<"POST">>>>();
		});

		it("should give a trailing slash an empty segment", () => {
			expectTypeOf<
				ParseRoute<"GET", "/users/", { a: 1 }, { b: 2 }>["users"][""]
			>().toEqualTypeOf<Record<"get", Leaf<"GET">>>();
		});

		it("should put a websocket route on the ws key", () => {
			expectTypeOf<
				ParseRoute<"WS", "/chat", { a: 1 }, { b: 2 }>["chat"]
			>().toEqualTypeOf<Record<"ws", Leaf<"WS">>>();
		});
	});

	describe("MergeRoutes", () => {
		it("should intersect a leaf and a subtree under the same key in both orders", () => {
			type Root = ParseRoute<"GET", "/users", { a: 1 }, { b: 2 }>;
			type Child = ParseRoute<"GET", "/users/get", { a: 1 }, { b: 2 }>;

			expectTypeOf<
				MergeRoutes<Root, Child>["users"]["get"]["method"]
			>().toEqualTypeOf<"GET">();
			expectTypeOf<
				MergeRoutes<Root, Child>["users"]["get"]["get"]
			>().toEqualTypeOf<Leaf<"GET">>();
			expectTypeOf<
				MergeRoutes<Child, Root>["users"]["get"]["method"]
			>().toEqualTypeOf<"GET">();
			expectTypeOf<
				MergeRoutes<Child, Root>["users"]["get"]["get"]
			>().toEqualTypeOf<Leaf<"GET">>();
		});
	});
});
