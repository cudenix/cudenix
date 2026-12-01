import { client } from "@/ecosystem/client/client";

import { app } from "./response";

const api = client(app);

export const calls = async () => ({
	created: await api.users.post({ body: { name: "b" } }),
	list: await api.users.get(),
	one: await api.users[":id"].get({ params: { id: "1" } }),
	plain: await api.users.plain.get(),
	raw: await api.users.raw.get(),
});

export interface Usages {
	calls: Awaited<ReturnType<typeof calls>>;
}
