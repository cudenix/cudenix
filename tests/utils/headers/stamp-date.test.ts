import { afterEach, describe, expect, it, setSystemTime } from "bun:test";

import { stampDate } from "@/utils/headers/stamp-date";

describe("stampDate", () => {
	afterEach(() => {
		setSystemTime();
	});

	it("should add the current Date to the same response", () => {
		setSystemTime(new Date("2026-03-01T09:05:07.250Z"));

		const response = new Response("a");

		expect(stampDate(response)).toBe(response);
		expect(response.headers.get("date")).toBe(
			"Sun, 01 Mar 2026 09:05:07 GMT",
		);
	});

	it("should keep a Date the response already has", () => {
		const response = new Response("a", {
			headers: { date: "Sat, 28 Feb 2026 00:00:00 GMT" },
		});

		expect(stampDate(response).headers.get("date")).toBe(
			"Sat, 28 Feb 2026 00:00:00 GMT",
		);
	});
});
