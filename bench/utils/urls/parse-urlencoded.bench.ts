import {
	type BenchVariant,
	instancesOf,
	runBench,
	sourceOf,
} from "../../harness";

type Reader = (request: Request) => Promise<Record<string, unknown>>;

type Subject = (name: string) => Reader;

const FILES = [
	"src/utils/encodings/hex-values.ts",
	"src/utils/urls/parse-urlencoded.ts",
];

const reader = (
	name: string,
	source: string,
	decided = true,
): BenchVariant<Subject> => ({
	decided,
	load: (root, copy) => {
		const read = `${source}\n${sourceOf(root, FILES, "read")}`;

		return instancesOf(read, copy);
	},
	name,
});

const encoder = new TextEncoder();

const login = (i: number): string =>
	new URLSearchParams([
		["email", `cliente${i}@ejemplo.com`],
		["remember", "true"],
		["redirect", "/cuenta/pedidos"],
		["locale", "es-UY"],
	]).toString();

const order = (i: number): string => {
	const fields = new URLSearchParams([
		["order", `UY-2026-${3008 + i}`],
		["customer", "María Rodríguez"],
		["email", `cliente${i}@ejemplo.com`],
		["address", "Av. 18 de Julio 1234, apto 5"],
		["city", "Montevideo"],
		["postal", "11200"],
		["country", "UY"],
		["delivery", "Retiro en local"],
		["notes", "Avisar al llegar. Timbre 4B."],
		["currency", "UYU"],
		["discount", ""],
		["receipt", "electrónica"],
	]);

	for (const sku of ["café-molido", "taza-250ml", "filtro-02"]) {
		fields.append("sku", sku);
	}

	return fields.toString();
};

const escapes = [
	"?ticket=42&=v&tag=uno&tag=dos",
	"city=S%C3%A3o+Paulo&note=%A",
	"a=1&a=2&b=%zz&c=+x+&=v&d",
	"k%20=v%2B&k+=w",
];

const repeated = (keys: number, times: number, i: number): string => {
	const pairs: string[] = [];

	for (let time = 0; time < times; time++) {
		for (let key = 0; key < keys; key++) {
			pairs.push(`option${key}=${i + time}`);
		}
	}

	return pairs.join("&");
};

const requests = (make: (i: number) => string): (() => Request[]) => {
	const payloads = Array.from({ length: 32 }, (_, i) =>
		encoder.encode(make(i)),
	);

	return () =>
		payloads.map(
			(body) =>
				new Request("http://localhost/form", {
					body,
					headers: {
						"content-type": "application/x-www-form-urlencoded",
					},
					method: "POST",
				}),
		);
};

await runBench<Subject, Request>({
	async: true,
	scenarios: [
		{ inputs: requests(login), name: "login" },
		{ inputs: requests(order), name: "order" },
		{
			inputs: requests((i) => escapes[i % escapes.length]!),
			name: "escapes",
		},
		{ inputs: requests((i) => repeated(16, 4, i)), name: "repeated keys" },
		{
			inputs: requests((i) => repeated(2000, 2, i)),
			name: "many repeated keys",
		},
	],
	target: (create, scenario) => create(scenario.name),
	title: "parseUrlencoded (form body)",
	variants: [
		reader(
			"current",
			"const read = (request) => request.text().then((text) => parseUrlencoded(text, 0, text.length, false));",
			false,
		),
		reader(
			"FormData",
			"const read = (request) => request.formData().then((form) => form.toJSON());",
		),
		reader(
			"URLSearchParams",
			'const read = (request) => request.text().then((text) => new URLSearchParams(text.startsWith("?") ? "?" + text : text).toJSON());',
		),
	],
});
