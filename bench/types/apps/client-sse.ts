import { client } from "@/ecosystem/client/client";

import { app } from "./sse";

const api = client(app);
const headers = { authorization: "secret" };

export const calls = async () => {
	const room = await api.feeds[":room"].get({
		headers,
		params: { room: "a" },
		query: { since: "1" },
	});
	const frames: unknown[] = [];

	if (room.success) {
		for await (const frame of room.content) {
			switch (frame.event) {
				case "message": {
					frames.push(frame.data.text);
					break;
				}
				case "return": {
					const { data } = frame;

					frames.push(
						data === undefined
							? undefined
							: data.success
								? data.content.seen
								: typeof data.content === "object" &&
									  "reason" in data.content
									? data.content.reason
									: data.status,
					);
					break;
				}
				case "typing": {
					frames.push(frame.data.typing);
					break;
				}
				default:
			}
		}
	}

	return {
		chat: await api.feeds.chat.post({ body: { prompt: "a b c" }, headers }),
		frames,
		room,
		ticks: await api.feeds.ticks.get({ headers }),
	};
};

export interface Usages {
	calls: Awaited<ReturnType<typeof calls>>;
}
