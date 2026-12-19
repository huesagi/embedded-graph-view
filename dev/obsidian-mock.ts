/* Minimal stand-in for the Obsidian API, enough to run the plugin in a browser. Dev only. */
/* eslint-disable @typescript-eslint/no-explicit-any */

// ---- HTMLElement helpers Obsidian adds globally
type DomInfo = { cls?: string | string[]; text?: string; attr?: Record<string, string> };
const P = HTMLElement.prototype as any;
P.createEl = function (tag: string, o: DomInfo = {}) {
	const el = document.createElement(tag);
	if (o.cls) el.className = Array.isArray(o.cls) ? o.cls.join(" ") : o.cls;
	if (o.text) el.textContent = o.text;
	for (const [k, v] of Object.entries(o.attr ?? {})) el.setAttribute(k, v);
	this.appendChild(el);
	return el;
};
P.createDiv = function (o?: DomInfo) { return this.createEl("div", o); };
P.createSpan = function (o?: DomInfo) { return this.createEl("span", o); };
P.empty = function () { this.innerHTML = ""; };
P.addClass = function (...c: string[]) { this.classList.add(...c); };
P.removeClass = function (...c: string[]) { this.classList.remove(...c); };
P.toggleClass = function (c: string, on: boolean) { this.classList.toggle(c, on); };
P.setText = function (t: string) { this.textContent = t; };
P.setAttr = function (k: string, v: string) { this.setAttribute(k, v); };
P.setCssStyles = function (st: Record<string, string>) { Object.assign(this.style, st); };
P.setCssProps = function (pr: Record<string, string>) { for (const [k, v] of Object.entries(pr)) this.style.setProperty(k, v); };
Object.defineProperty(Node.prototype, "doc", { get() { return this.ownerDocument ?? document; }, configurable: true });
(globalThis as any).createEl = (tag: string, o?: DomInfo) => {
	const el = P.createEl.call(document.createElement("div"), tag, o);
	el.remove();
	return el;
};

export function debounce(fn: (...a: any[]) => any, ms = 0) {
	let t: any;
	const d: any = (...a: any[]) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); return d; };
	d.cancel = () => clearTimeout(t);
	return d;
}

const ICONS: Record<string, string> = {
	settings: "⚙", scan: "⤢", "maximize-2": "⛶", "minimize-2": "🗗", "chevron-down": "▾", "chevron-right": "▸", "trash-2": "✕",
};
export function setIcon(el: HTMLElement, name: string) { el.textContent = ICONS[name] ?? "•"; }

export class Notice {
	constructor(msg: string) {
		console.warn("[Notice]", msg);
		const n = document.body.createDiv({ cls: "mock-notice", text: msg });
		setTimeout(() => n.remove(), 4000);
	}
}

export const Keymap = { isModEvent: (e: MouseEvent) => e.metaKey || e.ctrlKey };

export class TFile {
	constructor(public path: string) {}
	get basename() { return this.path.split("/").pop()!.replace(/\.md$/, ""); }
	get extension() { return this.path.split(".").pop()!; }
}

export class Component {
	private cleanups: (() => void)[] = [];
	private children: Component[] = [];
	load() { (this as any).onload?.(); this.children.forEach((c) => c.load()); }
	unload() {
		this.children.forEach((c) => c.unload());
		(this as any).onunload?.();
		this.cleanups.forEach((f) => f());
		this.cleanups = [];
	}
	addChild<T extends Component>(c: T) { this.children.push(c); return c; }
	registerDomEvent(el: EventTarget, type: string, cb: any, opts?: any) {
		el.addEventListener(type, cb, opts);
		this.cleanups.push(() => el.removeEventListener(type, cb, opts));
	}
	registerEvent(ref: { off: () => void }) { this.cleanups.push(() => ref.off()); }
}
export class MarkdownRenderChild extends Component {
	constructor(public containerEl: HTMLElement) { super(); }
}
export class Plugin extends Component {}
export class PluginSettingTab {}

// ---- Setting
class BaseComp {
	private cb: (v: any) => any = () => {};
	constructor(public inputEl: any, private get: () => any, private set: (v: any) => void, ev = "input") {
		inputEl.addEventListener(ev, () => this.cb(this.get()));
	}
	setValue(v: any) { this.set(v); return this; }
	getValue() { return this.get(); }
	setPlaceholder(p: string) { this.inputEl.placeholder = p; return this; }
	onChange(cb: (v: any) => any) { this.cb = cb; return this; }
	setDynamicTooltip() { return this; }
	setLimits(min: number, max: number, step: number) {
		Object.assign(this.inputEl, { min, max, step });
		return this;
	}
}
export class Setting {
	settingEl: HTMLElement;
	infoEl: HTMLElement;
	nameEl: HTMLElement;
	descEl: HTMLElement;
	controlEl: HTMLElement;
	constructor(containerEl: HTMLElement) {
		this.settingEl = containerEl.createDiv({ cls: "setting-item" });
		this.infoEl = this.settingEl.createDiv({ cls: "setting-item-info" });
		this.nameEl = this.infoEl.createDiv({ cls: "setting-item-name" });
		this.descEl = this.infoEl.createDiv({ cls: "setting-item-description" });
		this.controlEl = this.settingEl.createDiv({ cls: "setting-item-control" });
	}
	setName(n: string) { this.nameEl.textContent = n; return this; }
	setDesc(d: string) { this.descEl.textContent = d; return this; }
	setClass(c: string) { this.settingEl.addClass(c); return this; }
	private input(type: string, ev = "input") {
		const el = this.controlEl.createEl("input") as HTMLInputElement;
		el.type = type;
		return new BaseComp(el, () => (type === "checkbox" ? el.checked : type === "range" ? Number(el.value) : el.value),
			(v) => (type === "checkbox" ? (el.checked = v) : (el.value = String(v))), ev);
	}
	addText(cb: (c: any) => any) { cb(this.input("text")); return this; }
	addColorPicker(cb: (c: any) => any) { cb(this.input("color")); return this; }
	addSlider(cb: (c: any) => any) { cb(this.input("range", "change")); return this; }
	addToggle(cb: (c: any) => any) { cb(this.input("checkbox", "change")); return this; }
	addTextArea(cb: (c: any) => any) {
		const el = this.controlEl.createEl("textarea") as HTMLTextAreaElement;
		cb(new BaseComp(el, () => el.value, (v) => (el.value = v)));
		return this;
	}
	addDropdown(cb: (c: any) => any) {
		const el = this.controlEl.createEl("select") as HTMLSelectElement;
		const c: any = new BaseComp(el, () => el.value, (v) => (el.value = v), "change");
		c.addOptions = (o: Record<string, string>) => {
			for (const [k, v] of Object.entries(o)) el.createEl("option", { text: v, attr: { value: k } });
			return c;
		};
		cb(c);
		return this;
	}
	addButton(cb: (c: any) => any) {
		const el = this.controlEl.createEl("button");
		const c: any = { setButtonText: (t: string) => ((el.textContent = t), c), onClick: (f: any) => ((el.onclick = f), c) };
		cb(c);
		return this;
	}
	addExtraButton(cb: (c: any) => any) {
		const el = this.controlEl.createEl("button", { cls: "clickable-icon" });
		const c: any = {
			setIcon: (i: string) => (setIcon(el, i), c),
			setTooltip: (t: string) => ((el.title = t), c),
			onClick: (f: any) => ((el.onclick = f), c),
		};
		cb(c);
		return this;
	}
}

export class Menu {
	private el = document.createElement("div");
	constructor() { this.el.className = "mock-menu"; }
	addItem(cb: (i: any) => any) {
		const row = this.el.createDiv({ cls: "mock-menu-item" });
		const i: any = {
			setTitle: (t: string) => ((row.textContent = t), i),
			setIcon: () => i,
			onClick: (f: any) => ((row.onclick = () => { f(); this.el.remove(); }), i),
		};
		cb(i);
		return this;
	}
	addSeparator() { this.el.createEl("hr"); return this; }
	showAtMouseEvent(e: MouseEvent) {
		Object.assign(this.el.style, { left: e.clientX + "px", top: e.clientY + "px" });
		document.body.appendChild(this.el);
		setTimeout(() => document.addEventListener("click", () => this.el.remove(), { once: true }), 0);
	}
}

export type HoverParent = any;
export type HoverPopover = any;
export type MarkdownPostProcessorContext = any;
export type App = any;
export type Editor = any;
