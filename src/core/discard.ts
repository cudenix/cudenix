import { Reply } from "@/core/reply";

const ignore = (): void => undefined;

const returnIterator = (iterator: { return?: () => unknown }): unknown =>
	iterator.return?.();

export const discard = (content: unknown): void => {
	const inner: unknown = content instanceof Reply ? content.content : content;

	if (inner instanceof ReadableStream) {
		// a locked stream belongs to whoever reads it
		if (!inner.locked) {
			inner.cancel().catch(ignore);
		}
	} else if (inner instanceof Response) {
		if (!inner.bodyUsed) {
			inner.body?.cancel().catch(ignore);
		}
	} else if (
		typeof inner === "object" &&
		inner !== null &&
		Symbol.asyncIterator in inner
	) {
		Promise.resolve(inner as { return?: () => unknown })
			.then(returnIterator)
			.catch(ignore);
	}
};
