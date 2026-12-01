import { describe, expect, it } from "bun:test";

import {
	decodeMessage,
	INVALID_MESSAGE,
} from "@/utils/websockets/decode-message";

import { createBuffer } from "../../helpers/create-buffer";

describe("decodeMessage", () => {
	it.each([
		["an object", '{"a":1,"b":[true,null]}', { a: 1, b: [true, null] }],
		["an array", "[1,2,3]", [1, 2, 3]],
		["a number", "42", 42],
		["a quoted string", '"hi"', "hi"],
		["null", "null", null],
		["true", "true", true],
	] as const)("should parse %s from text", (_, message, expected) => {
		expect(decodeMessage(message)).toEqual(expected);
	});

	it.each([
		["unquoted text", "hi"],
		["empty text", ""],
		["truncated JSON", "{"],
		["undefined", "undefined"],
	])("should return INVALID_MESSAGE for %s", (_, message) => {
		expect(decodeMessage(message)).toBe(INVALID_MESSAGE);
	});

	it.each([
		["a Uint8Array", new Uint8Array([1, 2, 3])],
		["a Buffer", Buffer.from([1, 2, 3])],
	])("should return %s as the same instance", (_, message) => {
		expect(decodeMessage(message)).toBe(message);
	});

	it("should view an ArrayBuffer as a Uint8Array without copying", () => {
		const buffer = createBuffer();
		const decoded = decodeMessage(buffer) as Uint8Array;

		expect(decoded.constructor).toBe(Uint8Array);
		expect(decoded.buffer).toBe(buffer);
		expect(decoded).toEqual(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
	});

	it.each([
		["a DataView", new DataView(createBuffer(), 2, 4)],
		["a Uint16Array", new Uint16Array(createBuffer(), 2, 2)],
	])(
		"should view the bytes of %s as a Uint8Array without copying",
		(_, message) => {
			const decoded = decodeMessage(message) as Uint8Array;

			expect(decoded.constructor).toBe(Uint8Array);
			expect(decoded.buffer).toBe(message.buffer);
			expect(decoded.byteOffset).toBe(message.byteOffset);
			expect(decoded.byteLength).toBe(message.byteLength);
			expect(decoded).toEqual(new Uint8Array([2, 3, 4, 5]));
		},
	);
});
