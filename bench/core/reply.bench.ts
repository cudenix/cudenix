import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	patch,
	type Replacement,
	runBench,
	sourceOf,
} from "../harness";

type Factories = Readonly<Record<string, Factory>>;

type Factory = (content: unknown) => unknown;

type Subject = (name: string) => Factories;

const FILES = ["src/core/reply.ts"];

const FACTORIES = `{
	"fail default": (content) => fail(content),
	"fail status": (content) => fail(content, { status: 401 }),
	"ok empty": (content) => ok(content),
	"ok object": (content) => ok(content),
	"ok response": (content) => ok(content),
	"ok status": (content) => ok(content, { status: 201 }),
	"ok string": (content) => ok(content),
}`;

const subject = (
	root: string,
	copy: string,
	replacements: readonly Replacement[] = [],
): Subject => {
	const source = patch(sourceOf(root, FILES, FACTORIES), replacements);

	return instancesOf(source, copy);
};

const variant = (
	name: string,
	replacements: readonly Replacement[],
): BenchVariant<Subject> => ({
	decided: true,
	load: (root, copy) => subject(root, copy, replacements),
	name,
});

const list = (
	count: number,
	make: (i: number) => unknown,
): BenchScenario<unknown>["inputs"] => {
	const inputs = Array.from({ length: count }, (_, i) => make(i));

	return () => inputs;
};

const missing: unknown = JSON.parse("null");

const user = (i: number): Record<string, unknown> => ({
	email: `cliente${i}@ejemplo.com`,
	id: `u_${i}`,
	roles: ["customer"],
});

await runBench<Subject, unknown>({
	normalize: (output, scenario, name) => {
		const { content, status, success } = output as {
			content: unknown;
			status: number;
			success: boolean;
		};

		return {
			content: content instanceof Response ? content.status : content,
			// The base answers 200 for an empty ok; 204 is the intended change.
			status:
				name === "base" && scenario.name === "ok empty" ? 204 : status,
			success,
		};
	},
	scenarios: [
		{ inputs: list(2048, user), name: "ok object" },
		{
			inputs: list(2048, (i) => `pedido UY-${3008 + i}`),
			name: "ok string",
		},
		{
			inputs: list(2048, (i) => (i % 2 === 0 ? missing : undefined)),
			name: "ok empty",
		},
		{ inputs: list(2048, user), name: "ok status" },
		{
			inputs: list(2048, (i) => new Response(`pedido ${i}`)),
			name: "ok response",
		},
		{
			inputs: list(2048, (i) => `campo ${i} inválido`),
			name: "fail default",
		},
		{ inputs: list(2048, () => undefined), name: "fail status" },
	],
	target: (create, scenario) => create(scenario.name)[scenario.name],
	title: "reply",
	variants: [
		{ load: (root, copy) => subject(root, copy), name: "current" },
		variant("loose null check", [
			["content === void 0 || content === null", "content == null"],
		]),
		variant("no network error check", [
			[
				'  if (status === 0)\n    throw TypeError("a route returned Response.error(), which has no status");\n',
				"",
			],
		]),
		variant("no response check", [
			[
				"  if (content instanceof Response)\n    return withResponse(content);\n",
				"",
			],
		]),
	],
});
