const REGISTRY_KEY: unique symbol = Symbol.for("cudenix.in-memory-requests");

const registry = globalThis as {
	[REGISTRY_KEY]?: WeakSet<Request>;
} & typeof globalThis;

// a global registry lets two installed copies of the package share the mark
export const IN_MEMORY_REQUESTS: WeakSet<Request> = (registry[REGISTRY_KEY] ??=
	new WeakSet<Request>());

// a property costs a fifth of a WeakSet add on every app.fetch of a listening app, and Symbol.for shares it between two installed copies
export const UNSERVED: unique symbol = Symbol.for("cudenix.unserved-request");

export interface UnservedRequest extends Request {
	[UNSERVED]?: true;
}
