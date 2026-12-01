import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

type Decode = (message: Message) => unknown;

type Message = ArrayBuffer | string | Uint8Array;

interface Scenario extends BenchScenario<Message> {
	readonly isArrayBuffer: boolean;
}

interface Subject {
	create: (this: void, name: string) => Decode;
	readonly isPassthrough: boolean;
}

const FILE = "src/utils/websockets/decode-message.ts";
const BATCH = 256;
const BINARY_BATCH = 4096;
const PASSTHROUGH =
	'(message) => typeof message === "string" ? decodeMessage(message) : message';

const variant = (
	name: string,
	exportName: string,
	isPassthrough = false,
): BenchVariant<Subject> => ({
	load: (root, copy) => {
		const source = sourceOf(root, FILE, exportName);

		return { create: instancesOf(source, copy), isPassthrough };
	},
	name,
});

const scenario = (
	name: string,
	count: number,
	make: (i: number) => Message,
	isArrayBuffer = false,
): Scenario => {
	const list = Array.from({ length: count }, (_, i) => make(i));

	return { inputs: () => list, isArrayBuffer, name };
};

await runBench<Subject, Message>({
	normalize: (output) =>
		typeof output === "symbol" ? output.description : output,
	scenarios: [
		scenario("JSON text", BATCH, (i) =>
			JSON.stringify({
				room: "general",
				seq: i,
				text: `hola ${i}, ¿llegó el pedido?`,
				type: "chat",
			}),
		),
		scenario("invalid text", BATCH, (i) =>
			i % 2 === 0 ? `hola ${i}` : `{"seq":${i}`,
		),
		scenario("Buffer", BINARY_BATCH, (i) => Buffer.alloc(64, i % 256)),
		scenario("ArrayBuffer", BINARY_BATCH, () => new ArrayBuffer(64), true),
	],
	target: (subject, current) =>
		subject.isPassthrough && (current as Scenario).isArrayBuffer
			? undefined
			: subject.create(current.name),
	title: "decodeMessage",
	variants: [
		variant("current", "decodeMessage"),
		variant("binary passthrough", PASSTHROUGH, true),
	],
});
