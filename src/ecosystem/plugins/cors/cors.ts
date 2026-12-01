import type { Context, StagedResponse } from "@/core/context";
import type { MiddlewareFn, Next } from "@/core/middleware";
import { fail } from "@/core/reply";
import type {
	StagedHeaders,
	StagedHeadersInstance,
} from "@/utils/headers/staged-headers";
import type { HttpMethod } from "@/utils/types/http-method";
import { isWebSocketUpgrade } from "@/utils/websockets/is-websocket-upgrade";

export type CorsOptions<
	Explicit extends string = string,
	Stores extends Record<PropertyKey, unknown> = Record<PropertyKey, unknown>,
> = (
	| {
			credentials: true;
			origin:
				| ([Explicit] extends ["*"] ? never : Explicit)
				| Exclude<CorsOrigin<Stores>, string>;
	  }
	| {
			credentials?: false | undefined;
			origin?: CorsOrigin<Stores> | undefined;
	  }
) &
	CorsBase;

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS4023)
type CorsBase = {
	allowHeaders?: readonly string[] | undefined;
	allowMethods?: readonly HttpMethod[] | undefined;
	exposeHeaders?: readonly string[] | undefined;
	maxAge?: number | undefined;
};

type CorsOrigin<Stores extends Record<PropertyKey, unknown>> =
	| ((origin: string, context: Context<Stores>) => boolean)
	| readonly string[]
	| RegExp
	| string;

type OriginMatcher = (origin: string, context: Context) => boolean;

// a preflight or a refused upgrade is answered with what is staged, without running the chain
const ANSWERED = undefined as unknown as Next;

const FORBIDDEN = fail(undefined, { status: 403 });

// cors stages names it spells itself and values checked at startup or read from a request, so it skips the checks of set
const stage = (headers: StagedHeaders, name: string, value: string): void => {
	const { fieldNames, fieldValues } = headers as StagedHeadersInstance;

	for (let i = 0; i < fieldNames.length; i++) {
		if (fieldNames[i] === name) {
			fieldValues[i] = value;

			return;
		}
	}

	fieldNames.push(name);
	fieldValues.push(value);
};

const stageVary = (headers: StagedHeaders, value: string): void => {
	const { fieldNames, fieldValues } = headers as StagedHeadersInstance;

	for (let i = 0; i < fieldNames.length; i++) {
		if (fieldNames[i] === "vary") {
			fieldValues[i] = `${fieldValues[i]!}, ${value}`;

			return;
		}
	}

	fieldNames.push("vary");
	fieldValues.push(value);
};

const checked = (value: string | undefined): string | undefined =>
	value === undefined ? undefined : new Headers({ value }).get("value")!;

// a browser sends the serialized origin, so any other spelling never matches; a custom scheme serializes as scheme://host
const serialized = (origin: string): string => {
	const parsed = URL.parse(origin);

	if (
		parsed !== null &&
		parsed.host !== "" &&
		(parsed.origin === "null"
			? `${parsed.protocol}//${parsed.host}`
			: parsed.origin) === origin
	) {
		return origin;
	}

	throw new TypeError(
		`cors: origin ${JSON.stringify(origin)} is not a serialized origin such as "https://app.example.com"; use a RegExp or a function for patterns`,
	);
};

const createMatcher = (
	origin: CorsOrigin<Record<PropertyKey, unknown>>,
): OriginMatcher => {
	if (typeof origin === "function") {
		return origin;
	}

	if (typeof origin === "string") {
		const allowed = serialized(origin);

		return (requested) => requested === allowed;
	}

	if (origin instanceof RegExp) {
		// a global or sticky RegExp keeps lastIndex between test() calls
		const pattern = new RegExp(
			`^(?:${origin.source})$`,
			origin.flags.replaceAll(/[gy]/gu, ""),
		);

		return (requested) => pattern.test(requested);
	}

	const set = new Set(origin.map((entry) => serialized(entry)));

	return (requested) => set.has(requested);
};

export const cors = <
	const Explicit extends string = never,
	Stores extends Record<PropertyKey, unknown> = Record<PropertyKey, unknown>,
>({
	allowHeaders,
	allowMethods,
	credentials = false,
	exposeHeaders,
	maxAge,
	origin = "*",
}: CorsOptions<Explicit, Stores> = {}): MiddlewareFn<
	Next | Promise<Next>,
	Stores
> => {
	const allowHeadersValue = checked(allowHeaders?.join(", "));
	const allowMethodsValue = checked(allowMethods?.join(", "));
	const exposeHeadersValue = checked(
		exposeHeaders === undefined || exposeHeaders.length === 0
			? undefined
			: exposeHeaders.join(", "),
	);
	if (
		maxAge !== undefined &&
		!(Number.isSafeInteger(maxAge) && maxAge >= 0)
	) {
		throw new TypeError(
			`cors: maxAge ${String(maxAge)} is not a whole number of seconds`,
		);
	}

	const maxAgeValue = maxAge === undefined ? undefined : String(maxAge);
	const reflected = [
		...(allowMethodsValue === undefined
			? ["Access-Control-Request-Method"]
			: []),
		...(allowHeadersValue === undefined
			? ["Access-Control-Request-Headers"]
			: []),
	];
	const preflightVary =
		reflected.length === 0 ? undefined : reflected.join(", ");

	const preflight = (
		headers: StagedHeaders,
		requestHeaders: Headers,
		requestMethod: string,
	): void => {
		if (preflightVary !== undefined) {
			stageVary(headers, preflightVary);
		}

		stage(
			headers,
			"access-control-allow-methods",
			allowMethodsValue ?? requestMethod,
		);

		if (allowHeadersValue === undefined) {
			const requested = requestHeaders.get(
				"access-control-request-headers",
			);

			if (requested !== null) {
				stage(headers, "access-control-allow-headers", requested);
			}
		} else if (allowHeadersValue !== "") {
			stage(headers, "access-control-allow-headers", allowHeadersValue);
		}

		if (maxAgeValue !== undefined) {
			stage(headers, "access-control-max-age", maxAgeValue);
		}
	};

	if (origin === "*") {
		if (credentials) {
			throw new TypeError(
				'cors: credentials need an explicit origin, not "*"',
			);
		}

		return (context, next) => {
			const { raw } = context.request;
			const { headers } = context.response;

			stage(headers, "access-control-allow-origin", "*");

			if (exposeHeadersValue !== undefined) {
				stage(
					headers,
					"access-control-expose-headers",
					exposeHeadersValue,
				);
			}

			if (raw.method !== "OPTIONS") {
				return next();
			}

			const { headers: requestHeaders } = raw;
			const requestMethod = requestHeaders.get(
				"access-control-request-method",
			);

			if (requestMethod === null || !requestHeaders.has("origin")) {
				return next();
			}

			preflight(headers, requestHeaders, requestMethod);

			return ANSWERED;
		};
	}

	const isAllowed = createMatcher(
		origin as CorsOrigin<Record<PropertyKey, unknown>>,
	);

	return (context, next) => {
		const { raw } = context.request;
		const { headers: requestHeaders } = raw;
		const requestOrigin = requestHeaders.get("origin");
		const { headers } = context.response;

		stageVary(headers, "Origin");

		// an opaque origin (sandboxed iframe, data: or file: URL) can be sent by any page
		const allowed =
			requestOrigin !== null &&
			requestOrigin !== "null" &&
			isAllowed(requestOrigin, context);

		if (allowed) {
			stage(headers, "access-control-allow-origin", requestOrigin);

			if (credentials) {
				stage(headers, "access-control-allow-credentials", "true");
			}

			if (exposeHeadersValue !== undefined) {
				stage(
					headers,
					"access-control-expose-headers",
					exposeHeadersValue,
				);
			}
		}

		if (requestOrigin === null) {
			return next();
		}

		// a browser applies no CORS to a websocket handshake, so a foreign page could open one
		if (!allowed && isWebSocketUpgrade(requestHeaders)) {
			(context.response as StagedResponse).content = FORBIDDEN;

			return ANSWERED;
		}

		if (raw.method !== "OPTIONS") {
			return next();
		}

		const requestMethod = requestHeaders.get(
			"access-control-request-method",
		);

		if (requestMethod === null) {
			return next();
		}

		if (allowed) {
			preflight(headers, requestHeaders, requestMethod);
		}

		return ANSWERED;
	};
};
