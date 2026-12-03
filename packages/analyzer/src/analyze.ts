/**
 * TypeScript analyzer core. Reads the extracted tree through `TreeFS` and a restricted compiler host, builds an
 * evidence-backed graph, and NEVER executes, installs or builds repository code. Only the type checker's static
 * binding is used.
 *
 * Rules that hold for every edge (spec section 9):
 *   - an edge cannot exist without evidence (file, line range, snippet hash, rule);
 *   - a relationship the compiler cannot bind is recorded as an explicit `unresolved` edge with a reason, never guessed;
 *   - a relationship that depends on runtime dispatch is `inferred` with a reason.
 */
import ts from "typescript";
import { posix } from "node:path";
import { performance } from "node:perf_hooks";
import { tierSplit, type Edge, type Evidence, type GraphNode, type NodeKind, type Relation, type Resolution } from "@system-dna/graph-model";
import { compilerOptionsFor, DEFAULT_PROJECT, workspacePackagePaths, loadProjectConfig, nearestConfig, type ConfigNote, type ProjectConfig } from "./config.js";
import { shortId, snippetHash } from "./hash.js";
import { createRestrictedHost, newHostCaches } from "./host.js";
import { TreeFS } from "./treefs.js";
import {
  ANALYZER_ID,
  ANALYZER_VERSION,
  DEFAULT_BUDGETS,
  type AnalysisInput,
  type AnalysisResult,
  type Budgets,
  type PartialMarker,
} from "./types.js";

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const MAX_EVIDENCE_PER_NODE = 5;
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

export const fileId = (rel: string): string => `file:${rel}`;
export const symId = (rel: string, qname: string): string => `sym:${rel}#${qname}`;
export const externalId = (pkg: string): string => `external:${pkg}`;
export const routeId = (urlPath: string): string => `route:${urlPath}`;

interface DeclInfo {
  kind: NodeKind;
  name: string;
  qname: string;
}

const isFnLike = (e: ts.Node | undefined): boolean => e !== undefined && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));

function memberName(n: ts.ClassElement): string | undefined {
  const name = n.name;
  if (!name) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

/** The single structural rule for "this declaration is a graph node". Used for creating nodes and for resolving targets. */
export function declInfo(n: ts.Node): DeclInfo | undefined {
  const p = n.parent;
  if (p === undefined) return undefined;
  const isDefault = (d: ts.Declaration): boolean => (ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Default) !== 0;
  if (ts.isSourceFile(p)) {
    if (ts.isFunctionDeclaration(n)) {
      const name = n.name?.text ?? (isDefault(n) ? "default" : undefined);
      return name === undefined ? undefined : { kind: "function", name, qname: name };
    }
    if (ts.isClassDeclaration(n)) {
      const name = n.name?.text ?? (isDefault(n) ? "default" : undefined);
      return name === undefined ? undefined : { kind: "class", name, qname: name };
    }
    if (ts.isInterfaceDeclaration(n)) return { kind: "interface", name: n.name.text, qname: n.name.text };
    if (ts.isTypeAliasDeclaration(n)) return { kind: "type", name: n.name.text, qname: n.name.text };
    if (ts.isEnumDeclaration(n)) return { kind: "enum", name: n.name.text, qname: n.name.text };
    if (ts.isExportAssignment(n) && !n.isExportEquals) {
      if (isFnLike(n.expression)) return { kind: "function", name: "default", qname: "default" };
      if (ts.isClassExpression(n.expression)) return { kind: "class", name: "default", qname: "default" };
    }
    return undefined;
  }
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && ts.isVariableDeclarationList(p) && p.parent !== undefined && ts.isVariableStatement(p.parent) && p.parent.parent !== undefined && ts.isSourceFile(p.parent.parent)) {
    const init = n.initializer;
    const kind: NodeKind = isFnLike(init) ? "function" : init !== undefined && ts.isClassExpression(init) ? "class" : "variable";
    return { kind, name: n.name.text, qname: n.name.text };
  }
  if ((ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n) || ts.isPropertyDeclaration(n)) && ts.isClassDeclaration(p)) {
    const owner = declInfo(p);
    if (!owner) return undefined;
    if (ts.isPropertyDeclaration(n) && !isFnLike(n.initializer)) return undefined;
    const name = ts.isConstructorDeclaration(n) ? "constructor" : memberName(n);
    if (name === undefined) return undefined;
    const suffix = ts.isGetAccessorDeclaration(n) ? `get ${name}` : ts.isSetAccessorDeclaration(n) ? `set ${name}` : name;
    return { kind: "method", name, qname: `${owner.qname}.${suffix}` };
  }
  return undefined;
}

type Target = { id: string; node: ts.Node } | "local" | undefined;

function isScopeBoundary(n: ts.Node): boolean {
  return ts.isFunctionLike(n) || ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCatchClause(n);
}

function classifySpecifier(spec: string, project: ProjectConfig): "relative" | "alias" | "bare" {
  if (ts.isExternalModuleNameRelative(spec)) return "relative";
  for (const key of [...Object.keys(project.paths), ...project.refusedAliasKeys]) {
    if (key === "*") continue;
    const star = key.indexOf("*");
    if (star === -1 ? key === spec : spec.startsWith(key.slice(0, star)) && spec.endsWith(key.slice(star + 1))) return "alias";
  }
  return "bare";
}

export function packageName(spec: string): string {
  if (spec.startsWith("node:")) return spec;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? spec);
}

type Resolved = { kind: "file"; rel: string } | { kind: "external"; pkg: string } | { kind: "unresolved"; reason: string };

function skipNonCodeText(n: ts.Node): ts.Node {
  let cur = n;
  while (ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isTypeAssertionExpression(cur)) cur = cur.expression;
  return cur;
}

interface IfaceCall {
  src: string;
  container: string;
  member: string;
  evidence: Evidence;
}

class Builder {
  readonly nodes = new Map<string, GraphNode>();
  readonly edges = new Map<string, Edge>();
  readonly partial: PartialMarker[] = [];
  readonly ifaceCalls: IfaceCall[] = [];
  readonly routeMethods = new Map<string, Set<string>>();
  droppedNodes = 0;
  droppedEdges = 0;
  constructor(private readonly budgets: Budgets) {}

  mark(reason: PartialMarker["reason"], detail: string): void {
    if (!this.partial.some((p) => p.reason === reason)) this.partial.push({ reason, detail });
  }

  addNode(n: GraphNode): void {
    const have = this.nodes.get(n.id);
    if (have) {
      if (have.evidence.length < MAX_EVIDENCE_PER_NODE) {
        const e = n.evidence[0];
        if (e && !have.evidence.some((x) => x.file === e.file && x.startLine === e.startLine && x.rule === e.rule)) have.evidence.push(e);
      }
      return;
    }
    if (this.nodes.size >= this.budgets.maxNodes) {
      this.droppedNodes += 1;
      this.mark("max_nodes", `node limit ${this.budgets.maxNodes} reached; later nodes were not recorded`);
      return;
    }
    this.nodes.set(n.id, n);
  }

  addEdge(src: string, dst: string | null, relation: Relation, resolution: Resolution, evidence: Evidence, reason?: string): void {
    const id = shortId(`${src}|${relation}|${dst ?? "?"}|${evidence.file}:${evidence.startLine}:${evidence.rule}`);
    if (this.edges.has(id)) return;
    if (this.edges.size >= this.budgets.maxEdges) {
      this.droppedEdges += 1;
      this.mark("max_edges", `edge limit ${this.budgets.maxEdges} reached; later edges were not recorded`);
      return;
    }
    this.edges.set(id, { id, src, dst, relation, resolution, ...(reason === undefined ? {} : { reason }), evidence: [evidence] });
  }
}

export function analyzeTree(input: AnalysisInput): AnalysisResult {
  const started = performance.now();
  const budgets: Budgets = { ...DEFAULT_BUDGETS, ...(input.options?.budgets ?? {}) };
  const fs = new TreeFS(input.root, input.files, budgets.maxFileBytes);
  const b = new Builder(budgets);
  const configNotes: ConfigNote[] = [];
  const stats = {
    filesAnalyzed: 0,
    projects: 0,
    builtinReferencesIgnored: 0,
    internalCallsSkipped: 0,
    syntaxErrorFiles: 0,
  };

  let sourceRels = fs.list().filter((p) => SOURCE_EXT.test(p));
  if (sourceRels.length > budgets.maxFiles) {
    b.mark("max_files", `${sourceRels.length} source files exceed the limit of ${budgets.maxFiles}; the rest were not analyzed`);
    sourceRels = sourceRels.slice(0, budgets.maxFiles);
  }

  const groups = new Map<string, string[]>();
  for (const rel of sourceRels) {
    const cfg = nearestConfig(fs, rel) ?? "";
    let g = groups.get(cfg);
    if (!g) groups.set(cfg, (g = []));
    g.push(rel);
  }

  const caches = newHostCaches();
  let timedOut = false;

  const evidenceOf = (sf: ts.SourceFile, rel: string, node: ts.Node, rule: string): Evidence => {
    const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const end = Math.max(start, sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1);
    return {
      file: rel,
      startLine: start,
      endLine: end,
      snippetHash: snippetHash(node.getText(sf).slice(0, 4000)),
      analyzer: ANALYZER_ID,
      analyzerVersion: ANALYZER_VERSION,
      rule,
    };
  };

  const relOfNode = (n: ts.Node): string | undefined => {
    const r = fs.rel(posix.normalize(n.getSourceFile().fileName));
    return r !== undefined && fs.has(r) ? r : undefined;
  };

  const workspacePaths = workspacePackagePaths(fs);
  for (const [configPath, rels] of [...groups.entries()].sort(([a], [z]) => a.localeCompare(z))) {
    if (timedOut) break;
    const project = configPath === "" ? DEFAULT_PROJECT : loadProjectConfig(fs, configPath);
    configNotes.push(...project.notes);
    stats.projects += 1;
    const options = compilerOptionsFor(fs, { ...project, paths: { ...workspacePaths, ...project.paths } });
    const host = createRestrictedHost(fs, options, caches);
    const roots = rels.filter((r) => fs.readText(r) !== undefined).map((r) => fs.abs(r));
    if (roots.length === 0) continue;
    const program = ts.createProgram({ rootNames: roots, options, host });
    const checker = program.getTypeChecker();
    const moduleCache = ts.createModuleResolutionCache(fs.root, (f) => f, options);

    const resolveSpecifier = (spec: string, containing: string): Resolved => {
      const r = ts.resolveModuleName(spec, containing, options, host, moduleCache);
      const resolvedFile = r.resolvedModule?.resolvedFileName;
      if (resolvedFile !== undefined) {
        const rel = fs.rel(posix.normalize(resolvedFile));
        if (rel !== undefined && fs.has(rel)) return { kind: "file", rel };
      }
      const cls = classifySpecifier(spec, project);
      if (cls === "bare") return { kind: "external", pkg: packageName(spec) };
      return { kind: "unresolved", reason: cls === "alias" ? "path alias target not found in the analyzed tree" : "relative module not found in the analyzed tree" };
    };

    for (const rel of rels) {
      if (input.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      if (performance.now() - started > budgets.totalMs) {
        timedOut = true;
        b.mark("time_budget", `time budget of ${budgets.totalMs} ms exhausted; remaining files were not analyzed`);
        break;
      }
      const fileStart = performance.now();
      const sf = program.getSourceFile(fs.abs(rel));
      if (!sf) continue;
      stats.filesAnalyzed += 1;
      if (program.getSyntacticDiagnostics(sf).length > 0) stats.syntaxErrorFiles += 1;
      analyzeFile(sf, rel);
      if (performance.now() - fileStart > budgets.perFileMs) b.mark("slow_file", "at least one file exceeded the per-file time budget");
    }

    function externalOfAlias(sym: ts.Symbol | undefined, from: ts.SourceFile): string | undefined {
      if (!sym || (sym.flags & ts.SymbolFlags.Alias) === 0) return undefined;
      for (const d of sym.declarations ?? []) {
        let cur: ts.Node | undefined = d;
        while (cur && !ts.isImportDeclaration(cur) && !ts.isImportEqualsDeclaration(cur) && !ts.isExportDeclaration(cur)) cur = cur.parent;
        if (!cur) continue;
        let spec: string | undefined;
        if (ts.isImportDeclaration(cur) || ts.isExportDeclaration(cur)) spec = cur.moduleSpecifier && ts.isStringLiteral(cur.moduleSpecifier) ? cur.moduleSpecifier.text : undefined;
        else if (ts.isExternalModuleReference(cur.moduleReference) && ts.isStringLiteral(cur.moduleReference.expression)) spec = cur.moduleReference.expression.text;
        if (spec === undefined) continue;
        const r = resolveSpecifier(spec, from.fileName);
        if (r.kind === "external") return r.pkg;
      }
      return undefined;
    }

    function symbolOf(node: ts.Node): ts.Symbol | undefined {
      const s = checker.getSymbolAtLocation(node);
      if (!s) return undefined;
      if (s.flags & ts.SymbolFlags.Alias) {
        try {
          return checker.getAliasedSymbol(s);
        } catch {
          return undefined;
        }
      }
      return s;
    }

    function ownerOf(n: ts.Node, rel: string): string {
      for (let cur: ts.Node | undefined = n; cur; cur = cur.parent) {
        const i = declInfo(cur);
        if (i) return symId(rel, i.qname);
      }
      return fileId(rel);
    }

    function targetOf(decl: ts.Node): Target {
      const rel = relOfNode(decl);
      if (rel === undefined) return undefined;
      let local = false;
      for (let cur: ts.Node | undefined = decl; cur; cur = cur.parent) {
        const i = declInfo(cur);
        if (i) return { id: symId(rel, i.qname), node: cur };
        if (cur !== decl && isScopeBoundary(cur)) local = true;
        else if (cur === decl && isScopeBoundary(cur) && !ts.isSourceFile(cur)) local = true;
      }
      return local ? "local" : { id: fileId(rel), node: decl };
    }

    function ensureExternal(pkg: string, ev: Evidence): string {
      const id = externalId(pkg);
      b.addNode({ id, kind: "external", name: pkg, qualifiedName: pkg, evidence: [ev] });
      return id;
    }

    function tableId(name: string): string {
      return `table:${name}`;
    }

    function analyzeFile(sf: ts.SourceFile, rel: string): void {
      const text = sf.text;
      const lineCount = Math.max(1, sf.getLineAndCharacterOfPosition(sf.end).line + 1);
      const fileNodeId = fileId(rel);
      b.addNode({
        id: fileNodeId,
        kind: "file",
        name: posix.basename(rel),
        qualifiedName: rel,
        file: rel,
        startLine: 1,
        endLine: lineCount,
        evidence: [{ file: rel, startLine: 1, endLine: lineCount, snippetHash: snippetHash(text.slice(0, 100_000)), analyzer: ANALYZER_ID, analyzerVersion: ANALYZER_VERSION, rule: "file" }],
      });

      const exportedNames = new Set<string>();
      for (const st of sf.statements) {
        if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) exportedNames.add((el.propertyName ?? el.name).text);
        }
      }

      const declared: { id: string; info: DeclInfo; node: ts.Node; exported: boolean; isDefault: boolean }[] = [];
      const collect = (n: ts.Node): void => {
        const info = declInfo(n);
        if (info) {
          const flags = ts.isExportAssignment(n) ? ts.ModifierFlags.ExportDefault : ts.getCombinedModifierFlags(n as ts.Declaration);
          const exported = (flags & ts.ModifierFlags.Export) !== 0 || (flags & ts.ModifierFlags.Default) !== 0 || exportedNames.has(info.name) || ts.isExportAssignment(n);
          const isDefault = (flags & ts.ModifierFlags.Default) !== 0 || ts.isExportAssignment(n);
          const id = symId(rel, info.qname);
          const start = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
          const end = Math.max(start, sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1);
          b.addNode({
            id,
            kind: info.kind,
            name: info.name,
            qualifiedName: info.qname,
            file: rel,
            startLine: start,
            endLine: end,
            exported,
            evidence: [evidenceOf(sf, rel, n, `declaration-${info.kind}`)],
          });
          declared.push({ id, info, node: n, exported, isDefault });
        }
        if (ts.isSourceFile(n) || ts.isClassDeclaration(n) || ts.isVariableStatement(n) || ts.isVariableDeclarationList(n)) ts.forEachChild(n, collect);
      };
      collect(sf);

      const calleeSkip = new Set<ts.Node>();

      const handleSpecifier = (decl: ts.Node, spec: string, rule: string, resolutionOverride?: { res: Resolution; reason: string }): void => {
        const src = fileNodeId;
        const ev = evidenceOf(sf, rel, decl, rule);
        const r = resolveSpecifier(spec, sf.fileName);
        if (r.kind === "file") {
          if (resolutionOverride) b.addEdge(src, fileId(r.rel), "imports", resolutionOverride.res, ev, resolutionOverride.reason);
          else b.addEdge(src, fileId(r.rel), "imports", "resolved", ev);
        } else if (r.kind === "external") {
          const id = ensureExternal(r.pkg, ev);
          if (resolutionOverride) b.addEdge(src, id, "imports", resolutionOverride.res, ev, resolutionOverride.reason);
          else b.addEdge(src, id, "imports", "resolved", ev);
        } else {
          b.addEdge(src, null, "imports", "unresolved", ev, r.reason);
        }
      };

      const dynamicOverride = { res: "inferred" as Resolution, reason: "dynamic import: the target is known but it loads only when this code runs" };

      const READ_VERBS = new Set(["select"]);
      const WRITE_VERBS = new Set(["insert", "update", "upsert", "delete"]);

      /**
       * Supabase-style data access: `<client>.from("table").<select|insert|update|upsert|delete>(...)`. Package types are
       * not in the tree, so the receiver cannot be proven to be a database client. The relation is therefore always
       * `inferred`, with that reason. The table name must be a string literal; dynamic names are not guessed.
       */
      const handleDataAccess = (call: ts.CallExpression): void => {
        const callee = skipNonCodeText(call.expression);
        if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "from" || call.arguments.length !== 1) return;
        const arg = call.arguments[0]!;
        if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) return;
        const table = arg.text;
        if (table.length === 0 || table.length > 128 || !/^[A-Za-z0-9_.$-]+$/.test(table)) return;
        // Walk up the chain (`.eq()`, `.order()` and so on may sit between) to the first data verb.
        let cur: ts.Node = call;
        let verb: string | undefined;
        for (let hops = 0; hops < 12; hops += 1) {
          const parent: ts.Node | undefined = cur.parent;
          if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== cur) break;
          const outer: ts.Node | undefined = parent.parent;
          if (!outer || !ts.isCallExpression(outer) || outer.expression !== parent) break;
          if (READ_VERBS.has(parent.name.text) || WRITE_VERBS.has(parent.name.text)) {
            verb = parent.name.text;
            break;
          }
          cur = outer;
        }
        if (verb === undefined) return;
        const e = evidenceOf(sf, rel, call, `data-access-${verb}`);
        const id = tableId(table);
        b.addNode({ id, kind: "table", name: table, qualifiedName: table, evidence: [e] });
        b.addEdge(ownerOf(call, rel), id, READ_VERBS.has(verb) ? "reads" : "writes", "inferred", e, `query-builder call .from("${table}").${verb}(): the receiver's type is not available, so it is not proven to be a database client`);
      };

      const handleCall = (call: ts.CallExpression | ts.NewExpression): void => {
        if (ts.isCallExpression(call)) handleDataAccess(call);
        const callee = skipNonCodeText(call.expression);
        if (ts.isCallExpression(call) && callee.kind === ts.SyntaxKind.ImportKeyword) {
          const arg = call.arguments[0];
          if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) handleSpecifier(call, arg.text, "dynamic-import", dynamicOverride);
          else b.addEdge(fileNodeId, null, "imports", "unresolved", evidenceOf(sf, rel, call, "dynamic-import"), "dynamic import with a computed specifier cannot be resolved statically");
          return;
        }
        if (ts.isCallExpression(call) && ts.isIdentifier(callee) && callee.text === "require" && call.arguments.length === 1) {
          const arg = call.arguments[0];
          const s = symbolOf(callee);
          const localRequire = s?.declarations?.some((d) => relOfNode(d) !== undefined);
          if (!localRequire) {
            if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) handleSpecifier(call, arg.text, "require");
            else b.addEdge(fileNodeId, null, "imports", "unresolved", evidenceOf(sf, rel, call, "require"), "require with a computed specifier cannot be resolved statically");
            return;
          }
        }
        if (isFnLike(callee)) return; // immediately invoked function: its body is attributed to the enclosing node
        if (callee.kind === ts.SyntaxKind.SuperKeyword) return;

        let nameNode: ts.Node | undefined;
        if (ts.isIdentifier(callee)) nameNode = callee;
        else if (ts.isPropertyAccessExpression(callee)) nameNode = callee.name;
        else if (ts.isElementAccessExpression(callee)) nameNode = callee.argumentExpression;
        const src = ownerOf(call, rel);
        const ev = (): Evidence => evidenceOf(sf, rel, callee, ts.isNewExpression(call) ? "new" : "call");
        if (!nameNode) {
          b.addEdge(src, null, "calls", "unresolved", ev(), "callee is not a named reference (result of another call or an expression)");
          return;
        }
        calleeSkip.add(nameNode);
        const raw = checker.getSymbolAtLocation(nameNode);
        const sym = symbolOf(nameNode);
        const decls = sym?.declarations ?? [];
        if (decls.length === 0) {
          // A call through a binding imported from a package outside the tree (`z.object()`, `fs.readFileSync()`). The
          // package types are not in the tree, so the exact function is unknown, but the call provably goes into the package.
          let root: ts.Node = callee;
          while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isCallExpression(root) || ts.isNonNullExpression(root)) root = root.expression;
          const pkg = externalOfAlias(raw, sf) ?? (ts.isIdentifier(root) ? externalOfAlias(checker.getSymbolAtLocation(root), sf) : undefined);
          if (pkg !== undefined) {
            const e = ev();
            b.addEdge(src, ensureExternal(pkg, e), "calls", "resolved", e);
            return;
          }
          const t = checker.getTypeAtLocation(callee);
          b.addEdge(src, null, "calls", "unresolved", ev(), t.flags & ts.TypeFlags.Any ? "callee type is any (missing types, unresolved import or explicit any)" : "callee symbol could not be resolved");
          return;
        }
        let picked: ts.Node | undefined;
        let sawLib = false;
        for (const d of decls) {
          if (relOfNode(d) !== undefined) {
            picked = d;
            break;
          }
          sawLib = true;
        }
        if (!picked) {
          if (sawLib) stats.builtinReferencesIgnored += 1;
          else b.addEdge(src, null, "calls", "unresolved", ev(), "callee declaration is outside the analyzed tree");
          return;
        }
        const target = targetOf(picked);
        if (target === "local" || target === undefined || target.id === src) {
          stats.internalCallsSkipped += 1;
          return;
        }
        const e = ev();
        b.addEdge(src, target.id, "calls", "resolved", e);
        const container = picked.parent;
        const isAbstractMember = ts.isMethodDeclaration(picked) && (ts.getCombinedModifierFlags(picked) & ts.ModifierFlags.Abstract) !== 0;
        if ((ts.isMethodSignature(picked) || ts.isPropertySignature(picked) || isAbstractMember) && container && (ts.isInterfaceDeclaration(container) || ts.isClassDeclaration(container))) {
          const cInfo = declInfo(container);
          const mName = ts.isMethodSignature(picked) || ts.isPropertySignature(picked) ? (ts.isIdentifier(picked.name) ? picked.name.text : undefined) : memberName(picked as ts.ClassElement);
          const crel = relOfNode(container);
          if (cInfo && mName && crel) b.ifaceCalls.push({ src, container: symId(crel, cInfo.qname), member: mName, evidence: e });
        }
      };

      const handleHeritage = (cls: ts.ClassDeclaration | ts.InterfaceDeclaration): void => {
        const info = declInfo(cls);
        if (!info) return;
        const src = symId(rel, info.qname);
        for (const clause of cls.heritageClauses ?? []) {
          const rule = clause.token === ts.SyntaxKind.ImplementsKeyword ? "implements" : ts.isInterfaceDeclaration(cls) ? "interface-extends" : "extends";
          for (const t of clause.types) {
            const nameNode = ts.isPropertyAccessExpression(t.expression) ? t.expression.name : t.expression;
            calleeSkip.add(nameNode);
            const ev = evidenceOf(sf, rel, t, rule);
            const raw = checker.getSymbolAtLocation(nameNode);
            const sym = symbolOf(nameNode);
            const decl = (sym?.declarations ?? []).find((d) => relOfNode(d) !== undefined);
            if (decl) {
              const target = targetOf(decl);
              if (target !== "local" && target !== undefined && target.id !== src) b.addEdge(src, target.id, "extends", "resolved", ev);
              continue;
            }
            const pkg = externalOfAlias(raw, sf);
            if (pkg !== undefined) b.addEdge(src, ensureExternal(pkg, ev), "extends", "resolved", ev);
            else if ((sym?.declarations ?? []).length === 0) b.addEdge(src, null, "extends", "unresolved", ev, "base type could not be resolved (missing types, unresolved import or any)");
            else stats.builtinReferencesIgnored += 1;
          }
        }
      };

      const handleIdentifier = (id: ts.Identifier): void => {
        if (calleeSkip.has(id)) return;
        const parent = id.parent;
        if (parent === undefined) return;
        if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent) || ts.isEnumMember(parent) || ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isTypeParameterDeclaration(parent) || ts.isLabeledStatement(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassExpression(parent) || ts.isModuleDeclaration(parent)) && (parent as ts.NamedDeclaration).name === id) return;
        let rule = "reference";
        if (ts.isTypeReferenceNode(parent) || ts.isQualifiedName(parent) || ts.isTypeQueryNode(parent) || ts.isExpressionWithTypeArguments(parent)) rule = "type-reference";
        if (ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isJsxClosingElement(parent)) {
          if (ts.isJsxClosingElement(parent)) return;
          if (/^[a-z]/.test(id.text)) return;
          rule = "jsx-component";
        }
        const sym = ts.isShorthandPropertyAssignment(parent) ? checker.getShorthandAssignmentValueSymbol(parent) : symbolOf(id);
        const aliasTarget = sym !== undefined && (sym.flags & ts.SymbolFlags.Alias) !== 0 ? symbolOf(id) : sym;
        const decls = aliasTarget?.declarations ?? [];
        const decl = decls.find((d) => relOfNode(d) !== undefined);
        if (!decl || ts.isSourceFile(decl) || ts.isModuleDeclaration(decl)) return;
        const target = targetOf(decl);
        if (target === "local" || target === undefined) return;
        const src = ownerOf(id, rel);
        if (target.id === src) return;
        // Only references to declarations that are graph nodes are recorded. Parameters and locals climb to their owner.
        const exact = declInfo(decl) !== undefined || ts.isEnumMember(decl);
        if (!exact) return;
        b.addEdge(src, target.id, "references", "resolved", evidenceOf(sf, rel, id, rule));
      };

      const visit = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n)) {
          if (ts.isStringLiteral(n.moduleSpecifier)) {
            const clause = n.importClause;
            const typeOnly = clause !== undefined && (clause.isTypeOnly || (clause.name === undefined && clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((e) => e.isTypeOnly)));
            handleSpecifier(n, n.moduleSpecifier.text, typeOnly ? "import-type" : "import");
          }
          return;
        }
        if (ts.isImportEqualsDeclaration(n)) {
          if (ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) handleSpecifier(n, n.moduleReference.expression.text, "require");
          return;
        }
        if (ts.isExportDeclaration(n)) {
          if (n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) handleSpecifier(n, n.moduleSpecifier.text, "reexport");
          return;
        }
        if (ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n)) handleHeritage(n);
        if (ts.isCallExpression(n) || ts.isNewExpression(n)) handleCall(n);
        if (ts.isIdentifier(n)) handleIdentifier(n);
        ts.forEachChild(n, visit);
      };
      ts.forEachChild(sf, visit);

      // Framework entry points: Next.js app router (route.ts, page.tsx) and pages router. Static, from file path plus exports.
      const entry = nextEntry(rel);
      if (entry) {
        const handlers: { id: string; node: ts.Node; method?: string }[] = [];
        if (entry.entry === "route") {
          for (const d of declared) if (d.exported && d.info.kind !== "method" && HTTP_METHODS.has(d.info.qname)) handlers.push({ id: d.id, node: d.node, method: d.info.qname });
        } else {
          for (const d of declared) if (d.isDefault) handlers.push({ id: d.id, node: d.node });
          if (handlers.length === 0) {
            for (const st of sf.statements) {
              if (ts.isExportAssignment(st) && !st.isExportEquals && ts.isIdentifier(st.expression)) {
                const decl = (symbolOf(st.expression)?.declarations ?? []).find((d) => relOfNode(d) !== undefined);
                const target = decl ? targetOf(decl) : undefined;
                if (target !== undefined && target !== "local") handlers.push({ id: target.id, node: st });
              }
            }
          }
        }
        for (const h of handlers) {
          const ev = evidenceOf(sf, rel, h.node, entry.rule);
          const rid = routeId(entry.urlPath);
          b.addNode({ id: rid, kind: "route", name: entry.urlPath, qualifiedName: entry.urlPath, file: rel, startLine: ev.startLine, endLine: ev.endLine, attrs: { entry: entry.entry }, evidence: [ev] });
          if (h.method) {
            let set = b.routeMethods.get(rid);
            if (!set) b.routeMethods.set(rid, (set = new Set()));
            set.add(h.method);
          }
          b.addEdge(h.id, rid, "handles", "resolved", ev);
        }
      }
    }
  }

  // ---- finalize ----------------------------------------------------------------------------------------------------

  // Calls through an interface or abstract member may run any implementation: add inferred edges, labelled as such.
  const implementers = new Map<string, string[]>();
  for (const e of b.edges.values()) {
    if (e.relation === "extends" && e.dst !== null && e.evidence[0]?.rule !== "interface-extends") {
      let list = implementers.get(e.dst);
      if (!list) implementers.set(e.dst, (list = []));
      list.push(e.src);
    }
  }
  for (const c of b.ifaceCalls) {
    for (const impl of implementers.get(c.container) ?? []) {
      const m = `${impl}.${c.member}`;
      if (b.nodes.has(m) && m !== c.src) b.addEdge(c.src, m, "calls", "inferred", { ...c.evidence, rule: "call-through-interface" }, `call through ${c.container.split("#")[1] ?? "an interface"}: the implementation is chosen at runtime, so every implementer is a possible target`);
    }
  }
  for (const [rid, methods] of b.routeMethods) {
    const n = b.nodes.get(rid);
    if (n) n.attrs = { ...(n.attrs ?? {}), methods: [...methods].sort().join(",") };
  }

  // Integrity: an edge may only point at a node that exists. Anything else is stated as unresolved, never dropped silently.
  const edges: Edge[] = [];
  for (const e of b.edges.values()) {
    if (!b.nodes.has(e.src)) continue;
    if (e.dst !== null && !b.nodes.has(e.dst)) {
      edges.push({ ...e, dst: null, resolution: "unresolved", reason: "the target is in a file that was not analyzed (skipped, over a limit or unreadable)" });
    } else edges.push(e);
  }
  edges.sort((x, y) => (x.id < y.id ? -1 : 1));
  const nodes = [...b.nodes.values()].sort((x, y) => (x.id < y.id ? -1 : 1));

  const skipped = fs.skipped;
  const partial = [...b.partial];
  if (skipped.length > 0) partial.push({ reason: "file_skipped", detail: `${skipped.length} file(s) could not be read or were refused (see skipped)` });

  return {
    analyzer: {
      id: ANALYZER_ID,
      version: ANALYZER_VERSION,
      typescriptVersion: ts.version,
      capabilities: { symbols: true, imports: true, calls: "semantic", types: true },
    },
    nodes,
    edges,
    completeness: { complete: partial.length === 0, partial },
    skipped,
    configNotes,
    stats: {
      filesInTree: input.files.length,
      filesAnalyzed: stats.filesAnalyzed,
      filesSkipped: skipped.length,
      projects: stats.projects,
      nodes: nodes.length,
      edges: edges.length,
      tiers: tierSplit(edges),
      builtinReferencesIgnored: stats.builtinReferencesIgnored,
      internalCallsSkipped: stats.internalCallsSkipped,
      syntaxErrorFiles: stats.syntaxErrorFiles,
      elapsedMs: Math.round(performance.now() - started),
    },
  };
}

const APP_ENTRY = /^(?:.*\/)?app\/(?:(.*)\/)?(route|page)\.[cm]?[jt]sx?$/;
const PAGES_ENTRY = /^(?:.*\/)?pages\/(.+)\.[cm]?[jt]sx?$/;

function nextEntry(rel: string): { entry: "route" | "page"; urlPath: string; rule: string } | undefined {
  const app = APP_ENTRY.exec(rel);
  if (app) {
    const segs = (app[1] ?? "").split("/").filter((s) => s !== "" && !(s.startsWith("(") && s.endsWith(")")));
    if (segs.some((s) => s.startsWith("@"))) return undefined;
    const kind = app[2] === "route" ? "route" : "page";
    return { entry: kind, urlPath: `/${segs.join("/")}`, rule: kind === "route" ? "next-app-route" : "next-app-page" };
  }
  const pages = PAGES_ENTRY.exec(rel);
  if (pages) {
    const segs = (pages[1] ?? "").split("/");
    const last = segs[segs.length - 1] ?? "";
    if (last.startsWith("_")) return undefined;
    if (last === "index") segs.pop();
    return { entry: "page", urlPath: `/${segs.join("/")}`, rule: "next-pages" };
  }
  return undefined;
}
