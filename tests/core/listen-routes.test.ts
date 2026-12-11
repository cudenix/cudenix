import { describe, expect, it } from "bun:test";

import { joinRoutes } from "@/core/listen-routes";

const fallback = (): Response => new Response("fallback");

describe("core/listen-routes", () => {
	it("should reject a listen route with the shape of a compiled one", () => {
		expect(() =>
			joinRoutes(
				{ "/a/:id": { GET: new Response("a") } },
				{ "/a/:x": new Response("x") },
				new Map([["/a/:id", ["GET"]]]),
				fallback,
			),
		).toThrow('listen route "/a/:x" collides with a compiled route');
	});

	it("should give the cover of a compiled route the methods it lacks next to a wildcard listen route", () => {
		const own = { GET: fallback };
		const joined = joinRoutes(
			{ "/a": own },
			{ "/*": new Response("spa") },
			new Map([["/a", ["GET"]]]),
			fallback,
		) as Record<string, Record<string, unknown>>;

		expect(Object.keys(joined["/a"]!).toSorted()).toEqual([
			"CONNECT",
			"DELETE",
			"GET",
			"HEAD",
			"OPTIONS",
			"PATCH",
			"POST",
			"PUT",
			"TRACE",
		]);
		expect(joined["/a"]).not.toBe(own);
	});

	it("should leave the compiled routes as they are when no listen route is a pattern", () => {
		const own = { GET: fallback };
		const joined = joinRoutes(
			{ "/a": own },
			{ "/x": new Response("x") },
			new Map([
				["/a", ["GET"]],
				["/b", ["PROPFIND"]],
			]),
			fallback,
		) as Record<string, unknown>;

		expect(joined["/a"]).toBe(own);
		expect(joined["/b"]).toBeUndefined();
	});

	it("should read a listen key with a colon inside a segment as static, as Bun does", () => {
		const own = { GET: fallback };
		const joined = joinRoutes(
			{ "/a": own },
			{ "/09:30": new Response("x") },
			new Map([
				["/a", ["GET"]],
				["/b", ["PROPFIND"]],
			]),
			fallback,
		) as Record<string, unknown>;

		expect(joined["/a"]).toBe(own);
		expect(joined["/b"]).toBeUndefined();
	});

	it("should hand the root wildcard of a compiled rest to the fetch next to a pattern listen route", () => {
		const joined = joinRoutes(
			{},
			{ "/x/*": new Response("x") },
			new Map([["/...rest", ["GET"]]]),
			fallback,
		) as Record<string, unknown>;

		expect(joined["/*"]).toBe(fallback);
	});

	it("should leave the HEAD of a static GET to Bun next to a pattern listen route", () => {
		const joined = joinRoutes(
			{ "/a": { GET: new Response("a") } },
			{ "/x/*": new Response("x") },
			new Map([["/a", ["GET"]]]),
			fallback,
		) as Record<string, Record<string, unknown>>;

		expect(joined["/a"]!.HEAD).toBeUndefined();
		expect(joined["/a"]!.POST).toBe(fallback);
	});

	it("should cover a compiled route with a colon inside a segment by its literal key next to a root wildcard listen route", () => {
		const spa = new Response("spa");
		const joined = joinRoutes(
			{ "/a:b": { GET: fallback } },
			{ "/*": spa },
			new Map([["/a:b", ["GET"]]]),
			fallback,
		) as Record<string, unknown>;

		expect(Object.keys(joined["/a:b"]!).toSorted()).toEqual([
			"CONNECT",
			"DELETE",
			"GET",
			"HEAD",
			"OPTIONS",
			"PATCH",
			"POST",
			"PUT",
			"TRACE",
		]);
		expect(joined["/*"]).toBe(spa);
	});

	it("should reject a root wildcard listen route over a compiled route whose segment Bun reads as a wildcard", () => {
		expect(() =>
			joinRoutes(
				{},
				{ "/*": new Response("spa") },
				new Map([["/*draft", ["GET"]]]),
				fallback,
			),
		).toThrow(
			'listen routes cannot cover the compiled route "/*draft": Bun reads its segment "*draft" as a pattern',
		);
	});
});
