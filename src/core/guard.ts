const INTERNAL_SERVER_ERROR_INIT = { status: 500 };

export const logError = (error: unknown): void => {
	// oxlint-disable-next-line eslint/no-console -- the last resort logs what no client can be told, without leaking it
	console.error(error);
};

export const internalServerError = (error: unknown): Response => {
	logError(error);

	return new Response(undefined, INTERNAL_SERVER_ERROR_INIT);
};
