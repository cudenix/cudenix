export const LITERAL_SYNTAX_SOURCE = '[^!-~]|["#<>?^`{}]';

const LITERAL_SYNTAX = new RegExp(LITERAL_SYNTAX_SOURCE, "gu");
const LITERAL_SYNTAX_TEST =
	/* @__PURE__ */
	new RegExp(LITERAL_SYNTAX_SOURCE, "u");

const encodeLiteralCharacter = (character: string): string =>
	encodeURIComponent(character.toWellFormed());

export const needsPathEncoding = (literal: string): boolean =>
	LITERAL_SYNTAX_TEST.test(literal);

export const encodePathLiteral = (literal: string): string =>
	literal.replaceAll(LITERAL_SYNTAX, encodeLiteralCharacter);
