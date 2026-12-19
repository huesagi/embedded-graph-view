import { App, Editor, Plugin, PluginSettingTab, Setting } from "obsidian";
import { DEFAULT_CONFIG, type GraphConfig, type LabelMode } from "./config.ts";
import { CODE_BLOCK_LANG, EmbeddedGraph, type ViewState } from "./GraphView.ts";

/** Settings that can be set vault-wide and overridden per graph in its code block. */
export const DEFAULT_KEYS = [
	"height",
	"labels",
	"labelSize",
	"labelColor",
	"labelBackground",
	"labelBackgroundColor",
	"labelBorderColor",
	"arrows",
	"nodeSize",
	"linkWidth",
	"fitPadding",
	"gravity",
	"repel",
	"linkDistance",
	"depth",
	"tags",
	"orphans",
] as const;
type DefaultKeys = (typeof DEFAULT_KEYS)[number];

export type ScrollMode = "pan" | "page";

interface PluginSettings {
	/** Values used when a graph block doesn't set them. */
	defaults: Partial<Pick<GraphConfig, DefaultKeys>>;
	/** What a plain scroll / two-finger drag over a graph does. */
	scrollMode: ScrollMode;
}

const DEFAULT_SETTINGS: PluginSettings = { defaults: {}, scrollMode: "pan" };

export default class EmbeddedGraphPlugin extends Plugin {
	settings: PluginSettings = DEFAULT_SETTINGS;
	/** Panel/camera/layout state, kept across re-renders of the same block. */
	viewStates = new Map<string, ViewState>();
	/** Graph blocks currently rendered. */
	liveGraphs = new Set<EmbeddedGraph>();

	async onload() {
		await this.loadSettings();

		this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANG, (source, el, ctx) => {
			ctx.addChild(new EmbeddedGraph(this, el, source, ctx));
		});

		this.addCommand({
			id: "insert-local-graph",
			name: "Insert graph of this note",
			editorCallback: (editor) => this.insertBlock(editor, "from: this"),
		});
		this.addCommand({
			id: "insert-global-graph",
			name: "Insert graph of the whole vault",
			editorCallback: (editor) => this.insertBlock(editor, "from: all\ndepth: 0\norphans: false"),
		});

		this.addSettingTab(new EmbeddedGraphSettingTab(this.app, this));
	}

	private insertBlock(editor: Editor, body: string) {
		const cursor = editor.getCursor();
		const lineText = editor.getLine(cursor.line);
		const before = lineText.trim() ? "\n" : "";
		editor.replaceRange(`${before}\`\`\`${CODE_BLOCK_LANG}\n${body}\n\`\`\`\n`, cursor);
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<PluginSettings> | null;
		const defaults: Record<string, unknown> = {};
		for (const k of DEFAULT_KEYS) if (data?.defaults?.[k] !== undefined) defaults[k] = data.defaults[k];
		this.settings = {
			defaults: defaults as PluginSettings["defaults"],
			scrollMode: data?.scrollMode === "page" ? "page" : DEFAULT_SETTINGS.scrollMode,
		};
	}

	async saveSettings() {
		await this.saveData(this.settings);
		// open graphs pick up new defaults right away
		for (const g of this.liveGraphs) g.applyDefaults();
	}
}

class EmbeddedGraphSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: EmbeddedGraphPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		const d = this.plugin.settings.defaults;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Scrolling over a graph")
			.setDesc(
				"Scrolling over a graph always scrolls the note until you click into the graph. " +
					"Pan: after clicking into a graph, two-finger drag (or the mouse wheel) moves it until the pointer leaves. " +
					"Scroll the note: scrolling never moves the graph. Pinch or Ctrl/⌘ + scroll zooms in both modes.",
			)
			.addDropdown((dd) =>
				dd
					.addOptions({ pan: "Pan the graph", page: "Scroll the note" })
					.setValue(this.plugin.settings.scrollMode)
					.onChange(async (v) => {
						this.plugin.settings.scrollMode = v as ScrollMode;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl).setName("Graph defaults").setHeading();
		containerEl.createEl("p", {
			cls: "setting-item-description",
			text:
				"Used by every graph that doesn't set the value in its own code block. " +
				"Changes apply to open graphs right away. The ↺ button returns a setting to the built-in default.",
		});

		const save = async <K extends DefaultKeys>(key: K, value: GraphConfig[K] | undefined) => {
			if (value === undefined || value === DEFAULT_CONFIG[key]) delete d[key];
			else d[key] = value;
			await this.plugin.saveSettings();
		};
		/** A setting row with a reset button that clears the vault-wide value. */
		const row = (name: string, key: DefaultKeys, desc?: string) => {
			const st = new Setting(containerEl).setName(name);
			if (desc) st.setDesc(desc);
			st.addExtraButton((b) =>
				b
					.setIcon("rotate-ccw")
					.setTooltip(`Reset to built-in default (${String(DEFAULT_CONFIG[key]) || "theme"})`)
					.onClick(async () => {
						await save(key, undefined);
						this.display();
					}),
			);
			return st;
		};
		const slider = (name: string, key: "height" | "labelSize" | "nodeSize" | "linkWidth" | "fitPadding" | "depth" | "gravity" | "repel" | "linkDistance", min: number, max: number, step: number, desc?: string) =>
			row(name, key, desc).addSlider((s) =>
				s
					.setLimits(min, max, step)
					.setValue(d[key] ?? DEFAULT_CONFIG[key])
					.setDynamicTooltip()
					.onChange((v) => save(key, v)),
			);
		const toggle = (name: string, key: "labelBackground" | "arrows" | "tags" | "orphans", desc?: string) =>
			row(name, key, desc).addToggle((t) => t.setValue(d[key] ?? DEFAULT_CONFIG[key]).onChange((v) => save(key, v)));
		const color = (name: string, key: "labelColor" | "labelBackgroundColor" | "labelBorderColor") =>
			row(name, key, "Any CSS color, e.g. #ffffff or rgba(0,0,0,0.7). Empty uses the theme's color.").addText((t) =>
				t
					.setPlaceholder("theme")
					.setValue(d[key] ?? "")
					.onChange((v) => save(key, v.trim())),
			);

		new Setting(containerEl).setName("Display").setHeading();
		slider("Height", "height", 200, 1200, 25, "Height of an embedded graph in pixels.");
		row("Labels", "labels").addDropdown((dd) =>
			dd
				.addOptions({ auto: "When zoomed in", always: "Always", hover: "On hover", never: "Never" })
				.setValue(d.labels ?? DEFAULT_CONFIG.labels)
				.onChange((v) => save("labels", v as LabelMode)),
		);
		slider("Label size", "labelSize", 8, 24, 1);
		color("Label color", "labelColor");
		toggle("Label background", "labelBackground", "Box with a border behind each label.");
		color("Label background color", "labelBackgroundColor");
		color("Label border color", "labelBorderColor");
		toggle("Arrows", "arrows");
		slider("Node size", "nodeSize", 0.25, 3, 0.05);
		slider("Link thickness", "linkWidth", 0.25, 4, 0.05);
		slider("Fit padding", "fitPadding", 0, 150, 5, "Free space in pixels around the graph when zooming to fit.");

		new Setting(containerEl).setName("Forces").setHeading();
		slider("Center force", "gravity", 0, 1, 0.01, "How strongly nodes are pulled towards the middle.");
		slider("Repel force", "repel", 0, 5, 0.1, "How strongly nodes push each other apart.");
		slider("Link distance", "linkDistance", 10, 300, 5, "Preferred length of links.");

		new Setting(containerEl).setName("Filters").setHeading();
		slider("Depth", "depth", 0, 5, 1, "Link hops followed from the matched notes.");
		toggle("Show tags", "tags");
		toggle("Show orphans", "orphans");
	}
}
