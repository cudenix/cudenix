import { describe, expectTypeOf, it } from "bun:test";

import type { SocketContent } from "@/utils/types/socket-content";

describe("SocketContent", () => {
	it("should deliver binary messages as the Uint8Array over an ArrayBuffer that arrives", () => {
		expectTypeOf<SocketContent<ArrayBuffer>>().toEqualTypeOf<
			Uint8Array<ArrayBuffer>
		>();
		expectTypeOf<SocketContent<Uint8Array>>().toEqualTypeOf<
			Uint8Array<ArrayBuffer>
		>();
		expectTypeOf<SocketContent<Uint8Array<ArrayBuffer>>>().toEqualTypeOf<
			Uint8Array<ArrayBuffer>
		>();
		expectTypeOf<SocketContent<DataView>>().toEqualTypeOf<
			Uint8Array<ArrayBuffer>
		>();
		expectTypeOf<SocketContent<Blob>>().toEqualTypeOf<
			Uint8Array<ArrayBuffer>
		>();
		expectTypeOf<SocketContent<Uint8Array>>().toExtend<
			Parameters<typeof crypto.subtle.digest>[1]
		>();
	});

	it("should deliver everything else as its JSON", () => {
		expectTypeOf<
			SocketContent<{ at: Date; text: string }>
		>().toEqualTypeOf<{ at: string; text: string }>();
		expectTypeOf<SocketContent<"a" | 1>>().toEqualTypeOf<"a" | 1>();
		expectTypeOf<SocketContent<unknown>>().toEqualTypeOf<unknown>();
	});

	it("should deliver a top-level undefined or function as null, as the encoder does", () => {
		expectTypeOf<SocketContent<undefined>>().toEqualTypeOf<null>();
		expectTypeOf<SocketContent<() => void>>().toEqualTypeOf<null>();
	});

	it("should leave no value for a bigint, which JSON cannot carry", () => {
		expectTypeOf<SocketContent<bigint>>().toEqualTypeOf<never>();
	});
});
