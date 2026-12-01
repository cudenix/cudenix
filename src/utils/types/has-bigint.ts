export type HasBigInt<
	Value,
	Depth extends unknown[] = [],
> = Depth["length"] extends 8
	? false
	: 0 extends 1 & Value
		? false
		: Value extends bigint
			? true
			: Value extends Opaque
				? false
				: Value extends readonly unknown[]
					? HasBigInt<Value[number], [...Depth, unknown]>
					: Value extends object
						? true extends HasBigInt<
								Value[keyof Value],
								[...Depth, unknown]
							>
							? true
							: false
						: false;

type Opaque =
	| ((...args: never) => unknown)
	| { toJSON: () => unknown }
	| ArrayBuffer
	| ArrayBufferView
	| Blob
	| FormData
	| ReadableStream
	| Response
	| URLSearchParams;
