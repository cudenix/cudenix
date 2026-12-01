import { client } from "@/ecosystem/client/client";

import { app } from "./baseline";

const api = client(app);
const headers = { authorization: "secret" };

export const calls = async () => ({
	created: await api.users.post({ body: { age: 1, name: "a" }, headers }),
	deleted: await api.users[":id"].delete({ headers, params: { id: "1" } }),
	file: await api.users[":id"].posts.files["...path"].get({
		headers,
		params: { id: "1", path: ["a", "b"] },
	}),
	health: await api.health.get(),
	list: await api.users.get({ headers, query: { limit: "1" } }),
	one: await api.users[":id"].get({ headers, params: { id: "1" } }),
	optional: await api.optional[":a?"].get(),
	patched: await api.users[":id"].patch({
		body: { name: "b" },
		headers,
		params: { id: "1" },
		query: { dry: "true" },
	}),
	post: await api.users[":id"].posts[":postId"].get({
		headers,
		params: { id: "1", postId: "2" },
	}),
	posts: await api.users[":id"].posts.get({ headers, params: { id: "1" } }),
	search: await api.search.query(),
});

export const reads = async () => {
	const result = await calls();

	return [
		result.created.success
			? result.created.content.age
			: result.created.status,
		result.deleted.content,
		result.file.success ? result.file.content[0] : result.file.content,
		result.health.success
			? result.health.content.status
			: result.health.content,
		result.list.success
			? result.list.content[0]?.name
			: result.list.content,
		result.one.success ? result.one.content.id : result.one.content,
		result.optional.content,
		result.patched.success
			? result.patched.content.name
			: result.patched.content,
		result.post.success ? result.post.content.post : result.post.content,
		result.posts.success
			? result.posts.content[0]?.author
			: result.posts.content,
		result.search.content,
	] as const;
};
