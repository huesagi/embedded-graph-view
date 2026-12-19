import type { GraphConfig } from "./config.ts";
import type { NoteInfo, QueryContext } from "./query.ts";
import { QueryError, runQuery } from "./query.ts";

export type NodeType = "note" | "tag" | "attachment" | "unresolved";

export interface GNode {
	id: string;
	label: string;
	type: NodeType;
	/** File path for notes and attachments, link text for unresolved, tag for tags. */
	target: string;
	isThis: boolean;
	isSeed: boolean;
	degree: number;
	groupColor?: string;
	// filled in by the simulation
	x?: number;
	y?: number;
	vx?: number;
	vy?: number;
	fx?: number;
	fy?: number;
}

export interface GLink {
	source: string | GNode;
	target: string | GNode;
	/** true when both notes link to each other */
	mutual: boolean;
}

export interface GraphData {
	nodes: GNode[];
	links: GLink[];
	error?: string;
	warnings: string[];
}

export interface VaultIndex {
	thisPath: string;
	notes: Map<string, NoteInfo>;
	/** source path -> target path -> count (Obsidian's metadataCache.resolvedLinks) */
	resolvedLinks: Record<string, Record<string, number>>;
	/** source path -> link text -> count */
	unresolvedLinks: Record<string, Record<string, number>>;
	resolveLink(linktext: string): string | null;
}

function basename(path: string): string {
	const name = path.split("/").pop() ?? path;
	return name.endsWith(".md") ? name.slice(0, -3) : name;
}

export function makeQueryContext(index: VaultIndex): QueryContext {
	let incomingMap: Map<string, string[]> | null = null;
	const getIncoming = () => {
		if (!incomingMap) {
			incomingMap = new Map();
			for (const [src, targets] of Object.entries(index.resolvedLinks)) {
				for (const dst of Object.keys(targets)) {
					let arr = incomingMap.get(dst);
					if (!arr) incomingMap.set(dst, (arr = []));
					arr.push(src);
				}
			}
		}
		return incomingMap;
	};
	return {
		thisPath: index.thisPath,
		notes: index.notes,
		resolveLink: (t) => index.resolveLink(t),
		outgoing: (p) => Object.keys(index.resolvedLinks[p] ?? {}),
		incoming: (p) => getIncoming().get(p) ?? [],
	};
}

export function buildGraph(config: GraphConfig, index: VaultIndex): GraphData {
	const ctx = makeQueryContext(index);
	const warnings: string[] = [];

	let seeds: Set<string>;
	try {
		seeds = runQuery(config.from || "this", ctx);
	} catch (e) {
		return { nodes: [], links: [], warnings, error: `from: ${(e as Error).message}` };
	}

	let excluded = new Set<string>();
	if (config.exclude.trim()) {
		try {
			excluded = runQuery(config.exclude, ctx);
		} catch (e) {
			return { nodes: [], links: [], warnings, error: `exclude: ${(e as Error).message}` };
		}
	}

	// ---- collect notes: seeds + N hops
	const included = new Set<string>();
	for (const s of seeds) if (!excluded.has(s)) included.add(s);

	const useOut = config.direction !== "incoming";
	const useIn = config.direction !== "outgoing";
	let frontier = [...included];
	for (let d = 0; d < config.depth && frontier.length; d++) {
		const next: string[] = [];
		for (const p of frontier) {
			const neighbors: Iterable<string>[] = [];
			if (useOut) neighbors.push(ctx.outgoing(p));
			if (useIn) neighbors.push(ctx.incoming(p));
			for (const it of neighbors) {
				for (const q of it) {
					if (!index.notes.has(q) || excluded.has(q) || included.has(q)) continue;
					included.add(q);
					next.push(q);
				}
			}
		}
		frontier = next;
	}

	// ---- nodes
	const nodes = new Map<string, GNode>();
	const addNode = (id: string, type: NodeType, target: string, label: string) => {
		let n = nodes.get(id);
		if (!n) {
			n = { id, type, target, label, isThis: false, isSeed: false, degree: 0 };
			nodes.set(id, n);
		}
		return n;
	};
	for (const p of included) {
		const n = addNode(p, "note", p, index.notes.get(p)?.basename ?? basename(p));
		n.isThis = p === index.thisPath;
		n.isSeed = seeds.has(p);
	}

	// ---- links
	const linkMap = new Map<string, GLink>();
	const addLink = (a: string, b: string) => {
		if (a === b) return;
		const back = linkMap.get(`${b}\u0000${a}`);
		if (back) {
			back.mutual = true;
			return;
		}
		const key = `${a}\u0000${b}`;
		if (!linkMap.has(key)) linkMap.set(key, { source: a, target: b, mutual: false });
	};

	for (const p of included) {
		for (const q of Object.keys(index.resolvedLinks[p] ?? {})) {
			if (included.has(q)) {
				addLink(p, q);
			} else if (!index.notes.has(q) && config.attachments && !excluded.has(q)) {
				addNode(q, "attachment", q, basename(q));
				addLink(p, q);
			}
		}
		if (config.unresolved) {
			for (const t of Object.keys(index.unresolvedLinks[p] ?? {})) {
				const id = `unresolved:${t}`;
				addNode(id, "unresolved", t, t);
				addLink(p, id);
			}
		}
		if (config.tags) {
			for (const t of index.notes.get(p)?.tags ?? []) {
				const id = `tag:${t}`;
				addNode(id, "tag", t, `#${t}`);
				addLink(p, id);
			}
		}
	}

	const links = [...linkMap.values()];
	for (const l of links) {
		nodes.get(l.source as string)!.degree++;
		nodes.get(l.target as string)!.degree++;
	}

	let nodeList = [...nodes.values()];
	if (!config.orphans) nodeList = nodeList.filter((n) => n.degree > 0 || n.isThis);

	// ---- groups
	for (const g of config.groups) {
		let members: Set<string>;
		try {
			members = runQuery(g.query, ctx);
		} catch (e) {
			warnings.push(`group "${g.query}": ${e instanceof QueryError ? e.message : String(e)}`);
			continue;
		}
		for (const n of nodeList) {
			if (n.type === "note" && !n.groupColor && members.has(n.id)) n.groupColor = g.color;
		}
	}

	return { nodes: nodeList, links, warnings };
}
