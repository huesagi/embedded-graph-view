/**
 * A small Dataview-inspired source language for selecting notes.
 *
 *   this                     the note the graph is embedded in
 *   all  | *                 every note
 *   #tag                     notes with the tag (nested tags included: #a matches #a/b)
 *   "Folder/Sub"             notes in a folder (recursive), or one file path
 *   [[Note]]                 one note
 *   [key]                    notes whose frontmatter has `key`
 *   [key=value]  [key!=value]  [key~=text]  [key>3]  [key<=2026-01-01]
 *   name:text  name:"some text"   basename contains text (case-insensitive)
 *   /regex/                  path matches regular expression
 *   in(EXPR)   | backlinks(EXPR)  notes that link TO any note matched by EXPR
 *   out(EXPR)  | links(EXPR)      notes linked FROM any note matched by EXPR
 *
 * Combine with `and` / `or` / `not` (also `&`, `|`, `-`, `!`) and parentheses.
 * Adjacent terms without an operator are combined with `and`.
 */

export interface NoteInfo {
	path: string;
	basename: string;
	/** lowercase, without leading '#' */
	tags: string[];
	frontmatter: Record<string, unknown> | undefined;
}

export interface QueryContext {
	thisPath: string;
	/** All markdown note paths. */
	notes: Map<string, NoteInfo>;
	/** Resolve a wiki link text to a note path, relative to the host note. */
	resolveLink(linktext: string): string | null;
	/** Resolved outgoing links of a note (paths, notes and attachments). */
	outgoing(path: string): Iterable<string>;
	/** Notes linking to a path. */
	incoming(path: string): Iterable<string>;
}

export class QueryError extends Error {}

type Node =
	| { kind: "this" }
	| { kind: "all" }
	| { kind: "tag"; tag: string }
	| { kind: "folder"; path: string }
	| { kind: "link"; target: string }
	| { kind: "prop"; key: string; op?: string; value?: string }
	| { kind: "name"; text: string }
	| { kind: "regex"; re: RegExp }
	| { kind: "fn"; fn: "in" | "out"; arg: Node }
	| { kind: "not"; arg: Node }
	| { kind: "and" | "or"; left: Node; right: Node };

type Token =
	| { t: "("; pos: number }
	| { t: ")"; pos: number }
	| { t: "and"; pos: number }
	| { t: "or"; pos: number }
	| { t: "not"; pos: number }
	| { t: "fn"; fn: "in" | "out"; pos: number }
	| { t: "atom"; node: Node; pos: number };

const FN_NAMES: Record<string, "in" | "out"> = {
	in: "in",
	backlinks: "in",
	linksto: "in",
	out: "out",
	links: "out",
	outgoing: "out",
};

function readUntilBalanced(src: string, start: number, open: string, close: string): number {
	// returns index just after the matching close, start points at the first char after `open`
	let depth = 1;
	let i = start;
	while (i < src.length) {
		const c = src[i];
		if (src.startsWith(open, i)) {
			depth++;
			i += open.length;
			continue;
		}
		if (src.startsWith(close, i)) {
			depth--;
			i += close.length;
			if (depth === 0) return i;
			continue;
		}
		if (c === '"') {
			const end = src.indexOf('"', i + 1);
			i = end < 0 ? src.length : end + 1;
			continue;
		}
		i++;
	}
	throw new QueryError(`Missing "${close}"`);
}

function unquote(s: string): string {
	s = s.trim();
	if (s.length >= 2 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'")))) {
		return s.slice(1, -1);
	}
	return s;
}

function parseProp(body: string): Node {
	const m = body.match(/^\s*([^=!<>~]+?)\s*(!=|~=|>=|<=|=|>|<)\s*(.*?)\s*$/);
	if (!m) {
		const key = body.trim();
		if (!key) throw new QueryError("Empty property filter []");
		return { kind: "prop", key };
	}
	return { kind: "prop", key: m[1].trim(), op: m[2], value: unquote(m[3]) };
}

export function tokenize(src: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const c = src[i];
		const pos = i;
		if (/\s/.test(c) || c === ",") {
			i++;
			continue;
		}
		if (c === "(" || c === ")") {
			tokens.push({ t: c, pos });
			i++;
			continue;
		}
		if (src.startsWith("&&", i) || src.startsWith("||", i)) {
			tokens.push({ t: c === "&" ? "and" : "or", pos });
			i += 2;
			continue;
		}
		if (c === "&" || c === "|") {
			tokens.push({ t: c === "&" ? "and" : "or", pos });
			i++;
			continue;
		}
		if (c === "-" || c === "!") {
			tokens.push({ t: "not", pos });
			i++;
			continue;
		}
		if (c === "*") {
			tokens.push({ t: "atom", node: { kind: "all" }, pos });
			i++;
			continue;
		}
		if (c === "#") {
			const m = src.slice(i + 1).match(/^[^\s()#,"[\]]+/);
			if (!m) throw new QueryError(`Empty tag at position ${pos + 1}`);
			tokens.push({ t: "atom", node: { kind: "tag", tag: m[0].toLowerCase() }, pos });
			i += 1 + m[0].length;
			continue;
		}
		if (c === '"' || c === "'") {
			const end = src.indexOf(c, i + 1);
			if (end < 0) throw new QueryError(`Unclosed quote at position ${pos + 1}`);
			const path = src.slice(i + 1, end).trim().replace(/^\/+|\/+$/g, "");
			tokens.push({ t: "atom", node: path ? { kind: "folder", path } : { kind: "all" }, pos });
			i = end + 1;
			continue;
		}
		if (src.startsWith("[[", i)) {
			const end = src.indexOf("]]", i + 2);
			if (end < 0) throw new QueryError(`Unclosed [[ at position ${pos + 1}`);
			let target = src.slice(i + 2, end);
			target = target.split("|")[0].split("#")[0].trim();
			tokens.push({ t: "atom", node: { kind: "link", target }, pos });
			i = end + 2;
			continue;
		}
		if (c === "[") {
			const end = readUntilBalanced(src, i + 1, "[", "]");
			tokens.push({ t: "atom", node: parseProp(src.slice(i + 1, end - 1)), pos });
			i = end;
			continue;
		}
		if (c === "/") {
			let j = i + 1;
			while (j < src.length && src[j] !== "/") {
				if (src[j] === "\\") j++;
				j++;
			}
			if (j >= src.length) throw new QueryError(`Unclosed /regex/ at position ${pos + 1}`);
			const flagsMatch = src.slice(j + 1).match(/^[a-z]*/);
			const flags = flagsMatch ? flagsMatch[0] : "";
			let re: RegExp;
			try {
				re = new RegExp(src.slice(i + 1, j), flags.includes("i") ? flags : flags + "i");
			} catch (e) {
				throw new QueryError(`Invalid regex: ${(e as Error).message}`);
			}
			tokens.push({ t: "atom", node: { kind: "regex", re }, pos });
			i = j + 1 + flags.length;
			continue;
		}
		const wm = src.slice(i).match(/^[A-Za-z_][\w-]*/);
		if (wm) {
			const word = wm[0];
			const lower = word.toLowerCase();
			i += word.length;
			if (lower === "name" && src[i] === ":") {
				i++;
				let text: string;
				if (src[i] === '"' || src[i] === "'") {
					const q = src[i];
					const end = src.indexOf(q, i + 1);
					if (end < 0) throw new QueryError(`Unclosed quote at position ${i + 1}`);
					text = src.slice(i + 1, end);
					i = end + 1;
				} else {
					const m = src.slice(i).match(/^[^\s()]+/);
					text = m ? m[0] : "";
					i += text.length;
				}
				tokens.push({ t: "atom", node: { kind: "name", text: text.toLowerCase() }, pos });
				continue;
			}
			if (lower === "and") tokens.push({ t: "and", pos });
			else if (lower === "or") tokens.push({ t: "or", pos });
			else if (lower === "not") tokens.push({ t: "not", pos });
			else if (lower === "this") tokens.push({ t: "atom", node: { kind: "this" }, pos });
			else if (lower === "all") tokens.push({ t: "atom", node: { kind: "all" }, pos });
			else if (FN_NAMES[lower] && /^\s*\(/.test(src.slice(i))) tokens.push({ t: "fn", fn: FN_NAMES[lower], pos });
			else throw new QueryError(`Unknown word "${word}" at position ${pos + 1}. Put folders in "quotes".`);
			continue;
		}
		throw new QueryError(`Unexpected "${c}" at position ${pos + 1}`);
	}
	return tokens;
}

export function parseQuery(src: string): Node {
	const tokens = tokenize(src);
	let p = 0;
	const peek = () => tokens[p];

	function parseOr(): Node {
		let left = parseAnd();
		while (peek()?.t === "or") {
			p++;
			left = { kind: "or", left, right: parseAnd() };
		}
		return left;
	}
	function startsTerm(tok: Token | undefined): boolean {
		return !!tok && (tok.t === "atom" || tok.t === "(" || tok.t === "not" || tok.t === "fn");
	}
	function parseAnd(): Node {
		let left = parseNot();
		for (;;) {
			const tok = peek();
			if (tok?.t === "and") {
				p++;
				left = { kind: "and", left, right: parseNot() };
			} else if (startsTerm(tok)) {
				left = { kind: "and", left, right: parseNot() };
			} else break;
		}
		return left;
	}
	function parseNot(): Node {
		if (peek()?.t === "not") {
			p++;
			return { kind: "not", arg: parseNot() };
		}
		return parseAtom();
	}
	function parseAtom(): Node {
		const tok = tokens[p++];
		if (!tok) throw new QueryError("Unexpected end of query");
		if (tok.t === "atom") return tok.node;
		if (tok.t === "(") {
			const e = parseOr();
			if (peek()?.t !== ")") throw new QueryError(`Missing ")" for "(" at position ${tok.pos + 1}`);
			p++;
			return e;
		}
		if (tok.t === "fn") {
			if (peek()?.t !== "(") throw new QueryError(`Expected "(" after function`);
			p++;
			const arg = parseOr();
			if (peek()?.t !== ")") throw new QueryError(`Missing ")" for function at position ${tok.pos + 1}`);
			p++;
			return { kind: "fn", fn: tok.fn, arg };
		}
		throw new QueryError(`Unexpected "${tok.t}" at position ${tok.pos + 1}`);
	}

	if (tokens.length === 0) return { kind: "this" };
	const node = parseOr();
	if (p < tokens.length) throw new QueryError(`Unexpected "${tokens[p].t}" at position ${tokens[p].pos + 1}`);
	return node;
}

// ---------------------------------------------------------------- evaluation

function normalizeValue(v: unknown): string {
	const raw = typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "";
	let s = raw.trim().toLowerCase();
	const m = s.match(/^\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]$/);
	if (m) s = m[1].trim();
	return s;
}

function compare(actual: unknown, op: string, expected: string): boolean {
	if (Array.isArray(actual)) {
		if (op === "!=") return actual.every((a) => compare(a, op, expected));
		return actual.some((a) => compare(a, op, expected));
	}
	const a = normalizeValue(actual);
	const e = normalizeValue(expected);
	switch (op) {
		case "=":
			return a === e;
		case "!=":
			return a !== e;
		case "~=":
			return a.includes(e);
	}
	const an = Number(a);
	const en = Number(e);
	const numeric = a !== "" && e !== "" && Number.isFinite(an) && Number.isFinite(en);
	const cmp = numeric ? an - en : a < e ? -1 : a > e ? 1 : 0;
	switch (op) {
		case ">":
			return cmp > 0;
		case "<":
			return cmp < 0;
		case ">=":
			return cmp >= 0;
		case "<=":
			return cmp <= 0;
	}
	return false;
}

function getProp(fm: Record<string, unknown> | undefined, key: string): { found: boolean; value: unknown } {
	if (!fm) return { found: false, value: undefined };
	if (key in fm) return { found: true, value: fm[key] };
	const lower = key.toLowerCase();
	for (const k of Object.keys(fm)) if (k.toLowerCase() === lower) return { found: true, value: fm[k] };
	return { found: false, value: undefined };
}

function filterNotes(ctx: QueryContext, pred: (n: NoteInfo) => boolean): Set<string> {
	const out = new Set<string>();
	for (const n of ctx.notes.values()) if (pred(n)) out.add(n.path);
	return out;
}

export function evaluate(node: Node, ctx: QueryContext): Set<string> {
	switch (node.kind) {
		case "this":
			return new Set(ctx.notes.has(ctx.thisPath) ? [ctx.thisPath] : []);
		case "all":
			return new Set(ctx.notes.keys());
		case "tag": {
			const t = node.tag;
			return filterNotes(ctx, (n) => n.tags.some((x) => x === t || x.startsWith(t + "/")));
		}
		case "folder": {
			const p = node.path.toLowerCase();
			return filterNotes(ctx, (n) => {
				const np = n.path.toLowerCase();
				return np === p || np === p + ".md" || np.startsWith(p + "/");
			});
		}
		case "link": {
			const path = ctx.resolveLink(node.target);
			return new Set(path && ctx.notes.has(path) ? [path] : []);
		}
		case "prop":
			return filterNotes(ctx, (n) => {
				const { found, value } = getProp(n.frontmatter, node.key);
				if (!node.op) return found && value !== null && value !== "" && value !== false;
				if (!found) return node.op === "!=";
				return compare(value, node.op, node.value ?? "");
			});
		case "name":
			return filterNotes(ctx, (n) => n.basename.toLowerCase().includes(node.text));
		case "regex":
			return filterNotes(ctx, (n) => node.re.test(n.path));
		case "fn": {
			const base = evaluate(node.arg, ctx);
			const out = new Set<string>();
			for (const p of base) {
				const it = node.fn === "in" ? ctx.incoming(p) : ctx.outgoing(p);
				for (const q of it) if (ctx.notes.has(q)) out.add(q);
			}
			return out;
		}
		case "not": {
			const inner = evaluate(node.arg, ctx);
			return filterNotes(ctx, (n) => !inner.has(n.path));
		}
		case "and": {
			const l = evaluate(node.left, ctx);
			const r = evaluate(node.right, ctx);
			return new Set([...l].filter((x) => r.has(x)));
		}
		case "or": {
			const l = evaluate(node.left, ctx);
			for (const x of evaluate(node.right, ctx)) l.add(x);
			return l;
		}
	}
}

export function runQuery(src: string, ctx: QueryContext): Set<string> {
	return evaluate(parseQuery(src), ctx);
}
