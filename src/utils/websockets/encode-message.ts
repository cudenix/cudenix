export const encodeMessage = (
	message: unknown,
): ArrayBuffer | ArrayBufferView | Blob | string =>
	ArrayBuffer.isView(message) ||
	message instanceof ArrayBuffer ||
	message instanceof Blob
		? message
		: (JSON.stringify(message) ?? "null");
