let expires = 0;
let formatted = "";

export const httpDate = (): string => {
	const now = Date.now();

	if (now >= expires || now < expires - 1000) {
		expires = now - (now % 1000) + 1000;
		formatted = new Date(now).toUTCString();
	}

	return formatted;
};
