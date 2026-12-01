import { client } from "@/ecosystem/client/client";

import { app } from "./plugins";

const api = client(app);

export const calls = async () => ({
	deleted: await api.users[":id"].delete({ params: { id: "1" } }),
	health: await api.health.get(),
	list: await api.users.get(),
	one: await api.users[":id"].get({ params: { id: "1" } }),
});

export interface Usages {
	calls: Awaited<ReturnType<typeof calls>>;
}
