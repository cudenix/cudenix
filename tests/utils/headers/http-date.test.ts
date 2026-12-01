import {
	afterEach,
	describe,
	expect,
	it,
	setSystemTime,
	spyOn,
} from "bun:test";

import { httpDate } from "@/utils/headers/http-date";

const IMF_FIXDATE =
	/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/u;

describe("httpDate", () => {
	afterEach(() => {
		setSystemTime();
	});

	it("should format the current time as an IMF-fixdate", () => {
		expect(httpDate()).toMatch(IMF_FIXDATE);

		setSystemTime(new Date("2026-03-01T09:05:07.250Z"));

		expect(httpDate()).toBe("Sun, 01 Mar 2026 09:05:07 GMT");
	});

	it("should format once per second", () => {
		const format = spyOn(Date.prototype, "toUTCString");

		try {
			setSystemTime(new Date("2026-11-28T12:34:56.000Z"));

			expect(httpDate()).toBe("Sat, 28 Nov 2026 12:34:56 GMT");
			expect(httpDate()).toBe("Sat, 28 Nov 2026 12:34:56 GMT");

			setSystemTime(new Date("2026-11-28T12:34:56.999Z"));

			expect(httpDate()).toBe("Sat, 28 Nov 2026 12:34:56 GMT");
			expect(format).toHaveBeenCalledTimes(1);

			setSystemTime(new Date("2026-11-28T12:34:57.000Z"));

			expect(httpDate()).toBe("Sat, 28 Nov 2026 12:34:57 GMT");
			expect(format).toHaveBeenCalledTimes(2);
		} finally {
			format.mockRestore();
		}
	});

	it("should follow a clock that moves back", () => {
		setSystemTime(new Date("2026-11-28T12:00:10.500Z"));

		expect(httpDate()).toBe("Sat, 28 Nov 2026 12:00:10 GMT");

		setSystemTime(new Date("2026-11-28T12:00:09.999Z"));

		expect(httpDate()).toBe("Sat, 28 Nov 2026 12:00:09 GMT");

		setSystemTime(new Date("2026-11-28T11:00:10.000Z"));

		expect(httpDate()).toBe("Sat, 28 Nov 2026 11:00:10 GMT");
	});
});
