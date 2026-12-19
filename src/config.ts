/**
 * Configuration of one embedded graph, stored inside a ```graph-view code block.
 *
 * The format is a simple line-based `key: value` list (not YAML, because YAML
 * treats `#tag` as a comment). Lines starting with `//` are comments.
 * `group:` may be repeated. Unknown keys are ignored.
 *
 *     from: #project or "Projects"
 *     exclude: "Templates"
 *     depth: 1
 *     group: #active => #4caf50
 */

export type Direction = "both" | "outgoing" | "incoming";
export type LabelMode = "auto" | "always" | "hover" | "never";

export interface GroupRule {
	query: string;
	color: string;
}

export interface GraphConfig {
	from: string;
	exclude: string;
	depth: number;
	direction: Direction;
	tags: boolean;
	attachments: boolean;
	unresolved: boolean;
	orphans: boolean;
	groups: GroupRule[];
	height: number;
	labels: LabelMode;
	/** Label text color; "" = theme's graph text color */
	labelColor: string;
	labelSize: number;
	/** Draw a box behind labels */
	labelBackground: boolean;
	/** "" = theme background */
	labelBackgroundColor: string;
	/** "" = theme border color */
	labelBorderColor: string;
	arrows: boolean;
	nodeSize: number;
	linkWidth: number;
	repel: number;
	linkDistance: number;
	/** Space in pixels kept free around the content when zooming to fit */
	fitPadding: number;
	gravity: number;
}

export const DEFAULT_CONFIG: GraphConfig = {
	from: "this",
	exclude: "",
	depth: 1,
	direction: "both",
	tags: false,
	attachments: false,
	unresolved: false,
	orphans: true,
	groups: [],
	height: 400,
	labels: "auto",
	labelColor: "",
	labelSize: 12,
	labelBackground: false,
	labelBackgroundColor: "",
	labelBorderColor: "",
	arrows: false,
	nodeSize: 1,
	linkWidth: 1,
	repel: 1,
	linkDistance: 50,
	fitPadding: 30,
	gravity: 0.1,
};

/** Order and names of keys as written to the note. */
const KEYS: [keyof GraphConfig, string][] = [
	["from", "from"],
	["exclude", "exclude"],
	["depth", "depth"],
	["direction", "direction"],
	["tags", "tags"],
	["attachments", "attachments"],
	["unresolved", "unresolved"],
	["orphans", "orphans"],
	["groups", "group"],
	["height", "height"],
	["labels", "labels"],
	["labelColor", "label-color"],
	["labelSize", "label-size"],
	["labelBackground", "label-background"],
	["labelBackgroundColor", "label-background-color"],
	["labelBorderColor", "label-border-color"],
	["arrows", "arrows"],
	["nodeSize", "node-size"],
	["linkWidth", "link-width"],
	["repel", "repel"],
	["linkDistance", "link-distance"],
	["fitPadding", "fit-padding"],
	["gravity", "gravity"],
];

const KEY_ALIASES: Record<string, keyof GraphConfig> = {
	source: "from",
	hops: "depth",
	groups: "groups",
	color: "groups",
	"show-tags": "tags",
	"show-attachments": "attachments",
	"show-unresolved": "unresolved",
	"show-orphans": "orphans",
	nodesize: "nodeSize",
	linkwidth: "linkWidth",
	linkdistance: "linkDistance",
	distance: "linkDistance",
	center: "gravity",
	label: "labels",
	padding: "fitPadding",
	"label-text-color": "labelColor",
	"label-bg": "labelBackground",
	"label-bg-color": "labelBackgroundColor",
	"label-border": "labelBorderColor",
};

for (const [prop, name] of KEYS) KEY_ALIASES[name] = prop;

export interface ParseResult {
	config: GraphConfig;
	warnings: string[];
}

function parseBool(v: string): boolean | undefined {
	const s = v.trim().toLowerCase();
	if (["true", "yes", "on", "1", "show"].includes(s)) return true;
	if (["false", "no", "off", "0", "hide"].includes(s)) return false;
	return undefined;
}

/** Colors are kept as written (any CSS color). "theme"/"default"/"none" mean: use the theme. */
function parseColor(v: string): string {
	const s = v.trim();
	return ["", "theme", "default", "auto", "none"].includes(s.toLowerCase()) ? "" : s;
}

function parseNum(v: string): number | undefined {
	const n = Number(v.trim());
	return Number.isFinite(n) ? n : undefined;
}

export function parseGroup(value: string): GroupRule | undefined {
	const idx = value.lastIndexOf("=>");
	if (idx < 0) return undefined;
	const query = value.slice(0, idx).trim();
	const color = value.slice(idx + 2).trim();
	if (!query || !color) return undefined;
	return { query, color };
}

export function parseConfig(source: string, defaults: Partial<GraphConfig> = {}): ParseResult {
	const config: GraphConfig = { ...DEFAULT_CONFIG, ...defaults, groups: [] };
	const warnings: string[] = [];

	const lines = source.split(/\r?\n/);
	lines.forEach((raw, i) => {
		const line = raw.trim();
		if (!line || line.startsWith("//")) return;
		const colon = line.indexOf(":");
		if (colon < 0) {
			warnings.push(`Line ${i + 1}: expected "key: value"`);
			return;
		}
		const key = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		const prop = KEY_ALIASES[key];
		if (!prop) {
			warnings.push(`Line ${i + 1}: unknown key "${key}"`);
			return;
		}

		const bad = () => warnings.push(`Line ${i + 1}: invalid value for "${key}": ${value}`);

		switch (prop) {
			case "from":
				config.from = value || "this";
				break;
			case "exclude":
				config.exclude = value;
				break;
			case "groups": {
				const g = parseGroup(value);
				if (g) config.groups.push(g);
				else bad();
				break;
			}
			case "direction": {
				const v = value.toLowerCase();
				const map: Record<string, Direction> = {
					both: "both", all: "both", any: "both",
					out: "outgoing", outgoing: "outgoing", forward: "outgoing",
					in: "incoming", incoming: "incoming", backlinks: "incoming", back: "incoming",
				};
				if (map[v]) config.direction = map[v];
				else bad();
				break;
			}
			case "labels": {
				const v = value.toLowerCase() as LabelMode;
				if (["auto", "always", "hover", "never"].includes(v)) config.labels = v;
				else {
					const b = parseBool(value);
					if (b === undefined) bad();
					else config.labels = b ? "always" : "never";
				}
				break;
			}
			case "labelColor":
			case "labelBackgroundColor":
			case "labelBorderColor":
				config[prop] = parseColor(value);
				break;
			case "labelBackground": {
				// `label-background: on` or a color as shorthand for on + that color
				const b = parseBool(value);
				if (b !== undefined) config.labelBackground = b;
				else if (value) {
					config.labelBackground = true;
					config.labelBackgroundColor = parseColor(value);
				} else bad();
				break;
			}
			case "tags":
			case "attachments":
			case "unresolved":
			case "orphans":
			case "arrows": {
				const b = parseBool(value);
				if (b === undefined) bad();
				else config[prop] = b;
				break;
			}
			case "depth":
			case "labelSize":
			case "height":
			case "nodeSize":
			case "linkWidth":
			case "repel":
			case "linkDistance":
			case "fitPadding":
			case "gravity": {
				const n = parseNum(value);
				if (n === undefined) bad();
				else config[prop] = n;
				break;
			}
		}
	});

	config.depth = Math.max(0, Math.min(10, Math.round(config.depth)));
	config.labelSize = Math.max(6, Math.min(40, config.labelSize));
	config.fitPadding = Math.max(0, Math.min(500, config.fitPadding));
	config.height = Math.max(150, Math.min(3000, Math.round(config.height)));
	return { config, warnings };
}

function fmt(prop: keyof GraphConfig, value: unknown): string {
	if (typeof value === "number") return String(Math.round(value * 1000) / 1000);
	if (value === "" && /Color$/.test(prop)) return "theme";
	return String(value);
}

/**
 * Serialize a config back to code block text. Only values that differ from the
 * defaults are written, except `from`, which is always written so the block
 * documents what it shows.
 */
export function serializeConfig(config: GraphConfig, defaults: Partial<GraphConfig> = {}): string {
	const base: GraphConfig = { ...DEFAULT_CONFIG, ...defaults };
	const out: string[] = [];
	for (const [prop, name] of KEYS) {
		const value = config[prop];
		if (prop === "groups") {
			for (const g of config.groups) {
				if (g.query.trim() && g.color.trim()) out.push(`group: ${g.query.trim()} => ${g.color.trim()}`);
			}
			continue;
		}
		if (prop !== "from" && value === base[prop]) continue;
		if (prop === "exclude" && !config.exclude.trim()) continue;
		out.push(`${name}: ${fmt(prop, value)}`);
	}
	return out.join("\n");
}

export function cloneConfig(c: GraphConfig): GraphConfig {
	return { ...c, groups: c.groups.map((g) => ({ ...g })) };
}
