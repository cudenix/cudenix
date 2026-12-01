import { percentDecode } from "@/utils/encodings/percent-decode";

const NAME_CACHE_MAX_LENGTH = 64;
const NAME_CACHE_SIZE = 1024;

let nameCache: string[] | undefined;

export const parseCookies = (header: string): Record<string, string> => {
	const cookies: Record<string, string> = {};

	if (!header) {
		return cookies;
	}

	const names = (nameCache ??= new Array<string>(NAME_CACHE_SIZE).fill(""));

	const { length } = header;

	let percentIndex = header.indexOf("%");
	let end = 0;

	for (let start = 0; start < length; start = end + 1) {
		end = header.indexOf(";", start);

		if (end === -1) {
			end = length;
		}

		let nameStart = start;

		while (nameStart < end) {
			const charCode = header.charCodeAt(nameStart);

			if (charCode !== 32 && charCode !== 9) {
				break;
			}

			nameStart++;
		}

		let equalsIndex = nameStart;
		let hash = 0;

		while (equalsIndex < end) {
			const charCode = header.charCodeAt(equalsIndex);

			if (charCode === 61) {
				break;
			}

			hash = ((hash << 5) - hash + charCode) | 0;
			equalsIndex++;
		}

		if (equalsIndex === end) {
			continue;
		}

		let nameEnd = equalsIndex;

		while (nameEnd > nameStart) {
			const charCode = header.charCodeAt(nameEnd - 1);

			if (charCode !== 32 && charCode !== 9) {
				break;
			}

			nameEnd--;
		}

		if (nameEnd === nameStart) {
			continue;
		}

		let valueStart = equalsIndex + 1;
		let valueEnd = end;

		while (valueStart < valueEnd) {
			const charCode = header.charCodeAt(valueStart);

			if (charCode !== 32 && charCode !== 9) {
				break;
			}

			valueStart++;
		}

		while (valueEnd > valueStart) {
			const charCode = header.charCodeAt(valueEnd - 1);

			if (charCode !== 32 && charCode !== 9) {
				break;
			}

			valueEnd--;
		}

		const nameLength = nameEnd - nameStart;

		let name: string;

		if (nameLength === 1) {
			name = header[nameStart]!;
		} else {
			const slot = hash & (NAME_CACHE_SIZE - 1);

			name = names[slot]!;

			if (
				name.length !== nameLength ||
				!header.startsWith(name, nameStart)
			) {
				name = header.slice(nameStart, nameEnd);

				if (nameLength <= NAME_CACHE_MAX_LENGTH) {
					names[slot] = name;
				}
			}
		}

		if (percentIndex !== -1 && percentIndex < valueStart) {
			percentIndex = header.indexOf("%", valueStart);
		}

		if (Object.hasOwn(cookies, name)) {
			continue;
		}

		const value = header.slice(valueStart, valueEnd);
		const decoded =
			percentIndex !== -1 && percentIndex < valueEnd
				? percentDecode(value)
				: value;

		// a plain assignment would call the inherited __proto__ setter
		if (name === "__proto__") {
			Object.defineProperty(cookies, name, {
				configurable: true,
				enumerable: true,
				value: decoded,
				writable: true,
			});
		} else {
			cookies[name] = decoded;
		}
	}

	return cookies;
};
