import { describe, expect, it } from "bun:test";

import { isWebSocketUpgrade } from "@/utils/websockets/is-websocket-upgrade";

const headersOf = (
	upgrade: string | undefined,
	connection: string | undefined,
): Headers => {
	const headers = new Headers();

	if (upgrade !== undefined) {
		headers.set("upgrade", upgrade);
	}

	if (connection !== undefined) {
		headers.set("connection", connection);
	}

	return headers;
};

describe("isWebSocketUpgrade", () => {
	it.each([
		["the canonical pair", "websocket", "Upgrade"],
		["any letter case", "WebSocket", "UPGRADE"],
		["websocket in an upgrade list", "h2c, websocket", "Upgrade"],
		["websocket first in an upgrade list", "websocket,h2c", "Upgrade"],
		["upgrade in a connection list", "websocket", "keep-alive, Upgrade"],
		[
			"upgrade first in a connection list",
			"websocket",
			"Upgrade,keep-alive",
		],
		[
			"tabs around the tokens",
			"h2c,\twebsocket\t",
			"keep-alive,\tupgrade\t",
		],
		["spaces around the tokens", " websocket ", " upgrade "],
	] as const)("should accept %s", (_, upgrade, connection) => {
		expect(isWebSocketUpgrade(headersOf(upgrade, connection))).toBe(true);
	});

	it.each([
		["no upgrade header", undefined, "Upgrade"],
		["no connection header", "websocket", undefined],
		["a connection without upgrade", "websocket", "keep-alive"],
		["another protocol", "h2c", "Upgrade"],
		["a token that contains websocket", "notwebsocket", "Upgrade"],
		["a token that starts with websocket", "websocket2", "Upgrade"],
		["a versioned token", "websocket/13", "Upgrade"],
		["a token that contains upgrade", "websocket", "upgraded"],
		["a token that ends with upgrade", "websocket", "noupgrade"],
		["an empty upgrade", "", "Upgrade"],
		["an empty connection", "websocket", ""],
	] as const)("should reject %s", (_, upgrade, connection) => {
		expect(isWebSocketUpgrade(headersOf(upgrade, connection))).toBe(false);
	});
});
