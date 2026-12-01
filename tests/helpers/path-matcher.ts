import { compilePathPattern } from "@/utils/paths/compile-path-pattern";

export const pathMatcher = (path: string): RegExp =>
	new RegExp(`^${compilePathPattern(path).pattern}$`, "u");
