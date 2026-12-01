import {
	type BenchScenario,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

type Encode = (message: unknown) => unknown;

type Subject = (name: string) => Encode;

const FILE = "src/utils/websockets/encode-message.ts";
const BATCH = 256;
const BINARY_BATCH = 4096;

const messages = (
	count: number,
	make: (i: number) => unknown,
): BenchScenario<unknown>["inputs"] => {
	const list = Array.from({ length: count }, (_, i) => make(i));

	return () => list;
};

await runBench<Subject, unknown>({
	scenarios: [
		{
			inputs: messages(BATCH, (i) => ({
				room: "general",
				seq: i,
				text: `hola ${i}, ¿llegó el pedido?`,
				type: "chat",
			})),
			name: "object",
		},
		{
			inputs: messages(BATCH, (i) => `pedido UY-${3008 + i}`),
			name: "string",
		},
		{
			inputs: messages(BINARY_BATCH, (i) =>
				new Uint8Array(64).fill(i % 256),
			),
			name: "bytes",
		},
		{
			inputs: messages(BINARY_BATCH, () => new ArrayBuffer(64)),
			name: "ArrayBuffer",
		},
		{
			inputs: messages(BINARY_BATCH, () => undefined),
			name: "unserializable",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "encodeMessage",
	variants: [
		{
			load: (root, copy) => {
				const source = sourceOf(root, FILE, "encodeMessage");

				return instancesOf(source, copy);
			},
			name: "current",
		},
	],
});
