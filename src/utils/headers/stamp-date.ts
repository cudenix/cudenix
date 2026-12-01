import { httpDate } from "@/utils/headers/http-date";

// Bun sends no Date on a HEAD reply, which RFC 9110 requires from a server with a clock
export const stampDate = (response: Response): Response => {
	const { headers } = response;

	if (!headers.has("date")) {
		headers.set("date", httpDate());
	}

	return response;
};
