import { debounce, Setting, setIcon } from "obsidian";
import type { Direction, GraphConfig, LabelMode } from "./config.ts";

export type ChangeKind = "data" | "display" | "forces" | "size";

export interface PanelHost {
	readonly config: GraphConfig;
	update(patch: Partial<GraphConfig>, kind: ChangeKind): void;
	/** Returns an error message, or null if the query is valid. */
	validateQuery(query: string): string | null;
	restartLayout(): void;
	/** Current theme color used when a label color isn't set. */
	themeColor(kind: "text" | "bg" | "border"): string;
	resetToDefaults(): void;
	readonly openSections: Set<string>;
}

const GROUP_PALETTE = ["#e5484d", "#f5a524", "#46a758", "#3e9bf5", "#8e4ec6", "#d6409f", "#12a594", "#978365"];

/** Convert any CSS color into #rrggbb for the color picker. */
function toHex(color: string): string {
	if (/^#[0-9a-f]{6}$/i.test(color)) return color;
	if (/^#[0-9a-f]{3}$/i.test(color)) return "#" + [...color.slice(1)].map((c) => c + c).join("");
	const ctx = document.createElement("canvas").getContext("2d");
	if (!ctx) return "#888888";
	ctx.fillStyle = "#888888";
	ctx.fillStyle = color;
	const v = ctx.fillStyle;
	return /^#[0-9a-f]{6}$/i.test(v) ? v : "#888888";
}

export class GraphPanel {
	private el: HTMLElement;

	constructor(parent: HTMLElement, private host: PanelHost) {
		this.el = parent.createDiv({ cls: "egv-panel" });
		this.render();
	}

	destroy() {
		this.el.remove();
	}

	render() {
		this.el.empty();
		this.section("filters", "Filters", (body) => this.renderFilters(body));
		this.section("groups", "Groups", (body) => this.renderGroups(body));
		this.section("display", "Display", (body) => this.renderDisplay(body));
		this.section("forces", "Forces", (body) => this.renderForces(body));
		this.section("help", "Query syntax", (body) => this.renderHelp(body));

		const footer = this.el.createDiv({ cls: "egv-panel-footer" });
		const restart = footer.createEl("button", { text: "Restart layout" });
		restart.onclick = () => this.host.restartLayout();
		const reset = footer.createEl("button", { text: "Reset settings" });
		reset.onclick = () => this.host.resetToDefaults();
	}

	private section(id: string, title: string, build: (body: HTMLElement) => void) {
		const open = this.host.openSections;
		const sec = this.el.createDiv({ cls: "egv-section" });
		const head = sec.createDiv({ cls: "egv-section-head" });
		const chevron = head.createSpan({ cls: "egv-chevron" });
		head.createSpan({ text: title });
		const body = sec.createDiv({ cls: "egv-section-body" });
		const apply = () => {
			const isOpen = open.has(id);
			sec.toggleClass("is-collapsed", !isOpen);
			setIcon(chevron, isOpen ? "chevron-down" : "chevron-right");
		};
		head.onclick = () => {
			if (open.has(id)) open.delete(id);
			else open.add(id);
			apply();
		};
		build(body);
		apply();
	}

	private queryInput(
		body: HTMLElement,
		name: string,
		desc: string,
		value: string,
		placeholder: string,
		allowEmpty: boolean,
		onValid: (v: string) => void,
	) {
		const setting = new Setting(body).setName(name).setDesc(desc).setClass("egv-query-setting");
		const err = body.createDiv({ cls: "egv-query-error" });
		const commit = debounce((v: string) => onValid(v), 600, true);
		setting.addTextArea((ta) => {
			ta.setValue(value).setPlaceholder(placeholder);
			ta.inputEl.rows = 2;
			ta.inputEl.spellcheck = false;
			ta.onChange((v) => {
				const msg = !v.trim() ? (allowEmpty ? null : "Required") : this.host.validateQuery(v);
				err.setText(msg ?? "");
				ta.inputEl.toggleClass("egv-invalid", !!msg);
				if (!msg) commit(v.trim());
			});
		});
	}

	private renderFilters(body: HTMLElement) {
		const c = this.host.config;
		this.queryInput(
			body,
			"Show",
			"Which notes to start from. Empty means this note.",
			c.from === "this" ? "" : c.from,
			'this   •   #project or "Projects"   •   [status=active]',
			true,
			(v) => this.host.update({ from: v || "this" }, "data"),
		);
		this.queryInput(
			body,
			"Exclude",
			"Notes matching this are never shown.",
			c.exclude,
			'"Templates" or #archive',
			true,
			(v) => this.host.update({ exclude: v }, "data"),
		);

		new Setting(body)
			.setName("Depth")
			.setDesc("How many link hops to follow from the matched notes.")
			.addSlider((s) =>
				s
					.setLimits(0, 5, 1)
					.setValue(c.depth)
					.setDynamicTooltip()
					.onChange((v) => this.host.update({ depth: v }, "data")),
			);

		new Setting(body).setName("Follow links").addDropdown((d) =>
			d
				.addOptions({ both: "Both directions", outgoing: "Outgoing only", incoming: "Backlinks only" })
				.setValue(c.direction)
				.onChange((v) => this.host.update({ direction: v as Direction }, "data")),
		);

		const toggle = (name: string, key: "tags" | "attachments" | "unresolved" | "orphans") =>
			new Setting(body).setName(name).addToggle((t) =>
				t.setValue(c[key]).onChange((v) => this.host.update({ [key]: v } as Partial<GraphConfig>, "data")),
			);
		toggle("Tags", "tags");
		toggle("Attachments", "attachments");
		toggle("Unresolved links", "unresolved");
		toggle("Orphans", "orphans");
	}

	private renderGroups(body: HTMLElement) {
		const groups = this.host.config.groups.map((g) => ({ ...g }));
		const commit = () => this.host.update({ groups: groups.map((g) => ({ ...g })) }, "data");
		const commitDebounced = debounce(commit, 600, true);

		groups.forEach((g, i) => {
			const row = new Setting(body).setClass("egv-group-row");
			row.infoEl.remove();
			row.addText((t) => {
				t.setValue(g.query).setPlaceholder("#tag, \"folder\", [key=value] …");
				t.inputEl.spellcheck = false;
				t.onChange((v) => {
					const msg = v.trim() ? this.host.validateQuery(v) : "empty";
					t.inputEl.toggleClass("egv-invalid", !!msg);
					t.inputEl.title = msg ?? "";
					if (!msg) {
						g.query = v.trim();
						commitDebounced();
					}
				});
			});
			row.addColorPicker((cp) =>
				cp.setValue(toHex(g.color)).onChange((v) => {
					g.color = v;
					commitDebounced();
				}),
			);
			row.addExtraButton((b) =>
				b
					.setIcon("trash-2")
					.setTooltip("Remove group")
					.onClick(() => {
						groups.splice(i, 1);
						commit();
						this.render();
					}),
			);
		});

		new Setting(body).addButton((b) =>
			b.setButtonText("New group").onClick(() => {
				groups.push({ query: "#tag", color: GROUP_PALETTE[groups.length % GROUP_PALETTE.length] });
				commit();
				this.render();
			}),
		);
	}

	private renderDisplay(body: HTMLElement) {
		const c = this.host.config;
		new Setting(body).setName("Labels").addDropdown((d) =>
			d
				.addOptions({ auto: "When zoomed in", always: "Always", hover: "On hover", never: "Never" })
				.setValue(c.labels)
				.onChange((v) => this.host.update({ labels: v as LabelMode }, "display")),
		);
		new Setting(body).setName("Label size").addSlider((s) =>
			s
				.setLimits(8, 24, 1)
				.setValue(c.labelSize)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ labelSize: v }, "display")),
		);
		this.colorSetting(body, "Label color", "labelColor", "text");
		new Setting(body)
			.setName("Label background")
			.setDesc("Box with a border behind each label.")
			.addToggle((t) =>
				t.setValue(c.labelBackground).onChange((v) => {
					this.host.update({ labelBackground: v }, "display");
					this.render();
				}),
			);
		if (c.labelBackground) {
			this.colorSetting(body, "Background color", "labelBackgroundColor", "bg");
			this.colorSetting(body, "Border color", "labelBorderColor", "border");
		}
		new Setting(body).setName("Arrows").addToggle((t) =>
			t.setValue(c.arrows).onChange((v) => this.host.update({ arrows: v }, "display")),
		);
		new Setting(body).setName("Node size").addSlider((s) =>
			s
				.setLimits(0.25, 3, 0.05)
				.setValue(c.nodeSize)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ nodeSize: v }, "display")),
		);
		new Setting(body).setName("Link thickness").addSlider((s) =>
			s
				.setLimits(0.25, 4, 0.05)
				.setValue(c.linkWidth)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ linkWidth: v }, "display")),
		);
		new Setting(body)
			.setName("Fit padding")
			.setDesc("Free space around the graph when zooming to fit.")
			.addSlider((s) =>
				s
					.setLimits(0, 150, 5)
					.setValue(c.fitPadding)
					.setDynamicTooltip()
					.onChange((v) => this.host.update({ fitPadding: v }, "display")),
			);
		new Setting(body).setName("Height").addSlider((s) =>
			s
				.setLimits(200, 1200, 25)
				.setValue(c.height)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ height: v }, "size")),
		);
	}

	/** Color picker with a button that goes back to the theme's color. */
	private colorSetting(
		body: HTMLElement,
		name: string,
		key: "labelColor" | "labelBackgroundColor" | "labelBorderColor",
		theme: "text" | "bg" | "border",
	) {
		const value = this.host.config[key];
		const setting = new Setting(body).setName(name);
		if (!value) setting.setDesc("Theme color");
		setting.addColorPicker((cp) =>
			cp.setValue(toHex(value || this.host.themeColor(theme))).onChange((v) => {
				setting.setDesc("");
				this.host.update({ [key]: v } as Partial<GraphConfig>, "display");
			}),
		);
		setting.addExtraButton((b) =>
			b
				.setIcon("rotate-ccw")
				.setTooltip("Use theme color")
				.onClick(() => {
					this.host.update({ [key]: "" } as Partial<GraphConfig>, "display");
					this.render();
				}),
		);
	}

	private renderForces(body: HTMLElement) {
		const c = this.host.config;
		new Setting(body).setName("Center force").addSlider((s) =>
			s
				.setLimits(0, 1, 0.01)
				.setValue(c.gravity)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ gravity: v }, "forces")),
		);
		new Setting(body).setName("Repel force").addSlider((s) =>
			s
				.setLimits(0, 5, 0.1)
				.setValue(c.repel)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ repel: v }, "forces")),
		);
		new Setting(body).setName("Link distance").addSlider((s) =>
			s
				.setLimits(10, 300, 5)
				.setValue(c.linkDistance)
				.setDynamicTooltip()
				.onChange((v) => this.host.update({ linkDistance: v }, "forces")),
		);
	}

	private renderHelp(body: HTMLElement) {
		const rows: [string, string][] = [
			["this", "the note containing the graph"],
			["all", "every note"],
			["#tag", "notes with tag (incl. nested)"],
			['"Folder"', "notes in folder (recursive)"],
			["[[Note]]", "a single note"],
			["[key]", "frontmatter has key"],
			["[key=value]", "also != ~= > < >= <="],
			["name:text", "file name contains text"],
			["/regex/", "file path matches"],
			["in(X)", "notes linking to X"],
			["out(X)", "notes X links to"],
			["and or not ( )", "combine; - also means not"],
		];
		const table = body.createEl("table", { cls: "egv-help" });
		for (const [code, desc] of rows) {
			const tr = table.createEl("tr");
			tr.createEl("td").createEl("code", { text: code });
			tr.createEl("td", { text: desc });
		}
	}
}
