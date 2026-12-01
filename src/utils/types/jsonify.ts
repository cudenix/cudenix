export type Jsonify<T> = unknown extends T
	? unknown
	: T extends { toJSON: () => infer Json }
		? Json extends T
			? T
			: Jsonify<Json>
		: T extends boolean | null | number | string
			? T
			: T extends readonly unknown[]
				? { -readonly [K in keyof T]: JsonifyElement<T[K]> }
				: T extends
							| ArrayBuffer
							| Blob
							| ReadonlyMap<unknown, unknown>
							| ReadonlySet<unknown>
					? Record<string, never>
					: T extends ArrayBufferView
						? Record<string, number>
						: T extends bigint | Dropped
							? never
							: T extends Error
								? JsonifyObject<Omit<T, keyof Error>>
								: T extends object
									? JsonifyObject<T>
									: never;

export type JsonifyElement<T> = T extends Dropped ? null : Jsonify<T>;

type Dropped = ((...args: never) => unknown) | symbol | undefined;

type JsonifyObject<T extends object> = {
	-readonly [
		K in keyof T as K extends symbol
			? never
			: [Exclude<T[K], Dropped>] extends [never]
				? never
				: K
	]: NonNullable<unknown> extends Pick<T, K>
		? Jsonify<T[K]>
		: JsonifyValue<T[K]>;
};

type JsonifyValue<T> = T extends Dropped ? undefined : Jsonify<T>;
