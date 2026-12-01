import type { AnySSEFrame } from "@/utils/types/sse-frame";

const UNSAFE = /[\0\n\r]/gu;
// oxlint-disable-next-line eslint/require-unicode-regexp -- u makes this test 1.08x slower on event names
const LINE_BREAK = /[\0\n\r]/;
const MAX_RETRY = 2_147_483_647;
const NON_ASCII = /[^\0-\u007F]/u;
const UNSAFE_OR_NON_ASCII = /[\0\n\r\u0080-\u{10FFFF}]/u;

export const serializeFrame = (frame: AnySSEFrame): string => {
	const { event, id, retry } = frame;

	if (id === undefined && event === undefined && retry === undefined) {
		const data = JSON.stringify(frame.data);

		return `data: ${data ?? "null"}\n\n`;
	}

	let fields = "";

	if (id !== undefined) {
		if (UNSAFE_OR_NON_ASCII.test(id)) {
			// a reconnection sends the id back in a header, which a server reads as Latin1
			if (NON_ASCII.test(id)) {
				throw new TypeError("an event stream id must be ASCII");
			}

			fields += `id: ${id.replaceAll(UNSAFE, "")}\n`;
		} else {
			fields += `id: ${id}\n`;
		}
	}

	if (event !== undefined && event !== "message") {
		if (event === "return") {
			throw new TypeError(
				'the "return" event is reserved for the value the generator returns',
			);
		}

		if (event === "") {
			throw new TypeError("an event stream event name cannot be empty");
		}

		if (LINE_BREAK.test(event)) {
			throw new TypeError(
				"an event stream event name cannot contain a line break",
			);
		}

		fields += `event: ${event}\n`;
	}

	if (retry !== undefined && retry >= 0) {
		fields += `retry: ${retry < MAX_RETRY ? Math.trunc(retry) : MAX_RETRY}\n`;
	}

	const data = JSON.stringify(frame.data);

	return `${fields}data: ${data ?? "null"}\n\n`;
};

export const serializeReturn = (value: unknown): string => {
	const data = JSON.stringify(value);

	return `event: return\ndata: ${data ?? "null"}\n\n`;
};
