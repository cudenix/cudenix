import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	jest,
	spyOn,
} from "bun:test";

import { createTicker } from "@/utils/timers/create-ticker";

const noop = (): void => undefined;

describe("createTicker", () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});

	afterEach(() => {
		jest.useRealTimers();
	});

	it("should start no timer until the first noop is watched", () => {
		expect(createTicker(1000).interval).toBe(1000);

		expect(jest.getTimerCount()).toBe(0);
	});

	it("should run every watched noop on one shared timer", () => {
		const ticker = createTicker(1000);
		const calls: string[] = [];

		ticker.watch(() => {
			calls.push("a");
		});
		ticker.watch(() => {
			calls.push("b");
		});

		expect(jest.getTimerCount()).toBe(1);

		jest.advanceTimersByTime(999);

		expect(calls).toEqual([]);

		jest.advanceTimersByTime(1);

		expect(calls).toEqual(["a", "b"]);

		jest.advanceTimersByTime(1000);

		expect(calls).toEqual(["a", "b", "a", "b"]);
	});

	it("should stop running a noop once it is unwatched", () => {
		const ticker = createTicker(1000);
		const calls: string[] = [];
		const a = (): void => {
			calls.push("a");
		};

		ticker.watch(a);
		ticker.watch(() => {
			calls.push("b");
		});
		ticker.unwatch(a);
		jest.advanceTimersByTime(1000);

		expect(calls).toEqual(["b"]);
	});

	it("should keep the timer until the first interval with nothing watched, then start a new one", () => {
		const ticker = createTicker(1000);
		const intervals = spyOn(globalThis, "setInterval");
		try {
			ticker.watch(noop);
			ticker.unwatch(noop);

			expect(jest.getTimerCount()).toBe(1);

			ticker.watch(noop);
			ticker.unwatch(noop);

			expect(intervals).toHaveBeenCalledTimes(1);

			jest.advanceTimersByTime(1000);

			expect(jest.getTimerCount()).toBe(0);

			ticker.watch(noop);

			expect(intervals).toHaveBeenCalledTimes(2);
			expect(jest.getTimerCount()).toBe(1);
		} finally {
			intervals.mockRestore();
		}
	});

	it("should not keep the process alive with its timer", () => {
		const ticker = createTicker(1000);
		const intervals = spyOn(globalThis, "setInterval");

		try {
			ticker.watch(() => undefined);

			const timer = intervals.mock.results[0]!.value as ReturnType<
				typeof setInterval
			>;

			expect(timer.hasRef()).toBe(false);
		} finally {
			intervals.mockRestore();
		}
	});
});
