import { describe, expect, it } from "bun:test";

import { decodeMessage } from "@/utils/websockets/decode-message";
import { encodeMessage } from "@/utils/websockets/encode-message";

import { createBuffer } from "../../helpers/create-buffer";

const roundTrip = (message: unknown): unknown =>
	decodeMessage(
		encodeMessage(message) as ArrayBuffer | ArrayBufferView | string,
	);

describe("encodeMessage", () => {
	it.each([
		["an object", { a: 1, b: [true, null] }, '{"a":1,"b":[true,null]}'],
		["an array", [1, "a"], '[1,"a"]'],
		["a string", "hi", '"hi"'],
		["a number", 42, "42"],
		["a boolean", false, "false"],
		["null", null, "null"],
		["undefined", undefined, "null"],
		["a Date", new Date(0), '"1970-01-01T00:00:00.000Z"'],
		[
			"an object with its own toJSON",
			{ toJSON: (): unknown => ({ x: 1 }) },
			'{"x":1}',
		],
	])("should encode %s as JSON", (_, message, expected) => {
		expect(encodeMessage(message)).toBe(expected);
	});

	it.each([
		["a Uint8Array", new Uint8Array([1, 2])],
		["an ArrayBuffer", new ArrayBuffer(2)],
		["a DataView", new DataView(new ArrayBuffer(2))],
		["a Blob", new Blob(["hi"])],
	])("should return %s as the same instance", (_, message) => {
		expect(encodeMessage(message)).toBe(message);
	});

	it("should throw a TypeError for a bigint", () => {
		expect(() => encodeMessage(1n)).toThrow(TypeError);
	});

	it.each([
		["an object", { a: 1, b: [true, null] }],
		["an array", [1, "a"]],
		["a string", "hi"],
		["a number", 42],
		["a boolean", false],
		["null", null],
	])("should round-trip %s through decodeMessage", (_, message) => {
		expect(roundTrip(message)).toEqual(message);
	});

	it.each([
		["a Uint8Array", new Uint8Array(createBuffer(), 2, 4)],
		["an ArrayBuffer", createBuffer().slice(2, 6)],
		["a DataView", new DataView(createBuffer(), 2, 4)],
	])("should round-trip the bytes of %s as a Uint8Array", (_, message) => {
		const decoded = roundTrip(message) as Uint8Array;

		expect(decoded.constructor).toBe(Uint8Array);
		expect(decoded).toEqual(new Uint8Array([2, 3, 4, 5]));
	});
});
