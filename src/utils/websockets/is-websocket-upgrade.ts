const WEBSOCKET_TOKEN = /(?:^|,)[\t ]*websocket[\t ]*(?:,|$)/iu;

const UPGRADE_TOKEN = /(?:^|,)[\t ]*upgrade[\t ]*(?:,|$)/iu;

export const isWebSocketUpgrade = (headers: Headers): boolean => {
	const upgrade = headers.get("upgrade");

	// browsers send exactly these values, and comparing first skips the token scan
	if (
		upgrade === null ||
		(upgrade !== "websocket" && !WEBSOCKET_TOKEN.test(upgrade))
	) {
		return false;
	}

	const connection = headers.get("connection");

	return (
		connection !== null &&
		(connection === "Upgrade" || UPGRADE_TOKEN.test(connection))
	);
};
