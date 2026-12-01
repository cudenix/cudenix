import type { Context, StagedResponse } from "@/core/context";
import { logError } from "@/core/guard";
import { type AnyOk, ok } from "@/core/reply";
import type { ValidatorRequest } from "@/core/validator";
import { normalizeIssues } from "@/utils/schemas/normalize-issues";
import { readStandard } from "@/utils/schemas/read-standard";
import type { SuccessStatus } from "@/utils/types/http-status";
import type { MaybePromise } from "@/utils/types/maybe-promise";
import type { SchemaInput, SchemaOutput } from "@/utils/types/schema-io";
import type { StandardSchemaV1 } from "@/utils/types/standard-schema";
import {
	decodeMessage,
	INVALID_MESSAGE,
} from "@/utils/websockets/decode-message";
import { encodeMessage } from "@/utils/websockets/encode-message";

export type AnySocketDefinition = SocketDefinition<any, any, any, any>;

export interface Socket<Outgoing, Data, Received = Outgoing> {
	close: (code?: number, reason?: string) => void;
	cork: <Return>(
		callback: (socket: Socket<Outgoing, Data, Received>) => Return,
	) => Return;
	readonly data: Data;
	getBufferedAmount: () => number;
	isSubscribed: (topic: Topic<unknown, unknown>) => boolean;
	publish: <Input>(
		topic: Topic<Input, unknown>,
		message: NoInfer<Input>,
		compress?: boolean,
	) => number;
	readonly raw: Bun.ServerWebSocket<unknown>;
	send: (message: Outgoing, compress?: boolean) => number;
	subscribe: (topic: Topic<unknown, Received>) => boolean;
	readonly subscriptions: string[];
	terminate: () => void;
	unsubscribe: (topic: Topic<unknown, unknown>) => boolean;
}

export interface SocketDefinition<
	Incoming extends StandardSchemaV1 | undefined,
	Outgoing extends StandardSchemaV1 | undefined,
	Stores extends Record<PropertyKey, unknown>,
	Validators,
	Handle = Socket<
		SchemaInput<Outgoing>,
		SocketData<Stores, Validators>,
		SchemaOutput<Outgoing>
	>,
> {
	close?:
		| ((
				this: void,
				socket: Handle,
				code: number,
				reason: string,
		  ) => unknown)
		| undefined;
	drain?: ((this: void, socket: Handle) => unknown) | undefined;
	incoming?: Incoming;
	message?:
		| ((
				this: void,
				socket: Handle,
				message: SchemaOutput<Incoming>,
		  ) => unknown)
		| undefined;
	open?: ((this: void, socket: Handle) => unknown) | undefined;
	outgoing?: Outgoing;
}

export type SocketHandlers = Pick<
	Bun.WebSocketHandler<ServerSocket>,
	"close" | "drain" | "message" | "open"
>;

export interface SocketMessages<Incoming, Outgoing> {
	readonly incoming: Incoming;
	readonly outgoing: Outgoing;
}

export interface SocketRoute {
	readonly close: AnySocketDefinition["close"];
	readonly drain: AnySocketDefinition["drain"];
	readonly incoming: StandardSchemaV1.Props | undefined;
	readonly message: AnySocketDefinition["message"];
	readonly open: AnySocketDefinition["open"];
	readonly outgoing: StandardSchemaV1.Props | undefined;
	readonly subject: string;
}

export type SocketServerOptions = {
	[
		Key in
			| "backpressureLimit"
			| "closeOnBackpressureLimit"
			| "idleTimeout"
			| "maxPayloadLength"
			| "perMessageDeflate"
			| "publishToSelf"
			| "sendPings"
	]?: Bun.WebSocketHandler<unknown>[Key] | undefined;
};

export interface Topic<Input, Output = Input> {
	readonly name: string;
	readonly schema:
		| {
				readonly "~standard": {
					readonly types?:
						| { readonly input: Input; readonly output: Output }
						| undefined;
					validate: (value: unknown) => unknown;
				};
		  }
		| undefined;
}

interface ServerSocket extends Socket<unknown, ServerSocketData> {
	data: ServerSocketData;
	raw: Bun.ServerWebSocket<ServerSocket>;
	route: SocketRoute;
}

interface ServerSocketConstructor {
	new (data: ServerSocketData, route: SocketRoute): ServerSocket;
	prototype: ServerSocket;
}

type ServerSocketData = SocketData<
	Record<PropertyKey, unknown>,
	Partial<Omit<ValidatorRequest, "body">>
>;

type UpgradeContext = Context<
	Record<PropertyKey, unknown>,
	Partial<ValidatorRequest>
>;

const STATE_OPEN = 1;

const INVALID_MESSAGE_CODE = 1007;

const INTERNAL_ERROR_CODE = 1011;

const MAX_REASON_BYTES = 123;

// a UTF-16 code unit takes at most 3 UTF-8 bytes, so a shorter reason always fits
const SAFE_REASON_LENGTH = MAX_REASON_BYTES / 3;

interface SocketData<Stores extends Record<PropertyKey, unknown>, Validators> {
	readonly request: Validators;
	readonly store: Stores;
}

export const UPGRADE: AnyOk = ok(undefined, {
	status: 101 as number as SuccessStatus,
});

export const bindSocket = (
	definition: AnySocketDefinition,
	name: string,
): SocketRoute => {
	const { close, drain, message, open } = definition;

	return {
		close,
		drain,
		incoming: readStandard(definition.incoming),
		message,
		open,
		outgoing: readStandard(definition.outgoing),
		subject: `"${name}"`,
	};
};

type Subject = string | Topic<unknown, unknown>;

const describe = (subject: Subject): string =>
	typeof subject === "string" ? subject : `topic "${subject.name}"`;

const syncResult = (
	result: MaybePromise<StandardSchemaV1.Result<unknown>>,
	direction: string,
	subject: Subject,
): StandardSchemaV1.Result<unknown> => {
	if (!(result instanceof Promise)) {
		return result;
	}

	if (Bun.peek.status(result) === "fulfilled") {
		return Bun.peek(result) as StandardSchemaV1.Result<unknown>;
	}

	result.catch(() => undefined);

	throw new TypeError(
		`${direction} schema of ${describe(subject)} must validate synchronously`,
	);
};

const encodeWith = (
	standard: StandardSchemaV1.Props | undefined,
	message: unknown,
	subject: Subject,
): Blob | Bun.BufferSource | string => {
	if (standard === undefined) {
		return encodeMessage(message) as Blob | Bun.BufferSource | string;
	}

	const result = syncResult(standard.validate(message), "outgoing", subject);

	if (result.issues !== undefined) {
		throw new Error(
			`outgoing message of ${describe(subject)} does not match its schema`,
			{ cause: normalizeIssues(result.issues) },
		);
	}

	return encodeMessage(result.value) as Blob | Bun.BufferSource | string;
};

const report = (socket: ServerSocket, error: unknown): void => {
	logError(error);

	if (socket.raw.readyState === STATE_OPEN) {
		socket.raw.close(INTERNAL_ERROR_CODE, "internal error");
	}
};

const reporter =
	(socket: ServerSocket) =>
	(error: unknown): void => {
		report(socket, error);
	};

const settle = (socket: ServerSocket, returned: unknown): void => {
	if (returned instanceof Promise) {
		returned.catch(reporter(socket));
	}
};

const refuse = (socket: ServerSocket): void => {
	if (socket.raw.readyState === STATE_OPEN) {
		socket.raw.close(INVALID_MESSAGE_CODE, "invalid message");
	}
};

const receive = (
	socket: ServerSocket,
	message: string | Uint8Array,
	handler: NonNullable<SocketRoute["message"]>,
): void => {
	const decoded = decodeMessage(message);

	if (decoded === INVALID_MESSAGE) {
		refuse(socket);

		return;
	}

	const { incoming, subject } = socket.route;

	if (incoming === undefined) {
		settle(socket, handler(socket, decoded));

		return;
	}

	const result = syncResult(incoming.validate(decoded), "incoming", subject);

	if (result.issues === undefined) {
		settle(socket, handler(socket, result.value));
	} else {
		refuse(socket);
	}
};

const isCloseCode = (code: number): boolean =>
	Number.isInteger(code) &&
	((code >= 1000 && code <= 1003) ||
		(code >= 1007 && code <= 1014) ||
		(code >= 3000 && code <= 4999));

const ServerSocket = function (
	this: ServerSocket,
	data: ServerSocketData,
	route: SocketRoute,
) {
	this.data = data;
	this.raw = undefined as unknown as ServerSocket["raw"];
	this.route = route;
} as unknown as ServerSocketConstructor;

Object.defineProperties(ServerSocket.prototype, {
	close: {
		value(this: ServerSocket, code?: number, reason?: string): void {
			if (code !== undefined && !isCloseCode(code)) {
				throw new RangeError(`invalid close code ${code}`);
			}

			if (
				reason !== undefined &&
				reason.length > SAFE_REASON_LENGTH &&
				Buffer.byteLength(reason) > MAX_REASON_BYTES
			) {
				throw new RangeError(
					`a close reason cannot exceed ${MAX_REASON_BYTES} bytes`,
				);
			}

			this.raw.close(code, reason);
		},
	},
	cork: {
		value<Return>(
			this: ServerSocket,
			task: (socket: ServerSocket) => Return,
		): Return {
			return this.raw.cork(() => task(this));
		},
	},
	getBufferedAmount: {
		value(this: ServerSocket): number {
			return this.raw.getBufferedAmount();
		},
	},
	isSubscribed: {
		value(this: ServerSocket, topic: Topic<unknown, unknown>): boolean {
			return this.raw.isSubscribed(topic.name);
		},
	},
	publish: {
		value(
			this: ServerSocket,
			topic: Topic<unknown, unknown>,
			message: unknown,
			compress?: boolean,
		): number {
			return this.raw.publish(
				topic.name,
				encodeWith(
					topic.schema?.["~standard"] as
						| StandardSchemaV1.Props
						| undefined,
					message,
					topic,
				),
				compress,
			);
		},
	},
	send: {
		value(
			this: ServerSocket,
			message: unknown,
			compress?: boolean,
		): number {
			const { outgoing, subject } = this.route;

			return this.raw.send(
				encodeWith(outgoing, message, subject),
				compress,
			);
		},
	},
	subscribe: {
		value(this: ServerSocket, topic: Topic<unknown, unknown>): boolean {
			return this.raw.subscribe(topic.name);
		},
	},
	subscriptions: {
		get(this: ServerSocket): string[] {
			return this.raw.subscriptions;
		},
	},
	terminate: {
		value(this: ServerSocket): void {
			this.raw.terminate();
		},
	},
	unsubscribe: {
		value(this: ServerSocket, topic: Topic<unknown, unknown>): boolean {
			return this.raw.unsubscribe(topic.name);
		},
	},
});

const upgradeHeaders = (staged: StagedResponse): Headers | undefined => {
	const { stagedCookies, stagedHeaders } = staged;

	if (stagedCookies === undefined && stagedHeaders === undefined) {
		return undefined;
	}

	const headers = new Headers();

	if (stagedHeaders !== undefined) {
		const { fieldNames, fieldValues } = stagedHeaders;

		for (let i = 0; i < fieldNames.length; i++) {
			headers.append(fieldNames[i]!, fieldValues[i]!);
		}
	}

	if (stagedCookies !== undefined) {
		const cookies = stagedCookies.toSetCookieHeaders();

		for (let i = 0; i < cookies.length; i++) {
			headers.append("set-cookie", cookies[i]!);
		}
	}

	return headers;
};

export const upgradeSocket = (
	context: UpgradeContext,
	route: SocketRoute,
): boolean => {
	const { cookies, headers, params, query } = context.request;

	return context.server!.upgrade((context.response as StagedResponse).raw, {
		data: new ServerSocket(
			{
				request: { cookies, headers, params, query },
				store: context.store,
			},
			route,
		),
		// bun-types leaves undefined out of the upgrade headers, though Bun reads an undefined field as left out
		headers: upgradeHeaders(context.response as StagedResponse)!,
	});
};

export const SOCKET_HANDLERS: SocketHandlers = {
	close(raw, code, reason): void {
		const socket = raw.data;

		if (!(socket instanceof ServerSocket)) {
			return;
		}

		const { close } = socket.route;

		if (close === undefined) {
			return;
		}

		try {
			const returned = close(socket, code, reason);

			if (returned instanceof Promise) {
				returned.catch(logError);
			}
		} catch (error) {
			logError(error);
		}
	},
	drain(raw): void {
		const socket = raw.data;
		const { drain } = socket.route;

		if (drain === undefined) {
			return;
		}

		try {
			settle(socket, drain(socket));
		} catch (error) {
			report(socket, error);
		}
	},
	message(raw, message): void {
		const socket = raw.data;
		const handler = socket.route.message;

		if (handler === undefined) {
			return;
		}

		try {
			receive(socket, message, handler);
		} catch (error) {
			report(socket, error);
		}
	},
	open(raw): void {
		const socket = raw.data;

		// a handler can upgrade with context.server on its own, past every ws() route
		if (!(socket instanceof ServerSocket)) {
			logError(
				new Error(
					"a websocket was upgraded outside a ws() route: upgrade it from a ws() route of the app",
				),
			);
			raw.close(INTERNAL_ERROR_CODE, "internal error");

			return;
		}

		const { open } = socket.route;

		socket.raw = raw;
		raw.binaryType = "uint8array";

		if (open === undefined) {
			return;
		}

		try {
			settle(socket, open(socket));
		} catch (error) {
			report(socket, error);
		}
	},
};

export function publish<Input>(
	server: Bun.Server<unknown> | undefined,
	topic: Topic<Input, unknown>,
	message: NoInfer<Input>,
	compress?: boolean,
): number {
	const encoded = encodeWith(
		topic.schema?.["~standard"] as StandardSchemaV1.Props | undefined,
		message,
		topic,
	);

	return server === undefined
		? 0
		: server.publish(topic.name, encoded, compress);
}

export function topic(name: string): Topic<unknown>;
export function topic<Input, Output = Input>(
	name: string,
	schema: NonNullable<Topic<Input, Output>["schema"]>,
): Topic<Input, Output>;
export function topic(
	name: string,
	schema?: Topic<unknown>["schema"],
): Topic<unknown> {
	return { name, schema };
}
