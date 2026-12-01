import { describe, expect, it } from "bun:test";

import { StagedHeaders } from "@/utils/headers/staged-headers";

import { random } from "../../helpers/random";

type Operation = readonly [
	method: "append" | "delete" | "get" | "has" | "set",
	name: string,
	value?: string,
];

const NAMES = [
	"a",
	"B",
	"x-id",
	"X-Id",
	"set-cookie",
	"Set-Cookie",
	"vary",
	"content-type",
	"__proto__",
	"constructor",
	"!#$%&'*+-.^_`|~09AZaz",
	"bad name",
	"a:b",
	"\u00E9",
	"",
];

const VALUES = [
	"1",
	"",
	" v ",
	"\tq\t",
	"a, b",
	"\r\n x \n",
	"  v  ",
	"\u000Bv\f ",
	"  ",
	"\u00E9",
	"a\tb",
	"\u0001",
	"a\r\nb",
	"a\0b",
	"\u0100",
	"Access-Control-Request-Method, Origin",
	" Access-Control-Request-Method\r\nOrigin ",
	"Access-Control-Request-Method\u0100",
	"Access-Control-Request-Method\0",
	" v",
	"v ",
	"\nv",
	"v\r",
	"\nv\n",
	"\rv\r",
	"\u00FF",
	"a\rb",
];

const attempt = (run: () => unknown): unknown => {
	try {
		return { value: run() };
	} catch (error) {
		return {
			message: (error as Error).message.toLowerCase(),
			type: (error as Error).constructor.name,
		};
	}
};

const apply = (
	target: Headers | StagedHeaders,
	[method, name, value]: Operation,
): unknown =>
	attempt(() =>
		method === "append" || method === "set"
			? target[method](name, value!)
			: target[method](name),
	);

const observe = (target: Headers | StagedHeaders): unknown => {
	const visited: [string, string, boolean, unknown][] = [];
	const marker = {};

	// oxlint-disable-next-line unicorn/no-array-for-each, unicorn/no-array-method-this-argument -- Headers#forEach and its thisArg are the API under test
	target.forEach(function (this: unknown, value, name, parent) {
		visited.push([name, value, parent === target, this === marker]);
	}, marker);

	return {
		count: target.count,
		entries: [...target],
		getAll: target.getAll("set-cookie"),
		gets: NAMES.map((name) => attempt(() => target.get(name))),
		getSetCookie: target.getSetCookie(),
		has: NAMES.map((name) => attempt(() => target.has(name))),
		json: Object.entries(target.toJSON()).toSorted(([a], [b]) =>
			a < b ? -1 : 1,
		),
		keys: [...target.keys()],
		listed: [...target.entries()],
		values: [...target.values()],
		visited,
	};
};

const pick = <Item>(items: readonly Item[], next: () => number): Item =>
	items[Math.floor(next() * items.length)]!;

const METHODS = [
	"append",
	"append",
	"set",
	"set",
	"delete",
	"get",
	"has",
] as const;

describe("StagedHeaders", () => {
	it("should start empty", () => {
		const headers = new StagedHeaders();

		expect(headers.count).toBe(0);
		expect(headers.fieldNames).toEqual([]);
		expect(headers.fieldValues).toEqual([]);
		expect([...headers]).toEqual([]);
		expect(headers.toJSON()).toEqual({});
	});

	it("should not pass for a native Headers", () => {
		const headers = new StagedHeaders();

		expect(headers).not.toBeInstanceOf(Headers);
		expect(Object.keys(headers)).toEqual(["fieldNames", "fieldValues"]);
	});

	it("should keep one field per name and every set-cookie apart, in insertion order", () => {
		const headers = new StagedHeaders();

		headers.append("X-B", "1");
		headers.append("set-cookie", "a=1");
		headers.set("a-c", "2");
		headers.append("Set-Cookie", "b=2");
		headers.append("x-b", "3");

		expect(headers.fieldNames).toEqual([
			"x-b",
			"set-cookie",
			"a-c",
			"set-cookie",
		]);
		expect(headers.fieldValues).toEqual(["1, 3", "a=1", "2", "b=2"]);
	});

	it("should iterate sorted by name with every set-cookie last, as Bun does", () => {
		const headers = new StagedHeaders();
		const native = new Headers();

		for (const target of [headers, native]) {
			target.append("zz", "4");
			target.append("set-cookie", "a=1");
			target.append("a-c", "2");
			target.append("set-cookie", "b=2");
			target.append("x-b", "1");
		}

		expect([...headers]).toEqual([
			["a-c", "2"],
			["x-b", "1"],
			["zz", "4"],
			["set-cookie", "a=1"],
			["set-cookie", "b=2"],
		]);
		expect([...native]).toEqual([...headers]);
	});

	it("should replace every set-cookie on set", () => {
		const headers = new StagedHeaders();

		headers.append("set-cookie", "a=1");
		headers.append("set-cookie", "b=2");
		headers.set("set-cookie", "c=3");

		expect(headers.getSetCookie()).toEqual(["c=3"]);
		expect(headers.get("set-cookie")).toBe("c=3");
	});

	it("should join every set-cookie in get", () => {
		const headers = new StagedHeaders();

		headers.append("set-cookie", "a=1");
		headers.append("set-cookie", "b=2");

		expect(headers.get("Set-Cookie")).toBe("a=1, b=2");
		expect(headers.getAll("Set-Cookie")).toEqual(["a=1", "b=2"]);
	});

	it("should reject getAll of any name but set-cookie, as Bun does", () => {
		const headers = new StagedHeaders();
		const native = new Headers();

		for (const name of ["x-id", "bad name"]) {
			expect(() => headers.getAll(name as "set-cookie")).toThrow(
				new TypeError('Only "set-cookie" is supported.'),
			);
			expect(() => native.getAll(name as "set-cookie")).toThrow(
				new TypeError('Only "set-cookie" is supported.'),
			);
		}
	});

	it("should name the header with its given case when it rejects a value", () => {
		expect(() => {
			new StagedHeaders().set("X-Up", "a\nb");
		}).toThrow(new TypeError("Header 'X-Up' has invalid value"));
	});

	it("should keep a __proto__ header as an own field of toJSON", () => {
		const headers = new StagedHeaders();

		headers.set("__proto__", "x");
		headers.append("set-cookie", "a=1");

		const json = headers.toJSON();

		expect(Object.getPrototypeOf(json)).toBe(Object.prototype);
		expect(Object.getOwnPropertyDescriptor(json, "__proto__")?.value).toBe(
			"x",
		);
		expect(json["set-cookie"]).toEqual(["a=1"]);
	});

	it("should coerce names and values to strings, as Bun does", () => {
		const headers = new StagedHeaders();
		const native = new Headers();

		for (const target of [headers, native]) {
			target.set(5 as unknown as string, null as unknown as string);
			target.append("n", 1 as unknown as string);
		}

		expect([...headers]).toEqual([...native]);
	});

	it("should be a valid init for a native Headers", () => {
		const headers = new StagedHeaders();

		headers.append("set-cookie", "a=1");
		headers.append("set-cookie", "b=2");
		headers.set("x-id", "1");

		expect([...new Headers(headers as unknown as Headers)]).toEqual([
			["x-id", "1"],
			["set-cookie", "a=1"],
			["set-cookie", "b=2"],
		]);
	});

	it.each(
		NAMES.flatMap((name) =>
			VALUES.map((value): [string, string] => [name, value]),
		),
	)("should behave as a native Headers for %j and %j", (name, value) => {
		const headers = new StagedHeaders();
		const native = new Headers();
		const operations: Operation[] = [
			["append", name, value],
			["append", name, value],
			["set", "x-id", value],
			["get", name],
			["has", name],
			["set", name, value],
			["delete", "x-id"],
		];

		for (const operation of operations) {
			expect(apply(headers, operation)).toEqual(apply(native, operation));
		}

		expect(observe(headers)).toEqual(observe(native));
	});

	it("should behave as a native Headers over random operations", () => {
		const next = random(15);

		for (let run = 0; run < 2000; run++) {
			const headers = new StagedHeaders();
			const native = new Headers();
			const length = 1 + Math.floor(next() * 8);

			for (let i = 0; i < length; i++) {
				const operation: Operation = [
					pick(METHODS, next),
					pick(NAMES, next),
					pick(VALUES, next),
				];

				expect(apply(headers, operation)).toEqual(
					apply(native, operation),
				);
			}

			expect(observe(headers)).toEqual(observe(native));
		}
	});

	it("should trim the edges of a value like a RegExp of both edges, over random values", () => {
		const next = random(23);
		const pieces = [" ", "\t", "\n", "\r", "a", "b c", "   ", "\u00E9"];
		const edges = /^[\t\n\r ]+|[\t\n\r ]+$/gu;

		for (let run = 0; run < 20_000; run++) {
			let value = "";

			for (let i = Math.floor(next() * 10); i > 0; i--) {
				value += pick(pieces, next);
			}

			const trimmed = value.replaceAll(edges, "");
			const headers = new StagedHeaders();

			if (/[\n\r]/u.test(trimmed)) {
				expect(() => {
					headers.set("x", value);
				}).toThrow(TypeError);
			} else {
				headers.set("x", value);

				expect({ trimmed: headers.get("x"), value }).toEqual({
					trimmed,
					value,
				});
			}
		}
	});

	// a RegExp of both edges takes about 40 s here, so a second only fails on the quadratic shape, however loaded the machine
	it("should trim the edges of a long value in linear time", () => {
		const run = " ".repeat(262_144);

		for (const value of [
			`a${run}a `,
			` a${run}a`,
			` ${run}`,
			`a${run}\t`,
		]) {
			const headers = new StagedHeaders();
			const started = Bun.nanoseconds();

			headers.set("location", value);

			expect((Bun.nanoseconds() - started) / 1e6).toBeLessThan(1000);
			expect(headers.get("location")).toBe(value.trim());
		}
	});
});
