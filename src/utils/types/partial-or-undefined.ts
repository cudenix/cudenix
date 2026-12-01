export type PartialOrUndefined<T> = { [K in keyof T]?: T[K] | undefined };
