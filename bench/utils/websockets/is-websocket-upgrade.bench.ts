import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type IsUpgrade = (headers: Headers) => boolean;

type Subject = (name: string) => IsUpgrade;

const FILE = "src/utils/websockets/is-websocket-upgrade.ts";
const BATCH = 256;

const TOKEN_SCAN = String.raw`const WEBSOCKET_TOKEN = /(?:^|,)[\t ]*websocket[\t ]*(?:,|$)/iu;
const UPGRADE_TOKEN = /(?:^|,)[\t ]*upgrade[\t ]*(?:,|$)/iu;
const isWebSocketUpgrade = (headers) => {
	const upgrade = headers.get("upgrade");
	if (upgrade === null || !WEBSOCKET_TOKEN.test(upgrade)) {
		return false;
	}
	const connection = headers.get("connection");
	return connection !== null && UPGRADE_TOKEN.test(connection);
};
return isWebSocketUpgrade;`;

const HANDSHAKE = {
	"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
	"sec-websocket-version": "13",
};

const scenario = (
	name: string,
	headers: Readonly<Record<string, string>>,
): BenchScenario<Headers> => {
	const list = Array.from(
		{ length: BATCH },
		() =>
			new Headers({
				accept: "*/*",
				host: "localhost",
				"user-agent": "bench",
				...headers,
			}),
	);

	return { inputs: () => list, name };
};

await runBench<Subject, Headers>({
	check: (output) =>
		typeof output === "boolean"
			? undefined
			: `returned ${Bun.inspect(output)}`,
	scenarios: [
		scenario("plain GET", {}),
		scenario("browser handshake", {
			...HANDSHAKE,
			connection: "Upgrade",
			upgrade: "websocket",
		}),
		scenario("keep-alive, Upgrade", {
			...HANDSHAKE,
			connection: "keep-alive, Upgrade",
			upgrade: "websocket",
		}),
		scenario("upgrade without connection", {
			...HANDSHAKE,
			upgrade: "websocket",
		}),
		scenario("foreign upgrade", { connection: "Upgrade", upgrade: "h2c" }),
	],
	target: (create, { name }) => create(name),
	title: "isWebSocketUpgrade",
	variants: [
		sourceVariant("current", (root) =>
			sourceOf(root, FILE, "isWebSocketUpgrade"),
		),
		sourceVariant("token scan only", () => TOKEN_SCAN, { decided: true }),
	],
});
