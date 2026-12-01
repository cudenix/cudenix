import { describe, expect, it } from "bun:test";

import { isAbort } from "@/utils/requests/is-abort";

const abortedWith = (reason: unknown): Pick<Request, "signal"> => {
	const controller = new AbortController();

	controller.abort(reason);

	return { signal: controller.signal };
};

describe("isAbort", () => {
	it("should be false while the signal is not aborted, whatever the error", () => {
		const request = { signal: new AbortController().signal };

		expect(isAbort(new DOMException("x", "AbortError"), request)).toBe(
			false,
		);
		expect(isAbort(new Error("x"), request)).toBe(false);
	});

	it("should be true for the reason of an aborted signal, of any shape", () => {
		const reason = new Error("gone");

		expect(isAbort(reason, abortedWith(reason))).toBe(true);
		expect(isAbort("gone", abortedWith("gone"))).toBe(true);
	});

	it("should be true for any AbortError once the signal aborted", () => {
		expect(
			isAbort(new DOMException("x", "AbortError"), abortedWith("other")),
		).toBe(true);
	});

	it("should be false for another error, null or undefined after the abort", () => {
		const request = abortedWith(new Error("gone"));

		expect(isAbort(new Error("boom"), request)).toBe(false);
		expect(isAbort(null, request)).toBe(false);
		expect(isAbort(undefined, request)).toBe(false);
	});

	it("should be false without a request", () => {
		expect(isAbort(new DOMException("x", "AbortError"), undefined)).toBe(
			false,
		);
	});

	it("should tell the abort of a Request by its reason or by an AbortError", () => {
		const controller = new AbortController();
		const request = new Request("http://localhost/", {
			signal: controller.signal,
		});
		const reason = new Error("gone");

		expect(isAbort(reason, request)).toBe(false);

		controller.abort(reason);

		expect(isAbort(reason, request)).toBe(true);
		expect(isAbort(new DOMException("stop", "AbortError"), request)).toBe(
			true,
		);
		expect(isAbort(new Error("other"), request)).toBe(false);
	});

	it("should read the signal of a served request only when asked", () => {
		let reads = 0;

		const request = {
			get signal(): AbortSignal {
				reads++;

				return new AbortController().signal;
			},
		};

		expect(reads).toBe(0);
		expect(isAbort(new Error("x"), request)).toBe(false);
		expect(reads).toBe(1);
	});
});
