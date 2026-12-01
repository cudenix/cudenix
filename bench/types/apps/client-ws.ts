import { client } from "@/ecosystem/client/client";

import { app } from "./ws";

const api = client(app);
const headers = { authorization: "secret" };

export const sockets = () => {
	const room = api.rooms[":room"].ws({
		headers,
		params: { room: "a" },
		query: { since: "1" },
	});

	room.onmessage = (event) => event.data.at.length;
	room.send({ text: "hi" });

	const echo = api.tools.echo.ws({ headers });
	const bytes = api.tools.bytes.ws({ headers });

	bytes.send(new Uint8Array(1));
	bytes.onmessage = (event) => event.data.toFixed(0);

	return { bytes, echo, history: api.rooms[":room"].get, room };
};

export interface Usages {
	sockets: ReturnType<typeof sockets>;
}
