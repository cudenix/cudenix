const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/iu;
const HEX_LETTER = /[A-F]/gu;

// a url parser turns a backslash into "/", so no param captures the raw one Bun hands on without a valid Host
const PARAM_BARE = String.raw`\/[^/\\\s?#]+`;
const PARAM_CAPTURE = String.raw`\/([^/\\\s?#]+)`;
const PARAM_FLAG_NONE = 0;
export const PARAM_FLAG_REST = 2;
const PARAM_NAME = /^[A-Za-z_$][\w$]*$/u;
const PARAM_RANK = 1;
const OPTIONAL_PARAM_RANK = 2;

const REGEXP_SYNTAX = "$()*+.[]|";

// a rest refuses a segment that decodes to a slash, a backslash or NUL, so Allow and the retry after a refused match skip it
const UNSAFE_ESCAPE_BARE = String.raw`%(?:2[fF]|5[cC]|00)`;
// one lookahead per segment, not per char, keeps a long path under the frames past which the RegExp JIT falls back to a ~40x slower interpreter
const REST_SEGMENT_BARE = String.raw`(?![^/\\\s?#]*${UNSAFE_ESCAPE_BARE})[^/\\\s?#]+`;
const REST_BARE = String.raw`\/(?:${REST_SEGMENT_BARE}/)*${REST_SEGMENT_BARE}`;
const REST_CAPTURE = String.raw`\/((?:[^/\\\s?#]+/)*(?:[^/\\\s?#]+))`;
// an optional rest that ends the path takes the rest of it, trailing slash and empty segments included, so it can stand as a catch-all
const REST_TAIL_BARE = String.raw`\/(?![^\\\s?#]*${UNSAFE_ESCAPE_BARE})[^\\\s?#]+`;
const REST_TAIL_CAPTURE = String.raw`\/([^\\\s?#]+)`;
const REST_INNER_TAIL_BARE = String.raw`\/(?![^\\\s?#]*${UNSAFE_ESCAPE_BARE})[^\\\s?#]*`;
const REST_INNER_TAIL_CAPTURE = String.raw`\/([^\\\s?#]*)`;
const REST_RANK = 3;
const OPTIONAL_REST_RANK = 4;

const STATIC_RANK = 0;
const STATIC_SEGMENT_SYNTAX = /[^!-~]|["#$()*+.<>?[\]^`{|}]/gu;

const bothCases = (letter: string): string =>
	`[${letter}${letter.toLowerCase()}]`;

const escapeStaticCharacter = (character: string): string =>
	REGEXP_SYNTAX.includes(character)
		? `\\${character}`
		: encodeURIComponent(character.toWellFormed()).replaceAll(
				HEX_LETTER,
				bothCases,
			);

const rejectDotSegment = (path: string, content: string): void => {
	if (DOT_SEGMENT.test(content)) {
		throw new Error(
			`route path "${path}" has the dot segment "${content}", which a url never keeps`,
		);
	}
};

export const compilePathPattern = (
	path: string,
): {
	bare: string;
	first: string;
	paramFlags: number[];
	paramKeys: string[];
	pattern: string;
	ranks: number[];
} => {
	if (path.includes("\\")) {
		throw new Error(`route path "${path}" cannot contain a backslash`);
	}

	const parts = path.split("/");
	const paramFlags: number[] = [];
	const paramKeys: string[] = [];
	const ranks: number[] = [];

	let areAllSegmentsOptional = true;
	let bare = "";
	let openBare = "";
	let openClose = "";
	let openPattern = "";
	let pattern = "";

	for (let i = 1; i < parts.length; i++) {
		const part = parts[i]!;
		const isOptional = part.endsWith("?");
		const content = isOptional ? part.slice(0, -1) : part;
		const first = content.charCodeAt(0);

		let bareSegment: string;
		let segment: string;

		if (content === "*") {
			throw new Error(
				`route path "${path}" uses "*"; use ...name or ...name?`,
			);
		}

		if (first === 58 || (first === 46 && content.startsWith("..."))) {
			const isRest = first === 46;
			const name = content.slice(isRest ? 3 : 1);

			if (!PARAM_NAME.test(name)) {
				throw new Error(
					`route path "${path}" has an invalid param name "${name}"`,
				);
			}

			if (isRest && paramFlags.includes(PARAM_FLAG_REST)) {
				throw new Error(
					`route path "${path}" has more than one rest param`,
				);
			}

			if (paramKeys.includes(name)) {
				throw new Error(
					`route path "${path}" repeats the param name "${name}"`,
				);
			}

			paramFlags.push(isRest ? PARAM_FLAG_REST : PARAM_FLAG_NONE);
			paramKeys.push(name);
			ranks.push(
				isRest
					? isOptional
						? OPTIONAL_REST_RANK
						: REST_RANK
					: isOptional
						? OPTIONAL_PARAM_RANK
						: PARAM_RANK,
			);

			if (!isRest) {
				bareSegment = PARAM_BARE;
				segment = PARAM_CAPTURE;
			} else if (!isOptional || i !== parts.length - 1) {
				bareSegment = REST_BARE;
				segment = REST_CAPTURE;
			} else if (i === 1) {
				bareSegment = REST_TAIL_BARE;
				segment = REST_TAIL_CAPTURE;
			} else {
				bareSegment = REST_INNER_TAIL_BARE;
				segment = REST_INNER_TAIL_CAPTURE;
			}
		} else {
			if (isOptional) {
				throw new Error(
					`route path "${path}" makes the static segment "${content}" optional; only :name? and ...name? can be optional`,
				);
			}

			if (first === 46 || first === 37) {
				rejectDotSegment(path, content);
			}

			ranks.push(STATIC_RANK);

			segment = `\\/${content.replaceAll(STATIC_SEGMENT_SYNTAX, escapeStaticCharacter)}`;
			bareSegment = segment;
		}

		if (isOptional) {
			openBare += `(?:${bareSegment}`;
			openClose += ")?";
			openPattern += `(?:${segment}`;
		} else {
			areAllSegmentsOptional = false;

			if (openClose !== "") {
				bare += openBare + openClose;
				pattern += openPattern + openClose;
				openBare = "";
				openClose = "";
				openPattern = "";
			}

			bare += bareSegment;
			pattern += segment;
		}
	}

	bare += openBare + openClose;
	pattern += openPattern + openClose;

	if (areAllSegmentsOptional) {
		bare = `(?:${bare}|\\/)`;
		pattern = `(?:${pattern}|\\/)`;
	}

	return {
		bare,
		// a route that starts with a param keys as ":", which no static segment can be
		first: ranks[0] === STATIC_RANK ? parts[1]! : ":",
		paramFlags,
		paramKeys,
		// the trailing "()" marks which route matched
		pattern: `${pattern}()`,
		ranks,
	};
};

const strictCapture = (bare: string): string => `\\/(${bare.slice(2)})`;

export const toStrictPattern = (pattern: string): string =>
	pattern
		.replace(REST_CAPTURE, () => strictCapture(REST_BARE))
		.replace(REST_TAIL_CAPTURE, () => strictCapture(REST_TAIL_BARE))
		.replace(REST_INNER_TAIL_CAPTURE, () =>
			strictCapture(REST_INNER_TAIL_BARE),
		);
