import {
	createAnchoredRegExp,
	createMethodData,
	dispatch,
	type RouterEntry,
} from "@/core/compile/router";
import type { AnyRoute } from "@/core/route";
import { compileClientPath } from "@/utils/paths/compile-client-path";
import {
	compilePathPattern,
	toStrictPattern,
} from "@/utils/paths/compile-path-pattern";
import { joinPath } from "@/utils/paths/join-path";

import { regExpSites } from "./regexp-sites";

export interface ClientRegExp {
	readonly prefixes?: readonly string[];
	readonly pumps?: readonly string[];
	readonly targets?: () => Target[];
}

export type Target = (input: string) => unknown;

const ROUTES = [
	"/static/...path",
	"/tail/...path?",
	"/inner/...path/edit",
	"/users/:id/posts/:post?",
	"/a/:p1?/:p2?/b/:p3?",
	"/:p1?/...r1?",
	"/files/:name",
	"/café",
];

const SCOPES = ["/users/:id", "/users/:id/posts/:post", "/static/...path"];

const URL_PREFIXES = [
	"http://localhost",
	"http://localhost/static/",
	"http://localhost/tail/",
	"http://localhost/inner/",
	"http://localhost/users/x/posts/",
	"http://localhost/a/x/",
	"/static/",
	"http://localhost:x/files/",
];

const URL_PUMPS = ["a/", "/", "a", "/a", "%2e/", "a%2F", "../", ".", "\\"];

const MEDIA_TYPE_PREFIXES = [
	"",
	" ",
	"text/",
	"application/",
	"a/",
	"a+",
	"application/json",
	"multipart/form-data",
];

const TOKEN_PREFIXES = [
	"",
	",",
	"websocket",
	"upgrade",
	"no-transform",
	"accept-encoding",
];

const loadLiteral = async (key: string): Promise<RegExp> => {
	const file = key.slice(0, key.indexOf("#"));
	const site = regExpSites(
		file,
		await Bun.file(`${import.meta.dir}/../../${file}`).text(),
	).find(
		(candidate) => candidate.key === key && candidate.source !== undefined,
	)!;

	return new RegExp(site.source!, site.flags);
};

export const literalTarget = async (key: string): Promise<Target> => {
	const regexp = await loadLiteral(key);

	return regexp.global
		? (input): string => input.replaceAll(regexp, "")
		: (input): boolean => {
				regexp.lastIndex = 0;

				return regexp.test(input);
			};
};

const answer = (): Response => new Response();

const entryOf = (path: string): RouterEntry => {
	const { paramFlags, paramKeys, pattern } = compilePathPattern(path);

	return {
		chain: [],
		createDispatch: () => answer,
		notFound: answer,
		paramFlags,
		paramKeys,
		path,
		pattern,
		response: undefined,
		route: { method: "GET", path } as unknown as AnyRoute,
	};
};

export const CLIENT_REGEXPS: Readonly<Record<string, ClientRegExp>> = {
	"src/core/compile/router.ts#createAnchoredRegExp": {
		prefixes: URL_PREFIXES,
		pumps: URL_PUMPS,
		targets: () => {
			const regexp = createAnchoredRegExp(
				ROUTES.map((path) => compilePathPattern(path).pattern).join(
					"|",
				),
			);
			const bare = createAnchoredRegExp(
				ROUTES.map((path) => compilePathPattern(path).bare).join("|"),
			);
			const strict = createAnchoredRegExp(
				ROUTES.map((path) =>
					toStrictPattern(compilePathPattern(path).pattern),
				).join("|"),
			);

			const scopes = SCOPES.map((prefix) =>
				createAnchoredRegExp(
					`${compilePathPattern(joinPath(prefix, "/")).pattern}(?:\\/[^?#]*)?`,
				),
			);

			return [
				(input) => regexp.exec(input),
				(input) => bare.test(input),
				(input) => strict.exec(input),
				...scopes.map(
					(scope): Target =>
						(input) =>
							scope.exec(input),
				),
			];
		},
	},
	"src/core/compile/router.ts#selectBucket": {
		prefixes: URL_PREFIXES,
		pumps: URL_PUMPS,
		targets: () => {
			const paths = Array.from(
				{ length: 64 },
				(_, i) => `/r${String(i)}/:id/...rest`,
			);
			const methodData = createMethodData(
				"GET",
				[...paths, ...ROUTES].map((path) => entryOf(path)),
				answer,
			);

			return [
				(input) =>
					dispatch(methodData, { url: input } as Request, undefined),
			];
		},
	},
	"src/ecosystem/client/sse.ts#NON_ASCII": {},
	"src/ecosystem/plugins/compress/compress.ts#COMPRESSIBLE_REGEXP": {
		prefixes: MEDIA_TYPE_PREFIXES,
	},
	"src/ecosystem/plugins/compress/compress.ts#FILE_TYPE_REGEXP": {
		prefixes: [...MEDIA_TYPE_PREFIXES, "font/", "image/"],
	},
	"src/ecosystem/plugins/compress/compress.ts#NO_TRANSFORM_REGEXP": {
		prefixes: TOKEN_PREFIXES,
	},
	"src/ecosystem/plugins/compress/compress.ts#VARY_REGEXP": {
		prefixes: TOKEN_PREFIXES,
	},
	"src/utils/bodies/parse-body.ts#BINARY_MEDIA_TYPE": {
		prefixes: ["application/octet-stream"],
	},
	"src/utils/bodies/parse-content.ts#TEXTUAL_MEDIA_TYPE": {
		prefixes: MEDIA_TYPE_PREFIXES,
	},
	"src/utils/bodies/parse-content.ts#XML_SUFFIX_MEDIA_TYPE": {
		prefixes: MEDIA_TYPE_PREFIXES,
	},
	"src/utils/headers/media-types.ts#EVENT_STREAM": {
		prefixes: ["text/event-stream"],
	},
	"src/utils/headers/media-types.ts#JSON_MEDIA_TYPE": {
		prefixes: MEDIA_TYPE_PREFIXES,
	},
	"src/utils/headers/media-types.ts#JSON_SUFFIX_MEDIA_TYPE": {
		prefixes: MEDIA_TYPE_PREFIXES,
	},
	"src/utils/headers/media-types.ts#MULTIPART_MEDIA_TYPE": {
		prefixes: MEDIA_TYPE_PREFIXES,
	},
	"src/utils/headers/media-types.ts#TEXT_MEDIA_TYPE": {},
	"src/utils/headers/media-types.ts#URLENCODED_MEDIA_TYPE": {
		prefixes: ["application/x-www-form-urlencoded"],
	},
	"src/utils/headers/staged-headers.ts#INVALID_VALUE_REGEXP": {},
	"src/utils/headers/staged-headers.ts#LOWERCASE_NAME_REGEXP": {},
	"src/utils/headers/staged-headers.ts#NAME_REGEXP": {},
	"src/utils/paths/compile-client-path.ts#compileClientPath": {
		pumps: ["a/", "a", "%", "a b/"],
		targets: () => {
			const build = compileClientPath("/x/:a?/...b");

			return [
				(input) => {
					try {
						return build({
							a: "y",
							b: input
								.split("/")
								.filter(
									(segment) =>
										segment !== "" &&
										segment !== "." &&
										segment !== "..",
								),
						});
					} catch {
						return undefined;
					}
				},
			];
		},
	},
	"src/utils/sse/serialize-frame.ts#LINE_BREAK": {},
	"src/utils/sse/serialize-frame.ts#NON_ASCII": {},
	"src/utils/sse/serialize-frame.ts#UNSAFE": {},
	"src/utils/sse/serialize-frame.ts#UNSAFE_OR_NON_ASCII": {},
	"src/utils/urls/decode-rest-param.ts#UNSAFE_ESCAPE": {
		prefixes: ["", "%", "%2"],
	},
	"src/utils/websockets/is-websocket-upgrade.ts#UPGRADE_TOKEN": {
		prefixes: TOKEN_PREFIXES,
	},
	"src/utils/websockets/is-websocket-upgrade.ts#WEBSOCKET_TOKEN": {
		prefixes: TOKEN_PREFIXES,
	},
};

export const DEVELOPER_REGEXPS: Readonly<Record<string, string>> = {
	"src/core/compile/native.ts#NON_NATIVE": "route paths, at compile",
	"src/core/compile/router.ts#NEVER": "a constant that never matches",
	"src/core/listen-routes.ts#PARAM_SEGMENT": "route paths and listen keys",
	"src/core/response-validator.ts#STATUS":
		"the status keys of response schemas",
	"src/ecosystem/client/client.ts#HTTP_SCHEME":
		"the base url of the client or the origin of its server",
	"src/ecosystem/client/client.ts#TRAILING_SLASHES":
		"the base url and the unix path of the client, and TMPDIR",
	"src/ecosystem/client/client.ts#UNIX_UNSAFE": "the unix path of the client",
	"src/ecosystem/plugins/cors/cors.ts#createMatcher":
		"the origin pattern of the app, which cors anchors but whose linearity is the app's",
	"src/utils/paths/compile-path-pattern.ts#DOT_SEGMENT": "route paths",
	"src/utils/paths/compile-path-pattern.ts#HEX_LETTER": "route paths",
	"src/utils/paths/compile-path-pattern.ts#PARAM_NAME": "route paths",
	"src/utils/paths/compile-path-pattern.ts#STATIC_SEGMENT_SYNTAX":
		"route paths",
	"src/utils/paths/cover-keys.ts#PERCENT_ESCAPE":
		"route paths and listen keys",
	"src/utils/paths/encode-path-literal.ts#LITERAL_SYNTAX":
		"the static segments of route paths",
	"src/utils/paths/encode-path-literal.ts#LITERAL_SYNTAX_TEST":
		"the static segments of route paths",
	"src/utils/paths/join-path.ts#REPEATED_SLASHES":
		"route paths and group prefixes",
	"src/utils/paths/segment-kind.ts#PLAIN_SEGMENT": "route paths, at compile",
};
