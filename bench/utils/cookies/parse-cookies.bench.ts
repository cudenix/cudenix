import {
	type BenchScenario,
	type BenchVariant,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

type Parser = (header: string) => Record<string, string>;

type Subject = (name: string) => Parser;

const DECODER_FILES = [
	"src/utils/encodings/hex-values.ts",
	"src/utils/encodings/percent-decode.ts",
];

const NULLISH_ASSIGN = `const NAME_CACHE_MAX_LENGTH = 64;
const NAME_CACHE_SIZE = 1024;
const nameCache = Array.from({ length: NAME_CACHE_SIZE }, () => "");
const parse = (header) => {
	const cookies = {};
	if (!header) {
		return cookies;
	}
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
		let name;
		if (nameLength === 1) {
			name = header[nameStart];
		} else {
			const slot = hash & (NAME_CACHE_SIZE - 1);
			name = nameCache[slot];
			if (name.length !== nameLength || !header.startsWith(name, nameStart)) {
				name = header.slice(nameStart, nameEnd);
				if (nameLength <= NAME_CACHE_MAX_LENGTH) {
					nameCache[slot] = name;
				}
			}
		}
		if (percentIndex !== -1 && percentIndex < valueStart) {
			percentIndex = header.indexOf("%", valueStart);
		}
		cookies[name] ??=
			percentIndex !== -1 && percentIndex < valueEnd
				? percentDecode(header.slice(valueStart, valueEnd))
				: header.slice(valueStart, valueEnd);
	}
	return cookies;
};`;

const CURSOR = `const skipSpace = (header, start, end) => {
	while (start < end) {
		const code = header.charCodeAt(start);
		if (code !== 32 && code !== 9) {
			break;
		}
		start++;
	}
	return start;
};
const trimEnd = (header, start, end) => {
	while (start < end) {
		const code = header.charCodeAt(end - 1);
		if (code !== 32 && code !== 9) {
			break;
		}
		end--;
	}
	return end;
};
const parse = (header) => {
	const cookies = {};
	let percentIndex = header.indexOf("%");
	let equals = -1;
	let end = 0;
	for (let start = 0; start < header.length; start = end + 1) {
		if (equals < start) {
			equals = header.indexOf("=", start);
			if (equals === -1) {
				break;
			}
		}
		end = header.indexOf(";", start);
		if (end === -1) {
			end = header.length;
		}
		if (equals >= end) {
			continue;
		}
		const nameStart = skipSpace(header, start, equals);
		const nameEnd = trimEnd(header, nameStart, equals);
		if (nameStart === nameEnd) {
			continue;
		}
		const name = readName(header, nameStart, nameEnd);
		if (Object.hasOwn(cookies, name)) {
			continue;
		}
		const valueStart = skipSpace(header, equals + 1, end);
		const valueEnd = trimEnd(header, valueStart, end);
		if (percentIndex !== -1 && percentIndex < valueStart) {
			percentIndex = header.indexOf("%", valueStart);
		}
		const value = header.slice(valueStart, valueEnd);
		const decoded =
			percentIndex !== -1 && percentIndex < valueEnd
				? percentDecode(value)
				: value;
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
};`;

const FINGERPRINT_NAME = `const NAME_CACHE_MAX_LENGTH = 64;
const NAME_CACHE_SIZE = 1024;
const fingerprintNames = Array.from({ length: NAME_CACHE_SIZE }, () => "");
const readName = (header, start, end) => {
	const length = end - start;
	if (length === 1) {
		return header[start];
	}
	const slot =
		(length * 31 + header.charCodeAt(start) * 17 + header.charCodeAt(end - 1)) &
		(NAME_CACHE_SIZE - 1);
	const cachedName = fingerprintNames[slot];
	if (cachedName.length === length && header.startsWith(cachedName, start)) {
		return cachedName;
	}
	const name = header.slice(start, end);
	if (length <= NAME_CACHE_MAX_LENGTH) {
		fingerprintNames[slot] = name;
	}
	return name;
};`;

const SLICE_NAME =
	"const readName = (header, start, end) => header.slice(start, end);";

const instances =
	(source: (root: string) => string) =>
	(root: string, copy: string): Subject => {
		const code = source(root);

		return instancesOf(code, copy);
	};

const alternative = (name: string, source: string): BenchVariant<Subject> => ({
	decided: true,
	load: instances(
		(root) => `${source}\n${sourceOf(root, DECODER_FILES, "parse")}`,
	),
	name,
});

const session = (i: number): string =>
	`sid=s_07fa81b552e632a991d89b3dc451${i.toString(16).padStart(4, "0")}`;

const preferences = (i: number): string =>
	[
		`csrf=87901b2e9f91c018cb6${i}`,
		"lang=es-UY",
		"currency=UYU",
		"theme=light",
		`cart_id=uy-${7200 + i}`,
		"consent=analytics%3Dyes%26ads%3Dno",
		"region=Montevideo",
		"source=invitation",
		"view=compact",
	].join("; ");

const headers = (
	count: number,
	make: (i: number) => string,
): BenchScenario<string>["inputs"] => {
	const list = Array.from({ length: count }, (_, i) => make(i));

	return () => list;
};

await runBench<Subject, string>({
	scenarios: [
		{
			inputs: headers(
				128,
				(i) =>
					`${session(i)}; lang=es-UY; theme=${i % 2 === 0 ? "light" : "dark"}`,
			),
			name: "3 stable",
		},
		{
			inputs: headers(128, (i) => `${session(i)}; ${preferences(i)}`),
			name: "10 stable",
		},
		{
			inputs: headers(
				2048,
				(i) =>
					`${session(i)}; locale=es; exp_${i}=on; campaign_${i % 127}=UY; return_to=%2Fshop%2Fcart`,
			),
			name: "5 rotating",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "parseCookies",
	variants: [
		{
			load: instances((root) =>
				sourceOf(
					root,
					[...DECODER_FILES, "src/utils/cookies/parse-cookies.ts"],
					"parseCookies",
				),
			),
			name: "current",
		},
		alternative("nullish assign", NULLISH_ASSIGN),
		alternative(
			"Bun.CookieMap",
			"const parse = (header) => new Bun.CookieMap(header).toJSON();",
		),
		alternative("own fields / slice", `${SLICE_NAME}\n${CURSOR}`),
		alternative(
			"own fields / fingerprint",
			`${FINGERPRINT_NAME}\n${CURSOR}`,
		),
	],
});
