export interface ClosedSocket {
	code: number;
	reason: string;
}

export interface SocketClient {
	readonly closed: Promise<ClosedSocket>;
	readonly errored: Promise<boolean>;
	next: () => Promise<unknown>;
	readonly opened: Promise<void>;
	readonly raw: WebSocket;
	send: (message: unknown) => void;
}

const decode = (data: unknown): unknown =>
	typeof data === "string"
		? (JSON.parse(data) as unknown)
		: new Uint8Array(data as ArrayBuffer);

export const connect = (
	port: number,
	path: `/${string}`,
	protocols?: string | string[],
): SocketClient => {
	const raw = new WebSocket(`ws://127.0.0.1:${port}${path}`, protocols);
	const received: unknown[] = [];
	const waiting: ((message: unknown) => void)[] = [];
	const opened = Promise.withResolvers<void>();
	const closed = Promise.withResolvers<ClosedSocket>();
	const errored = Promise.withResolvers<boolean>();
	const unsent: (string | Uint8Array)[] = [];

	raw.binaryType = "arraybuffer";
	raw.addEventListener("open", () => {
		for (const message of unsent.splice(0)) {
			raw.send(message);
		}

		opened.resolve();
	});
	raw.addEventListener("message", (event) => {
		const message = decode(event.data);
		const resolve = waiting.shift();

		if (resolve === undefined) {
			received.push(message);
		} else {
			resolve(message);
		}
	});
	raw.addEventListener("error", () => {
		errored.resolve(true);
	});
	raw.addEventListener("close", (event) => {
		errored.resolve(false);
		closed.resolve({ code: event.code, reason: event.reason });
	});

	return {
		closed: closed.promise,
		errored: errored.promise,
		next: (): Promise<unknown> => {
			if (received.length > 0) {
				return Promise.resolve(received.shift());
			}

			const pending = Promise.withResolvers<unknown>();

			waiting.push(pending.resolve);

			return pending.promise;
		},
		opened: opened.promise,
		raw,
		send: (message): void => {
			const encoded =
				typeof message === "string" || message instanceof Uint8Array
					? message
					: JSON.stringify(message);

			if (raw.readyState === WebSocket.CONNECTING) {
				unsent.push(encoded);
			} else {
				raw.send(encoded);
			}
		},
	};
};
