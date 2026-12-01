const BROWSER_COOKIES =
	"a browser cannot send the cookies of a call, only those of its own cookie jar";

const withoutCookies = (
	header: string,
	cookies: Readonly<Record<string, string>>,
): string => {
	const pairs = header.split(";");

	let kept = "";

	for (let i = 0; i < pairs.length; i++) {
		const pair = pairs[i]!.trim();
		const at = pair.indexOf("=");

		if (
			pair !== "" &&
			!Object.hasOwn(cookies, at === -1 ? pair : pair.slice(0, at))
		) {
			kept += `${kept === "" ? "" : "; "}${pair}`;
		}
	}

	return kept;
};

export const cookieHeader = (
	inherited: null | string,
	cookies: Readonly<Record<string, string>>,
	browser = typeof Bun === "undefined",
): string => {
	if (browser) {
		throw new TypeError(BROWSER_COOKIES);
	}

	const names = Object.keys(cookies);

	let cookie = inherited === null ? "" : withoutCookies(inherited, cookies);

	for (let i = 0; i < names.length; i++) {
		cookie += `${cookie === "" ? "" : "; "}${names[i]}=${encodeURIComponent(cookies[names[i]!]!)}`;
	}

	return cookie;
};
