import { existsSync } from "node:fs";
import path from "node:path";

import {
	type BenchFunction,
	type BenchScenario,
	instantiate,
	patch,
	runBench,
	sourceOf,
} from "../harness";

type Patterns = Readonly<Record<string, BenchFunction<unknown>>>;

type Random = () => number;

const BATCH = 2048;

const SEED = 2_463_534_242;

const CONTENT_TYPES = [
	"application/json",
	"application/json; charset=utf-8",
	"text/plain",
	"multipart/form-data; boundary=x",
	"application/x-www-form-urlencoded",
	"application/octet-stream",
	"text/html; charset=utf-8",
	"application/xml",
	"image/png",
	"application/vnd.api+json",
];

const COOKIE_NAMES = ["session", "theme", "lang", "csrf", "über", "tz", "a"];

const SCANNED = [
	"session=abc123; theme=dark; lang=en",
	"a%20b%2Fc%3Dd",
	"/users/42/posts/%E6%97%A5",
	"gzip, deflate, br, zstd",
	"text/html,application/xhtml+xml;q=0.9",
];

const ENCODINGS = [
	"br",
	"gzip",
	"deflate",
	"zstd",
	"identity",
	"compress",
	"*",
];

const METHODS = ["GET", "POST", "OPTIONS"];

const HEADER_NAMES = [
	"content-type",
	"x-request-id",
	"cache-control",
	"etag",
	"vary",
	"set-cookie",
	"Content-Type",
	"X-Powered-By",
	"bad name",
];

const HEADER_VALUES = [
	"application/json; charset=utf-8",
	"public, max-age=3600, must-revalidate",
	'W/"0815-0123456789abcdef"',
	"session=abc123; Path=/; HttpOnly; SameSite=Lax",
	"attachment; filename=café-menu.pdf",
	"text/html; charset=utf-8; 日本",
	"https://example.com/\u{1F600}/path",
];

const FRAME_IDS = ["42", "evt-1700000000-abc", "user.created:9", "a\nb"];

const FRAME_EVENTS = [
	"update",
	"user.created",
	"tick",
	"progress-42",
	"message.v2",
	"bad\revent",
];

const STATUS_KEYS = ["200", "201", "204", "400", "404", "422", "500", "6xx"];

const NON_ASCII_VALUES = [
	"Bearer abc.def.ghi",
	"session=abc123",
	"user-42",
	"café",
	"日本語",
	"emoji \u{1F600}",
];

const SUFFIXED_TYPES = [
	"application/vnd.api+json",
	"application/problem+json; charset=utf-8",
	"application/ld+json",
	"application/atom+xml",
	"image/svg+xml",
	"application/soap+xml; charset=utf-8",
	"application/json",
	"text/plain+x",
];

const NULLABLE_STRINGS = ["", undefined, "abc", "session", undefined, "x"];

const DOT_SEGMENT = "src/utils/urls/is-dot-segment.ts";

const restFiles = (root: string): string[] => [
	"src/utils/encodings/hex-values.ts",
	"src/utils/encodings/percent-decode.ts",
	...(existsSync(path.join(root, DOT_SEGMENT)) ? [DOT_SEGMENT] : []),
	"src/utils/urls/decode-rest-param.ts",
];

const REST_VALUES = [
	"docs/guide/intro",
	"files/caf%C3%A9/menu.pdf",
	"a%20b/c%20d/e",
	"x/y%2Fz",
	"assets/img/logo%402x.png",
	"%E6%97%A5%E6%9C%AC/%E8%AA%9E",
];

const SOURCE_KEYS = ["id", "name", "email", "role", "token", "page"];

const CURRENT = `
const ALPHA = 10, BRAVO = 11, CHARLIE = 12, MIDDLEWARE = 13, STORE = 14, VALIDATOR = 15;
const LIST = ["br", "gzip", "deflate", "zstd"];
const JSON_REGEXP = /^application\\/(?:[\\w.+-]+\\+)?json(?:;|$)/i;
const add = (a, b) => a + b;
const increment = (value) => value + 1;
const rescue = (error) => error;
const HEADER_NAME = /^[!#$%&'*+\\-.^_\`|~0-9A-Za-z]+$/;
const LOWERCASE_HEADER_NAME = /^[!#$%&'*+\\-.^_\`|~0-9a-z]+$/;
const INVALID_HEADER_VALUE = /[\\0\\n\\r\\u0100-\\uFFFF]/;
const FRAME_UNSAFE = /[\\0\\n\\r]/g;
const FRAME_LINE_BREAK = /[\\0\\n\\r]/;
const STATUS_KEY = /^[2-5]\\d\\d$/;
const NON_ASCII = /[\\u0080-\\uFFFF]/;
const JSON_SUFFIX = /^[^\\t ,;]*\\+json[\\t ]*(?:[,;]|$)/i;
const XML_SUFFIX = /^[^\\t ,;]*\\+xml[\\t ]*(?:[,;]|$)/i;
const done = (value) => value + 1;
const fail = (error) => -1;

const OPS = {
	"headers-apply": (h) => {
		const result = new Response("ok");
		h.forEach((value, name) => {
			if (name === "vary") {
				result.headers.append(name, value);
			} else {
				result.headers.set(name, value);
			}
		});
		return result;
	},
	"headers-copy": (h) => {
		const out = new Headers();
		h.forEach((value, name) => {
			if (name === "vary") {
				out.append(name, value);
			} else {
				out.set(name, value);
			}
		});
		return out;
	},
	"response-static-json": (x) => x.status === 200 ? Response.json(x.body) : Response.json(x.body, { status: x.status }),
	"for-of-find": (endpoints) => {
		for (let i = 0; i < endpoints.length; i++) {
			const endpoint = endpoints[i];
			if (endpoint.marker !== undefined) {
				return endpoint.id;
			}
		}
		return -1;
	},
	"for-of-sum": (items) => {
		let sum = 0;
		for (let i = 0; i < items.length; i++) {
			sum += items[i].value;
		}
		return sum;
	},
	"for-of-keys": (source) => {
		const target = {};
		const keys = Object.keys(source);
		for (let i = 0; i < keys.length; i++) {
			const key = keys[i];
			target[key] = source[key];
		}
		return target;
	},
	"destructure-object": (o) => {
		const origin = o.origin;
		const method = o.method;
		return origin.length + method.length;
	},
	"destructure-array": (keys) => {
		const first = keys[0];
		return first === undefined ? 0 : first.length;
	},

	"magic-numbers": (s) => {
		let n = 0;
		for (let i = 0; i < s.length; i++) {
			if (s.charCodeAt(i) === 59) n += i;
		}
		return n;
	},
	"switch-order-ident": (x) => {
		switch (x) {
			case VALIDATOR: return 3;
			case MIDDLEWARE: return 1;
			case STORE: return 2;
			case ALPHA: return 4;
			case BRAVO: return 5;
			case CHARLIE: return 6;
			default: return 0;
		}
	},
	"list-has-4": (x) => LIST.indexOf(x) !== -1,
	"apply-spread": (args) => add.apply(undefined, args),
	"prefer-catch-resolved": (p) => p.then(undefined, rescue),
	"prefer-catch-pending": (p) => p.then(undefined, rescue),
	"reflect-apply": (args) => add.apply(undefined, args),
	"string-raw": (name) => name + "\\\\r\\\\n",
	"modern-math": ([a, b]) => Math.round(Math.sqrt(a * a + b * b) * 1e6),
	"number-coercion": (s) => Number.parseInt(s, 10),
	"immediate-mutation": (pair) => {
		const map = new Map();
		map.set(pair[0], pair[1]);
		return map.size;
	},
	"new-array": (n) => new Array(n).fill("").length,
	"code-point": (s) => {
		let n = 0;
		for (let i = 0; i < s.length; i++) {
			const code = s.charCodeAt(i);
			if (code === 37 || code === 59 || code === 44) n += i;
		}
		return n;
	},
	"self-compare": (x) => x !== x,
	"unicode-regexp": (ct) => JSON_REGEXP.test(ct),
	"sort-array-includes": (x) => ["gzip", "br", "zstd", "deflate"].includes(x),
	"promise-function-async": (p) => p.then(increment),
	"ternary-nullish": (x) => x.value !== undefined ? x.value : 0,
	"push-loop": (pair) => {
		const target = pair[0].slice();
		const source = pair[1];
		for (let i = 0; i < source.length; i++) {
			target.push(source[i]);
		}
		return target.length;
	},
	"unicode-regexp-header-name": (s) => LOWERCASE_HEADER_NAME.test(s) || HEADER_NAME.test(s),
	"unicode-regexp-header-value": (s) => INVALID_HEADER_VALUE.test(s),
	"unicode-regexp-frame-id": (s) => s.replaceAll(FRAME_UNSAFE, ""),
	"unicode-regexp-frame-event": (s) => FRAME_LINE_BREAK.test(s),
	"unicode-regexp-status": (s) => STATUS_KEY.test(s),
	"unicode-regexp-non-ascii": (s) => NON_ASCII.test(s),
	"unicode-regexp-json-suffix": (ct) => ct.includes("+") && JSON_SUFFIX.test(ct),
	"unicode-regexp-xml-suffix": (ct) => ct.includes("+") && XML_SUFFIX.test(ct),
	"await-to-then-resolved": (p) => p instanceof Promise ? p.then(done, fail) : done(p),
	"await-to-then-pending": (p) => p instanceof Promise ? p.then(done, fail) : done(p),
	"nullable-string": (s) => s ? s.length : -1,
	"anchored-media-type": (ct) => JSON_REGEXP.test(ct),
};
`;

const REWRITE = `
const ALPHA = 10, BRAVO = 11, CHARLIE = 12, MIDDLEWARE = 13, STORE = 14, VALIDATOR = 15;
const JSON_HEADERS = { "content-type": "application/json;charset=utf-8" };
const JSON_INIT = { headers: JSON_HEADERS };
const SEMICOLON = 59;
const SET = new Set(["br", "gzip", "deflate", "zstd"]);
const JSON_REGEXP = /^application\\/(?:[\\w.+-]+\\+)?json(?:;|$)/iu;
const add = (a, b) => a + b;
const increment = (value) => value + 1;
const rescue = (error) => error;
const HEADER_NAME = /^[!#$%&'*+\\-.^_\`|~0-9A-Za-z]+$/u;
const LOWERCASE_HEADER_NAME = /^[!#$%&'*+\\-.^_\`|~0-9a-z]+$/u;
const INVALID_HEADER_VALUE = /[\\0\\n\\r\\u0100-\\u{10FFFF}]/u;
const FRAME_UNSAFE = /[\\0\\n\\r]/gu;
const FRAME_LINE_BREAK = /[\\0\\n\\r]/u;
const STATUS_KEY = /^[2-5]\\d\\d$/u;
const NON_ASCII = /[\\u0080-\\u{10FFFF}]/u;
const JSON_SUFFIX = /^[^\\t ,;]*\\+json[\\t ]*(?:[,;]|$)/iu;
const XML_SUFFIX = /^[^\\t ,;]*\\+xml[\\t ]*(?:[,;]|$)/iu;
const done = (value) => value + 1;
const fail = (error) => -1;
const settle = async (p) => {
	let value;
	try {
		value = await p;
	} catch (error) {
		return fail(error);
	}
	return done(value);
};

const OPS = {
	"headers-apply": (h) => {
		const result = new Response("ok");
		for (const [name, value] of h) {
			if (name === "vary") {
				result.headers.append(name, value);
			} else {
				result.headers.set(name, value);
			}
		}
		return result;
	},
	"headers-copy": (h) => {
		const out = new Headers();
		for (const [name, value] of h) {
			if (name === "vary") {
				out.append(name, value);
			} else {
				out.set(name, value);
			}
		}
		return out;
	},
	"response-static-json": (x) => new Response(JSON.stringify(x.body), x.status === 200 ? JSON_INIT : { headers: JSON_HEADERS, status: x.status }),
	"for-of-find": (endpoints) => {
		for (const endpoint of endpoints) {
			if (endpoint.marker !== undefined) {
				return endpoint.id;
			}
		}
		return -1;
	},
	"for-of-sum": (items) => {
		let sum = 0;
		for (const item of items) {
			sum += item.value;
		}
		return sum;
	},
	"for-of-keys": (source) => {
		const target = {};
		for (const key of Object.keys(source)) {
			target[key] = source[key];
		}
		return target;
	},
	"destructure-object": (o) => {
		const { method, origin } = o;
		return origin.length + method.length;
	},
	"destructure-array": (keys) => {
		const [first] = keys;
		return first === undefined ? 0 : first.length;
	},

	"magic-numbers": (s) => {
		let n = 0;
		for (let i = 0; i < s.length; i++) {
			if (s.charCodeAt(i) === SEMICOLON) n += i;
		}
		return n;
	},
	"switch-order-ident": (x) => {
		switch (x) {
			case ALPHA: return 4;
			case BRAVO: return 5;
			case CHARLIE: return 6;
			case MIDDLEWARE: return 1;
			case STORE: return 2;
			case VALIDATOR: return 3;
			default: return 0;
		}
	},
	"list-has-4": (x) => SET.has(x),
	"apply-spread": (args) => add(...args),
	"prefer-catch-resolved": (p) => p.catch(rescue),
	"prefer-catch-pending": (p) => p.catch(rescue),
	"reflect-apply": (args) => Reflect.apply(add, undefined, args),
	"string-raw": (name) => name + String.raw\`\\r\\n\`,
	"modern-math": ([a, b]) => Math.round(Math.hypot(a, b) * 1e6),
	"number-coercion": (s) => Math.trunc(Number(s)),
	"immediate-mutation": (pair) => new Map([[pair[0], pair[1]]]).size,
	"new-array": (n) => Array.from({ length: n }).fill("").length,
	"code-point": (s) => {
		let n = 0;
		for (let i = 0; i < s.length; i++) {
			const code = s.codePointAt(i);
			if (code === 37 || code === 59 || code === 44) n += i;
		}
		return n;
	},
	"self-compare": (x) => Number.isNaN(x),
	"unicode-regexp": (ct) => JSON_REGEXP.test(ct),
	"sort-array-includes": (x) => ["br", "deflate", "gzip", "zstd"].includes(x),
	"promise-function-async": async (p) => p.then(increment),
	"ternary-nullish": (x) => x.value ?? 0,
	"push-loop": (pair) => {
		const target = pair[0].slice();
		target.push(...pair[1]);
		return target.length;
	},
	"unicode-regexp-header-name": (s) => LOWERCASE_HEADER_NAME.test(s) || HEADER_NAME.test(s),
	"unicode-regexp-header-value": (s) => INVALID_HEADER_VALUE.test(s),
	"unicode-regexp-frame-id": (s) => s.replaceAll(FRAME_UNSAFE, ""),
	"unicode-regexp-frame-event": (s) => FRAME_LINE_BREAK.test(s),
	"unicode-regexp-status": (s) => STATUS_KEY.test(s),
	"unicode-regexp-non-ascii": (s) => NON_ASCII.test(s),
	"unicode-regexp-json-suffix": (ct) => ct.includes("+") && JSON_SUFFIX.test(ct),
	"unicode-regexp-xml-suffix": (ct) => ct.includes("+") && XML_SUFFIX.test(ct),
	"await-to-then-resolved": (p) => p instanceof Promise ? settle(p) : done(p),
	"await-to-then-pending": (p) => p instanceof Promise ? settle(p) : done(p),
	"nullable-string": (s) => s !== undefined && s !== "" ? s.length : -1,
	"anchored-media-type": (ct) => {
		const lower = ct.toLowerCase();
		return lower.startsWith("application/") && (lower.includes("+json") || lower.startsWith("application/json")) && (lower.length === lower.indexOf("json") + 4 || lower.charCodeAt(lower.indexOf("json") + 4) === 59);
	},
};
`;

const INCLUDES = `
const LIST = ["br", "gzip", "deflate", "zstd"];

const OPS = {
	"list-has-4": (x) => LIST.includes(x),
};
`;

const exposing = (operations: string): string =>
	`${operations}
return OPS;
`;

const createRandom = (seed: number): Random => {
	let state = seed;

	return (): number => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;

		return (state >>> 0) / 4_294_967_296;
	};
};

const pick = <Item>(random: Random, list: readonly Item[]): Item =>
	list[Math.floor(random() * list.length)]!;

const integer = (random: Random, limit: number): number =>
	Math.floor(random() * limit);

const scenario = (
	name: string,
	create: (random: Random, index: number) => unknown,
): BenchScenario<unknown> => {
	let inputs: undefined | unknown[];

	return {
		inputs: (): readonly unknown[] => {
			if (inputs === undefined) {
				const random = createRandom(SEED);

				inputs = [];

				for (let index = 0; index < BATCH; index++) {
					inputs.push(create(random, index));
				}
			}

			return inputs;
		},
		name,
	};
};

const settleLater = async (
	gate: Promise<void>,
	value: number,
): Promise<number> => {
	await gate;

	return value;
};

const pendingScenario = (name: string): BenchScenario<unknown> => {
	let release: (() => void) | undefined;

	return {
		inputs: (): readonly unknown[] => {
			release?.();

			const { promise, resolve } = Promise.withResolvers<void>();

			release = resolve;
			// the gate opens on the next batch; the timer only frees the last one
			setTimeout(resolve, 0);

			return Array.from({ length: BATCH }, (_, index) =>
				settleLater(promise, index),
			);
		},
		name,
	};
};

const stagedHeaders = (random: Random, index: number): Headers => {
	const headers = new Headers();

	headers.set("cache-control", `max-age=${index}`);
	headers.set("x-request-id", integer(random, 1e9).toString(36));

	if (random() < 0.5) {
		headers.set("vary", "accept");
	}

	if (random() < 0.5) {
		headers.set("etag", `"${index}"`);
	}

	return headers;
};

const describe = async (output: unknown): Promise<unknown> => {
	if (output instanceof Response) {
		return [output.status, [...output.headers], await output.text()];
	}

	return output instanceof Headers ? [...output] : output;
};

const SCENARIOS: readonly BenchScenario<unknown>[] = [
	scenario("headers-apply", stagedHeaders),
	scenario("headers-copy", stagedHeaders),
	scenario("response-static-json", (random, index) => ({
		body:
			random() < 0.5
				? { id: index, name: `user${index}`, tags: ["a", "b"] }
				: [index, index + 1, `x${index}`],
		status: random() < 0.8 ? 200 : 201,
	})),
	scenario("for-of-find", (random) => {
		const length = 1 + integer(random, 8);
		const target = integer(random, length);
		const endpoints: { id: number; marker: string | undefined }[] = [];

		for (let id = 0; id < length; id++) {
			endpoints.push({ id, marker: id === target ? "" : undefined });
		}

		return endpoints;
	}),
	scenario("for-of-sum", (random) => {
		const length = 1 + integer(random, 32);
		const items: { value: number }[] = [];

		for (let i = 0; i < length; i++) {
			items.push({ value: integer(random, 1000) });
		}

		return items;
	}),
	scenario("for-of-keys", (random) => {
		const count = 1 + integer(random, 5);
		const source: Record<string, number> = {};

		for (let i = 0; i < count; i++) {
			source[SOURCE_KEYS[i]!] = integer(random, 1000);
		}

		return source;
	}),
	scenario("destructure-object", (random, index) => ({
		method: pick(random, METHODS),
		origin: `https://a${index}.example`,
		other: index,
	})),
	scenario("destructure-array", (random) => {
		const length = integer(random, 4);
		const keys: string[] = [];

		for (let i = 0; i < length; i++) {
			keys.push(`key${integer(random, 100)}`);
		}

		return keys;
	}),
	scenario("magic-numbers", (random) => {
		const count = 1 + integer(random, 5);
		let header = "";

		for (let i = 0; i < count; i++) {
			header += `${i === 0 ? "" : "; "}${pick(random, COOKIE_NAMES)}=${integer(random, 1e9).toString(36)}`;
		}

		return header;
	}),
	scenario("switch-order-ident", (random) =>
		random() < 0.8 ? 15 : 10 + integer(random, 6),
	),
	scenario("list-has-4", (random) => pick(random, ENCODINGS)),
	scenario("apply-spread", (random) => [
		integer(random, 1000),
		integer(random, 1000),
	]),
	scenario("prefer-catch-resolved", (_random, index) =>
		Promise.resolve(index),
	),
	pendingScenario("prefer-catch-pending"),
	scenario("reflect-apply", (random) => [
		integer(random, 1000),
		integer(random, 1000),
	]),
	scenario("string-raw", (random) => pick(random, COOKIE_NAMES)),
	scenario("modern-math", (random) => [
		integer(random, 1000),
		integer(random, 1000),
	]),
	scenario("number-coercion", (random) => String(integer(random, 1_000_000))),
	scenario("immediate-mutation", (random, index) => [
		pick(random, SOURCE_KEYS),
		index,
	]),
	scenario("new-array", () => 1024),
	scenario("code-point", (random) => pick(random, SCANNED)),
	scenario("self-compare", (random) =>
		random() < 0.1 ? Number.NaN : integer(random, 1000),
	),
	scenario("unicode-regexp", (random) => pick(random, CONTENT_TYPES)),
	scenario("unicode-regexp-header-name", (random) =>
		pick(random, HEADER_NAMES),
	),
	scenario("unicode-regexp-header-value", (random) =>
		pick(random, HEADER_VALUES),
	),
	scenario("unicode-regexp-frame-id", (random) => pick(random, FRAME_IDS)),
	scenario("unicode-regexp-frame-event", (random) =>
		pick(random, FRAME_EVENTS),
	),
	scenario("unicode-regexp-status", (random) => pick(random, STATUS_KEYS)),
	scenario("unicode-regexp-non-ascii", (random) =>
		pick(random, NON_ASCII_VALUES),
	),
	// the media type suffixes of parse-content: 0.976 for json and 0.954 for xml, a tie at 0.95, so they keep the u flag
	scenario("unicode-regexp-json-suffix", (random) =>
		pick(random, SUFFIXED_TYPES),
	),
	scenario("unicode-regexp-xml-suffix", (random) =>
		pick(random, SUFFIXED_TYPES),
	),
	scenario("await-to-then-resolved", (_random, index) =>
		index % 2 === 0 ? Promise.resolve(index) : index,
	),
	pendingScenario("await-to-then-pending"),
	scenario("nullable-string", (random) => pick(random, NULLABLE_STRINGS)),

	scenario("sort-array-includes", (random) =>
		random() < 0.6 ? "gzip" : pick(random, ENCODINGS),
	),
	scenario("callback-reference", (random) => pick(random, REST_VALUES)),
	scenario("promise-function-async", (_random, index) =>
		Promise.resolve(index),
	),
	scenario("ternary-nullish", (random, index) => ({
		value: random() < 0.3 ? undefined : index,
	})),
	scenario("push-loop", (random) => [
		Array.from({ length: integer(random, 4) }, (_, i) => i),
		Array.from({ length: 1 + integer(random, 8) }, (_, i) => i),
	]),
	scenario("anchored-media-type", (random) =>
		random() < 0.2
			? pick(random, CONTENT_TYPES).toUpperCase()
			: pick(random, CONTENT_TYPES),
	),
];

const SOURCES = {
	current: exposing(CURRENT),
	includes: exposing(INCLUDES),
	rewrite: exposing(REWRITE),
};

const CALLBACK_REFERENCE = "segments.map(percentDecode)";

const ARROW_WRAPPER = "segments.map((segment) => percentDecode(segment))";

const restSource = (root: string, arrow: boolean): string => {
	const source = sourceOf(root, restFiles(root), "decodeRestParam");
	const [from, to] = arrow
		? [CALLBACK_REFERENCE, ARROW_WRAPPER]
		: [ARROW_WRAPPER, CALLBACK_REFERENCE];

	return source.includes(to) ? source : patch(source, [[from, to]]);
};

const withRest = (
	patterns: Patterns,
	root: string,
	copy: string,
	arrow: boolean,
): Patterns => ({
	...patterns,
	"callback-reference": instantiate(
		restSource(root, arrow),
		`${copy} callback-reference`,
	) as BenchFunction<unknown>,
});

await runBench<Patterns, unknown>({
	normalize: describe,
	scenarios: SCENARIOS,
	target: (subject, pattern) => subject[pattern.name],
	tie: 0.95,
	title: "lint patterns",
	variants: [
		{
			load: (root, copy) =>
				withRest(
					instantiate(SOURCES.current, copy) as Patterns,
					root,
					copy,
					false,
				),
			name: "current",
		},
		{
			load: (root, copy) =>
				withRest(
					instantiate(SOURCES.rewrite, copy) as Patterns,
					root,
					copy,
					true,
				),
			name: "rewrite",
		},
		{
			load: (_root, copy) =>
				instantiate(SOURCES.includes, copy) as Patterns,
			name: "includes",
		},
	],
});
