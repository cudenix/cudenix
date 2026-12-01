import { describe, expect, expectTypeOf, it } from "bun:test";

import { joinPath } from "@/utils/paths/join-path";
import type { MergePaths } from "@/utils/types/merge-paths";

describe("joinPath", () => {
	it.each([
		["/users/", "/me", "/users/me"],
		["/users", "/", "/users"],
		["", "/a//b/", "/a/b/"],
		["/v1//", "//", "/v1"],
		["", "/", "/"],
		["/", "/", "/"],
		["", "", "/"],
		["//", "/a", "/a"],
		["/a/", "/b/", "/a/b/"],
		["/", "/a/", "/a/"],
		["/a/", "/", "/a"],
		["/a", "//", "/a"],
		["/a//b//", "/c", "/a/b/c"],
	])("should join %p and %p as %p", (prefix, path, joined) => {
		expect(joinPath(prefix, path)).toBe(joined);
	});

	it("should agree with MergePaths", () => {
		expectTypeOf<
			MergePaths<"/users/", "/me">
		>().toEqualTypeOf<"/users/me">();
		expect(joinPath("/users/", "/me")).toBe("/users/me");
		expectTypeOf<MergePaths<"/users", "/">>().toEqualTypeOf<"/users">();
		expect(joinPath("/users", "/")).toBe("/users");
		expectTypeOf<MergePaths<"/", "/a//b/">>().toEqualTypeOf<"/a/b/">();
		expect(joinPath("/", "/a//b/")).toBe("/a/b/");
		expectTypeOf<MergePaths<"/v1//", "//">>().toEqualTypeOf<"/v1">();
		expect(joinPath("/v1//", "//")).toBe("/v1");
		expectTypeOf<MergePaths<"/", "/">>().toEqualTypeOf<"/">();
		expect(joinPath("/", "/")).toBe("/");
		expectTypeOf<MergePaths<"/a/", "/b/">>().toEqualTypeOf<"/a/b/">();
		expect(joinPath("/a/", "/b/")).toBe("/a/b/");
		expectTypeOf<MergePaths<"/", "/a/">>().toEqualTypeOf<"/a/">();
		expect(joinPath("/", "/a/")).toBe("/a/");
		expectTypeOf<MergePaths<"/a/", "/">>().toEqualTypeOf<"/a">();
		expect(joinPath("/a/", "/")).toBe("/a");
		expectTypeOf<MergePaths<"/a", "//">>().toEqualTypeOf<"/a">();
		expect(joinPath("/a", "//")).toBe("/a");
		expectTypeOf<MergePaths<"//", "/a">>().toEqualTypeOf<"/a">();
		expect(joinPath("//", "/a")).toBe("/a");
		expectTypeOf<MergePaths<"/a//b//", "/c">>().toEqualTypeOf<"/a/b/c">();
		expect(joinPath("/a//b//", "/c")).toBe("/a/b/c");
	});
});
