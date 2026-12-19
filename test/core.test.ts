import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig, serializeConfig, DEFAULT_CONFIG } from "../src/config.ts";
import { parseQuery, QueryError } from "../src/query.ts";
import { buildGraph, type VaultIndex } from "../src/graphData.ts";
import type { NoteInfo } from "../src/query.ts";

function note(path: string, tags: string[] = [], frontmatter?: Record<string, unknown>): NoteInfo {
	return { path, basename: path.split("/").pop()!.replace(/\.md$/, ""), tags, frontmatter };
}

function vault(): VaultIndex {
	const notes = [
		note("Home.md", ["dashboard"]),
		note("Projects/Alpha.md", ["project", "project/active"], { status: "active", priority: 3 }),
		note("Projects/Beta.md", ["project"], { status: "done", priority: 1, owner: "[[Bob]]" }),
		note("People/Bob.md", ["person"]),
		note("Templates/T.md"),
		note("Lonely.md"),
	];
	const map = new Map(notes.map((n) => [n.path, n]));
	return {
		thisPath: "Home.md",
		notes: map,
		resolvedLinks: {
			"Home.md": { "Projects/Alpha.md": 1, "Projects/Beta.md": 1 },
			"Projects/Alpha.md": { "People/Bob.md": 1, "img.png": 1, "Home.md": 1 },
			"Projects/Beta.md": { "People/Bob.md": 1 },
			"Templates/T.md": { "Home.md": 1 },
		},
		unresolvedLinks: { "Projects/Alpha.md": { Missing: 1 } },
		resolveLink: (t) => [...map.keys()].find((p) => p.toLowerCase().endsWith(t.toLowerCase() + ".md")) ?? null,
	};
}

const ids = (g: { nodes: { id: string }[] }) => g.nodes.map((n) => n.id).sort();

test("config round trip", () => {
	const src = 'from: #project or "People"\ndepth: 2\ntags: yes\ngroup: #project/active => #ff0000\n// comment\nnode-size: 1.5';
	const { config, warnings } = parseConfig(src);
	assert.deepEqual(warnings, []);
	assert.equal(config.from, '#project or "People"');
	assert.equal(config.depth, 2);
	assert.equal(config.tags, true);
	assert.equal(config.nodeSize, 1.5);
	assert.deepEqual(config.groups, [{ query: "#project/active", color: "#ff0000" }]);
	const again = parseConfig(serializeConfig(config)).config;
	assert.deepEqual(again, config);
	assert.equal(serializeConfig(DEFAULT_CONFIG), "from: this");
});

test("label style keys", () => {
	const { config, warnings } = parseConfig("label-color: #ffffff\nlabel-size: 14\nlabel-background: rgba(0,0,0,0.7)\nlabel-border-color: theme");
	assert.deepEqual(warnings, []);
	assert.equal(config.labelColor, "#ffffff");
	assert.equal(config.labelSize, 14);
	assert.equal(config.labelBackground, true);
	assert.equal(config.labelBackgroundColor, "rgba(0,0,0,0.7)");
	assert.equal(config.labelBorderColor, "");
	assert.deepEqual(parseConfig(serializeConfig(config)).config, config);
	assert.equal(parseConfig("label-background: off").config.labelBackground, false);
	// back to theme color while a plugin-wide default is set
	const out = serializeConfig({ ...DEFAULT_CONFIG, labelColor: "" }, { labelColor: "#fff" });
	assert.match(out, /label-color: theme/);
});

test("vault-wide defaults apply unless the block overrides them", () => {
	const defaults = { nodeSize: 2, linkWidth: 0.5, repel: 3, linkDistance: 120, gravity: 0.4 };
	const inherits = parseConfig("from: this", defaults).config;
	assert.equal(inherits.nodeSize, 2);
	assert.equal(inherits.linkWidth, 0.5);
	assert.deepEqual([inherits.repel, inherits.linkDistance, inherits.gravity], [3, 120, 0.4]);
	assert.equal(parseConfig("repel: 1", defaults).config.repel, 1);
	assert.equal(serializeConfig(inherits, defaults), "from: this");
	const overrides = parseConfig("node-size: 1", defaults).config;
	assert.equal(overrides.nodeSize, 1);
	// a value equal to the default isn't written; a built-in value that differs from it is
	assert.doesNotMatch(serializeConfig(inherits, defaults), /node-size/);
	assert.match(serializeConfig(overrides, defaults), /node-size: 1/);
});

test("fit padding", () => {
	assert.equal(parseConfig("").config.fitPadding, 30);
	assert.equal(parseConfig("fit-padding: 60").config.fitPadding, 60);
	assert.equal(parseConfig("fit-padding: -5").config.fitPadding, 0);
	assert.equal(parseConfig("", { fitPadding: 80 }).config.fitPadding, 80);
	assert.match(serializeConfig({ ...DEFAULT_CONFIG, fitPadding: 50 }), /fit-padding: 50/);
});

test("config warnings", () => {
	const { warnings } = parseConfig("bogus: 1\ndepth: x");
	assert.equal(warnings.length, 2);
});

test("query parse errors", () => {
	assert.throws(() => parseQuery("(#a"), QueryError);
	assert.throws(() => parseQuery("Projects"), QueryError);
	assert.doesNotThrow(() => parseQuery('#a and not ("b" or [[c]]) [x>=2] name:"foo" /re/ in(this)'));
});

test("local graph (default)", () => {
	const g = buildGraph(parseConfig("").config, vault());
	assert.deepEqual(ids(g), ["Home.md", "Projects/Alpha.md", "Projects/Beta.md", "Templates/T.md"]);
	assert.ok(g.nodes.find((n) => n.id === "Home.md")!.isThis);
	const mutual = g.links.find((l) => l.mutual);
	assert.ok(mutual, "Home <-> Alpha is mutual");
});

test("direction + exclude", () => {
	const out = buildGraph(parseConfig("direction: out").config, vault());
	assert.deepEqual(ids(out), ["Home.md", "Projects/Alpha.md", "Projects/Beta.md"]);
	const ex = buildGraph(parseConfig('exclude: "Templates"').config, vault());
	assert.ok(!ids(ex).includes("Templates/T.md"));
});

test("dashboard queries", () => {
	const v = vault();
	const g = buildGraph(parseConfig("from: #project\ndepth: 0").config, v);
	assert.deepEqual(ids(g), ["Projects/Alpha.md", "Projects/Beta.md"]);
	assert.equal(g.links.length, 0);
	const a = buildGraph(parseConfig("from: [status=active]\ndepth: 0").config, v);
	assert.deepEqual(ids(a), ["Projects/Alpha.md"]);
	const p = buildGraph(parseConfig("from: [priority>1] or [owner=[[Bob]]]\ndepth: 0").config, v);
	assert.deepEqual(ids(p), ["Projects/Alpha.md", "Projects/Beta.md"]);
	const back = buildGraph(parseConfig("from: in([[Bob]])\ndepth: 0").config, v);
	assert.deepEqual(ids(back), ["Projects/Alpha.md", "Projects/Beta.md"]);
	const all = buildGraph(parseConfig("from: all\ndepth: 0\norphans: false").config, v);
	assert.ok(!ids(all).includes("Lonely.md"));
	const neg = buildGraph(parseConfig('from: all -"Projects" -#person\ndepth: 0').config, v);
	assert.deepEqual(ids(neg), ["Home.md", "Lonely.md", "Templates/T.md"]);
});

test("tags, attachments, unresolved, groups", () => {
	const g = buildGraph(
		parseConfig("from: [[Alpha]]\ndepth: 0\ntags: on\nattachments: on\nunresolved: on\ngroup: #project => red\ngroup: (( => blue").config,
		vault(),
	);
	assert.deepEqual(ids(g), ["Projects/Alpha.md", "img.png", "tag:project", "tag:project/active", "unresolved:Missing"]);
	assert.equal(g.nodes.find((n) => n.id === "Projects/Alpha.md")!.groupColor, "red");
	assert.equal(g.warnings.length, 1);
});

test("query error surfaces", () => {
	const g = buildGraph(parseConfig("from: #a and (").config, vault());
	assert.ok(g.error?.startsWith("from:"));
});
