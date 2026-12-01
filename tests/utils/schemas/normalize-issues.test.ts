import { describe, expect, it } from "bun:test";

import { normalizeIssues } from "@/utils/schemas/normalize-issues";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";

describe("normalizeIssues", () => {
	it("should give a root issue an empty path", () => {
		expect(normalizeIssues([{ message: "required" }])).toEqual([
			{ message: "required", path: [] },
		]);
		expect(
			normalizeIssues([{ message: "required", path: undefined }]),
		).toEqual([{ message: "required", path: [] }]);
	});

	it("should keep string and number keys as they are", () => {
		expect(
			normalizeIssues([{ message: "bad", path: ["items", 0, "name"] }]),
		).toStrictEqual([{ message: "bad", path: ["items", 0, "name"] }]);
	});

	it("should flatten path segments to their key", () => {
		expect(
			normalizeIssues([
				{ message: "bad", path: [{ key: "items" }, { key: 1 }, "id"] },
			]),
		).toEqual([{ message: "bad", path: ["items", 1, "id"] }]);
	});

	it("should turn symbol keys into strings", () => {
		const loose = Symbol("loose");

		expect(
			normalizeIssues([
				{ message: "bad", path: [loose, { key: Symbol.iterator }] },
			]),
		).toEqual([
			{
				message: "bad",
				path: ["Symbol(loose)", "Symbol(Symbol.iterator)"],
			},
		]);
	});

	it("should copy only message and path", () => {
		const input = { password: "secret" };
		const issue = {
			expected: 10n,
			input,
			message: "too short",
			path: [
				{
					input,
					key: "password",
					type: "object",
				} as StandardSchemaV1.PathSegment,
			],
			requirement: /^.{8,}$/u,
		} as StandardSchemaV1.Issue;

		const [normalized] = normalizeIssues([issue]);

		expect(Object.keys(normalized!)).toEqual(["message", "path"]);
		expect(normalized).toEqual({
			message: "too short",
			path: ["password"],
		});
		expect(JSON.stringify(normalized)).not.toContain("secret");
	});

	it("should keep the order of the issues and return a new array", () => {
		const issues = [
			{ message: "a", path: ["x"] },
			{ message: "b", path: ["y"] },
		] as const;
		const normalized = normalizeIssues(issues);

		expect(normalized).toEqual([
			{ message: "a", path: ["x"] },
			{ message: "b", path: ["y"] },
		]);
		expect(normalized[0]!.path).not.toBe(issues[0].path);
		expect(normalizeIssues([])).toEqual([]);
	});

	it("should stay linear in size when every issue carries the whole input", () => {
		const input = Object.fromEntries(
			Array.from({ length: 1000 }, (_, i) => [`k${i}`, "v".repeat(8)]),
		);
		const issues = Array.from({ length: 10_000 }, (_, i) => ({
			input,
			message: "invalid",
			path: [{ input, key: `k${i % 1000}` }],
		})) as StandardSchemaV1.Issue[];

		expect(JSON.stringify(input).length).toBeGreaterThan(12_000);
		expect(JSON.stringify(normalizeIssues(issues)).length).toBeLessThan(
			2_000_000,
		);
	});

	it("should keep at most 64 issues", () => {
		const issues = Array.from({ length: 65 }, (_, i) => ({
			message: `m${i}`,
			path: [i],
		}));
		const normalized = normalizeIssues(issues);

		expect(normalized).toHaveLength(64);
		expect(normalized[63]).toEqual({ message: "m63", path: [63] });
		expect(normalizeIssues(issues.slice(0, 64))).toHaveLength(64);
	});

	it("should stop once the messages and string keys pass 64 KiB", () => {
		const key = "k".repeat(40_000);
		const issues = Array.from({ length: 3 }, (_, i) => ({
			message: "expected string",
			path: [{ key }, i],
		}));

		expect(normalizeIssues(issues)).toEqual([
			{ message: "expected string", path: [key, 0] },
			{ message: "expected string", path: [key, 1] },
		]);
	});

	it("should stop at exactly 64 KiB of messages and string keys", () => {
		expect(
			normalizeIssues([
				{ message: "m".repeat(65_535) },
				{ message: "n" },
			]),
		).toHaveLength(2);
		expect(
			normalizeIssues([
				{ message: "m".repeat(65_536) },
				{ message: "n" },
			]),
		).toHaveLength(1);
	});

	it("should keep the first issue however long it is", () => {
		const message = "m".repeat(1_048_576);

		expect(
			normalizeIssues([
				{ message, path: ["a"] },
				{ message: "next", path: ["b"] },
			]),
		).toEqual([{ message, path: ["a"] }]);
	});

	it("should not count number and symbol keys against the budget", () => {
		const issues = Array.from({ length: 64 }, () => ({
			message: "m".repeat(1000),
			path: [Symbol("s".repeat(10_000)), 1],
		}));

		expect(normalizeIssues(issues)).toHaveLength(64);
	});
});
