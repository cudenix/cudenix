import { describe, expectTypeOf, it } from "bun:test";

import type { HttpMethod } from "@/utils/types/http-method";

type Expected =
	| "ACL"
	| "BIND"
	| "CHECKOUT"
	| "CONNECT"
	| "COPY"
	| "DELETE"
	| "GET"
	| "HEAD"
	| "LINK"
	| "LOCK"
	| "M-SEARCH"
	| "MERGE"
	| "MKACTIVITY"
	| "MKCALENDAR"
	| "MKCOL"
	| "MOVE"
	| "NOTIFY"
	| "OPTIONS"
	| "PATCH"
	| "POST"
	| "PROPFIND"
	| "PROPPATCH"
	| "PURGE"
	| "PUT"
	| "QUERY"
	| "REBIND"
	| "REPORT"
	| "SEARCH"
	| "SOURCE"
	| "SUBSCRIBE"
	| "TRACE"
	| "UNBIND"
	| "UNLINK"
	| "UNLOCK"
	| "UNSUBSCRIBE";

describe("HttpMethod", () => {
	it("should be exactly the methods Bun.serve dispatches", () => {
		expectTypeOf<HttpMethod>().toEqualTypeOf<Expected>();
	});

	it("should only contain uppercase names", () => {
		expectTypeOf<HttpMethod>().toEqualTypeOf<Uppercase<HttpMethod>>();
		expectTypeOf<"get">().not.toExtend<HttpMethod>();
		expectTypeOf<"purge">().not.toExtend<HttpMethod>();
	});

	it("should reject arbitrary strings and non strings", () => {
		expectTypeOf<string>().not.toExtend<HttpMethod>();
		expectTypeOf<"FOO">().not.toExtend<HttpMethod>();
		expectTypeOf<number>().not.toExtend<HttpMethod>();
	});
});
