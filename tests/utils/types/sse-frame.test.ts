import { describe, expectTypeOf, it } from "bun:test";

import type {
	AnySSEFrame,
	SSEEventName,
	SSEFrame,
} from "@/utils/types/sse-frame";

describe("SSEFrame", () => {
	it("should default the event to 'message' and require only `data`", () => {
		expectTypeOf<SSEFrame<{ a: 1 }>>().toEqualTypeOf<{
			data: { a: 1 };
			event?: "message" | undefined;
			id?: string | undefined;
			retry?: number | undefined;
		}>();
	});

	it("should take unknown data without parameters", () => {
		expectTypeOf<SSEFrame["data"]>().toEqualTypeOf<unknown>();
		expectTypeOf<SSEFrame["event"]>().toEqualTypeOf<
			"message" | undefined
		>();
	});

	it("should type raw `data` and `event` from its parameters", () => {
		type A = SSEFrame<string, "v1">;

		expectTypeOf<A["data"]>().toEqualTypeOf<string>();
		expectTypeOf<A["event"]>().toEqualTypeOf<"v1" | undefined>();
	});

	it("should reject an `Event` parameter that is not a string", () => {
		// @ts-expect-error - `number` does not satisfy `Event extends string`
		expectTypeOf<SSEFrame<unknown, number>>();
	});
});

describe("AnySSEFrame", () => {
	it("should be the widest frame: any data on any event", () => {
		expectTypeOf<AnySSEFrame>().toEqualTypeOf<SSEFrame<unknown, string>>();
	});
});

describe("SSEEventName", () => {
	it("should collect the declared event names of a frame union", () => {
		expectTypeOf<
			SSEEventName<{ data: 1; event: "a" } | { data: 2; event?: "b" }>
		>().toEqualTypeOf<"a" | "b">();
	});

	it("should leave out frames without an event", () => {
		expectTypeOf<SSEEventName<{ data: 1 }>>().toBeNever();
		expectTypeOf<SSEEventName<never>>().toBeNever();
	});

	it("should keep a wide string so that it can be rejected", () => {
		expectTypeOf<
			SSEEventName<{ data: 1; event: string }>
		>().toEqualTypeOf<string>();
	});
});
