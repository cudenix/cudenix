import type { ExtractContent } from "@/utils/types/extract-content";
import type { HasBigInt } from "@/utils/types/has-bigint";
import type {
	ErrorStatus,
	NullBodyStatus,
	SuccessStatus,
} from "@/utils/types/http-status";

export type AnyFail = Reply<any, any, false>;

export type AnyOk = Reply<any, any>;

export type Fail<Content, Status extends ErrorStatus = 400> = Reply<
	Content,
	Status,
	false
>;

export type Ok<Content, Status extends SuccessStatus = 200> = Reply<
	Content,
	Status
>;

export interface Reply<
	Content,
	Status extends number = 200,
	Success extends boolean = true,
> {
	readonly content: ExtractContent<Content>;
	readonly status: Status;
	readonly success: Success;
}

interface MutableReply {
	content: unknown;
	status: number;
	success: boolean;
}

// oxlint-disable-next-line typescript/consistent-type-definitions -- an alias inlines into consumer declarations, where an interface outside the package exports cannot be named (TS2883)
type ReplyConstructor = {
	[Symbol.hasInstance]: (
		value: unknown,
	) => value is Reply<unknown, number, boolean>;
	readonly prototype: Reply<unknown, number, boolean>;
};

interface ReplyFactory {
	new (
		content: unknown,
		options: { readonly status: number; readonly success: boolean },
	): AnyFail | AnyOk;
}

const ReplyFunction = function (
	this: MutableReply,
	content: unknown,
	{ status, success }: { status: number; success: boolean },
) {
	this.content = content;
	this.status = status;
	this.success = success;
} as unknown as ReplyFactory;

export const Reply = ReplyFunction as unknown as ReplyConstructor;

export const withContent = (
	reply: AnyFail | AnyOk,
	content: unknown,
): AnyFail | AnyOk => new ReplyFunction(content, reply);

export const withResponse = (response: Response): AnyFail | AnyOk => {
	const { status } = response;

	// Response.error() has status 0, which Bun refuses to send
	if (status === 0) {
		throw new TypeError(
			"a route returned Response.error(), which has no status",
		);
	}

	return new ReplyFunction(response, { status, success: status < 400 });
};

type FailContent<Content> = [ExtractContent<Content>] extends [Response]
	? IsLoose<ExtractContent<Content>> extends true
		? ReplyContent<Content>
		: "return a Response with ok(); its status decides success"
	: ReplyContent<Content>;

type IsLoose<Content> = 0 extends 1 & Content
	? true
	: [Content] extends [never]
		? true
		: false;

type IsWireChunk<Chunk> = 0 extends 1 & Chunk
	? true
	: unknown extends Chunk
		? true
		: [Chunk] extends [ArrayBuffer | ArrayBufferView | string]
			? true
			: false;

type OkReply<Content, Status extends SuccessStatus> = [
	ExtractContent<Content>,
] extends [Response]
	? IsLoose<ExtractContent<Content>> extends true
		? Ok<Content, Status>
		: Reply<Content, number, boolean>
	: Ok<Content, Status>;

type ReplyContent<Content> = [Content] extends [PromiseLike<unknown>]
	? "await the content before replying"
	: true extends HasBigInt<ExtractContent<Content>>
		? "a bigint is not JSON; convert it with String() or Number() before replying"
		: [WireError<ExtractContent<Content>>] extends [never]
			? Content
			: WireError<ExtractContent<Content>>;

type ReplyOptions<Content, Status> = ([Content] extends [Response]
	? IsLoose<Content> extends true
		? unknown
		: "a Response reply keeps the status of the Response"
	: [Status] extends [NullBodyStatus]
		? [Content] extends [null | undefined]
			? unknown
			: "a 204, 205 or 304 reply carries no content"
		: unknown) & { status?: Status | undefined };

type WireError<Value> = 0 extends 1 & Value
	? never
	: Value extends AnyFail | AnyOk
		? "return the reply itself; a reply cannot be the content of another reply"
		: Value extends { readonly [Symbol.asyncIterator]: unknown }
			? Value extends AsyncIterable<infer Chunk>
				? IsWireChunk<Chunk> extends true
					? never
					: "a stream reply yields strings or bytes; serialize each chunk first"
				: never
			: Value extends {
						next: (...args: never) => unknown;
						readonly [Symbol.iterator]: unknown;
				  }
				? "a sync iterator is not JSON; stream with an async generator or send a list with Array.from()"
				: never;

export function fail<const Content, const Status extends ErrorStatus = 400>(
	content: FailContent<Content>,
	options?: ReplyOptions<ExtractContent<Content>, Status>,
): Fail<Content, NoInfer<Status>>;
export function fail(
	content: unknown,
	options?: { status?: number },
): AnyFail | AnyOk {
	return new ReplyFunction(content, {
		status: options?.status ?? 400,
		success: false,
	});
}

export function ok<
	const Content,
	const Status extends SuccessStatus = Content extends null | undefined
		? 204
		: 200,
>(
	content: ReplyContent<Content>,
	options?: ReplyOptions<ExtractContent<Content>, Status>,
): OkReply<Content, NoInfer<Status>>;
export function ok(
	content: unknown,
	options?: { status?: number },
): AnyFail | AnyOk {
	if (content instanceof Response) {
		return withResponse(content);
	}

	return new ReplyFunction(content, {
		status:
			options?.status ??
			(content === undefined || content === null ? 204 : 200),
		success: true,
	});
}
