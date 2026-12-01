export type XOR<A, B> =
	| (A & Partial<Record<Exclude<keyof B, keyof A>, never>>)
	| (B & Partial<Record<Exclude<keyof A, keyof B>, never>>);
