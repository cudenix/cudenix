import { defineConfig } from "oxfmt";

export default defineConfig({
	ignorePatterns: ["**/.agents/**", "**/.claude/**"],
	jsdoc: true,
	objectWrap: "collapse",
	sortImports: true,
	sortPackageJson: { sortScripts: true },
	tabWidth: 4,
	useTabs: true,
});
