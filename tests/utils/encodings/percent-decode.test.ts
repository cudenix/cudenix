import { describe, expect, it, spyOn } from "bun:test";

import { percentDecode } from "@/utils/encodings/percent-decode";

import { random } from "../../helpers/random";

const CJK = "%E6%97%A5%E6%9C%AC%E8%AA%9E";

const PIECES = [
	"%",
	"%%",
	"%2",
	"%A",
	"%Z",
	"%G1",
	"%4G",
	"%41",
	"%20",
	"%C3",
	"%A9",
	"%E2",
	"%82",
	"%AC",
	"%F0",
	"%9F",
	"%ED",
	"%A0",
	"%C0",
	"%80",
	"%FF",
	"%F8",
	"a",
	"F",
	"é",
	"Ā",
	"€",
	"😀",
];

const bunDecode = (value: string): null | string => new Bun.CookieMap(`a=${value}`).get("a");

const mismatches = (values: Iterable<string>): string[] => {
	const found: string[] = [];

	for (const value of values) {
		if (percentDecode(value) !== bunDecode(value)) {
			found.push(value);
		}
	}

	return found;
};

const sequences = function* (): Generator<string> {
	for (const first of PIECES) {
		yield first;

		for (const second of PIECES) {
			yield first + second;

			for (const third of PIECES) {
				yield first + second + third;
			}
		}
	}
};

const countNativeCalls = (value: string): { calls: number; decoded: string } => {
	const spy = spyOn(globalThis, "decodeURIComponent");

	try {
		const decoded = percentDecode(value);

		return { calls: spy.mock.calls.length, decoded };
	} finally {
		spy.mockRestore();
	}
};

describe("percentDecode", () => {
	describe("valid escapes", () => {
		it("should return a value without escapes unchanged", () => {
			expect(percentDecode("a+b/é")).toBe("a+b/é");
		});

		it.each([
			["a+b%20c", "a+b c"],
			["%00", "\u0000"],
			["%7F", "\u007F"],
			["%252F", "%2F"],
			["%c3%A9", "é"],
			["%C2%80", "\u0080"],
			["%DF%BF", "߿"],
			["%E0%A0%80", "ࠀ"],
			["%ED%9F%BF", "퟿"],
			["%EE%80%80", ""],
			["%F0%90%80%80", "\u{10000}"],
			["%F4%8F%BF%BF", "\u{10FFFF}"],
			["xy%41zw%42uv", "xyAzwBuv"],
			["%41xyz%42", "AxyzB"],
			["é%20☕", "é ☕"],
		] as const)("should decode %j as %j", (encoded, expected) => {
			expect(percentDecode(encoded)).toBe(expected);
		});
	});

	describe("malformed escapes", () => {
		it.each([
			["%FF", "�"],
			["%80%BF", "��"],
			["%F8%80", "��"],
			["%C1%BF", "�"],
			["%E0%9F%BF", "�"],
			["%F0%8F%BF%BF", "�"],
			["%ED%A0%80", "�"],
			["%ED%BF%BF", "�"],
			["%F4%90%80%80", "�"],
		] as const)("should replace the invalid UTF-8 %j with %j", (encoded, expected) => {
			expect(percentDecode(encoded)).toBe(expected);
		});

		it.each([
			["%C2", "�"],
			["%E0%A4", "�"],
			["%C3a%A9", "�a�"],
			["%C3%C3%A9", "�é"],
			["%E2%82%41", "�A"],
			["%C3%A9%A9", "é�"],
		] as const)("should replace the truncated sequence %j with %j", (encoded, expected) => {
			expect(percentDecode(encoded)).toBe(expected);
		});

		it.each([
			["%C3%ZZ", "�%ZZ"],
			["%C3%AG", "�%AG"],
			["%C3%A", "�%A"],
			["%C3%Ā1", "�%Ā1"],
			["%C3%AĀ", "�%AĀ"],
			["%C3%éa", "�%éa"],
			["%E2%82%€", "�%€"],
			["%E0%A4%A", "�%A"],
			["%FF%A", "�%A"],
		] as const)(
			"should replace the truncated sequence in %j and keep the broken escape after it literal, giving %j",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%", "%"],
			["%A", "%A"],
			["a%", "a%"],
			["100%", "100%"],
			["50%_off", "50%_off"],
			["a%ZZb", "a%ZZb"],
			["%G1", "%G1"],
			["%1G", "%1G"],
			["%%", "%%"],
			["%%20", "% "],
			["%%41", "%A"],
			["%41%", "A%"],
			["a%2Fb%", "a/b%"],
		] as const)(
			"should keep the broken escape in %j literal and decode the rest as %j",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			"%éa",
			"%Ã©x",
			"%Āx",
			"%€x",
			"%０１",
			"%😀x",
			"%1é",
			"%2Ā",
			"%Gé",
			"%%é",
			"%1€x",
			"%A０x",
			"%1😀x",
			"%é",
			"a%Ā",
			"%€",
			"%😀",
			"%1😀",
			"%ࠀx",
			"%Aࠀ",
			"%𐀀x",
			"%🐀x",
			"%🟿x",
			"a%\u0080",
			"%\u0080Ax",
			"%A\u0080x",
			"%\u007Féx",
		])("should keep %j unchanged when a non-ASCII character cuts its escape", (encoded) => {
			expect(percentDecode(encoded)).toBe(encoded);
		});

		it.each([
			["%\uD800x", "%�x"],
			["%1\uDC00x", "%1�x"],
			["%\uD800", "%�"],
		])(
			"should keep the lone surrogate of %j after a literal '%', where Bun.CookieMap gives %j: documented limit",
			(encoded, replaced) => {
				expect(percentDecode(encoded)).toBe(encoded);
				expect(bunDecode(encoded)).toBe(replaced);
			},
		);
	});

	describe("parity with Bun.CookieMap", () => {
		it("should match Bun.CookieMap on every sequence of up to three malformed and valid pieces", () => {
			expect(mismatches(sequences())).toEqual([]);
		});

		it("should match Bun.CookieMap on long generated values that reach the native decoder", () => {
			const next = random(424_242);
			const values: string[] = [];

			for (let iteration = 0; iteration < 20_000; iteration++) {
				let value = "";

				for (let piece = 6 + Math.floor(next() * 14); piece > 0; piece--) {
					value += PIECES[Math.floor(next() * PIECES.length)];
				}

				values.push(value);
			}

			expect(mismatches(values)).toEqual([]);
		});
	});

	describe("native decoder path", () => {
		it.each([
			["a dense non-ASCII run", CJK, "日本語"],
			["a dense run behind a literal prefix", `user/${CJK}`, "user/日本語"],
			["18 characters opening on a three byte sequence", "%E6%97%A5abc%C3%A9", "日abcé"],
			["18 characters opening on a two byte sequence", "%D0%B0%D0%B1%D0%B2", "абв"],
			[
				"28 characters opening on a two byte sequence",
				`${"%C3%A9".repeat(4)}abcd`,
				"ééééabcd",
			],
			[
				"a dense opening with a last escape 7 characters before the end",
				`${CJK}abcd`,
				"日本語abcd",
			],
			[
				"a two byte sequence with a short literal run before the next escape",
				"Fran%C3%A7ois%20M%C3%BCller",
				"François Müller",
			],
			["ASCII escapes between short words", "%2Fapi%2Fv1%2Fusers%2F42", "/api/v1/users/42"],
			["32 characters opening on six ASCII escapes", "%20a".repeat(8), " a".repeat(8)],
			[
				"a dense opening behind a 15 character prefix",
				`${"p".repeat(15)}${"%20a".repeat(12)}`,
				`${"p".repeat(15)}${" a".repeat(12)}`,
			],
			[
				"a sixth escape inside the first 32 characters",
				`%20%20%20${"x".repeat(13)}%20%20%20${"y".repeat(14)}%20`,
				`   ${"x".repeat(13)}   ${"y".repeat(14)} `,
			],
			[
				"a last escape 12 characters before the end",
				`${"a%20".repeat(12)}${"x".repeat(9)}`,
				`${"a ".repeat(12)}${"x".repeat(9)}`,
			],
		] as const)("should decode %s natively", (_, value, decoded) => {
			expect(countNativeCalls(value)).toEqual({ calls: 1, decoded });
		});

		it.each([
			["17 characters opening on a three byte sequence", "%E6%97%A5ab%C3%A9", "日abé"],
			["27 characters opening on a two byte sequence", `${"%C3%A9".repeat(4)}abc`, "ééééabc"],
			["a run opening on an ASCII escape", `%7E${CJK}`, "~日本語"],
			[
				"a dense opening with a last escape 8 characters before the end",
				`${"p".repeat(16)}${CJK}abcde`,
				`${"p".repeat(16)}日本語abcde`,
			],
			[
				"a four byte sequence followed by a long literal run",
				`%F0%9F%98%80${"x".repeat(20)}`,
				`😀${"x".repeat(20)}`,
			],
			[
				"31 characters opening on ASCII escapes",
				`${"%20a".repeat(7)}%20`,
				`${" a".repeat(7)} `,
			],
			[
				"a dense opening behind a 16 character prefix",
				`${"p".repeat(16)}${"%20a".repeat(12)}`,
				`${"p".repeat(16)}${" a".repeat(12)}`,
			],
			[
				"a sixth escape past the first 32 characters",
				`%20%20%20${"x".repeat(17)}%20%20%20${"y".repeat(14)}%20`,
				`   ${"x".repeat(17)}   ${"y".repeat(14)} `,
			],
			[
				"a last escape 13 characters before the end",
				`${"a%20".repeat(12)}${"x".repeat(10)}`,
				`${"a ".repeat(12)}${"x".repeat(10)}`,
			],
			[
				"a long dense value ending in a cut escape",
				`${"a%20".repeat(12)}%2`,
				`${"a ".repeat(12)}%2`,
			],
			[
				"sparse escapes across a long value",
				"https%3A%2F%2Fexample.com%2Fcallback%3Fstate%3Dabc123",
				"https://example.com/callback?state=abc123",
			],
			[
				"a long value with a single escape",
				`v%2F${"segment-".repeat(10)}`,
				`v/${"segment-".repeat(10)}`,
			],
			["two byte sequences around a literal", "%C3%A9t%C3%A9", "été"],
			["short words around two escapes", "hello%20big%20world", "hello big world"],
			["a list of single characters", "1%2C2%2C3%2C4%2C5", "1,2,3,4,5"],
			["a two byte sequence followed by an escape", "S%C3%A3o%20Paulo", "São Paulo"],
			["a single escape", "hello%20world", "hello world"],
			["a lone two byte sequence", "caf%C3%A9", "café"],
			[
				"two escapes behind a long literal prefix",
				"eyJhbGciOiJIUzI1NiJ9eyJzdWIiOiIxMjM0NTY3ODkwIn0%3D%3D",
				"eyJhbGciOiJIUzI1NiJ9eyJzdWIiOiIxMjM0NTY3ODkwIn0==",
			],
			[
				"escapes separated by literal runs",
				"2026-11-20T10%3A30%3A00Z",
				"2026-11-20T10:30:00Z",
			],
		] as const)("should keep %s on the tolerant decoder", (_, value, decoded) => {
			expect(countNativeCalls(value)).toEqual({ calls: 0, decoded });
		});

		it("should fall back to the tolerant decoder when the native one throws", () => {
			expect(countNativeCalls(`%80${CJK}`)).toEqual({ calls: 1, decoded: "�日本語" });
		});
	});
});
