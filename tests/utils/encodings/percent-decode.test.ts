import { describe, expect, it, spyOn } from "bun:test";

import { percentDecode } from "@/utils/encodings/percent-decode";

const CJK = "%E6%97%A5%E6%9C%AC%E8%AA%9E";

const countNativeCalls = (
	value: string,
): { calls: number; decoded: string } => {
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
		] as const)(
			"should replace the invalid UTF-8 %j with %j",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%C2", "�"],
			["%E0%A4", "�"],
			["%C3a%A9", "�a�"],
			["%C3%C3%A9", "�é"],
			["%E2%82%41", "�A"],
			["%C3%ZZ", "��"],
			["%C3%AG", "��"],
			["%C3%A", "��A"],
			["%C3%Ā1", "��1"],
			["%C3%AĀ", "���"],
			["%C3%éa", "��a"],
			["%E2%82%€", "���"],
		] as const)(
			"should replace the truncated sequence %j with %j",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%", "�"],
			["%A", "�A"],
			["a%ZZb", "a�b"],
			["%G1", "�"],
			["%1G", "�"],
			["%%20", "�0"],
		] as const)(
			"should replace the broken escape %j with %j",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%éa", "�a"],
			["%Ã©x", "�©x"],
			["%Āx", "�x"],
			["%€x", "��x"],
			["%０１", "��１"],
			["%😀x", "���x"],
			["%\uD800x", "��x"],
		] as const)(
			"should replace %j with %j, consuming two UTF-8 bytes of the character after '%'",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%1é", "��"],
			["%2Ā", "��"],
			["%Gé", "��"],
			["%%é", "��"],
			["%1€x", "���x"],
			["%A０x", "���x"],
			["%1😀x", "����x"],
			["%1\uDC00x", "���x"],
		] as const)(
			"should replace %j with %j, consuming one ASCII character and the first UTF-8 byte of the character after it",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%é", "�"],
			["a%Ā", "a�"],
			["%€", "��"],
			["%\uD800", "��"],
			["%😀", "���"],
			["%1😀", "����"],
		] as const)(
			"should replace %j with %j when the cut character ends the value",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);

		it.each([
			["%ࠀx", "��x"],
			["%Aࠀ", "���"],
			["%𐀀x", "���x"],
			["%🐀x", "���x"],
			["%🟿x", "���x"],
			["a%\u0080", "a�"],
			["%\u0080Ax", "�Ax"],
			["%A\u0080x", "��x"],
			["%\u007Féx", "��x"],
			["%C3%A9%A9", "é�"],
		] as const)(
			"should replace %j with %j at the bounds of each UTF-8 length and of ASCII",
			(encoded, expected) => {
				expect(percentDecode(encoded)).toBe(expected);
			},
		);
	});

	describe("native decoder path", () => {
		it.each([
			["a dense non-ASCII run", CJK, "日本語"],
			[
				"a dense run behind a literal prefix",
				`user/${CJK}`,
				"user/日本語",
			],
			[
				"18 characters opening on a three byte sequence",
				"%E6%97%A5abc%C3%A9",
				"日abcé",
			],
			[
				"18 characters opening on a two byte sequence",
				"%D0%B0%D0%B1%D0%B2",
				"абв",
			],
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
			[
				"ASCII escapes between short words",
				"%2Fapi%2Fv1%2Fusers%2F42",
				"/api/v1/users/42",
			],
			[
				"32 characters opening on six ASCII escapes",
				"%20a".repeat(8),
				" a".repeat(8),
			],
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
			[
				"17 characters opening on a three byte sequence",
				"%E6%97%A5ab%C3%A9",
				"日abé",
			],
			[
				"27 characters opening on a two byte sequence",
				`${"%C3%A9".repeat(4)}abc`,
				"ééééabc",
			],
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
				`${"a ".repeat(12)}�2`,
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
			[
				"short words around two escapes",
				"hello%20big%20world",
				"hello big world",
			],
			["a list of single characters", "1%2C2%2C3%2C4%2C5", "1,2,3,4,5"],
			[
				"a two byte sequence followed by an escape",
				"S%C3%A3o%20Paulo",
				"São Paulo",
			],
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
		] as const)(
			"should keep %s on the tolerant decoder",
			(_, value, decoded) => {
				expect(countNativeCalls(value)).toEqual({ calls: 0, decoded });
			},
		);

		it("should fall back to the tolerant decoder when the native one throws", () => {
			expect(countNativeCalls(`%80${CJK}`)).toEqual({
				calls: 1,
				decoded: "�日本語",
			});
		});
	});
});
