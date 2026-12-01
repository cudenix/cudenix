export type MergePaths<
	Prefix extends `/${string}`,
	Path extends `/${string}`,
> = Prefix extends unknown
	? Path extends unknown
		? Prefix extends "/"
			? NormalizePath<Path>
			: Path extends "/"
				? NormalizePrefix<Prefix>
				: JoinNormalized<NormalizePrefix<Prefix>, NormalizePath<Path>>
		: never
	: never;

export type NormalizePrefix<Prefix extends `/${string}`> =
	`/${NormalizePrefixBody<Prefix>}`;

type CollapseSlashes<Path extends string> =
	Path extends `${infer Head}//${infer Tail}`
		? CollapseSlashes<`${Head}/${Tail}`>
		: Path;

type JoinNormalized<
	Prefix extends `/${string}`,
	Path extends `/${string}`,
> = Prefix extends "/"
	? Path
	: Path extends "/"
		? Prefix
		: | ("/" extends Path ? Prefix : never)
			| ("/" extends Prefix ? Path : never)
			| `${Prefix}${Path}`;

type NormalizePath<Path extends `/${string}`> =
	Path extends `${string}//${string}`
		? `/${CollapseSlashes<RemoveLeadingSlash<Path>>}`
		: Path;

type NormalizePrefixBody<Prefix extends `/${string}`> =
	Prefix extends `/${infer Body}`
		? Body extends `/${string}` | `${string}//${string}` | `${string}/`
			? RemoveTrailingSlash<CollapseSlashes<RemoveLeadingSlash<Body>>>
			: Body
		: string;

type RemoveLeadingSlash<Path extends string> = Path extends `/${infer Rest}`
	? RemoveLeadingSlash<Rest>
	: Path;

type RemoveTrailingSlash<Path extends string> = Path extends `${infer Rest}/`
	? RemoveTrailingSlash<Rest>
	: Path;
