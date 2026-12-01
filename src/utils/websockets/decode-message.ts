export const INVALID_MESSAGE: unique symbol = Symbol("invalid message");

export const decodeMessage = (
	message: ArrayBuffer | ArrayBufferView | string,
): unknown => {
	if (typeof message === "string") {
		try {
			return JSON.parse(message);
		} catch {
			return INVALID_MESSAGE;
		}
	}

	if (message instanceof Uint8Array) {
		return message;
	}

	return ArrayBuffer.isView(message)
		? new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
		: new Uint8Array(message);
};
