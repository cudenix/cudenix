import type { JsonifyElement } from "@/utils/types/jsonify";

export type SocketContent<Message> = Message extends
	| ArrayBuffer
	| ArrayBufferView
	| Blob
	? Uint8Array<ArrayBuffer>
	: JsonifyElement<Message>;
