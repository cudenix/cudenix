import { type BenchScenario, instantiate, runBench } from "../harness";

interface Accessor {
	readonly get: string;
	readonly name: string;
	readonly set: string;
}

type Form = "class" | "class declare" | "current" | "literal";

type Scenarios = Readonly<Record<string, (input: unknown) => unknown>>;

interface Shape {
	readonly accessors: readonly Accessor[];
	readonly body: string;
	readonly fields: readonly string[];
	readonly name: string;
	readonly parameters: string;
}

const BATCH = 1024;

const COLD_REQUESTS = 16;

const SHAPES: readonly Shape[] = [
	{
		accessors: [
			{
				get: "this.stagedCookies ??= new Bun.CookieMap(); return this.stagedCookies;",
				name: "cookies",
				set: "this.stagedCookies = value;",
			},
			{
				get: "this.stagedHeaders ??= new Headers(); return this.stagedHeaders;",
				name: "headers",
				set: "this.stagedHeaders = value;",
			},
		],
		body: "this.content = undefined; this.owned = undefined; this.raw = raw; this.stagedCookies = undefined; this.stagedHeaders = undefined;",
		fields: ["content", "owned", "raw", "stagedCookies", "stagedHeaders"],
		name: "ContextResponse",
		parameters: "raw",
	},
	{
		accessors: [],
		body: "this.request = { body: undefined, cookies: undefined, headers: undefined, params, query: undefined, raw }; this.response = new ContextResponse(raw); this.route = route; this.server = server; this.store = Object.create(null);",
		fields: ["request", "response", "route", "server", "store"],
		name: "Context",
		parameters: "raw, params, route, server",
	},
	{
		accessors: [],
		body: "this.content = content; this.status = status; this.success = success;",
		fields: ["content", "status", "success"],
		name: "Reply",
		parameters: "content, { status, success }",
	},
];

const OPERATIONS = `
const PARAMS = { id: "1" };
const ROUTE = "/users/:id";
const SERVER = {};
const COOKIES = new Bun.CookieMap();
const HEADERS = new Headers();
const REQUEST = new Request("http://localhost/");
const RESPONSES = [];
const ok = (content, options) => new Reply(content, { status: options?.status ?? 200, success: true });
const fail = (content, options) => new Reply(content, { status: options?.status ?? 400, success: false });

const OPS = {
	"context new": (raw) => new Context(raw, PARAMS, ROUTE, SERVER),
	"reply fail check": (content) => {
		const reply = fail(content);
		return reply instanceof Reply && reply.success === false ? reply : undefined;
	},
	"reply ok": (content) => ok(content),
	"request cycle": (raw) => {
		const context = new Context(raw, PARAMS, ROUTE, SERVER);
		context.response.headers.set("x-request-id", "1");
		context.response.content = ok(context.request.params);
		const { content } = context.response;
		return content instanceof Reply && content.success ? context : undefined;
	},
	"response accessors": (index) => {
		const response = (RESPONSES[index] ??= new ContextResponse(REQUEST));
		response.cookies = COOKIES;
		response.headers = HEADERS;
		return response.cookies === COOKIES && response.headers === HEADERS;
	},
	"response lazy headers": (raw) => new ContextResponse(raw).headers,
	"response new": (raw) => new ContextResponse(raw),
};
`;

const render = (shape: Shape, form: Form): string => {
	if (form === "literal" && shape.accessors.length > 0) {
		const accessors = shape.accessors
			.map(
				(accessor) =>
					`\tget ${accessor.name}() { ${accessor.get} },\n\tset ${accessor.name}(value) { ${accessor.set} },\n`,
			)
			.join("");

		return `const ${shape.name} = function (${shape.parameters}) { ${shape.body} };\n${shape.name}.prototype = {\n\tconstructor: ${shape.name},\n${accessors}};\n`;
	}

	if (form === "current" || form === "literal") {
		const accessors = shape.accessors
			.map(
				(accessor) =>
					`\t${accessor.name}: {\n\t\tget() { ${accessor.get} },\n\t\tset(value) { ${accessor.set} },\n\t},\n`,
			)
			.join("");

		return `const ${shape.name} = function (${shape.parameters}) { ${shape.body} };\n${accessors === "" ? "" : `Object.defineProperties(${shape.name}.prototype, {\n${accessors}});\n`}`;
	}

	const fields =
		form === "class"
			? shape.fields.map((field) => `\t${field};\n`).join("")
			: "";
	const accessors = shape.accessors
		.map(
			(accessor) =>
				`\tget ${accessor.name}() { ${accessor.get} }\n\tset ${accessor.name}(value) { ${accessor.set} }\n`,
		)
		.join("");

	return `class ${shape.name} {\n${fields}\tconstructor(${shape.parameters}) { ${shape.body} }\n${accessors}}\n`;
};

const exposing = (operations: string): string =>
	`${operations}
return OPS;
`;

const cached = (
	name: string,
	create: (index: number) => unknown,
): BenchScenario<unknown> => {
	let inputs: undefined | unknown[];

	return {
		inputs: (): readonly unknown[] => {
			if (inputs === undefined) {
				inputs = [];

				for (let index = 0; index < BATCH; index++) {
					inputs.push(create(index));
				}
			}

			return inputs;
		},
		name,
	};
};

const createRequest = (index: number): Request =>
	new Request(`http://localhost/users/${index}`);

const createContent = (index: number): { id: number } => ({ id: index });

const SCENARIOS: readonly BenchScenario<unknown>[] = [
	cached("context new", createRequest),
	cached("response new", createRequest),
	cached("response lazy headers", createRequest),
	cached("response accessors", (index) => index),
	cached("reply ok", createContent),
	cached("reply fail check", createContent),
	cached("request cycle", createRequest),
];

const sourceFor = (form: Form): string =>
	exposing(SHAPES.map((shape) => render(shape, form)).join("") + OPERATIONS);

const SOURCES: Readonly<Record<Form, string>> = {
	class: sourceFor("class"),
	"class declare": sourceFor("class declare"),
	current: sourceFor("current"),
	literal: sourceFor("literal"),
};

const describe = (output: unknown): unknown => {
	if (output instanceof Headers) {
		return [...output];
	}

	if (
		output instanceof Request ||
		typeof output !== "object" ||
		output === null
	) {
		return output;
	}

	return Object.entries(output as Readonly<Record<string, unknown>>).map(
		([key, value]) => [key, describe(value)],
	);
};

const variant = (
	form: Form,
): {
	load: (root: string, copy: string) => Scenarios;
	readonly name: Form;
} => ({
	load: (_root, copy) => instantiate(SOURCES[form], copy) as Scenarios,
	name: form,
});

await runBench<Scenarios, unknown>({
	cold: async (load) => {
		const requests: Request[] = [];
		const sink: unknown[] = [];

		for (let index = 0; index < COLD_REQUESTS; index++) {
			requests.push(createRequest(index));
		}

		const start = Bun.nanoseconds();
		const scenarios = await load();
		const defined = Bun.nanoseconds();
		const cycle = scenarios["request cycle"]!;

		for (const request of requests) {
			sink.push(cycle(request));
		}

		const end = Bun.nanoseconds();

		if (sink.length !== COLD_REQUESTS) {
			throw new Error("cold requests did not run");
		}

		return {
			define: (defined - start) / 1e6,
			"first requests": (end - defined) / 1e6,
			total: (end - start) / 1e6,
		};
	},
	coldFingerprint: (scenarios) =>
		Bun.inspect(describe(scenarios["request cycle"]!(createRequest(0)))),
	modes: ["hot", "cold"],
	normalize: describe,
	scenarios: SCENARIOS,
	target: (subject, scenario) => subject[scenario.name],
	title: "prototype vs class",
	variants: [
		variant("current"),
		variant("class"),
		variant("class declare"),
		variant("literal"),
	],
});
