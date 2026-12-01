import type { RawResponse } from "./raw-request";

export interface RawConnection {
	close: () => void;
	send: (request: string, isHead?: boolean) => Promise<RawResponse>;
}

const HEAD_END = Buffer.from("\r\n\r\n");

const parseHead = (head: Buffer): { headers: Headers; status: number } => {
	const [statusLine = "", ...lines] = head.toString().split("\r\n");
	const headers = new Headers();

	for (const line of lines) {
		const colon = line.indexOf(":");

		headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
	}

	// "HTTP/1.1 " is 9 characters
	return { headers, status: Number(statusLine.slice(9, 12)) };
};

export const openRawConnection = async (
	unix: string,
): Promise<RawConnection> => {
	let buffered = Buffer.alloc(0);
	let isClosed = false;
	let wake: (() => void) | undefined;

	const socket = await Bun.connect({
		socket: {
			close() {
				isClosed = true;
				wake?.();
			},
			data(_socket, chunk) {
				buffered = Buffer.concat([buffered, chunk]);
				wake?.();
			},
		},
		unix,
	});

	const more = async (): Promise<void> => {
		if (isClosed) {
			throw new Error("connection closed before the response");
		}

		const { promise, resolve } = Promise.withResolvers<void>();

		wake = resolve;

		await promise;
	};

	const receive = async (isHead: boolean): Promise<RawResponse> => {
		for (;;) {
			const end = buffered.indexOf(HEAD_END);

			if (end !== -1) {
				const { headers, status } = parseHead(
					buffered.subarray(0, end),
				);
				const declared = headers.get("content-length");
				const length =
					isHead || status === 101 || declared === null
						? 0
						: Number(declared);

				if (buffered.length >= end + 4 + length) {
					const body = new Uint8Array(
						buffered.subarray(end + 4, end + 4 + length),
					);

					buffered = buffered.subarray(end + 4 + length);

					return { body, headers, status };
				}
			}

			await more();
		}
	};

	return {
		close: () => {
			socket.end();
		},
		send: (request, isHead = false) => {
			socket.write(request);

			return receive(isHead);
		},
	};
};
