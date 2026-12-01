export type MaybeFunction<T> = (() => Promise<T> | T) | T;
