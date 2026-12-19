/* Dev harness: renders graph-view blocks of a fake note against a fake vault. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { TFile, Component } from "obsidian";
import { EmbeddedGraph, CODE_BLOCK_LANG } from "../src/GraphView.ts";

// ---------------- fake vault
const files: Record<string, { tags?: string[]; fm?: Record<string, unknown>; links?: string[]; unresolved?: string[] }> = {
	"Dashboard.md": { links: ["Projects/Alpha", "Projects/Beta", "Areas/Health", "Ideas/A really quite long note name that used to overflow the edge"] },
	"Ideas/A really quite long note name that used to overflow the edge.md": { links: ["Projects/Delta"] },
	"Areas/Health.md": { tags: ["area"], links: ["Projects/Gamma", "People/Ann"] },
	"Areas/Work.md": { tags: ["area"], links: ["Projects/Alpha", "Projects/Beta", "Projects/Delta"] },
	"Projects/Alpha.md": { tags: ["project", "project/active"], fm: { status: "active" }, links: ["People/Bob", "People/Ann", "assets/diagram.png"], unresolved: ["Missing spec"] },
	"Projects/Beta.md": { tags: ["project"], fm: { status: "done" }, links: ["People/Bob", "Dashboard"] },
	"Projects/Gamma.md": { tags: ["project", "project/active"], fm: { status: "active" }, links: ["People/Cid"] },
	"Projects/Delta.md": { tags: ["project"], fm: { status: "paused" }, links: ["Projects/Alpha"] },
	"People/Ann.md": { tags: ["person"] },
	"People/Bob.md": { tags: ["person"], links: ["People/Ann"] },
	"People/Cid.md": { tags: ["person"] },
	"Templates/Project.md": { links: ["Dashboard"] },
	"Lonely.md": {},
};
for (let i = 1; i <= 30; i++) {
	files[`Journal/2026-12-${String(i).padStart(2, "0")}.md`] = {
		tags: ["journal"],
		links: [i % 3 === 0 ? "Projects/Alpha" : i % 3 === 1 ? "Areas/Health" : "People/Bob", ...(i > 1 ? [`Journal/2026-12-${String(i - 1).padStart(2, "0")}`] : [])],
	};
}

const resolvedLinks: Record<string, Record<string, number>> = {};
const unresolvedLinks: Record<string, Record<string, number>> = {};
for (const [p, f] of Object.entries(files)) {
	resolvedLinks[p] = {};
	for (const l of f.links ?? []) resolvedLinks[p][l.includes(".") ? l : l + ".md"] = 1;
	unresolvedLinks[p] = {};
	for (const u of f.unresolved ?? []) unresolvedLinks[p][u] = 1;
}

let noteSource = [
	"# Dashboard",
	"",
	"Local graph:",
	"",
	"```graph-view",
	"from: this",
	"depth: 2",
	"```",
	"",
	"> [!note] Projects (inside a callout)",
	"> ```graph-view",
	"> from: #project or \"People\"",
	"> depth: 0",
	"> tags: on",
	"> group: #project/active => #46a758",
	"> group: \"People\" => #3e9bf5",
	"> ```",
].join("\n");

const listeners: Record<string, Set<(...a: any[]) => void>> = {};
const on = (name: string, cb: any) => {
	(listeners[name] ??= new Set()).add(cb);
	return { off: () => listeners[name].delete(cb) };
};

const app: any = {
	vault: {
		getMarkdownFiles: () => Object.keys(files).map((p) => new TFile(p)),
		getAbstractFileByPath: (p: string) => (files[p] || p.endsWith(".md") ? new TFile(p) : null),
		process: async (_f: TFile, fn: (s: string) => string) => {
			noteSource = fn(noteSource);
			(window as any).saves = ((window as any).saves ?? 0) + 1;
			render();
			return noteSource;
		},
		on,
	},
	metadataCache: {
		resolvedLinks,
		unresolvedLinks,
		getFileCache: (f: TFile) => {
			const d = files[f.path];
			if (!d) return null;
			return { tags: (d.tags ?? []).map((t) => ({ tag: "#" + t })), frontmatter: d.fm };
		},
		getFirstLinkpathDest: (t: string) => {
			const p = Object.keys(files).find((k) => k.toLowerCase() === t.toLowerCase() + ".md" || k.toLowerCase().endsWith("/" + t.toLowerCase() + ".md"));
			return p ? new TFile(p) : null;
		},
		fileToLinktext: (f: TFile) => f.basename,
		on,
	},
	workspace: {
		on,
		trigger: (name: string, payload: any) => {
			if (name === "hover-link") (window as any).lastHover = payload.linktext;
		},
		openLinkText: (t: string, _s: string, n: any) => {
			(window as any).lastOpen = { t, n };
			console.log("open", t, n);
		},
	},
};

const plugin: any = { app, settings: { defaults: {}, scrollMode: "pan" }, viewStates: new Map(), liveGraphs: new Set() };

// ---------------- render the note: code blocks become graphs, the rest is shown as text
let children: Component[] = [];
const noteEl = document.getElementById("note")!;
const srcEl = document.getElementById("source") as HTMLTextAreaElement;

/**
 * Mimics Obsidian: blocks are rendered into detached elements, attached a moment later,
 * and the old instances are unloaded only after the new ones exist.
 */
function render() {
	const old = children;
	children = [];
	const frag = document.createElement("div");
	srcEl.value = noteSource;
	const lines = noteSource.split("\n");
	const fence = new RegExp(`^((?:>\\s*)*)\`\`\`${CODE_BLOCK_LANG}\\s*$`);
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(fence);
		if (!m) {
			frag.createDiv({ cls: "mock-line", text: lines[i] || "\u00a0" });
			continue;
		}
		const prefix = m[1];
		let j = i + 1;
		while (j < lines.length && lines[j].slice(prefix.length).trim() !== "```") j++;
		const body = lines.slice(i + 1, j).map((l) => l.slice(prefix.length)).join("\n");
		const el = frag.createDiv({ cls: "block-language-graph-view" });
		const lineStart = i, lineEnd = j;
		// like live preview: no section info while the element is detached
		const ctx = {
			sourcePath: "Dashboard.md",
			getSectionInfo: () => (el.isConnected ? { lineStart, lineEnd, text: noteSource } : null),
		};
		const child = new EmbeddedGraph(plugin, el, body, ctx as any);
		child.load();
		children.push(child);
		i = j;
	}
	setTimeout(() => {
		noteEl.replaceChildren(...Array.from(frag.childNodes));
		setTimeout(() => old.forEach((c) => c.unload()), 30);
	}, 30);
}

srcEl.addEventListener("change", () => {
	noteSource = srcEl.value;
	render();
});
(window as any).getSource = () => noteSource;
(window as any).fire = (name: string) => listeners[name]?.forEach((cb) => cb());
(window as any).blocks = () => children;
render();
