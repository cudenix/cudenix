const NONE = new Error("expected a rejection");

export const rejection = async (pending: unknown): Promise<unknown> => {
	const [result] = await Promise.allSettled([
		typeof pending === "function" ? (pending as () => unknown)() : pending,
	]);

	return result.status === "rejected" ? result.reason : Promise.reject(NONE);
};
