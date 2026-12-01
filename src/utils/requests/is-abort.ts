export const isAbort = (
	error: unknown,
	request: Pick<Request, "signal"> | undefined,
): boolean => {
	// the signal is read only on failure: Bun creates it on first access
	const signal = request?.signal;

	return (
		signal?.aborted === true &&
		(error === signal.reason ||
			(error as Error | null | undefined)?.name === "AbortError")
	);
};
