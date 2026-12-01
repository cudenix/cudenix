import { afterAll, describe, expect, expectTypeOf, it } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { $ } from "bun";

import type { Context as CoreContext } from "@/core/context";
import { Cudenix } from "@/core/cudenix";
import { Module as CoreModule } from "@/core/module";
import { fail, ok } from "@/core/reply";
import type { MergeRoutes as RouteMergeRoutes } from "@/core/route";
import type { Socket as CoreSocket, Topic as CoreTopic } from "@/core/socket";
import { client, routeUrl } from "@/ecosystem/client/client";
import { compress } from "@/ecosystem/plugins/compress/compress";
import { cors } from "@/ecosystem/plugins/cors/cors";
import type * as Entry from "@/index";
import type {
	AnyModule,
	Context,
	ErrorStatus,
	ExtractUrlParams,
	HttpMethod,
	ListenOptions,
	MergeRoutes,
	MiddlewareFn,
	Module,
	Next,
	Prettify,
	Socket,
	SocketMessages,
	SocketServerOptions,
	SSEFrame,
	SSEStream,
	SuccessStatus,
	Topic,
	ValidationFail,
	ValidationIssue,
} from "@/index";

import { buildPatched, stageBuild } from "./helpers/build-patched";
import { schema } from "./helpers/schema";

interface Declaration {
	readonly body: string;
	readonly exported: boolean;
	readonly kind: string;
}

interface DeclarationFile {
	readonly declarations: Map<string, Declaration>;
	readonly links: Map<string, Link>;
	readonly reExports: Map<string, Link>;
}

type Empty = NonNullable<unknown>;

interface Link {
	readonly file: string;
	readonly name: string;
	readonly typeOnly: boolean;
}

type Meaning = "type" | "value";

interface Target {
	readonly file: string;
	readonly meaning: Meaning;
	readonly name: string;
}

const ROOT = path.resolve(import.meta.dir, "..");
const MEANINGS: Readonly<Record<string, readonly Meaning[]>> = {
	class: ["type", "value"],
	const: ["value"],
	enum: ["type", "value"],
	function: ["value"],
	interface: ["type"],
	namespace: ["type", "value"],
	type: ["type"],
};
const STATEMENT = /^(?:export |import |type |interface |declare )/u;
const DECLARATION =
	/^(?<exported>export )?(?:declare )?(?<kind>type|interface|class|const|function|namespace|enum)\s+(?<name>[A-Za-z_$][\w$]*)/u;
const SPECIFIERS =
	/^(?<verb>import|export)\s+(?<typeOnly>type\s+)?\{(?<names>[^}]*)\}\s+from\s+"(?<from>[^"]+)"/su;
const GENERIC_MEMBER = /^ {4}(?:readonly )?(?:new\s*)?(?:[\w"~$-]+\??:\s*)?</u;
const COMPUTED_KEY = /^ {4}(?:readonly )?\[[A-Za-z_$][\w$]*\]/u;
const ANNOTATION =
	/(?:^[\t ]*|[(,][\t ]*)(?:readonly\s+)?(?:\.\.\.)?[\w$"~-]+\??:\s/gmu;
const LOCAL_PARAMETER =
	/\binfer\s+(?<name>[A-Za-z_$][\w$]*)|\[\s*(?<key>[A-Za-z_$][\w$]*)\s+in\s/gu;
const TOKEN = /(?<![.\w$])(?<typeOf>typeof\s+)?(?<name>[A-Za-z_$][\w$]*)/gu;
const STRING = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu;
const TEMPLATE_TEXT = /`(?:[^`\\$]|\\.|\$(?!\{))*/gu;
const OPENERS = "([{<";
const CLOSERS = ")]}>";

const CONSUMER = `import {
	type Context,
	Cudenix,
	fail,
	type ListenOptions,
	Module,
	type Next,
	ok,
	publish,
	Reply,
	type Socket,
	topic,
	type MiddlewareFn,
} from "@cudenix/cudenix";
import {
	client,
	type ClientCallOptions,
	type ClientInit,
	type ClientSocketOptions,
	routeUrl,
} from "@cudenix/cudenix/client";
import { compress, type CompressOptions } from "@cudenix/cudenix/compress";
import { cors, type CorsOptions } from "@cudenix/cudenix/cors";

export type Loose = Record<PropertyKey, unknown>;

export interface Schema<Value> {
	readonly "~standard": {
		readonly types?: { readonly input: Value; readonly output: Value };
		validate(value: unknown): { readonly value: Value };
		readonly vendor: string;
		readonly version: 1;
	};
}

export function define<Value>(): Schema<Value> {
	return {
		"~standard": {
			validate: (value) => ({ value: value as Value }),
			vendor: "consumer",
			version: 1,
		},
	};
}

export const named = define<{ name: string }>();

export const guard = async (_context: Context, next: () => Next | Promise<Next>) => {
	try {
		return await next();
	} catch {
		return fail("boom" as const, { status: 500 });
	}
};

export const userStore = (context: Context) => ({ user: context.route });

export const greet = (socket: Socket<string, { readonly request: unknown; readonly store: Loose }>) => {
	socket.send("hi");
};

export const users = new Module({ prefix: "/users" })
	.middleware(guard)
	.middleware(cors({ origin: "https://a.test" }))
	.middleware(compress())
	.store(userStore)
	.validator({ request: { headers: define<{ token: string }>() } })
	.route("GET", "/:id", ({ request }) => ok({ id: request.params.id, page: request.query.page }), {
		validator: { request: { params: define<{ id: string }>(), query: define<{ page?: string }>() } },
	})
	.route("POST", "/", ({ request }) => ok(request.body, { status: 201 }), {
		validator: { request: { body: named, cookies: define<{ session: string }>() } },
	})
	.route("PATCH", "/:id", () => ok({ id: "1", name: "a", secret: "x" }), {
		validator: { request: { body: named }, response: { 200: define<{ id: string; name: string }>() } },
	})
	.route("PUT", "/raw", () => ok(new ReadableStream<string>()))
	.route("DELETE", "/:id", () => fail("gone" as const, { status: 410 }))
	.route("HEAD", "/ping", ok(undefined))
	.sse("GET", "/feed", async function* () {
		yield { data: { n: 1 }, event: "tick" as const, id: "1", retry: 1 };

		return ok({ total: 1 });
	})
	.ws("/rooms/:room", { incoming: define<{ text: string }>(), open: greet, outgoing: define<string>() });

export const moduleConstructor = Module;
export const orgs = new Module({ prefix: "/orgs/:org" })
	.store(({ request }) => ({ org: request.params.org }))
	.route("GET", "/x", ({ store }) => ok(store.org));

export const grouped = new Module().group(
	(module) => module.route("GET", "/:org", ({ request }) => ok({ org: request.params.org })),
	{ prefix: "/orgs" },
);

export const app = new Cudenix(new Module().use(users).use(grouped));
export const compiled = app.compile();
export const fetchFn = app.fetch;
export const listen = () => app.listen({ hostname: "127.0.0.1", port: 0, websocket: { idleTimeout: 1 } });
export const names = topic("names", named);
export const anyNames = topic(\`names:\${"a"}\`);
export const published = (server: Bun.Server<unknown>) => publish(server, names, { name: "a" });
export const subscribe = (socket: Socket<{ name: string }, unknown>) => socket.subscribe(names);

export type App = typeof app;

export const okReply = ok({ id: "1" });
export const createdReply = ok({ id: "1" }, { status: 201 });
export const emptyReply = ok(undefined);
export const failReply = fail("missing" as const, { status: 404 });
export const streamReply = ok(new ReadableStream<Uint8Array>());
export const isReply = (value: unknown) => value instanceof Reply;

export const api = client(app);
export const remote = client<App>("https://api.test", () => ({ headers: { a: "b" } }));
export const getUser = api.users[":id"].get;
export const createUser = api.users.post;
export const patchUser = remote.users[":id"].patch;
export const putRaw = api.users.raw.put;
export const deleteUser = remote.users[":id"].delete;
export const headPing = api.users.ping.head;
export const getOrg = api.orgs[":org"].get;
export const feed = api.users.feed.get;
export const room = api.users.rooms[":room"].ws;

export type CreateUserInput = Parameters<typeof createUser>[0];
export type CreateUserOutput = Awaited<ReturnType<typeof createUser>>;

export const called = () =>
	api.users.post({ body: { name: "a" }, cookies: { session: "s" }, headers: { token: "t" }, query: { a: "1" } });

export const reader = async () => {
	const reply = await feed({ headers: { token: "t" } });

	return reply.success ? reply.content : reply;
};

export const frames = async () => {
	const stream = await reader();
	const seen = [];

	if (Symbol.asyncIterator in stream) {
		for await (const frame of stream) {
			seen.push(frame);
		}
	}

	return seen;
};

export const socket = () => room({ headers: { token: "t" }, params: { room: "a" } });
export const userUrl = routeUrl(getUser, { params: { id: "1" } });

export const bodies = new Module().validator({ request: { body: named } });
export const malformed = (reply: NonNullable<(typeof bodies)["~replies"]>) => (reply.status === 400 ? reply : undefined);
export const credentialed = (options: CorsOptions) => (options.credentials === true ? options : undefined);
export const allowMethods = (options: CorsOptions) => options.allowMethods;
export const websocketOf = (options: ListenOptions) => options.websocket;
export const unwrapInit = (init: ClientInit) => (typeof init === "function" ? init() : init);
export const nextOf = (...args: Parameters<MiddlewareFn>) => args[1];
export const callOptions = Object.assign({} as ClientCallOptions<{ query: { a: string } }>, { tag: 1 });
export const socketOptions = Object.assign({} as ClientSocketOptions<{ query: { a: string } }>, { tag: 1 });
export const spreads = (
	context: Context<{ user: string }, { query: { page: string } }>,
	listenOptions: ListenOptions,
	corsOptions: CorsOptions,
	compressOptions: CompressOptions,
	init: ClientInit,
	clientSocket: ReturnType<typeof socket>,
	reply: Awaited<ReturnType<typeof called>>,
) => ({
	clientSocket: { ...clientSocket },
	compressOptions: { ...compressOptions },
	context: { ...context, ...context.request, ...context.response },
	corsOptions: { ...corsOptions },
	init: typeof init === "function" ? undefined : { ...init },
	listenOptions: { ...listenOptions },
	reply: { ...reply },
});
`;

const CONSUMER_CONFIGS: Readonly<
	Record<string, { compilerOptions: object; include: string[] }>
> = {
	bundler: {
		compilerOptions: {
			exactOptionalPropertyTypes: true,
			module: "Preserve",
			moduleResolution: "bundler",
		},
		include: ["consumer.ts"],
	},
	node10: {
		compilerOptions: { module: "commonjs" },
		include: ["consumer.ts"],
	},
	node16: {
		compilerOptions: { module: "nodenext", moduleResolution: "nodenext" },
		include: ["consumer.ts", "consumer.cts"],
	},
};

const balanced = (text: string, start: number): number => {
	let depth = 0;

	for (let index = start; index < text.length; index++) {
		const char = text[index]!;

		if (char === ">" && text[index - 1] === "=") {
			continue;
		}

		if (OPENERS.includes(char)) {
			depth++;
		} else if (CLOSERS.includes(char)) {
			if (depth === 0) {
				return index;
			}

			depth--;
		} else if (depth === 0 && (char === "," || char === ";")) {
			return index;
		}
	}

	return text.length;
};

const parameterNames = (list: string): string[] => {
	const names: string[] = [];
	let start = 0;

	while (start < list.length) {
		const end = balanced(list, start);
		const name = /^\s*(?:const\s+)?(?<name>[A-Za-z_$][\w$]*)/u.exec(
			list.slice(start, end),
		)?.groups?.name;

		if (name !== undefined) {
			names.push(name);
		}

		start = end + 1;
	}

	return names;
};

const typeParameters = (header: string, text: string): Set<string> => {
	const names = new Set<string>();
	const lists = [header.startsWith("<") ? header : ""];

	for (let index = text.indexOf("<"); index !== -1;) {
		const end = balanced(text, index + 1);

		if (/^>\s*\(/u.test(text.slice(end))) {
			lists.push(text.slice(index, end + 1));
		}

		index = text.indexOf("<", index + 1);
	}

	for (const list of lists) {
		if (list !== "") {
			for (const name of parameterNames(
				list.slice(1, balanced(list, 1)),
			)) {
				names.add(name);
			}
		}
	}

	for (const { groups } of text.matchAll(LOCAL_PARAMETER)) {
		names.add(groups!.name ?? groups!.key!);
	}

	return names;
};

const splitBody = (
	declaration: Declaration,
): { annotations: string[]; header: string; text: string } => {
	const body = declaration.body
		.replaceAll(STRING, '""')
		.replaceAll(TEMPLATE_TEXT, "`");
	let depth = 0;
	let start = 0;

	for (; start < body.length; start++) {
		const char = body[start]!;

		if (char === "<") {
			depth++;
		} else if (char === ">" && body[start - 1] !== "=") {
			depth--;
		} else if (depth === 0 && "=:{(".includes(char)) {
			break;
		}
	}

	const header = body.slice(0, start).trim();
	const text =
		declaration.kind === "interface"
			? body
					.slice(start)
					.split("\n")
					.filter(
						(line) =>
							!GENERIC_MEMBER.test(line) &&
							!COMPUTED_KEY.test(line),
					)
					.join("\n")
			: body.slice(start);
	const annotations = [...text.matchAll(ANNOTATION)].map((match) => {
		const from = match.index + match[0].length;

		return text.slice(from, balanced(text, from));
	});

	return { annotations, header, text };
};

const declarationReader = (): {
	read: (file: string) => Promise<DeclarationFile>;
	resolve: (
		file: string,
		name: string,
		meaning: Meaning,
	) => Promise<Target | undefined>;
} => {
	const files = new Map<string, DeclarationFile>();

	const read = async (file: string): Promise<DeclarationFile> => {
		const cached = files.get(file);

		if (cached !== undefined) {
			return cached;
		}

		const source = await Bun.file(file).text();
		const statements: string[] = [];

		for (const line of source.split("\n")) {
			if (line.startsWith("///")) {
				continue;
			}

			if (STATEMENT.test(line) || statements.length === 0) {
				statements.push(line);
			} else {
				statements[statements.length - 1] += `\n${line}`;
			}
		}

		const parsed: DeclarationFile = {
			declarations: new Map(),
			links: new Map(),
			reExports: new Map(),
		};

		for (const statement of statements) {
			const specifiers = SPECIFIERS.exec(statement);

			if (specifiers === null) {
				const declaration = DECLARATION.exec(statement);

				if (declaration !== null) {
					const { exported, kind, name } = declaration.groups!;

					for (const meaning of MEANINGS[kind!]!) {
						parsed.declarations.set(`${meaning}:${name}`, {
							body: statement.slice(declaration[0].length),
							exported: exported !== undefined,
							kind: kind!,
						});
					}
				}

				continue;
			}

			const { from, names, typeOnly, verb } = specifiers.groups!;
			const target = path.resolve(
				path.dirname(file),
				from!.replace(/\.js$/u, ".d.ts"),
			);

			for (const item of names!.split(",")) {
				const specifier = item.trim();

				if (specifier !== "") {
					const [imported, local = imported] = specifier
						.replace(/^type\s+/u, "")
						.split(/\s+as\s+/u);

					(verb === "import" ? parsed.links : parsed.reExports).set(
						local!,
						{
							file: target,
							name: imported!,
							typeOnly:
								typeOnly !== undefined ||
								specifier.startsWith("type "),
						},
					);
				}
			}
		}

		files.set(file, parsed);

		return parsed;
	};

	const resolve = async (
		file: string,
		name: string,
		meaning: Meaning,
	): Promise<Target | undefined> => {
		const parsed = await read(file);

		if (parsed.declarations.has(`${meaning}:${name}`)) {
			return { file, meaning, name };
		}

		const link = parsed.links.get(name) ?? parsed.reExports.get(name);

		return link === undefined
			? undefined
			: resolve(link.file, link.name, meaning);
	};

	return { read, resolve };
};

const entryTypes = async (packageRoot: string): Promise<string[]> => {
	const manifest = (await Bun.file(
		path.join(packageRoot, "package.json"),
	).json()) as { exports: Record<string, Record<string, string> | string> };

	return Object.values(manifest.exports).flatMap((target) =>
		typeof target === "string"
			? []
			: [path.join(packageRoot, target.types!)],
	);
};

const unnameableTypes = async (
	packageRoot: string,
): Promise<Record<string, string[]>> => {
	const { read, resolve } = declarationReader();

	const declarationOf = async (target: Target): Promise<Declaration> => {
		const { declarations } = await read(target.file);

		return declarations.get(`${target.meaning}:${target.name}`)!;
	};

	const keyOf = ({ file, meaning, name }: Target): string =>
		`${path.relative(packageRoot, file)}#${name}${meaning === "value" ? " (value)" : ""}`;

	const nameable = new Set<string>();
	const roots: Target[] = [];

	for (const entry of await entryTypes(packageRoot)) {
		const { reExports } = await read(entry);

		for (const [name, link] of reExports) {
			for (const meaning of link.typeOnly
				? (["type"] as const)
				: (["type", "value"] as const)) {
				const resolved = await resolve(entry, name, meaning);

				if (resolved !== undefined) {
					nameable.add(keyOf(resolved));
					roots.push(resolved);
				}
			}
		}
	}

	const unnamed: Record<string, string[]> = {};
	const walked = new Set<string>();

	const report = (target: Target, from: string): void => {
		const reasons = (unnamed[keyOf(target)] ??= []);

		if (!reasons.includes(from)) {
			reasons.push(from);
		}
	};

	const references = async (
		file: string,
		text: string,
	): Promise<Target[]> => {
		const found: Target[] = [];

		for (const { groups } of text.matchAll(TOKEN)) {
			const target = await resolve(
				file,
				groups!.name!,
				groups!.typeOf === undefined ? "type" : "value",
			);

			if (target !== undefined) {
				found.push(target);
			}
		}

		return found;
	};

	const walk = async (target: Target, from: string): Promise<void> => {
		const key = keyOf(target);
		const declaration = await declarationOf(target);

		if (!nameable.has(key) && declaration.kind !== "type") {
			report(target, from);

			return;
		}

		if (walked.has(key)) {
			return;
		}

		walked.add(key);

		const { annotations, header, text } = splitBody(declaration);
		const parameters = typeParameters(header, text);

		for (const annotation of annotations) {
			const reused = [...annotation.matchAll(TOKEN)].every(
				({ groups }) => !parameters.has(groups!.name!),
			);

			if (reused) {
				for (const reference of await references(
					target.file,
					annotation,
				)) {
					const { exported } = await declarationOf(reference);

					if (exported && !nameable.has(keyOf(reference))) {
						report(reference, `${key}, in an annotation`);
					}
				}
			}
		}

		for (const reference of await references(target.file, text)) {
			if (keyOf(reference) !== key) {
				await walk(reference, key);
			}
		}
	};

	for (const target of roots) {
		await walk(target, "an entry point");
	}

	return unnamed;
};

const unreachedDeclarations = async (
	packageRoot: string,
): Promise<string[]> => {
	const { read, resolve } = declarationReader();
	const entries = await entryTypes(packageRoot);
	const keyOf = ({ file, meaning, name }: Target): string =>
		`${file}#${meaning}:${name}`;
	const linked = new Set<string>();
	const reached = new Set<string>();
	const queue: Target[] = [];

	const follow = async (
		file: string,
		name: string,
		meaning: Meaning,
	): Promise<void> => {
		const parsed = await read(file);
		const link = parsed.links.get(name) ?? parsed.reExports.get(name);
		const target =
			(await resolve(file, name, meaning)) ??
			(meaning === "type"
				? await resolve(file, name, "value")
				: undefined);

		if (link !== undefined) {
			linked.add(`${link.file}#${link.name}`);
		}

		if (target !== undefined) {
			queue.push(target);
		}
	};

	for (const entry of entries) {
		const { reExports } = await read(entry);

		for (const [name, link] of reExports) {
			for (const meaning of link.typeOnly
				? (["type"] as const)
				: (["type", "value"] as const)) {
				await follow(entry, name, meaning);
			}
		}
	}

	for (let target = queue.pop(); target !== undefined; target = queue.pop()) {
		if (!reached.has(keyOf(target))) {
			reached.add(keyOf(target));

			const { declarations } = await read(target.file);
			const { body } = declarations.get(
				`${target.meaning}:${target.name}`,
			)!;

			for (const { groups } of body
				.replaceAll(STRING, '""')
				.matchAll(TOKEN)) {
				if (groups!.name !== target.name) {
					await follow(
						target.file,
						groups!.name!,
						groups!.typeOf === undefined ? "type" : "value",
					);
				}
			}
		}
	}

	const problems: string[] = [];

	for (const file of new Bun.Glob("**/*.d.ts").scanSync(
		path.join(packageRoot, "dist"),
	)) {
		const absolute = path.join(packageRoot, "dist", file);
		const { declarations } = await read(absolute);
		let any = entries.includes(absolute);

		for (const [key, { exported, kind }] of declarations) {
			const name = key.slice(key.indexOf(":") + 1);
			const isReached = MEANINGS[kind]!.some((meaning) =>
				reached.has(`${absolute}#${meaning}:${name}`),
			);

			any ||= isReached;

			if (exported && !isReached) {
				problems.push(
					`${file}: ${key} is exported, but no entry reaches it`,
				);
			} else if (exported && !linked.has(`${absolute}#${name}`)) {
				problems.push(
					`${file}: ${key} is exported, but no entry or other declaration imports it`,
				);
			}
		}

		if (!any) {
			problems.push(`${file}: no entry reaches it`);
		}
	}

	return problems.toSorted();
};

const buildWorkspace = async (): Promise<string> => {
	const directory = await stageBuild();

	await $`${process.execPath} scripts/build.ts`.cwd(directory).quiet();

	return directory;
};

let workspace: Promise<string> | undefined;

const builtWorkspace = (): Promise<string> => (workspace ??= buildWorkspace());

afterAll(async () => {
	if (workspace !== undefined) {
		await rm(await workspace, { force: true, recursive: true });
	}
});

const maybe = <Value>(value: Value): undefined | Value =>
	Math.random() > 0.5 ? value : undefined;

const takeUndefinedOptions = (): void => {
	const module = new CoreModule({ prefix: maybe("/api" as const) })
		.middleware(
			cors({
				allowHeaders: maybe(["x-a"]),
				allowMethods: maybe(["GET" as const]),
				credentials: maybe(false as const),
				exposeHeaders: maybe(["x-b"]),
				maxAge: maybe(60),
				origin: maybe("https://a.example"),
			}),
		)
		.middleware(
			compress({
				encodings: maybe(["gzip" as const] as const),
				threshold: maybe(1024),
			}),
		)
		.validator({ request: { headers: maybe(schema<object>()) } })
		.group((group) => group, { prefix: maybe("/g" as const) })
		.route(
			"POST",
			"/q",
			() =>
				Math.random() > 0.5
					? ok("x", { status: maybe(201 as const) })
					: fail("y", { status: maybe(409 as const) }),
			{
				validator: maybe({
					request: maybe({
						body: maybe(schema<{ a: string }>()),
						cookies: maybe(schema<{ c?: string }>()),
						query: maybe(schema<{ q?: string }>()),
					}),
					response: maybe({ 201: maybe(schema<string>()) }),
				}),
			},
		)
		.route("PUT", "/raw/:name?", () => ok("r"))
		.sse(
			"GET",
			"/events",
			async function* () {
				yield {
					data: 1,
					event: maybe("tick" as const),
					id: maybe("1"),
					retry: maybe(1),
				};
			},
			{ validator: { request: { query: schema<{ from?: string }>() } } },
		)
		.ws(
			"/chat",
			{
				close: maybe(() => undefined),
				drain: maybe(() => undefined),
				incoming: schema<{ tags?: string[]; text: string }>(),
				message: maybe(() => undefined),
				open: maybe(() => undefined),
				outgoing: maybe(schema<string>()),
			},
			{
				validator: {
					request: {
						body: undefined,
						query: maybe(schema<{ room?: string }>()),
					},
				},
			},
		);
	const app = new Cudenix(module);

	expectTypeOf(module).toHaveProperty("~routes");
	app.listen({
		development: maybe(false),
		hostname: maybe("127.0.0.1"),
		http1: maybe(true),
		http2: maybe(false),
		http3: maybe(false),
		id: maybe("a"),
		idleTimeout: maybe(30),
		ipv6Only: maybe(false),
		maxRequestBodySize: maybe(1024),
		port: maybe(0),
		reusePort: maybe(false),
		routes: maybe({ "/own": new Response("own") }),
		tls: maybe({}),
		unix: undefined,
		websocket: maybe({
			backpressureLimit: maybe(1),
			closeOnBackpressureLimit: maybe(false),
			idleTimeout: maybe(1),
			maxPayloadLength: maybe(1),
			perMessageDeflate: maybe(false),
			publishToSelf: maybe(false),
			sendPings: maybe(true),
		}),
	});
	app.listen({ port: undefined, unix: maybe("/tmp/a.sock") });

	const api = client(app, {
		headers: maybe({ a: "1" }),
		redirect: maybe("manual"),
		signal: maybe(AbortSignal.timeout(1)),
		unix: maybe("/tmp/a.sock"),
	});

	void api.api.q.post({
		body: { a: "1" },
		cookies: maybe({ c: "1" }),
		headers: maybe({ a: "1" }),
		query: maybe({ q: "1" }),
		redirect: maybe("follow"),
		signal: maybe(AbortSignal.timeout(1)),
	});
	void api.api.raw[":name?"].put({
		body: maybe("text"),
		params: maybe({ name: maybe("a") }),
		query: maybe({ a: 1 }),
	});
	void api.api.events.get({ query: maybe({}) });
	api.api.chat.ws({
		cookies: maybe({ a: "1" }),
		headers: maybe({ a: "1" }),
		protocols: maybe("p"),
		query: maybe({ room: "a" }),
	});
	routeUrl(api.api.chat.ws, { query: maybe({ room: "a" }) });
};

describe("index types", () => {
	it("should export every type that an inferred app or client names in its declarations", () => {
		expectTypeOf<MergeRoutes<{ a: 1 }, { b: 2 }>>().toEqualTypeOf<
			RouteMergeRoutes<{ a: 1 }, { b: 2 }>
		>();
		expectTypeOf<Prettify<{ a: 1 } & { b: 2 }>>().toEqualTypeOf<{
			a: 1;
			b: 2;
		}>();
		expectTypeOf<ValidationIssue>().toHaveProperty("message");
		expectTypeOf<
			SSEStream<{ data: 1 }, undefined>["frame"]
		>().toEqualTypeOf<{ data: 1 }>();
		expectTypeOf<SocketMessages<1, 2>>().toEqualTypeOf<{
			readonly incoming: 1;
			readonly outgoing: 2;
		}>();
		expectTypeOf<
			ValidationFail<{ query: 1 }>["status"]
		>().toEqualTypeOf<422>();
		expectTypeOf<200>().toExtend<SuccessStatus>();
		expectTypeOf<404>().toExtend<ErrorStatus>();
	});

	it("should export the context, middleware and socket types that handlers are written with", () => {
		expectTypeOf<Context<{ a: 1 }, { b: 2 }>>().toEqualTypeOf<
			CoreContext<{ a: 1 }, { b: 2 }>
		>();
		expectTypeOf<
			Parameters<MiddlewareFn<Next, Empty, Empty>>[1]
		>().returns.toEqualTypeOf<Next | Promise<Next>>();
		expectTypeOf<Socket<1, { a: 1 }>>().toEqualTypeOf<
			CoreSocket<1, { a: 1 }>
		>();
		expectTypeOf<Topic<1, 2>>().toEqualTypeOf<CoreTopic<1, 2>>();
		expectTypeOf<ExtractUrlParams<"/orgs/:org/...path">>().toEqualTypeOf<{
			org: string;
			path: [string, ...string[]];
		}>();
		expectTypeOf<
			Module<never, "/", Empty, Empty, { inputs: Empty; outputs: Empty }>
		>().toExtend<AnyModule>();
		expectTypeOf<ListenOptions>().toHaveProperty("websocket");
	});

	it("should take undefined for every optional option, as the runtime does, also under exactOptionalPropertyTypes", () => {
		expectTypeOf(takeUndefinedOptions).toBeFunction();
	});

	it("should not export internal types", () => {
		// @ts-expect-error ModuleState is internal to the core
		expectTypeOf<Entry.ModuleState>();
		// @ts-expect-error MaybePromise is a utility, not public surface
		expectTypeOf<Entry.MaybePromise<1>>();
	});

	it("should export the types that the public options and frames are typed with", () => {
		expectTypeOf<HttpMethod>().toEqualTypeOf<
			NonNullable<
				NonNullable<Parameters<typeof cors>[0]>["allowMethods"]
			>[number]
		>();
		expectTypeOf<SocketServerOptions>().toEqualTypeOf<
			NonNullable<ListenOptions["websocket"]>
		>();
		expectTypeOf<SSEFrame<{ n: 1 }, "tick">>().toEqualTypeOf<{
			data: { n: 1 };
			event?: "tick" | undefined;
			id?: string | undefined;
			retry?: number | undefined;
		}>();
	});

	describe("declarations", () => {
		it("should name from an entry point every interface a public type reaches and every exported alias it reuses in an annotation", async () => {
			const directory = await builtWorkspace();

			expect(await unnameableTypes(directory)).toEqual({});
		}, 30_000);

		it("should ship only the declarations and exports that an entry reaches by type", async () => {
			const directory = await builtWorkspace();

			expect(await unreachedDeclarations(directory)).toEqual([]);
			expect(
				await Bun.file(
					path.join(directory, "dist/core/compile/router.d.ts"),
				).exists(),
			).toBe(false);
		}, 30_000);

		it("should fail the build on an exported types path without its declaration", async () => {
			const [errors, code] = await buildPatched(
				"package.json",
				'"types": "./dist/ecosystem/plugins/cors/index.d.ts"',
				'"types": "./dist/ecosystem/plugins/cors/missing.d.ts"',
			);

			expect(code).toBe(1);
			expect(errors).toContain(
				"declarations import missing declarations\necosystem/plugins/cors/missing.d.ts\n",
			);
		}, 30_000);

		it.each([
			[
				"src/index.ts",
				'export type { Prettify } from "@/utils/types/prettify";\n',
				'export type { Prettify } from "@/utils/types/prettify";\nexport * from "@/utils/types/xor";\n',
				'index.d.ts: export * from "./utils/types/xor.js";\n',
			],
			[
				"src/utils/types/xor.ts",
				"export type XOR<",
				"export default interface Unnamed {\n\treadonly a: 1;\n}\n\nexport type XOR<",
				"utils/types/xor.d.ts: export default interface Unnamed {",
			],
		])(
			"should fail the build on a declaration statement the pruning cannot follow, in %s",
			async (file, from, to, statement) => {
				const [errors, code] = await buildPatched(file, from, to);

				expect(code).toBe(1);
				expect(errors).toContain(
					`declarations hold statements the pruning cannot follow\n${statement}`,
				);
			},
			30_000,
		);

		it("should let a consumer emit the declarations of every public value it re-exports, under bundler, node16 and node10 resolution", async () => {
			const directory = await builtWorkspace();
			const consumer = path.join(directory, "consumer");
			const installed = path.join(
				consumer,
				"node_modules/@cudenix/cudenix",
			);

			await mkdir(installed, { recursive: true });
			await $`cp -R ${path.join(directory, "dist")} ${path.join(directory, "package.json")} ${installed}`.quiet();
			await mkdir(path.join(consumer, "node_modules/@types"));
			await $`cp -R ${`${ROOT}/node_modules/@types/bun`} ${`${ROOT}/node_modules/@types/node`} ${path.join(consumer, "node_modules/@types")}`.quiet();
			await $`cp -R ${`${ROOT}/node_modules/bun-types`} ${`${ROOT}/node_modules/undici-types`} ${path.join(consumer, "node_modules")}`.quiet();
			await Bun.write(
				path.join(consumer, "package.json"),
				'{ "type": "module" }\n',
			);
			await Bun.write(path.join(consumer, "consumer.ts"), CONSUMER);
			await Bun.write(path.join(consumer, "consumer.cts"), CONSUMER);

			const results: Record<string, string> = {};

			for (const [name, config] of Object.entries(CONSUMER_CONFIGS)) {
				await Bun.write(
					path.join(consumer, `tsconfig.${name}.json`),
					JSON.stringify({
						compilerOptions: {
							declaration: true,
							lib: ["ESNext"],
							noEmit: true,
							skipLibCheck: false,
							strict: true,
							target: "ESNext",
							types: ["bun"],
							...config.compilerOptions,
						},
						include: config.include,
					}),
				);

				const tsc = Bun.spawn(
					[
						`${ROOT}/node_modules/.bin/tsc`,
						"-p",
						`tsconfig.${name}.json`,
					],
					{ cwd: consumer, stderr: "pipe", stdout: "pipe" },
				);
				const [stdout, stderr] = await Promise.all([
					new Response(tsc.stdout).text(),
					new Response(tsc.stderr).text(),
					tsc.exited,
				]);

				results[name] = stdout + stderr;
			}

			expect(results).toEqual({ bundler: "", node10: "", node16: "" });
		}, 60_000);
	});
});
