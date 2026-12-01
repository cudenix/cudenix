import type { EndpointChain } from "@/core/compile/flatten";
import type { AnyRoute } from "@/core/route";
import { isKeyableSegment, isStaticSegment } from "@/utils/paths/segment-kind";
import type { MaybePromise } from "@/utils/types/maybe-promise";

export interface Endpoint {
	chain: EndpointChain;
	dispatch: (
		this: void,
		request: Request,
		server: Bun.Server<unknown> | undefined,
		match?: RegExpExecArray,
	) => MaybePromise<Response>;
	markerOffset: number;
	matchOffset: number;
	notFound: NotFound;
	paramFlags: number[];
	paramKeys: string[];
	path: string;
	response: Response | undefined;
	route: AnyRoute;
}

export interface MethodData extends RouterBucket {
	readonly buckets: Map<string, RouterBucket> | undefined;
	readonly depth: number;
	miss: (
		this: void,
		request: Request,
		server?: Bun.Server<unknown>,
	) => MaybePromise<Response>;
}

export type NotFound = (
	this: void,
	request: Request,
	server: Bun.Server<unknown> | undefined,
	served?: boolean,
) => MaybePromise<Response>;

export interface RouterEntry {
	readonly chain: EndpointChain;
	readonly createDispatch:
		| ((endpoint: Endpoint) => Endpoint["dispatch"])
		| undefined;
	readonly notFound: NotFound;
	readonly paramFlags: number[];
	readonly paramKeys: string[];
	readonly path: string;
	readonly pattern: string;
	readonly response: Response | undefined;
	readonly route: AnyRoute;
}

interface RouterBucket {
	readonly endpoints: Endpoint[];
	regexp: RegExp | undefined;
	readonly source: string | undefined;
}

// JavaScriptCore rejects a RegExp with more capture groups than this
export const MAX_CAPTURES = 32_768;

const MIN_PARTITION_CAPTURES = 48;

// JavaScriptCore matches a RegExp about 100 times slower once its source passes ~100 KiB
const MIN_PARTITION_SOURCE = 65_536;

const NEVER = /(?!)/uy;

export const createAnchoredRegExp = (alternatives: string): RegExp =>
	new RegExp(
		`^(?:https?:\\/\\/[^\\s\\/]+)?(?:${alternatives})(?![^?#])`,
		"u",
	);

export const createEndpoint = (
	entry: RouterEntry,
	matchOffset: number,
): Endpoint => {
	const endpoint: Endpoint = {
		chain: entry.chain,
		dispatch: undefined as unknown as Endpoint["dispatch"],
		markerOffset: matchOffset + entry.paramKeys.length,
		matchOffset,
		notFound: entry.notFound,
		paramFlags: entry.paramFlags,
		paramKeys: entry.paramKeys,
		path: entry.path,
		response: entry.response,
		route: entry.route,
	};

	endpoint.dispatch = entry.createDispatch!(endpoint);

	return endpoint;
};

const createBucket = (
	method: string,
	entries: readonly RouterEntry[],
	indexes: readonly number[],
	full: MethodData | undefined,
	isSticky: boolean,
): RouterBucket => {
	const endpoints: Endpoint[] = [];
	const patterns: string[] = [];

	let delegate: Endpoint | undefined;
	let matchOffset = 1;

	for (let i = 0; i < indexes.length; i++) {
		const entry = entries[indexes[i]!]!;

		patterns.push(entry.pattern);

		if (entry.createDispatch === undefined) {
			delegate ??= {
				chain: entry.chain,
				dispatch: (request, server): MaybePromise<Response> =>
					dispatch(full!, request, server),
				markerOffset: 0,
				matchOffset: 0,
				notFound: entry.notFound,
				paramFlags: entry.paramFlags,
				paramKeys: entry.paramKeys,
				path: entry.path,
				response: entry.response,
				route: entry.route,
			};

			continue;
		}

		const endpoint = createEndpoint(entry, matchOffset);

		endpoints.push(endpoint);

		matchOffset = endpoint.markerOffset + 1;
	}

	if (matchOffset - 1 > MAX_CAPTURES) {
		throw new Error(
			`too many ${method} routes: ${matchOffset - 1} capture groups exceed the RegExp limit of ${MAX_CAPTURES}`,
		);
	}

	if (delegate !== undefined) {
		endpoints.push(delegate);
	}

	const alternatives = patterns.join("|");

	// a partition leaves the RegExp of each bucket to its first request, so compile() never parses the ones no request reaches
	return isSticky
		? {
				endpoints,
				regexp: undefined,
				source: `(?:${alternatives})(?![^?#])`,
			}
		: {
				endpoints,
				regexp: createAnchoredRegExp(alternatives),
				source: undefined,
			};
};

const countCaptures = (entry: RouterEntry): number =>
	entry.createDispatch === undefined ? 0 : 1 + entry.paramKeys.length;

const isRequiredParam = (segment: string): boolean =>
	segment.startsWith(":") && !segment.endsWith("?");

export const findDepth = (
	segmented: readonly (readonly string[])[],
): number => {
	let depth = segmented[0]!.length;

	for (let i = 1; i < segmented.length; i++) {
		depth = Math.min(depth, segmented[i]!.length);
	}

	for (let level = 0; level < depth; level++) {
		const first = segmented[0]![level]!;

		if (isStaticSegment(first)) {
			for (let i = 1; i < segmented.length; i++) {
				if (segmented[i]![level] !== first) {
					depth = level;

					break;
				}
			}
		} else if (isRequiredParam(first)) {
			for (let i = 1; i < segmented.length; i++) {
				if (!isRequiredParam(segmented[i]![level]!)) {
					depth = level;

					break;
				}
			}
		} else {
			depth = level;
		}
	}

	return depth;
};

export const pathStart = (url: string): number =>
	url.charCodeAt(0) === 47 ? 0 : url.indexOf("/", 8);

export const keyOf = (url: string, start: number, depth: number): string => {
	let level = 0;
	let segmentStart = start + 1;
	let end = segmentStart;

	for (; end < url.length; end++) {
		const charCode = url.charCodeAt(end);

		if (charCode === 47) {
			if (level === depth) {
				break;
			}

			level++;

			segmentStart = end + 1;
		} else if (charCode === 63 || charCode === 35) {
			break;
		}
	}

	return level === depth ? url.slice(segmentStart, end) : "";
};

const partition = (
	method: string,
	entries: readonly RouterEntry[],
	miss: MethodData["miss"],
	full: MethodData | undefined,
): MethodData | undefined => {
	let source = 0;
	let total = 0;

	for (let i = 0; i < entries.length; i++) {
		source += entries[i]!.pattern.length + 1;
		total += countCaptures(entries[i]!);
	}

	const isLarge = source >= MIN_PARTITION_SOURCE;

	if (total < MIN_PARTITION_CAPTURES && !isLarge) {
		return undefined;
	}

	const segmented = entries.map((entry) =>
		entry.path.split("/").filter((segment) => segment !== ""),
	);
	const depth = findDepth(segmented);
	const everywhere: number[] = [];
	const keyed = new Map<string, { captures: number; indexes: number[] }>();

	let everywhereCaptures = 0;

	for (let i = 0; i < entries.length; i++) {
		const segment = segmented[i]![depth];
		const captures = countCaptures(entries[i]!);

		if (!isKeyableSegment(segment)) {
			everywhere.push(i);

			everywhereCaptures += captures;

			for (const group of keyed.values()) {
				group.indexes.push(i);
			}

			continue;
		}

		const key = segment ?? "";
		const group = keyed.get(key);

		if (group === undefined) {
			keyed.set(key, { captures, indexes: [...everywhere, i] });
		} else {
			group.captures += captures;
			group.indexes.push(i);
		}
	}

	let largest = 0;

	for (const group of keyed.values()) {
		largest = Math.max(largest, group.captures + everywhereCaptures);
	}

	if (
		keyed.size === 0 ||
		(!isLarge &&
			largest * 2 > total &&
			total - largest < MIN_PARTITION_CAPTURES)
	) {
		return undefined;
	}

	const buckets = new Map<string, RouterBucket>();

	for (const [key, group] of keyed) {
		buckets.set(
			key,
			createBucket(method, entries, group.indexes, full, true),
		);
	}

	const fallback =
		everywhere.length === 0
			? { endpoints: [], regexp: NEVER, source: undefined }
			: createBucket(method, entries, everywhere, full, true);

	return { ...fallback, buckets, depth, miss };
};

export const createMethodData = (
	method: string,
	entries: readonly RouterEntry[],
	miss: MethodData["miss"],
	full?: MethodData,
): MethodData => {
	const partitioned = partition(method, entries, miss, full);

	if (partitioned !== undefined) {
		return partitioned;
	}

	const indexes: number[] = [];

	for (let i = 0; i < entries.length; i++) {
		indexes.push(i);
	}

	return {
		...createBucket(method, entries, indexes, full, false),
		buckets: undefined,
		depth: 0,
		miss,
	};
};

const selectBucket = (
	methodData: MethodData,
	url: string,
): RouterBucket | undefined => {
	const start = pathStart(url);
	const bucket =
		methodData.buckets!.get(keyOf(url, start, methodData.depth)) ??
		(methodData.endpoints.length === 0 ? undefined : methodData);

	if (bucket !== undefined) {
		(bucket.regexp ??= new RegExp(bucket.source!, "uy")).lastIndex = start;
	}

	return bucket;
};

export const find = (
	methodData: MethodData,
	url: string,
	matched?: RegExpExecArray[],
): Endpoint | undefined => {
	const bucket =
		methodData.buckets === undefined
			? methodData
			: selectBucket(methodData, url);
	const match = bucket?.regexp!.exec(url);

	if (match !== undefined && match !== null) {
		const { endpoints } = bucket!;

		for (let i = 0; i < endpoints.length; i++) {
			if (match[endpoints[i]!.markerOffset] !== undefined) {
				matched?.push(match);

				return endpoints[i];
			}
		}
	}

	return undefined;
};

export const dispatch = (
	methodData: MethodData,
	request: Request,
	server: Bun.Server<unknown> | undefined,
): MaybePromise<Response> => {
	const { url } = request;
	const bucket =
		methodData.buckets === undefined
			? methodData
			: selectBucket(methodData, url);

	if (bucket === undefined) {
		return methodData.miss(request, server);
	}

	const match = bucket.regexp!.exec(url);

	if (match !== null) {
		const { endpoints } = bucket;

		for (let i = 0; i < endpoints.length; i++) {
			const endpoint = endpoints[i]!;

			if (match[endpoint.markerOffset] !== undefined) {
				return endpoint.dispatch(request, server, match);
			}
		}
	}

	return methodData.miss(request, server);
};
