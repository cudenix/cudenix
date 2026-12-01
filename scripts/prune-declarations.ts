import path from "node:path";

import {
	type Identifier,
	isClassDeclaration,
	isComputedPropertyName,
	isEnumDeclaration,
	isExportDeclaration,
	isExpressionWithTypeArguments,
	isFunctionDeclaration,
	isHeritageClause,
	isIdentifier,
	isImportDeclaration,
	isInterfaceDeclaration,
	isModuleDeclaration,
	isNamedExports,
	isNamedImports,
	isPropertyAccessExpression,
	isQualifiedName,
	isStringLiteral,
	isTypeAliasDeclaration,
	isTypeQueryNode,
	isVariableStatement,
	type Node,
	type SourceFile,
	type Statement,
	SyntaxKind,
} from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";

export interface PrunedDeclarations {
	readonly reached: ReadonlyMap<string, string>;
	readonly unresolved: readonly string[];
	readonly unsupported: readonly string[];
}

interface Declared {
	readonly exported: boolean;
	readonly meanings: readonly Meaning[];
	readonly names: readonly string[];
	readonly references: readonly Reference[];
	readonly statement: Statement;
}

interface Link {
	readonly file: string;
	readonly name: string;
	readonly specifier: Node;
}

type Meaning = "type" | "value";

interface Parsed {
	readonly declared: readonly Declared[];
	readonly imports: ReadonlyMap<number, Link>;
	readonly locals: ReadonlyMap<number, string>;
	readonly reExports: readonly ReExport[];
	readonly source: SourceFile;
}

interface ReExport extends Link {
	readonly exported: string;
	readonly meanings: readonly Meaning[];
}

interface Reference {
	readonly meaning: Meaning;
	readonly symbol: number;
}

interface Walked {
	readonly kept: ReadonlySet<Statement>;
	readonly linked: ReadonlySet<Node>;
	readonly named: ReadonlySet<string>;
	readonly unresolved: readonly string[];
}

const BOTH: readonly Meaning[] = ["type", "value"];
const TYPE: readonly Meaning[] = ["type"];
const VALUE: readonly Meaning[] = ["value"];
const CONFIG = "tsconfig.declarations.json";
const COMPILER_OPTIONS = {
	module: "Preserve",
	moduleResolution: "bundler",
	noEmit: true,
	noLib: true,
	types: [],
};

const meaningsOf = (statement: Statement): readonly Meaning[] | undefined => {
	if (
		isInterfaceDeclaration(statement) ||
		isTypeAliasDeclaration(statement)
	) {
		return TYPE;
	}

	if (isFunctionDeclaration(statement) || isVariableStatement(statement)) {
		return VALUE;
	}

	return isClassDeclaration(statement) ||
		isEnumDeclaration(statement) ||
		isModuleDeclaration(statement)
		? BOTH
		: undefined;
};

const namesOf = (statement: Statement): Node[] =>
	isVariableStatement(statement)
		? statement.declarationList.declarations.map(({ name }) => name)
		: [(statement as { readonly name: Node } & Statement).name];

const referenceMeanings = (identifier: Identifier): readonly Meaning[] => {
	let node: Node = identifier;
	let qualified = false;

	while (
		isQualifiedName(node.parent) ||
		isPropertyAccessExpression(node.parent)
	) {
		qualified = true;
		node = node.parent;
	}

	const { parent } = node;

	if (isTypeQueryNode(parent) || isComputedPropertyName(parent)) {
		return VALUE;
	}

	if (
		isExpressionWithTypeArguments(parent) &&
		isHeritageClause(parent.parent)
	) {
		return parent.parent.token === SyntaxKind.ExtendsKeyword &&
			isClassDeclaration(parent.parent.parent)
			? BOTH
			: TYPE;
	}

	return parent.kind === SyntaxKind.TypeReference && !qualified ? TYPE : BOTH;
};

const identifiersOf = (root: Node): Identifier[] => {
	const found: Identifier[] = [];

	const visit = (node: Node): void => {
		if (isIdentifier(node)) {
			found.push(node);
		}

		node.forEachChild(visit);
	};

	visit(root);

	return found;
};

const textOf = (source: SourceFile, node: Node): string =>
	source.text.slice(node.getStart(source), node.end);

const parse = async (
	contents: ReadonlyMap<string, string>,
	entries: readonly string[],
	config: string,
	unsupported: string[],
	relative: (file: string) => string,
): Promise<Map<string, Parsed>> => {
	const api = new API({
		fs: {
			fileExists: (file): true | undefined =>
				file === config ? true : undefined,
			readFile: (file): string | undefined =>
				file === config
					? JSON.stringify({
							compilerOptions: COMPILER_OPTIONS,
							files: entries.filter((entry) =>
								contents.has(entry),
							),
						})
					: contents.get(file),
		},
	});
	const parsed = new Map<string, Parsed>();

	try {
		const snapshot = await api.updateSnapshot({ openProjects: [config] });
		const { checker, program } = snapshot.getProject(config)!;

		const files = await program.getSourceFileNames();

		await Promise.all(
			files
				.filter((file) => contents.has(file))
				.map(async (file) => {
					const source = (await program.getSourceFile(file))!;
					const identifiers = identifiersOf(source);
					const symbols =
						await checker.getSymbolAtLocation(identifiers);
					const symbolOf = new Map<Node, number | undefined>(
						identifiers.map((identifier, index) => [
							identifier,
							symbols[index]?.id,
						]),
					);
					const target = (specifier: Node): string =>
						path.resolve(
							path.dirname(file),
							textOf(source, specifier)
								.slice(1, -1)
								.replace(/\.js$/u, ".d.ts"),
						);
					const declared: Declared[] = [];
					const imports = new Map<number, Link>();
					const locals = new Map<number, string>();
					const reExports: ReExport[] = [];

					for (const statement of source.statements) {
						const meanings = meaningsOf(statement);
						const names =
							meanings === undefined ? [] : namesOf(statement);

						if (
							meanings !== undefined &&
							!textOf(source, statement).startsWith(
								"export default ",
							) &&
							names.every((name): name is Identifier =>
								isIdentifier(name),
							)
						) {
							for (const name of names) {
								locals.set(symbolOf.get(name)!, name.text);
							}

							declared.push({
								exported: textOf(source, statement).startsWith(
									"export ",
								),
								meanings,
								names: names.map(({ text }) => text),
								references: identifiersOf(statement).flatMap(
									(identifier) => {
										const symbol = symbolOf.get(identifier);

										return symbol === undefined ||
											names.includes(identifier)
											? []
											: referenceMeanings(identifier).map(
													(meaning) => ({
														meaning,
														symbol,
													}),
												);
									},
								),
								statement,
							});
						} else if (
							isImportDeclaration(statement) &&
							isStringLiteral(statement.moduleSpecifier) &&
							statement.importClause?.name === undefined &&
							statement.importClause?.namedBindings !==
								undefined &&
							isNamedImports(statement.importClause.namedBindings)
						) {
							for (const specifier of statement.importClause
								.namedBindings.elements) {
								imports.set(symbolOf.get(specifier.name)!, {
									file: target(statement.moduleSpecifier),
									name:
										specifier.propertyName?.text ??
										specifier.name.text,
									specifier,
								});
							}
						} else if (
							isExportDeclaration(statement) &&
							statement.exportClause !== undefined &&
							isNamedExports(statement.exportClause) &&
							(statement.moduleSpecifier === undefined
								? statement.exportClause.elements.length === 0
								: isStringLiteral(statement.moduleSpecifier))
						) {
							for (const specifier of statement.exportClause
								.elements) {
								reExports.push({
									exported: specifier.name.text,
									file: target(statement.moduleSpecifier!),
									meanings:
										statement.isTypeOnly ||
										specifier.isTypeOnly
											? TYPE
											: BOTH,
									name:
										specifier.propertyName?.text ??
										specifier.name.text,
									specifier,
								});
							}
						} else {
							unsupported.push(
								`${relative(file)}: ${textOf(source, statement)}`,
							);
						}
					}

					parsed.set(file, {
						declared,
						imports,
						locals,
						reExports,
						source,
					});
				}),
		);
	} finally {
		await api.close();
	}

	return parsed;
};

const walk = (
	parsed: ReadonlyMap<string, Parsed>,
	roots: readonly string[],
	relative: (file: string) => string,
): Walked => {
	const kept = new Set<Statement>();
	const linked = new Set<Node>();
	const named = new Set<string>();
	const unresolved: string[] = [];
	const visited = new Set<string>();
	const queue: [string, string, readonly Meaning[]][] = [];

	const link = ({ file, name, specifier }: Link): void => {
		linked.add(specifier);
		named.add(`${file}\0${name}`);
	};

	for (const root of roots) {
		const entry = parsed.get(root);

		if (entry === undefined) {
			unresolved.push(relative(root));
		} else {
			for (const { exported, meanings } of entry.reExports) {
				queue.push([root, exported, meanings]);
			}
		}
	}

	for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
		const [file, name, meanings] = next;
		const unvisited = meanings.filter(
			(meaning) => !visited.has(`${file}\0${name}\0${meaning}`),
		);
		const declarations = parsed.get(file);

		for (const meaning of unvisited) {
			visited.add(`${file}\0${name}\0${meaning}`);
		}

		if (unvisited.length > 0 && declarations === undefined) {
			unresolved.push(relative(file));
		} else if (unvisited.length > 0) {
			const reExports = declarations!.reExports.filter(
				({ exported }) => exported === name,
			);

			if (
				reExports.length === 0 &&
				!declarations!.declared.some(({ names }) =>
					names.includes(name),
				)
			) {
				unresolved.push(`${relative(file)}: ${name}`);
			}

			for (const reExport of reExports) {
				link(reExport);
				queue.push([reExport.file, reExport.name, unvisited]);
			}

			for (const declaration of declarations!.declared) {
				if (
					declaration.names.includes(name) &&
					declaration.meanings.some((meaning) =>
						unvisited.includes(meaning),
					)
				) {
					kept.add(declaration.statement);

					for (const { meaning, symbol } of declaration.references) {
						const local = declarations!.locals.get(symbol);
						const imported = declarations!.imports.get(symbol);

						if (local !== undefined) {
							queue.push([file, local, [meaning]]);
						} else if (imported !== undefined) {
							link(imported);
							queue.push([
								imported.file,
								imported.name,
								[meaning],
							]);
						}
					}
				}
			}
		}
	}

	return { kept, linked, named, unresolved };
};

const emit = (
	file: string,
	{ declared, source }: Parsed,
	{ kept, linked, named }: Walked,
): string => {
	const output: string[] = [];
	let hidden = false;

	for (const statement of source.statements) {
		const declaration = declared.find(
			(candidate) => candidate.statement === statement,
		);

		if (declaration !== undefined && kept.has(statement)) {
			const text = textOf(source, statement);
			const imported = declaration.names.some((name) =>
				named.has(`${file}\0${name}`),
			);

			hidden ||= !imported || !declaration.exported;
			output.push(
				declaration.exported && !imported
					? text.slice("export ".length)
					: text,
			);
		} else if (
			isImportDeclaration(statement) &&
			isNamedImports(statement.importClause!.namedBindings!)
		) {
			const bindings = statement.importClause!.namedBindings;
			const used = bindings.elements.filter((specifier) =>
				linked.has(specifier),
			);

			if (used.length === bindings.elements.length) {
				output.push(textOf(source, statement));
			} else if (used.length > 0) {
				output.push(
					`${source.text.slice(statement.getStart(source), bindings.getStart(source))}{ ${used.map((specifier) => textOf(source, specifier)).join(", ")} }${source.text.slice(bindings.end, statement.end)}`,
				);
			}
		} else if (
			isExportDeclaration(statement) &&
			statement.moduleSpecifier !== undefined
		) {
			output.push(textOf(source, statement));
		}
	}

	if (hidden) {
		output.push("export {};");
	}

	return `${output.join("\n")}\n`;
};

export const pruneDeclarations = async (
	outdir: string,
	sources: ReadonlyMap<string, string>,
	roots: readonly string[],
): Promise<PrunedDeclarations> => {
	const absolute = (declaration: string): string =>
		path.resolve(outdir, declaration);
	const relative = (file: string): string => path.relative(outdir, file);
	const entries = roots.map((root) => absolute(root));
	const unsupported: string[] = [];
	const parsed = await parse(
		new Map(
			[...sources].map(([declaration, source]) => [
				absolute(declaration),
				source,
			]),
		),
		entries,
		absolute(CONFIG),
		unsupported,
		relative,
	);
	const walked = walk(parsed, entries, relative);
	const reached = new Map<string, string>();

	for (const [file, declarations] of parsed) {
		if (
			entries.includes(file) ||
			declarations.declared.some(({ statement }) =>
				walked.kept.has(statement),
			)
		) {
			reached.set(relative(file), emit(file, declarations, walked));
		}
	}

	return { reached, unresolved: walked.unresolved, unsupported };
};
