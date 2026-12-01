import { describe, expectTypeOf, it } from "bun:test";

import type { XOR } from "@/utils/types/xor";

interface Port {
	hostname?: string;
	port: number;
	shared?: boolean;
}

interface Socket {
	shared?: boolean;
	unix: string;
}

describe("XOR", () => {
	it("should forbid the keys of the other side on each side", () => {
		expectTypeOf<XOR<Port, Socket>>().toEqualTypeOf<
			| (Partial<Record<"hostname" | "port", never>> & Socket)
			| (Partial<Record<"unix", never>> & Port)
		>();
	});

	it("should accept each side alone, with the keys they share", () => {
		expectTypeOf<{ port: 0 }>().toExtend<XOR<Port, Socket>>();
		expectTypeOf<{ hostname: "h"; port: 0; shared: true }>().toExtend<
			XOR<Port, Socket>
		>();
		expectTypeOf<{ shared: true; unix: "/a" }>().toExtend<
			XOR<Port, Socket>
		>();
	});

	it("should reject both sides at once and neither side", () => {
		expectTypeOf<{ port: 0; unix: "/a" }>().not.toExtend<
			XOR<Port, Socket>
		>();
		expectTypeOf<{ hostname: "h"; unix: "/a" }>().not.toExtend<
			XOR<Port, Socket>
		>();
		expectTypeOf<{ shared: true }>().not.toExtend<XOR<Port, Socket>>();
	});
});
