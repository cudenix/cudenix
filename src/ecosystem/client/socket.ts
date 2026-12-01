import type { PartialOrUndefined } from "@/utils/types/partial-or-undefined";
import {
	decodeMessage,
	INVALID_MESSAGE,
} from "@/utils/websockets/decode-message";
import { encodeMessage } from "@/utils/websockets/encode-message";

export interface ClientSocket<Send, Receive> {
	close: (code?: number, reason?: string) => void;
	onclose: ((event: CloseEvent) => unknown) | undefined;
	onerror: ((event: Event) => unknown) | undefined;
	onmessage: ((event: MessageEvent<Receive>) => unknown) | undefined;
	onopen: ((event: Event) => unknown) | undefined;
	readonly protocol: string;
	readonly raw: undefined | WebSocket;
	readonly readyState: number;
	send: (message: Send) => void;
}

type AnyClientSocket = ClientSocket<unknown, unknown>;

type ConnectInit = PartialOrUndefined<
	Pick<BunFetchRequestInit, "proxy" | "tls">
>;

interface SocketCallOptions {
	readonly headers?: unknown;
	readonly protocols?: string | string[] | undefined;
}

interface SocketConstructor {
	new (): SocketInstance;
	prototype: SocketInstance;
}

interface SocketInstance extends AnyClientSocket {
	closed: boolean;
	raw: undefined | WebSocket;
}

const CONNECTING = 0;
const CLOSED = 3;

export const ClientSocket = function (this: SocketInstance) {
	this.closed = false;
	this.onclose = undefined;
	this.onerror = undefined;
	this.onmessage = undefined;
	this.onopen = undefined;
	this.raw = undefined;
} as unknown as SocketConstructor;

const errorEvent = (error: unknown): ErrorEvent =>
	new ErrorEvent("error", {
		error,
		message: error instanceof Error ? error.message : String(error),
	});

export const failSocket = (socket: AnyClientSocket, error?: unknown): void => {
	(socket as SocketInstance).closed = true;
	socket.onerror?.(
		error === undefined ? new Event("error") : errorEvent(error),
	);
	socket.onclose?.(new CloseEvent("close", { code: 1006, wasClean: false }));
};

const socketOptions = (
	headers: RequestInit["headers"],
	protocols: string | string[] | undefined,
	init: ConnectInit | undefined,
): Bun.WebSocketOptions | undefined => {
	const proxy = init?.proxy;
	const tls = init?.tls;

	if (headers === undefined && proxy === undefined && tls === undefined) {
		return undefined;
	}

	const options: Record<string, unknown> = {};

	if (headers !== undefined) {
		options.headers = headers;
	}

	if (protocols !== undefined) {
		options.protocols = protocols;
	}

	if (proxy !== undefined) {
		options.proxy = proxy;
	}

	if (tls !== undefined) {
		options.tls = tls;
	}

	return options;
};

export const connectSocket = (
	socket: AnyClientSocket,
	url: string,
	headers: RequestInit["headers"],
	call: SocketCallOptions | undefined,
	init: ConnectInit | undefined,
	browser = typeof Bun === "undefined",
): void => {
	const instance = socket as SocketInstance;

	if (instance.closed) {
		failSocket(socket);

		return;
	}

	if (browser && call?.headers !== undefined) {
		throw new TypeError("a browser WebSocket cannot send headers");
	}

	const protocols = call?.protocols;
	const options = browser
		? undefined
		: socketOptions(headers, protocols, init);
	const raw =
		options === undefined
			? new WebSocket(url, protocols)
			: new WebSocket(url, options);

	raw.binaryType = "arraybuffer";
	raw.onopen = (event): void => {
		socket.onopen?.(event);
	};
	raw.onerror = (event): void => {
		socket.onerror?.(event);
	};
	raw.onclose = (event): void => {
		socket.onclose?.(event);
	};
	raw.onmessage = (event: MessageEvent<ArrayBuffer | string>): void => {
		const data = decodeMessage(event.data);

		if (data === INVALID_MESSAGE) {
			socket.onerror?.(
				errorEvent(new TypeError("a socket message is not JSON")),
			);
			// a browser close() accepts only 1000 or 3000-4999, so the reason carries what the server's 1007 says
			raw.close(1000, "invalid message");

			return;
		}

		socket.onmessage?.(new MessageEvent("message", { data }));
	};
	instance.raw = raw;
};

ClientSocket.prototype.close = function (
	this: SocketInstance,
	code?: number,
	reason?: string,
): void {
	if (this.raw === undefined) {
		this.closed = true;

		return;
	}

	this.raw.close(code, reason);
};

ClientSocket.prototype.send = function (
	this: SocketInstance,
	message: unknown,
): void {
	if (this.raw === undefined) {
		throw new DOMException(
			"the socket is not open yet",
			"InvalidStateError",
		);
	}

	this.raw.send(encodeMessage(message) as Bun.BlobOrStringOrBuffer);
};

Object.defineProperties(ClientSocket.prototype, {
	protocol: {
		get(this: SocketInstance): string {
			return this.raw === undefined ? "" : this.raw.protocol;
		},
	},
	readyState: {
		get(this: SocketInstance): number {
			if (this.raw !== undefined) {
				return this.raw.readyState;
			}

			return this.closed ? CLOSED : CONNECTING;
		},
	},
});
