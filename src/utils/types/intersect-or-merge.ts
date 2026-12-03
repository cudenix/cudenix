import type { Merge } from "@/utils/types/merge";

export type IntersectOrMerge<T extends object, U extends object> = [keyof T & keyof U] extends [
	never,
]
	? [keyof T | keyof U] extends [string]
		? T & U
		: Merge<T, U>
	: Merge<T, U>;
