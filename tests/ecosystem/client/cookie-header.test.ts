import { describe, expect, it } from "bun:test";

import { cookieHeader } from "@/ecosystem/client/cookie-header";

describe("ecosystem/client/cookie-header", () => {
	it("should replace the inherited cookies of the same name and encode the values", () => {
		expect(cookieHeader("a=1; keep=2", { a: "x y", b: "3" }, false)).toBe(
			"keep=2; a=x%20y; b=3",
		);
		expect(cookieHeader(null, { a: "1" }, false)).toBe("a=1");
	});

	it("should drop empty pairs and keep a nameless pair the call does not set", () => {
		expect(cookieHeader(" ; flag;a=1 ;", { a: "2" }, false)).toBe(
			"flag; a=2",
		);
		expect(cookieHeader("flag", { flag: "1" }, false)).toBe("flag=1");
	});

	it("should send Bun's cookies unless the runtime is a browser", () => {
		expect(cookieHeader(null, { a: "1" })).toBe("a=1");
	});

	it("should throw in a browser, whose fetch and WebSocket drop a cookie header", () => {
		expect(() => cookieHeader(null, { a: "1" }, true)).toThrow(
			new TypeError(
				"a browser cannot send the cookies of a call, only those of its own cookie jar",
			),
		);
	});
});
