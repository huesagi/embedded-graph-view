import {
	debounce,
	HoverParent,
	HoverPopover,
	Keymap,
	MarkdownPostProcessorContext,
	MarkdownRenderChild,
	Menu,
	Notice,
	setIcon,
	TFile,
} from "obsidian";
import ForceGraph from "force-graph";
import { forceX, forceY, type ForceLink, type ForceManyBody } from "d3-force";
import { cloneConfig, DEFAULT_CONFIG, GraphConfig, parseConfig, serializeConfig } from "./config.ts";
import { buildGraph, GLink, GNode, GraphData, VaultIndex } from "./graphData.ts";
import { parseQuery, type NoteInfo } from "./query.ts";
import { ChangeKind, GraphPanel, PanelHost } from "./panel.ts";
import type EmbeddedGraphPlugin from "./main.ts";

export const CODE_BLOCK_LANG = "graph-view";

function labelText(n: GNode) {
	return n.label.length > 40 ? n.label.slice(0, 38) + "…" : n.label;
}

let measureCtx: CanvasRenderingContext2D | null = null;

/** The parts of the app object used here that are not in Obsidian's public API. */
interface AppWithInternals {
	internalPlugins?: {
		getPluginById?(id: string): { instance?: { openGlobalSearch?(query: string): void } } | null;
	};
}
/** In "auto" label mode, labels start fading in above this zoom. */
const AUTO_LABEL_ZOOM = 1.1;

/** Last wheel event outside any graph, to tell an ongoing page scroll from a graph pan. */
let lastPageWheel = 0;
const PAGE_SCROLL_GRACE_MS = 400;

/** UI state that survives the re-render Obsidian does after we write the code block. */
export interface ViewState {
	panelOpen: boolean;
	panelScroll: number;
	openSections: Set<string>;
	positions: Map<string, { x: number; y: number }>;
	zoom?: { k: number; x: number; y: number };
	/** Layout had come to rest when the state was saved. */
	settled: boolean;
	/** Zoom to fit once the running layout settles. */
	fitOnStop: boolean;
	/** Set when we write the block, so the redraw that follows keeps the camera. */
	savedAt?: number;
}

interface Colors {
	node: string;
	focused: string;
	tag: string;
	attachment: string;
	unresolved: string;
	line: string;
	lineHighlight: string;
	text: string;
	bg: string;
	border: string;
	font: string;
}

type FG = ForceGraph<GNode, GLink>;

const FENCE_RE = new RegExp(`^(\\s*(?:>\\s*)*)(\`{3,}|~{3,})\\s*${CODE_BLOCK_LANG}\\b`);

export class EmbeddedGraph extends MarkdownRenderChild implements PanelHost, HoverParent {
	hoverPopover: HoverPopover | null = null;
	config: GraphConfig;
	private warnings: string[];

	private graph: FG | null = null;
	private data: GraphData = { nodes: [], links: [], warnings: [] };
	private adjacency = new Map<string, Set<string>>();
	private hoverNode: GNode | null = null;
	private lastPointer: MouseEvent | null = null;
	private colors!: Colors;

	private canvasWrap!: HTMLElement;
	private statusEl!: HTMLElement;
	private hintEl!: HTMLElement;
	private panel: GraphPanel | null = null;
	private panelWrap!: HTMLElement;
	private resizeObserver: ResizeObserver | null = null;
	private isFullscreen = false;
	/** The graph box (.egv-container); moved to <body> while fullscreen. */
	private boxEl!: HTMLElement;
	private fsBtn!: HTMLElement;
	private backdropEl: HTMLElement | null = null;
	/** Clicked into: plain scrolling pans the graph until the pointer leaves it. */
	private active = false;
	private hintTimer: number | null = null;
	private state: ViewState;
	stateKey: string;
	private restoring = false;
	private engineRunning = false;
	private fitOnStop = false;
	/** Zoom to fit as soon as the first frame with laid-out nodes is drawn. */
	private fitOnFirstFrame = false;
	private saveWhenSettled = false;
	/** Camera to restore once the canvas has its real size (the block is rendered before it is attached). */
	private pendingCamera: { k: number; x: number; y: number } | null = null;
	private saveTimer: number | null = null;
	private dirty = false;

	constructor(
		private plugin: EmbeddedGraphPlugin,
		containerEl: HTMLElement,
		private source: string,
		private ctx: MarkdownPostProcessorContext,
	) {
		super(containerEl);
		const parsed = parseConfig(source, plugin.settings.defaults);
		this.config = parsed.config;
		this.warnings = parsed.warnings;

		this.stateKey = this.keyFor(source);
		// Obsidian creates the new instance of a block before unloading the old one:
		// take the old one's current view directly.
		let replacesLive = false;
		for (const other of plugin.liveGraphs) {
			if (other.stateKey === this.stateKey) {
				other.rememberState();
				replacesLive = true;
			}
		}
		const saved = plugin.viewStates.get(this.stateKey);
		// Keep the camera only when this render replaces one the user is looking at (a redraw
		// after saving settings). Opening the note again, or scrolling back to the block, fits.
		const keepCamera = replacesLive || (!!saved?.savedAt && Date.now() - saved.savedAt < 5000);
		// Copy, so the instance being replaced can't change it underneath us when it unloads.
		this.state = saved
			? {
					...saved,
					openSections: new Set(saved.openSections),
					positions: new Map(saved.positions),
					zoom: keepCamera ? saved.zoom && { ...saved.zoom } : undefined,
					fitOnStop: keepCamera && saved.zoom ? false : true,
					savedAt: undefined,
				}
			: {
					panelOpen: false,
					panelScroll: 0,
					openSections: new Set(["filters"]),
					positions: new Map(),
					settled: false,
					fitOnStop: true,
				};
	}

	/**
	 * View state is keyed by note path + block text. After a save Obsidian re-renders the block
	 * with exactly the text we wrote, so the new instance finds the state of the old one.
	 * (getSectionInfo isn't reliable this early, and line numbers can't tell blocks apart when it fails.)
	 */
	private keyFor(text: string) {
		const norm = text
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean)
			.join("\n");
		return `${this.ctx.sourcePath}::${norm}`;
	}

	get openSections() {
		return this.state.openSections;
	}

	// ------------------------------------------------------------ lifecycle

	onload() {
		this.plugin.liveGraphs.add(this);
		const root = this.containerEl;
		root.empty();
		root.addClass("egv-root");

		const container = root.createDiv({ cls: "egv-container" });
		this.boxEl = container;
		container.setCssProps({ "--egv-height": `${this.config.height}px` });
		const main = container.createDiv({ cls: "egv-main" });
		this.canvasWrap = main.createDiv({ cls: "egv-canvas" });
		this.statusEl = main.createDiv({ cls: "egv-status" });
		this.hintEl = main.createDiv({ cls: "egv-hint" });

		const toolbar = container.createDiv({ cls: "egv-toolbar" });
		this.toolButton(toolbar, "settings", "Graph settings", () => this.togglePanel());
		this.toolButton(toolbar, "scan", "Zoom to fit", () => this.fitView(400));
		this.fsBtn = this.toolButton(toolbar, "maximize-2", "Toggle fullscreen", () => this.setFullscreen(!this.isFullscreen));

		this.panelWrap = container.createDiv({ cls: "egv-panel-wrap" });

		// Keep clicks in the graph from moving the editor cursor into the code block.
		for (const ev of ["mousedown", "click", "dblclick", "pointerdown"] as const) {
			this.registerDomEvent(container, ev, (e) => e.stopPropagation());
		}
		this.registerDomEvent(container, "pointermove", (e) => (this.lastPointer = e));
		// Trackpad: pinch arrives as ctrl+wheel and is zoomed by force-graph itself.
		// Two-finger scroll (plain wheel) pans the graph, unless the user prefers page scrolling.
		this.registerDomEvent(this.canvasWrap, "wheel", (e) => this.onWheel(e), { passive: false });
		// Middle click opens the node under the pointer in a new tab (force-graph ignores button 1).
		this.registerDomEvent(this.canvasWrap, "mousedown", (e) => {
			if (e.button === 1) e.preventDefault(); // no autoscroll on Windows/Linux
		});
		this.registerDomEvent(this.canvasWrap, "auxclick", (e) => {
			if (e.button !== 1 || !this.hoverNode) return;
			e.preventDefault();
			this.openNode(this.hoverNode, "tab");
		});
		const doc = root.doc;
		this.registerDomEvent(
			doc,
			"wheel",
			(e) => {
				const t = e.target as Element | null;
				if (!t?.closest?.(".egv-canvas")) lastPageWheel = performance.now();
			},
			{ passive: true, capture: true },
		);
		this.registerDomEvent(this.canvasWrap, "pointerdown", () => {
			this.setActive(true);
			this.userTookCamera(); // drag-pan or node drag
		});
		this.registerDomEvent(container, "pointerleave", () => this.setActive(false));
		this.registerDomEvent(
			doc,
			"pointerdown",
			(e) => {
				if (!e.composedPath().includes(container)) this.setActive(false);
			},
			{ capture: true },
		);
		this.registerDomEvent(doc, "keydown", (e) => {
			if (e.key === "Escape" && this.isFullscreen) this.setFullscreen(false);
		});

		this.colors = this.readColors();
		this.createGraph();
		this.refreshData(true);

		if (this.state.panelOpen) this.openPanel();

		this.resizeObserver = new ResizeObserver(() => this.fitSize());
		this.resizeObserver.observe(this.canvasWrap);

		const refresh = debounce(() => this.refreshData(false), 500, true);
		this.registerEvent(this.plugin.app.metadataCache.on("resolved", refresh));
		this.registerEvent(this.plugin.app.vault.on("rename", refresh));
		this.registerEvent(this.plugin.app.vault.on("delete", refresh));
		this.registerEvent(
			this.plugin.app.workspace.on("css-change", () => {
				this.colors = this.readColors();
				this.redraw();
			}),
		);
	}

	onunload() {
		this.plugin.liveGraphs.delete(this);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		if (this.dirty) {
			this.stateKey = this.keyFor(serializeConfig(this.config, this.plugin.settings.defaults));
			void this.save();
		}
		this.rememberState();
		if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
		this.resizeObserver?.disconnect();
		this.panel?.destroy();
		if (this.graph) {
			this.graph.pauseAnimation();
			this.graph._destructor();
			this.graph = null;
		}
		if (this.isFullscreen) {
			// the box lives in <body> while fullscreen
			this.boxEl.remove();
			this.backdropEl?.remove();
		}
	}

	rememberState() {
		const positions = new Map<string, { x: number; y: number }>();
		for (const n of this.data.nodes) {
			if (n.x !== undefined && n.y !== undefined) positions.set(n.id, { x: n.x, y: n.y });
		}
		this.state.positions = positions;
		this.state.settled = !this.engineRunning;
		this.state.fitOnStop = this.fitOnStop;
		if (this.pendingCamera) {
			this.state.zoom = { ...this.pendingCamera }; // never shown: keep what we were given
		} else if (this.graph) {
			const c = this.graph.centerAt();
			this.state.zoom = { k: this.graph.zoom(), x: c.x, y: c.y };
		}
		const panelEl = this.panelWrap?.querySelector(".egv-panel");
		if (panelEl) this.state.panelScroll = panelEl.scrollTop;
		this.plugin.viewStates.set(this.stateKey, this.state);
	}

	// ------------------------------------------------------------ DOM helpers

	private toolButton(parent: HTMLElement, icon: string, label: string, onClick: () => void) {
		const btn = parent.createEl("button", { cls: "clickable-icon egv-tool", attr: { "aria-label": label } });
		setIcon(btn, icon);
		btn.onclick = (e) => {
			e.preventDefault();
			onClick();
		};
		return btn;
	}

	private get scrollPans() {
		return this.plugin.settings.scrollMode !== "page";
	}

	private wheelZoomAllowed(e: MouseEvent) {
		if (e.ctrlKey || e.metaKey) return true;
		// with page scrolling, a plain wheel zooms only in fullscreen (there's no page to scroll)
		return !this.scrollPans && this.isFullscreen;
	}

	/**
	 * Plain wheel / two-finger scroll only pans a graph the user has clicked into (or a fullscreen one).
	 * Otherwise it scrolls the note: mouse wheels and trackpads can't be told apart reliably,
	 * so this is the only way scrolling through a note never gets caught by a graph.
	 */
	/** The user moved the camera: don't zoom to fit over their view anymore. */
	private userTookCamera() {
		this.fitOnStop = false;
		this.fitOnFirstFrame = false;
	}

	private onWheel(e: WheelEvent) {
		if (e.ctrlKey || e.metaKey) {
			this.userTookCamera();
			return; // pinch / ctrl+wheel: force-graph zooms
		}
		if (!this.graph) return;
		const pans = this.scrollPans && (this.isFullscreen || this.active);
		if (!pans) {
			if (this.isFullscreen) return;
			// Hint only when a scroll starts on the graph, not while the note scrolls past it.
			const now = performance.now();
			const startsHere = now - lastPageWheel >= PAGE_SCROLL_GRACE_MS;
			lastPageWheel = now;
			if (startsHere) {
				this.flashHint(this.scrollPans ? "Click the graph to pan · pinch to zoom" : "Ctrl/⌘ + scroll or pinch to zoom");
			}
			return;
		}
		e.preventDefault();
		this.userTookCamera();
		const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.graph.height() : 1;
		const k = this.graph.zoom();
		const c = this.graph.centerAt();
		this.graph.centerAt(c.x + (e.deltaX * unit) / k, c.y + (e.deltaY * unit) / k);
	}

	private setActive(on: boolean) {
		if (this.active === on) return;
		this.active = on;
		this.boxEl.toggleClass("is-active", on);
	}

	private flashHint(text: string) {
		this.hintEl.setText(text);
		this.hintEl.addClass("is-visible");
		if (this.hintTimer !== null) window.clearTimeout(this.hintTimer);
		this.hintTimer = window.setTimeout(() => this.hintEl.removeClass("is-visible"), 1200);
	}

	/**
	 * Fullscreen moves the graph box to <body>: inside a note, Obsidian's containers (contain/transform)
	 * trap position:fixed, so the box stayed under its own backdrop. It goes back on exit.
	 */
	private setFullscreen(on: boolean) {
		if (on === this.isFullscreen) return;
		this.isFullscreen = on;
		const box = this.boxEl;
		const doc = this.containerEl.ownerDocument;
		if (on) {
			// hold the box's place in the note so the text below doesn't jump up
			this.containerEl.setCssStyles({ height: `${box.offsetHeight}px` });
			this.backdropEl = doc.body.createDiv({ cls: "egv-backdrop" });
			this.backdropEl.addEventListener("click", (e) => {
				e.stopPropagation();
				this.setFullscreen(false);
			});
			doc.body.appendChild(box);
			box.addClass("egv-fullscreen");
		} else {
			box.removeClass("egv-fullscreen");
			this.containerEl.appendChild(box);
			this.containerEl.setCssStyles({ height: "" });
			this.backdropEl?.remove();
			this.backdropEl = null;
		}
		setIcon(this.fsBtn, on ? "minimize-2" : "maximize-2");
		this.fitSize();
		window.setTimeout(() => this.fitView(400), 50);
	}

	private hasSize() {
		const r = this.canvasWrap.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	}

	private fitSize() {
		if (!this.graph) return;
		const r = this.canvasWrap.getBoundingClientRect();
		if (r.width <= 0 || r.height <= 0) return;
		if (r.width !== this.graph.width() || r.height !== this.graph.height()) {
			this.graph.width(r.width).height(r.height);
		}
		if (this.pendingCamera) {
			const z = this.pendingCamera;
			this.pendingCamera = null;
			this.graph.zoom(z.k);
			this.graph.centerAt(z.x, z.y);
		} else if (this.fitOnStop && !this.engineRunning) {
			// the layout settled while the graph wasn't visible yet
			this.fitOnStop = false;
			this.fitView(0);
		}
	}

	private togglePanel() {
		if (this.panel) this.closePanel();
		else this.openPanel();
	}

	private openPanel() {
		this.panel = new GraphPanel(this.panelWrap, this);
		this.boxEl.addClass("egv-panel-open");
		this.state.panelOpen = true;
		const panelEl = this.panelWrap.querySelector(".egv-panel");
		if (panelEl) panelEl.scrollTop = this.state.panelScroll;
		// Save postponed while typing goes out when the text field loses focus.
		this.registerDomEvent(this.panelWrap, "focusout", () => {
			if (this.dirty) this.scheduleSave(300);
		});
	}

	private closePanel() {
		this.panel?.destroy();
		this.panel = null;
		this.boxEl.removeClass("egv-panel-open");
		this.state.panelOpen = false;
	}

	private readColors(): Colors {
		const cs = getComputedStyle(this.containerEl);
		const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
		const accent = v("--interactive-accent", "#7f6df2");
		return {
			node: v("--graph-node", "#999"),
			focused: v("--graph-node-focused", accent),
			tag: v("--graph-node-tag", "#5fb336"),
			attachment: v("--graph-node-attachment", "#e0c341"),
			unresolved: v("--graph-node-unresolved", "#777"),
			line: v("--graph-line", "rgba(128,128,128,0.4)"),
			lineHighlight: accent,
			text: v("--graph-text", v("--text-normal", "#ddd")),
			bg: v("--background-primary", "#1e1e1e"),
			border: v("--background-modifier-border", "rgba(128,128,128,0.5)"),
			// canvas fonts can't use var(), so resolve the family here
			font: v("--font-interface", "") || cs.fontFamily || "sans-serif",
		};
	}

	// ------------------------------------------------------------ graph

	private createGraph() {
		const g = new ForceGraph<GNode, GLink>(this.canvasWrap)
			.backgroundColor("rgba(0,0,0,0)")
			.nodeId("id")
			.nodeLabel(() => "")
			.cooldownTime(6000)
			.minZoom(0.05)
			.maxZoom(12)
			.enableZoomInteraction((e: MouseEvent) => this.wheelZoomAllowed(e))
			.nodeCanvasObjectMode(() => "replace")
			.linkCanvasObjectMode(() => "replace")
			.onNodeHover((node) => this.onHover(node))
			.onNodeClick((node, event) => this.onNodeClick(node, event))
			.onNodeRightClick((node, event) => this.onNodeMenu(node, event))
			.onBackgroundClick(() => this.onHover(null))
			.onNodeDrag(() => (this.engineRunning = true))
			.onEngineStop(() => this.onEngineStop());
		this.graph = g;
		this.setRenderers();
		this.applyForces();
		this.fitSize();
	}

	/** Re-assigning the renderers makes force-graph repaint even when the simulation is idle. */
	private setRenderers() {
		const g = this.graph;
		if (!g) return;
		g.nodeCanvasObject((n, c, s) => this.drawNode(n, c, s))
			.nodePointerAreaPaint((n, color, c) => {
				c.fillStyle = color;
				c.beginPath();
				c.arc(n.x ?? 0, n.y ?? 0, this.radius(n) + 2, 0, 2 * Math.PI);
				c.fill();
			})
			.linkCanvasObject((l, c, s) => this.drawLink(l, c, s))
			// Labels go in their own pass after all links and nodes, so nothing is drawn over them.
			.onRenderFramePost((c, s) => this.drawLabels(c, s));
	}

	private redraw() {
		this.setRenderers();
	}

	private applyForces() {
		const g = this.graph;
		if (!g) return;
		const c = this.config;
		(g.d3Force("charge") as ForceManyBody<GNode> | undefined)?.strength(-30 * c.repel - 5).distanceMax(600);
		(g.d3Force("link") as ForceLink<GNode, GLink> | undefined)?.distance(c.linkDistance);
		g.d3Force("center", null);
		g.d3Force("x", forceX(0).strength(c.gravity * 0.2));
		g.d3Force("y", forceY(0).strength(c.gravity * 0.2));
	}

	private buildIndex(): VaultIndex {
		const { app } = this.plugin;
		const mc = app.metadataCache;
		const notes = new Map<string, NoteInfo>();
		for (const f of app.vault.getMarkdownFiles()) {
			const cache = mc.getFileCache(f);
			const tags = new Set<string>();
			for (const t of cache?.tags ?? []) tags.add(t.tag.replace(/^#/, "").toLowerCase());
			const fm = cache?.frontmatter;
			const fmTags: unknown = fm?.tags ?? fm?.tag;
			const list = Array.isArray(fmTags) ? fmTags : typeof fmTags === "string" ? fmTags.split(/[,\s]+/) : [];
			for (const t of list) if (t) tags.add(String(t).replace(/^#/, "").toLowerCase());
			notes.set(f.path, { path: f.path, basename: f.basename, tags: [...tags], frontmatter: cache?.frontmatter });
		}
		const sourcePath = this.ctx.sourcePath;
		return {
			thisPath: sourcePath,
			notes,
			resolvedLinks: mc.resolvedLinks,
			unresolvedLinks: mc.unresolvedLinks,
			resolveLink: (t) => mc.getFirstLinkpathDest(t, sourcePath)?.path ?? null,
		};
	}

	/** The vault-wide defaults changed: re-read this block's settings on top of them. */
	applyDefaults() {
		if (this.dirty) return; // unsaved panel edits are written relative to the new defaults on save
		const prev = this.config;
		const next = parseConfig(this.source, this.plugin.settings.defaults).config;
		this.config = next;
		const dataKeys: (keyof GraphConfig)[] = ["from", "exclude", "depth", "direction", "tags", "attachments", "unresolved", "orphans", "groups"];
		if (dataKeys.some((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k]))) this.refreshData(false);
		if (prev.repel !== next.repel || prev.linkDistance !== next.linkDistance || prev.gravity !== next.gravity) {
			this.applyForces();
			this.engineRunning = true;
			this.graph?.d3ReheatSimulation();
		}
		if (prev.height !== next.height) {
			this.boxEl.setCssProps({ "--egv-height": `${next.height}px` });
			this.fitSize();
		}
		if (prev.fitPadding !== next.fitPadding) this.fitView(300);
		this.redraw();
		this.panel?.render();
	}

	themeColor(kind: "text" | "bg" | "border"): string {
		return this.colors[kind];
	}

	validateQuery(query: string): string | null {
		try {
			parseQuery(query);
			return null;
		} catch (e) {
			return (e as Error).message;
		}
	}

	/** @param initial first render of this block */
	private refreshData(initial: boolean) {
		if (!this.graph) return;
		const old = new Map(this.data.nodes.map((n) => [n.id, n]));
		const data = buildGraph(this.config, this.buildIndex());

		// keep positions stable across rebuilds and re-renders
		let restored = 0;
		for (const n of data.nodes) {
			const prev = old.get(n.id);
			const cached = this.state.positions.get(n.id);
			const p = prev ?? cached;
			if (p && p.x !== undefined && p.y !== undefined) {
				n.x = p.x;
				n.y = p.y;
				if (prev) {
					n.vx = prev.vx;
					n.vy = prev.vy;
				}
				restored++;
			}
		}

		// Unchanged graph (e.g. an unrelated note was edited): don't disturb the layout.
		if (!initial && this.sameTopology(this.data, data)) {
			for (const n of this.data.nodes) {
				const fresh = data.nodes.find((d) => d.id === n.id);
				if (fresh) {
					n.groupColor = fresh.groupColor;
					n.label = fresh.label;
				}
			}
			this.data.warnings = data.warnings;
			this.data.error = data.error;
			this.updateStatus();
			this.redraw();
			return;
		}

		this.data = data;
		this.adjacency = new Map();
		for (const n of data.nodes) this.adjacency.set(n.id, new Set());
		for (const l of data.links) {
			const s = typeof l.source === "string" ? l.source : l.source.id;
			const t = typeof l.target === "string" ? l.target : l.target.id;
			this.adjacency.get(s)?.add(t);
			this.adjacency.get(t)?.add(s);
		}
		// Links may point at nodes removed by the orphan filter only if both ends exist.
		const ids = new Set(data.nodes.map((n) => n.id));
		data.links = data.links.filter((l) => ids.has(l.source as string) && ids.has(l.target as string));

		const allRestored = data.nodes.length > 0 && restored === data.nodes.length;
		// Re-render after a save with a layout at rest: show it exactly as it was, without simulating.
		const freeze = initial && allRestored && this.state.settled;
		this.restoring = freeze;
		// Only fit the very first time a block is shown; afterwards the camera stays where the user put it.
		if (initial) this.fitOnStop = allRestored ? this.state.fitOnStop : !this.state.zoom;
		this.engineRunning = true;
		// Lay out mostly before the first frame, so a fresh graph doesn't start as a tiny clump
		// that slowly spreads out (fewer ticks for big graphs to keep opening a note quick).
		const n = data.nodes.length;
		const warmup = initial && !allRestored ? (n <= 300 ? 200 : n <= 1500 ? 80 : 20) : 0;
		this.fitOnFirstFrame = initial && this.fitOnStop;
		this.graph.warmupTicks(warmup).cooldownTicks(freeze ? 0 : Infinity);
		this.graph.graphData({ nodes: data.nodes, links: data.links });

		if (initial && allRestored && this.state.zoom) {
			this.pendingCamera = { ...this.state.zoom };
			this.fitSize();
		}
		this.updateStatus();
	}

	private sameTopology(a: GraphData, b: GraphData) {
		if (a.nodes.length !== b.nodes.length || a.links.length !== b.links.length) return false;
		const ids = new Set(a.nodes.map((n) => n.id));
		if (!b.nodes.every((n) => ids.has(n.id))) return false;
		const key = (l: GLink) =>
			`${typeof l.source === "string" ? l.source : l.source.id}\u0000${typeof l.target === "string" ? l.target : l.target.id}`;
		const links = new Set(a.links.map(key));
		return b.links.every((l) => links.has(key(l)));
	}

	private onEngineStop() {
		this.engineRunning = false;
		if (this.saveWhenSettled) {
			this.saveWhenSettled = false;
			this.scheduleSave(0);
		}
		if (this.restoring) {
			this.restoring = false;
			this.fitOnStop = false; // a frozen restore never settles further
			this.graph?.cooldownTicks(Infinity);
			return;
		}
		if (this.fitOnStop && this.hasSize()) {
			this.fitOnStop = false;
			this.fitView(400);
		}
	}

	private updateStatus() {
		const el = this.statusEl;
		el.empty();
		el.removeClass("is-error");
		if (this.data.error) {
			el.addClass("is-error");
			el.setText(this.data.error);
			return;
		}
		const warnings = [...this.warnings, ...this.data.warnings];
		const notes = this.data.nodes.filter((n) => n.type === "note").length;
		el.createSpan({ text: `${notes} note${notes === 1 ? "" : "s"}` });
		if (this.data.nodes.length === 0) {
			el.createSpan({ text: " · nothing matches" });
		}
		if (warnings.length) {
			const w = el.createSpan({ cls: "egv-warn", text: ` · ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` });
			w.setAttr("aria-label", warnings.join("\n"));
			w.title = warnings.join("\n");
		}
	}

	// ------------------------------------------------------------ drawing

	private radius(n: GNode) {
		const base = 3 + Math.min(Math.sqrt(n.degree) * 1.6, 14);
		return base * this.config.nodeSize * (n.isThis ? 1.3 : 1);
	}

	private nodeColor(n: GNode) {
		if (n.isThis) return this.colors.focused;
		if (n.groupColor) return n.groupColor;
		switch (n.type) {
			case "tag":
				return this.colors.tag;
			case "attachment":
				return this.colors.attachment;
			case "unresolved":
				return this.colors.unresolved;
		}
		return this.colors.node;
	}

	private isHighlighted(n: GNode) {
		const h = this.hoverNode;
		return !!h && (h.id === n.id || !!this.adjacency.get(h.id)?.has(n.id));
	}

	private drawNode(n: GNode, c: CanvasRenderingContext2D, scale: number) {
		const x = n.x ?? 0;
		const y = n.y ?? 0;
		const r = this.radius(n);
		const dim = !!this.hoverNode && !this.isHighlighted(n);

		c.globalAlpha = dim ? 0.2 : 1;
		c.beginPath();
		c.arc(x, y, r, 0, 2 * Math.PI);
		c.fillStyle = this.nodeColor(n);
		c.fill();
		if (this.hoverNode?.id === n.id) {
			c.lineWidth = 2 / scale;
			c.strokeStyle = this.colors.lineHighlight;
			c.stroke();
		}

		c.globalAlpha = 1;
	}

	private labelAlpha(n: GNode, scale: number) {
		const mode = this.config.labels;
		if (mode === "never") return 0;
		let alpha = 0;
		if (mode === "always") alpha = 1;
		else if (mode === "auto") alpha = Math.max(0, Math.min(1, (scale - AUTO_LABEL_ZOOM) / 0.6));
		if (this.isHighlighted(n) || (n.isThis && mode !== "hover")) alpha = 1;
		if (this.hoverNode && !this.isHighlighted(n)) alpha *= 0.2;
		return alpha;
	}

	/**
	 * Zoom to fit, counting labels as well as nodes. force-graph's zoomToFit only knows node centers,
	 * so long labels ran off the edge. Labels keep their pixel size at every zoom, which makes the
	 * fitting zoom depend on itself: refine it a few times (it converges quickly).
	 */
	private fitView(duration: number) {
		const g = this.graph;
		const nodes = this.data.nodes.filter((n) => n.x !== undefined && n.y !== undefined);
		if (!g || !nodes.length) return;
		const cfg = this.config;
		const W = g.width();
		const H = g.height();
		const pad = Math.min(cfg.fitPadding, W / 3, H / 3);
		const availW = Math.max(20, W - 2 * pad);
		const availH = Math.max(20, H - 2 * pad);

		// Label boxes in screen pixels (the same at any zoom), matching drawLabels.
		measureCtx ??= createEl("canvas").getContext("2d");
		const boxPadX = cfg.labelBackground ? 4 : 0;
		if (measureCtx) {
			measureCtx.font = `${cfg.labelSize}px ${this.colors.font}`;
			measureCtx.textBaseline = "top"; // as drawn
		}
		const extents = nodes.map((n) => {
			const m = cfg.labels === "never" || !measureCtx ? null : measureCtx.measureText(labelText(n));
			return {
				n,
				r: this.radius(n),
				labelW: m ? m.width + 2 * boxPadX : 0,
				// box height when there is a box, else the glyphs' real height
				labelH: !m ? 0 : cfg.labelBackground ? cfg.labelSize * 1.25 + 4 : m.actualBoundingBoxDescent,
			};
		});

		/** Fitting zoom when the labels of `withLabel` nodes are drawn. */
		const solve = (withLabel: (n: GNode) => boolean) => {
			const bbox = (k: number) => {
				let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
				for (const e of extents) {
					const x = e.n.x!, y = e.n.y!;
					const labelled = e.labelW > 0 && withLabel(e.n);
					const halfW = labelled ? Math.max(e.r, e.labelW / 2 / k) : e.r;
					x0 = Math.min(x0, x - halfW);
					x1 = Math.max(x1, x + halfW);
					y0 = Math.min(y0, y - e.r);
					y1 = Math.max(y1, y + e.r + (labelled ? (3 + e.labelH) / k : 0));
				}
				return { x0, x1, y0, y1 };
			};
			// Label pixel sizes make the fitting zoom depend on itself; this converges from above.
			const maxK = g.maxZoom();
			let k = maxK;
			for (let i = 0; i < 50; i++) {
				const b = bbox(k);
				const next = Math.min(maxK, availW / Math.max(1e-6, b.x1 - b.x0), availH / Math.max(1e-6, b.y1 - b.y0));
				if (Math.abs(next - k) < 1e-5) break;
				k = next;
			}
			return { k: Math.max(g.minZoom(), k), bbox };
		};

		// Only reserve room for labels that are actually drawn at the zoom we end up with.
		let fit: { k: number; bbox: (k: number) => { x0: number; x1: number; y0: number; y1: number } };
		if (cfg.labels === "auto") {
			// labels appear only above AUTO_LABEL_ZOOM; the current note's label is always shown
			const thisOnly = solve((n) => n.isThis);
			if (thisOnly.k <= AUTO_LABEL_ZOOM) fit = thisOnly;
			else {
				const all = solve(() => true);
				// If fitting the labels would zoom out far enough to hide them, stop where they disappear.
				fit = all.k > AUTO_LABEL_ZOOM ? all : { k: AUTO_LABEL_ZOOM, bbox: thisOnly.bbox };
			}
		} else {
			fit = solve(() => cfg.labels === "always");
		}
		const b = fit.bbox(fit.k);
		g.zoom(fit.k, duration);
		g.centerAt((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, duration);
	}

	private drawLabels(c: CanvasRenderingContext2D, scale: number) {
		if (this.fitOnFirstFrame && this.graph && this.hasSize() && this.data.nodes.some((n) => n.x !== undefined)) {
			this.fitOnFirstFrame = false;
			this.fitSize(); // the resize observer may not have run yet
			this.fitView(0);
		}
		const cfg = this.config;
		const fontSize = cfg.labelSize / scale;
		const padX = 4 / scale;
		const padY = 2 / scale;
		const textColor = cfg.labelColor || this.colors.text;
		const boxColor = cfg.labelBackgroundColor || this.colors.bg;
		const borderColor = cfg.labelBorderColor || this.colors.border;

		c.save();
		c.font = `${fontSize}px ${this.colors.font}`;
		c.textAlign = "center";
		c.textBaseline = "top";

		// highlighted labels last, so they end up on top
		const visible = this.data.nodes
			.map((n) => ({ n, a: this.labelAlpha(n, scale) }))
			.filter((e) => e.a > 0.02)
			.sort((p, q) => Number(this.isHighlighted(p.n)) - Number(this.isHighlighted(q.n)));

		for (const { n, a } of visible) {
			const label = labelText(n);
			const x = n.x ?? 0;
			const top = (n.y ?? 0) + this.radius(n) + 3 / scale;
			c.globalAlpha = a;
			if (cfg.labelBackground) {
				const w = c.measureText(label).width + padX * 2;
				const h = fontSize * 1.25 + padY * 2;
				c.beginPath();
				c.roundRect(x - w / 2, top, w, h, 3 / scale);
				c.fillStyle = boxColor;
				c.fill();
				c.lineWidth = 1 / scale;
				c.strokeStyle = borderColor;
				c.stroke();
				c.fillStyle = textColor;
				c.fillText(label, x, top + padY + fontSize * 0.125);
			} else {
				c.fillStyle = textColor;
				c.fillText(label, x, top);
			}
		}
		c.restore();
	}

	private drawLink(l: GLink, c: CanvasRenderingContext2D, scale: number) {
		const s = l.source as GNode;
		const t = l.target as GNode;
		if (typeof s !== "object" || typeof t !== "object") return;
		const sx = s.x ?? 0, sy = s.y ?? 0, tx = t.x ?? 0, ty = t.y ?? 0;
		const h = this.hoverNode;
		const hot = !!h && (h.id === s.id || h.id === t.id);
		const dim = !!h && !hot;

		c.globalAlpha = dim ? 0.15 : 1;
		c.strokeStyle = hot ? this.colors.lineHighlight : this.colors.line;
		c.lineWidth = (this.config.linkWidth * (hot ? 1.8 : 1)) / scale;
		c.beginPath();
		c.moveTo(sx, sy);
		c.lineTo(tx, ty);
		c.stroke();

		if (this.config.arrows) {
			c.fillStyle = c.strokeStyle;
			this.drawArrow(c, sx, sy, tx, ty, this.radius(t), scale);
			if (l.mutual) this.drawArrow(c, tx, ty, sx, sy, this.radius(s), scale);
		}
		c.globalAlpha = 1;
	}

	private drawArrow(c: CanvasRenderingContext2D, sx: number, sy: number, tx: number, ty: number, r: number, scale: number) {
		const dx = tx - sx, dy = ty - sy;
		const len = Math.hypot(dx, dy);
		if (len < r + 1) return;
		const ux = dx / len, uy = dy / len;
		const size = Math.max(3, (5 * this.config.linkWidth) / Math.sqrt(scale));
		const px = tx - ux * (r + 1 / scale), py = ty - uy * (r + 1 / scale);
		c.beginPath();
		c.moveTo(px, py);
		c.lineTo(px - ux * size - uy * size * 0.5, py - uy * size + ux * size * 0.5);
		c.lineTo(px - ux * size + uy * size * 0.5, py - uy * size - ux * size * 0.5);
		c.closePath();
		c.fill();
	}

	// ------------------------------------------------------------ interaction

	private onHover(node: GNode | null) {
		this.hoverNode = node;
		this.canvasWrap.toggleClass("is-over-node", !!node);
		this.redraw();
		if (node && (node.type === "note" || node.type === "attachment") && this.lastPointer) {
			this.plugin.app.workspace.trigger("hover-link", {
				event: this.lastPointer,
				source: "embedded-graph-view",
				hoverParent: this,
				targetEl: this.canvasWrap,
				linktext: node.target,
				sourcePath: this.ctx.sourcePath,
			});
		}
	}

	private openNode(node: GNode, newLeaf: boolean | "tab" | "split" | "window") {
		const { workspace } = this.plugin.app;
		if (node.type === "tag") {
			// Not in the public API: open the core Search plugin if it is enabled.
			const search = (this.plugin.app as unknown as AppWithInternals).internalPlugins?.getPluginById?.("global-search")?.instance;
			if (search?.openGlobalSearch) search.openGlobalSearch(`tag:#${node.target}`);
			else new Notice(`#${node.target}`);
			return;
		}
		void workspace.openLinkText(node.target, this.ctx.sourcePath, newLeaf);
	}

	private onNodeClick(node: GNode, event: MouseEvent) {
		this.openNode(node, Keymap.isModEvent(event));
	}

	private onNodeMenu(node: GNode, event: MouseEvent) {
		const menu = new Menu();
		menu.addItem((i) => i.setTitle("Open").setIcon("file").onClick(() => this.openNode(node, false)));
		if (node.type !== "tag") {
			menu.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => this.openNode(node, "tab")));
			menu.addItem((i) => i.setTitle("Open to the right").setIcon("separator-vertical").onClick(() => this.openNode(node, "split")));
		}
		if (node.type === "note") {
			const link = this.linkFor(node.target);
			menu.addSeparator();
			menu.addItem((i) =>
				i
					.setTitle("Center graph on this note")
					.setIcon("locate")
					.onClick(() => this.applyChange({ from: link }, "data")),
			);
			menu.addItem((i) =>
				i
					.setTitle("Add to graph")
					.setIcon("plus-circle")
					.onClick(() => this.applyChange({ from: `${this.config.from} or ${link}` }, "data")),
			);
			menu.addItem((i) =>
				i
					.setTitle("Hide from graph")
					.setIcon("eye-off")
					.onClick(() =>
						this.applyChange({ exclude: this.config.exclude.trim() ? `${this.config.exclude} or ${link}` : link }, "data"),
					),
			);
		} else if (node.type === "tag") {
			menu.addSeparator();
			menu.addItem((i) =>
				i
					.setTitle("Show notes with this tag")
					.setIcon("tag")
					.onClick(() => this.applyChange({ from: `#${node.target}` }, "data")),
			);
		}
		menu.showAtMouseEvent(event);
	}

	private linkFor(path: string): string {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) {
			return `[[${this.plugin.app.metadataCache.fileToLinktext(file, this.ctx.sourcePath, true)}]]`;
		}
		return `"${path}"`;
	}

	// ------------------------------------------------------------ PanelHost

	update(patch: Partial<GraphConfig>, kind: ChangeKind) {
		this.applyChange(patch, kind, false);
	}

	private applyChange(patch: Partial<GraphConfig>, kind: ChangeKind, rerenderPanel = true) {
		this.config = { ...cloneConfig(this.config), ...patch };
		switch (kind) {
			case "data":
				this.refreshData(false);
				break;
			case "display":
				this.redraw();
				break;
			case "forces":
				this.applyForces();
				this.engineRunning = true;
				this.graph?.d3ReheatSimulation();
				break;
			case "size":
				this.boxEl.setCssProps({ "--egv-height": `${this.config.height}px` });
				this.fitSize();
				break;
		}
		if ("fitPadding" in patch) this.fitView(300); // show the new padding
		if (rerenderPanel) this.panel?.render();
		this.dirty = true;
		this.scheduleSave(1200);
	}

	restartLayout() {
		for (const n of this.data.nodes) {
			n.x = (Math.random() - 0.5) * 200;
			n.y = (Math.random() - 0.5) * 200;
			n.vx = n.vy = 0;
		}
		this.state.zoom = undefined;
		this.state.positions.clear();
		this.engineRunning = true;
		this.fitOnStop = true;
		this.graph?.cooldownTicks(Infinity).d3ReheatSimulation();
	}

	resetToDefaults() {
		const keepFrom = this.config.from;
		const fresh = { ...cloneConfig(DEFAULT_CONFIG), ...this.plugin.settings.defaults, from: keepFrom, exclude: "", groups: [] };
		this.applyChange(fresh, "data");
		this.applyForces();
		this.engineRunning = true;
		this.graph?.d3ReheatSimulation();
		this.boxEl.setCssProps({ "--egv-height": `${this.config.height}px` });
		this.fitSize();
	}

	// ------------------------------------------------------------ persistence

	private scheduleSave(delay: number) {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			// Writing re-renders the block, so wait while the user is typing in the panel.
			const active = this.containerEl.doc.activeElement;
			const typing =
				!!active &&
				this.panelWrap.contains(active) &&
				(active.tagName === "TEXTAREA" || (active.tagName === "INPUT" && (active as HTMLInputElement).type === "text"));
			if (typing) return; // focusout will schedule it again
			// Saving re-renders the block. Wait until the layout is at rest so the new
			// instance can show it exactly as it is instead of simulating again.
			if (this.engineRunning) {
				this.saveWhenSettled = true;
				return;
			}
			void this.save();
		}, delay);
	}

	private async save() {
		if (!this.dirty) return;
		const text = serializeConfig(this.config, this.plugin.settings.defaults);
		if (text.trim() === this.source.trim()) {
			this.dirty = false;
			return;
		}
		const info = this.ctx.getSectionInfo(this.containerEl);
		const file = this.plugin.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
		if (!info || !(file instanceof TFile)) {
			new Notice("Embedded graph: can't save settings from here. Open the note itself to change them.");
			return;
		}
		this.dirty = false;
		this.stateKey = this.keyFor(text);
		this.rememberState();
		this.state.savedAt = Date.now();

		let ok = false;
		await this.plugin.app.vault.process(file, (content) => {
			const lines = content.split("\n");
			const open = lines[info.lineStart]?.match(FENCE_RE);
			if (!open) return content;
			const prefix = open[1];
			const fence = open[2];
			const close = lines[info.lineEnd] ?? "";
			if (!close.slice(prefix.length).trimStart().startsWith(fence[0].repeat(3))) return content;
			const body = text.split("\n").map((l) => prefix + l);
			lines.splice(info.lineStart + 1, info.lineEnd - info.lineStart - 1, ...body);
			ok = true;
			return lines.join("\n");
		});
		if (ok) this.source = text;
		else new Notice("Embedded graph: couldn't find the code block to update. Edit it by hand or reload the note.");
	}
}
