import type { Reply } from "@/core/reply";
import type { ValidatorRequest } from "@/core/validator";
import {
	StagedHeaders,
	type StagedHeadersInstance,
} from "@/utils/headers/staged-headers";

export interface ContextRequest extends Partial<ValidatorRequest> {
	raw: Request;
}

export type ContextResponse = Context["response"];

// a Response a plugin built for this one request, which may take the staged headers itself
export interface OwnedStagedResponse extends StagedResponse {
	owned: Response | undefined;
}

export interface StagedResponse extends ContextResponse {
	content: ReadableStream | Reply<unknown, number, boolean> | undefined;
	raw: Request;
	stagedCookies: Bun.CookieMap | undefined;
	stagedHeaders: StagedHeadersInstance | undefined;
}

interface StagedResponseConstructor {
	new (raw: Request): StagedResponse;
}

const StagedResponse = function (this: OwnedStagedResponse, raw: Request) {
	this.content = undefined;
	this.owned = undefined;
	this.raw = raw;
	this.stagedCookies = undefined;
	this.stagedHeaders = undefined;
} as unknown as StagedResponseConstructor;

Object.defineProperties(StagedResponse.prototype, {
	cookies: {
		get(this: StagedResponse): Bun.CookieMap {
			this.stagedCookies ??= new Bun.CookieMap();

			return this.stagedCookies;
		},
	},
	headers: {
		get(this: StagedResponse): StagedHeaders {
			this.stagedHeaders ??= new StagedHeaders();

			return this.stagedHeaders;
		},
	},
});

export interface AnyContext extends Context<any, any> {
	response: StagedResponse;
}

export interface Context<
	Stores extends Record<PropertyKey, unknown> = Record<PropertyKey, unknown>,
	Validators extends Record<PropertyKey, unknown> = Record<
		PropertyKey,
		unknown
	>,
> {
	request: { raw: Request } & Validators;
	response: {
		readonly content:
			| ReadableStream
			| Reply<unknown, number, boolean>
			| undefined;
		readonly cookies: Bun.CookieMap;
		readonly headers: StagedHeaders;
	};
	route: string;
	server: Bun.Server<unknown> | undefined;
	store: Stores;
}

interface ContextConstructor {
	new (
		raw: Request,
		params: unknown,
		route: string,
		server: Bun.Server<unknown> | undefined,
	): AnyContext;
}

export const Context = function (
	this: AnyContext,
	raw: Request,
	params: unknown,
	route: string,
	server: Bun.Server<unknown> | undefined,
) {
	this.request = {
		body: undefined,
		cookies: undefined,
		headers: undefined,
		params,
		query: undefined,
		raw,
	};
	this.response = new StagedResponse(raw);
	this.route = route;
	this.server = server;
	this.store = Object.create(null) as Record<PropertyKey, unknown>;
} as unknown as ContextConstructor;
