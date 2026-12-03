import ts from 'typescript'
import type { ExportedSymbol, FileRecord, ImportRecord, ReExport, SymbolKind } from './types.ts'

type Extracted = Omit<FileRecord, 'hash' | 'resolved'>

type FunctionLike = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression

const MAX_SIGNATURE = 200

function scriptKindOf(path: string): ts.ScriptKind {
  if (/\.tsx$/i.test(path)) return ts.ScriptKind.TSX
  if (/\.jsx$/i.test(path)) return ts.ScriptKind.JSX
  if (/\.[mc]?js$/i.test(path)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false)
}

function isFunctionLike(node: ts.Node | undefined): node is FunctionLike {
  return !!node && (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node))
}

function unwrap(node: ts.Expression): ts.Expression {
  let n = node
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) n = n.expression
  return n
}

function containsJsx(node: ts.Node): boolean {
  let found = false
  const visit = (n: ts.Node): void => {
    if (found) return
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

function functionKind(name: string, fn: FunctionLike): SymbolKind {
  if (/^use[A-Z]/.test(name)) return 'hook'
  if (/^[A-Z]/.test(name) && fn.body && containsJsx(fn.body)) return 'component'
  return 'function'
}

const DECLARING_PARENTS = (p: ts.Node): p is ts.Node & { name: ts.Node } =>
  ts.isVariableDeclaration(p) ||
  ts.isParameter(p) ||
  ts.isFunctionDeclaration(p) ||
  ts.isFunctionExpression(p) ||
  ts.isClassDeclaration(p) ||
  ts.isClassExpression(p) ||
  ts.isTypeParameterDeclaration(p) ||
  ts.isBindingElement(p) ||
  ts.isTypeAliasDeclaration(p) ||
  ts.isInterfaceDeclaration(p) ||
  ts.isEnumDeclaration(p) ||
  ts.isModuleDeclaration(p)

function isDeclarationName(id: ts.Identifier): boolean {
  const p = id.parent
  return DECLARING_PARENTS(p) && p.name === id
}

function isNonReference(id: ts.Identifier): boolean {
  const p = id.parent
  if (ts.isPropertyAccessExpression(p)) return p.name === id
  if (ts.isQualifiedName(p)) return p.right === id
  if (
    ts.isPropertyAssignment(p) ||
    ts.isPropertyDeclaration(p) ||
    ts.isPropertySignature(p) ||
    ts.isMethodDeclaration(p) ||
    ts.isMethodSignature(p) ||
    ts.isGetAccessorDeclaration(p) ||
    ts.isSetAccessorDeclaration(p) ||
    ts.isEnumMember(p) ||
    ts.isJsxAttribute(p)
  ) {
    return p.name === id
  }
  if (ts.isBindingElement(p) && p.propertyName === id) return true
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return p.label === id
  if (ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) {
    return p.tagName === id && /^[a-z]/.test(id.text)
  }
  return false
}

// Identifiers referenced inside the given nodes, minus every name those nodes declare.
function referencedNames(roots: readonly ts.Node[]): string[] {
  const refs = new Set<string>()
  const declared = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isParameter(n)) {
      visit(n.name)
      if (n.initializer) visit(n.initializer)
      return
    }
    if (ts.isIdentifier(n)) {
      if (isDeclarationName(n)) declared.add(n.text)
      else if (!isNonReference(n)) refs.add(n.text)
      return
    }
    ts.forEachChild(n, visit)
  }
  for (const r of roots) visit(r)
  return [...refs].filter((r) => !declared.has(r)).sort()
}

// Parameter names and default values count; their type annotations do not.
function functionRoots(fn: FunctionLike): ts.Node[] {
  const roots: ts.Node[] = []
  for (const p of fn.parameters) {
    roots.push(p.name)
    if (p.initializer) roots.push(p.initializer)
  }
  if (fn.body) roots.push(fn.body)
  return roots
}

function functionSignature(name: string, fn: FunctionLike, sf: ts.SourceFile): string {
  const params = collapse(sf.text.slice(fn.parameters.pos, fn.parameters.end))
  const ret = fn.type ? `: ${collapse(fn.type.getText(sf))}` : ''
  return `${name}(${params})${ret}`
}

function cut(text: string): string {
  const stop = text.search(/[={]/)
  return collapse(stop === -1 ? text : text.slice(0, stop)).slice(0, MAX_SIGNATURE)
}

function docOf(node: ts.Node, sf: ts.SourceFile): string {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart())
  const block = ranges?.filter((r) => sf.text.startsWith('/**', r.pos)).at(-1)
  if (!block) return ''
  const body = sf.text
    .slice(block.pos + 3, block.end - 2)
    .split('\n')
    .map((l) => l.replace(/^\s*\*?\s?/, ''))
    .join('\n')
  const first = body.trim().split(/\n\s*\n/)[0] ?? ''
  const text = collapse(first)
  return text.startsWith('@') ? '' : text
}

function lineOf(node: ts.Node, sf: ts.SourceFile): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
}

function classSignature(node: ts.ClassLikeDeclaration, sf: ts.SourceFile): string {
  const tp = node.typeParameters ? `<${collapse(sf.text.slice(node.typeParameters.pos, node.typeParameters.end))}>` : ''
  const heritage = (node.heritageClauses ?? []).map((h) => collapse(h.getText(sf)))
  return collapse(['class ' + (node.name?.text ?? '') + tp, ...heritage].join(' ')).slice(0, MAX_SIGNATURE)
}

type Declaration = {
  node: ts.Node
  docNode: ts.Node
  kind: SymbolKind
  local: string | undefined
  signature: (name: string) => string
  uses: () => string[]
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text]
  return name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : bindingNames(e.name)))
}

function typeSignature(kind: 'interface' | 'type', stmt: ts.InterfaceDeclaration | ts.TypeAliasDeclaration, sf: ts.SourceFile): string {
  const tp = stmt.typeParameters ? `<${collapse(sf.text.slice(stmt.typeParameters.pos, stmt.typeParameters.end))}>` : ''
  const heritage = ts.isInterfaceDeclaration(stmt) ? (stmt.heritageClauses ?? []).map((h) => collapse(h.getText(sf))) : []
  return cut([`${kind} ${stmt.name.text}${tp}`, ...heritage].join(' '))
}

function declarationsOf(stmt: ts.Statement, sf: ts.SourceFile): { name: string; decl: Declaration }[] {
  const out: { name: string; decl: Declaration }[] = []
  const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)
  const nameOf = (id: ts.Identifier | undefined): string | undefined => (isDefault ? 'default' : id?.text)

  if (ts.isFunctionDeclaration(stmt)) {
    const name = nameOf(stmt.name)
    if (name === undefined) return out
    out.push({
      name,
      decl: {
        node: stmt,
        docNode: stmt,
        kind: functionKind(stmt.name?.text ?? 'default', stmt),
        local: stmt.name?.text,
        signature: (n) => functionSignature(n, stmt, sf),
        uses: () => referencedNames(functionRoots(stmt)),
      },
    })
  } else if (ts.isClassDeclaration(stmt)) {
    const name = nameOf(stmt.name)
    if (name === undefined) return out
    out.push({
      name,
      decl: {
        node: stmt,
        docNode: stmt,
        kind: 'class',
        local: stmt.name?.text,
        signature: () => classSignature(stmt, sf),
        uses: () => referencedNames([...(stmt.heritageClauses ?? []), ...stmt.members]),
      },
    })
  } else if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
    const kind = ts.isInterfaceDeclaration(stmt) ? 'interface' : 'type'
    const name = nameOf(stmt.name)
    if (name === undefined) return out
    out.push({
      name,
      decl: { node: stmt, docNode: stmt, kind, local: stmt.name.text, signature: () => typeSignature(kind, stmt, sf), uses: () => [] },
    })
  } else if (ts.isEnumDeclaration(stmt)) {
    out.push({
      name: stmt.name.text,
      decl: {
        node: stmt,
        docNode: stmt,
        kind: 'enum',
        local: stmt.name.text,
        signature: () => cut(`enum ${stmt.name.text}`),
        uses: () => referencedNames(stmt.members),
      },
    })
  } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
    const id = stmt.name.text
    out.push({
      name: id,
      decl: {
        node: stmt,
        docNode: stmt,
        kind: 'namespace',
        local: id,
        signature: () => cut(`namespace ${id}`),
        uses: () => (stmt.body ? referencedNames([stmt.body]) : []),
      },
    })
  } else if (ts.isVariableStatement(stmt)) {
    const keyword = stmt.declarationList.flags & ts.NodeFlags.Const ? 'const' : stmt.declarationList.flags & ts.NodeFlags.Let ? 'let' : 'var'
    for (const d of stmt.declarationList.declarations) {
      const init = d.initializer ? unwrap(d.initializer) : undefined
      if (ts.isIdentifier(d.name) && isFunctionLike(init)) {
        out.push({
          name: d.name.text,
          decl: {
            node: d,
            docNode: stmt,
            kind: functionKind(d.name.text, init),
            local: d.name.text,
            signature: (n) => functionSignature(n, init, sf),
            uses: () => referencedNames(functionRoots(init)),
          },
        })
      } else if (ts.isIdentifier(d.name)) {
        out.push({
          name: d.name.text,
          decl: {
            node: d,
            docNode: stmt,
            kind: 'const',
            local: d.name.text,
            signature: () => cut(`${keyword} ${d.getText(sf)}`),
            uses: () => (d.initializer ? referencedNames([d.initializer]) : []),
          },
        })
      } else {
        for (const id of bindingNames(d.name)) {
          out.push({
            name: id,
            decl: {
              node: d,
              docNode: stmt,
              kind: 'const',
              local: id,
              signature: () => `${keyword} ${id}`,
              uses: () => (d.initializer ? referencedNames([d.initializer]) : []),
            },
          })
        }
      }
    }
  }
  return out
}

function symbolFrom(name: string, decl: Declaration, sf: ts.SourceFile): ExportedSymbol {
  return {
    name,
    ...(decl.local !== undefined && decl.local !== name ? { localName: decl.local } : {}),
    kind: decl.kind,
    line: lineOf(decl.node, sf),
    signature: decl.signature(decl.local ?? name),
    doc: docOf(decl.docNode, sf),
    uses: decl.uses(),
  }
}

function defaultExpressionSymbol(expr: ts.Expression, stmt: ts.Node, sf: ts.SourceFile): ExportedSymbol {
  const inner = unwrap(expr)
  const base = { name: 'default', line: lineOf(stmt, sf), doc: docOf(stmt, sf) }
  if (isFunctionLike(inner)) {
    return { ...base, kind: functionKind('default', inner), signature: functionSignature('default', inner, sf), uses: referencedNames(functionRoots(inner)) }
  }
  return { ...base, kind: 'const', signature: 'default', uses: referencedNames([expr]) }
}

export type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression

export interface TopLevelDeclaration {
  /** The name the declaration binds in the file. */
  name: string
  /**
   * The function node when the declaration is a function with a body: a function declaration, or a `const`/`let`/`var` initialised with
   * an arrow or function expression (also under `as`/`satisfies`). Null for every other declaration, and for overload signatures and
   * `declare function`, so an overloaded function has one entry with a function, its implementation.
   */
  fn: FunctionNode | null
}

/**
 * Every named top-level declaration of a source file, exported or not, in source order: functions, classes, interfaces, types, enums,
 * namespaces and variables (a destructuring pattern gives each bound name). An unnamed default export has no name and is left out.
 */
export function topLevelDeclarations(path: string, text: string): TopLevelDeclaration[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKindOf(path))
  const out: TopLevelDeclaration[] = []
  for (const stmt of sf.statements) {
    for (const { decl } of declarationsOf(stmt, sf)) {
      if (decl.local === undefined) continue
      let fn: FunctionNode | null = null
      if (ts.isFunctionDeclaration(decl.node)) {
        fn = decl.node.body ? decl.node : null
      } else if (ts.isVariableDeclaration(decl.node) && ts.isIdentifier(decl.node.name) && decl.node.initializer) {
        const init = unwrap(decl.node.initializer)
        fn = isFunctionLike(init) ? init : null
      }
      out.push({ name: decl.local, fn })
    }
  }
  return out
}

type ImportSource = { specifier: string; imported: string; typeOnly: boolean }

export function extractFile(path: string, text: string): Extracted {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKindOf(path))

  const locals = new Map<string, Declaration>()
  for (const stmt of sf.statements) {
    for (const { name, decl } of declarationsOf(stmt, sf)) if (!locals.has(name)) locals.set(name, decl)
  }

  const imports: ImportRecord[] = []
  const importSources = new Map<string, ImportSource>()
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text
      const clause = stmt.importClause
      const typeOnly = clause?.isTypeOnly ?? false
      const names: ImportRecord['names'] = []
      let namespace: string | null = null
      if (clause?.name) {
        names.push({ imported: 'default', local: clause.name.text })
        importSources.set(clause.name.text, { specifier: spec, imported: 'default', typeOnly })
      }
      const nb = clause?.namedBindings
      if (nb && ts.isNamespaceImport(nb)) {
        namespace = nb.name.text
        importSources.set(namespace, { specifier: spec, imported: '*', typeOnly })
      } else if (nb) {
        for (const e of nb.elements) {
          const imported = (e.propertyName ?? e.name).text
          names.push({ imported, local: e.name.text })
          importSources.set(e.name.text, { specifier: spec, imported, typeOnly })
        }
      }
      imports.push({ specifier: spec, names, namespace, typeOnly })
    } else if (
      ts.isImportEqualsDeclaration(stmt) &&
      ts.isExternalModuleReference(stmt.moduleReference) &&
      ts.isStringLiteral(stmt.moduleReference.expression)
    ) {
      const spec = stmt.moduleReference.expression.text
      imports.push({ specifier: spec, names: [{ imported: 'default', local: stmt.name.text }], namespace: null, typeOnly: stmt.isTypeOnly })
      importSources.set(stmt.name.text, { specifier: spec, imported: 'default', typeOnly: stmt.isTypeOnly })
    }
  }

  const exports: ExportedSymbol[] = []
  const seen = new Set<string>()
  const add = (s: ExportedSymbol): void => {
    if (seen.has(s.name)) return
    seen.add(s.name)
    exports.push(s)
  }
  const reExports: ReExport[] = []
  const reExportImport = (src: ImportSource, exported: string, typeOnly: boolean): void => {
    if (seen.has(exported)) return
    seen.add(exported)
    reExports.push({ specifier: src.specifier, names: [{ imported: src.imported, exported }], typeOnly: src.typeOnly || typeOnly })
  }

  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt)) {
      const spec = stmt.moduleSpecifier
      if (spec && ts.isStringLiteral(spec)) {
        const clause = stmt.exportClause
        let names: ReExport['names']
        if (!clause) names = '*'
        else if (ts.isNamespaceExport(clause)) names = [{ imported: '*', exported: clause.name.text }]
        else names = clause.elements.map((e) => ({ imported: (e.propertyName ?? e.name).text, exported: e.name.text }))
        reExports.push({ specifier: spec.text, names, typeOnly: stmt.isTypeOnly })
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const e of stmt.exportClause.elements) {
          const localName = (e.propertyName ?? e.name).text
          const local = locals.get(localName)
          const imp = importSources.get(localName)
          if (local) add(symbolFrom(e.name.text, local, sf))
          else if (imp) reExportImport(imp, e.name.text, stmt.isTypeOnly || e.isTypeOnly)
        }
      }
    } else if (ts.isExportAssignment(stmt)) {
      const id = ts.isIdentifier(stmt.expression) ? stmt.expression.text : undefined
      const target = id !== undefined ? locals.get(id) : undefined
      const imp = id !== undefined ? importSources.get(id) : undefined
      if (target) add(symbolFrom('default', target, sf))
      else if (imp) reExportImport(imp, 'default', false)
      else if (!(stmt.isExportEquals && id !== undefined)) add(defaultExpressionSymbol(stmt.expression, stmt, sf))
    } else if (hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      for (const { name, decl } of declarationsOf(stmt, sf)) add(symbolFrom(name, decl, sf))
    }
  }

  const importLocals = new Set<string>()
  for (const i of imports) {
    if (i.namespace) importLocals.add(i.namespace)
    for (const n of i.names) importLocals.add(n.local)
  }
  // identifiers that nothing in the file declares or imports: platform globals such as `Intl`
  const declared = new Set<string>(importLocals)
  const collect = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && isDeclarationName(n)) declared.add(n.text)
    ts.forEachChild(n, collect)
  }
  collect(sf)
  const members = new Set<string>()
  const globals = new Set<string>()
  const member = (receiver: string, name: string): void => {
    if (importLocals.has(receiver)) members.add(`${receiver}.${name}`)
    else if (!declared.has(receiver)) globals.add(`${receiver}.${name}`)
  }
  const callImports = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      member(n.expression.text, n.name.text)
    } else if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && ts.isIdentifier(n.initializer)) {
      for (const e of n.name.elements) {
        const key = e.propertyName ?? (e.dotDotDotToken ? undefined : e.name)
        if (key && (ts.isIdentifier(key) || ts.isStringLiteralLike(key))) member(n.initializer.text, key.text)
      }
    } else if (
      ts.isElementAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      importLocals.has(n.expression.text) &&
      ts.isStringLiteralLike(n.argumentExpression)
    ) {
      members.add(`${n.expression.text}.${n.argumentExpression.text}`)
    } else if (ts.isQualifiedName(n) && ts.isIdentifier(n.left) && importLocals.has(n.left.text)) {
      members.add(`${n.left.text}.${n.right.text}`)
    } else if (ts.isCallExpression(n) && n.arguments.length === 1) {
      const arg = n.arguments[0]
      const callee = n.expression
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require'
      if ((isRequire || callee.kind === ts.SyntaxKind.ImportKeyword) && arg && ts.isStringLiteralLike(arg)) {
        if (!callImports.has(arg.text)) {
          callImports.add(arg.text)
          imports.push({ specifier: arg.text, names: [], namespace: null, typeOnly: false })
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)

  const exportedLocals = new Set(exports.map((e) => e.localName ?? e.name))
  const unexported = [...locals].filter(([name, decl]) => !exportedLocals.has(decl.local ?? name)).map(([name, decl]) => ({ name, uses: decl.uses() }))

  return { path, exports, reExports, imports, memberUses: [...members].sort(), globalUses: [...globals].sort(), locals: unexported }
}
