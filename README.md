# Embedded Graph View

An Obsidian plugin that puts an interactive graph view inside a note. Each graph is a ` ```graph-view ` code block. A settings panel inside the graph changes it, and every change is written back into that block. Nothing is kept outside the note.

With no settings, the block shows the local graph of the note it is in. With a query, it can show any set of notes, which is useful for dashboards.

````markdown
```graph-view
```
````

````markdown
```graph-view
from: #project and [status=active]
exclude: "Templates" or #archive
depth: 1
tags: true
group: #project/active => #46a758
group: "People" => #3e9bf5
```
````

## Installing

In Obsidian, open *Settings → Community plugins → Browse*, search for **Embedded Graph View**, then select *Install* and *Enable*.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/huesagi/embedded-graph-view/releases/latest) into `<vault>/.obsidian/plugins/embedded-graph-view/`, then turn the plugin on under *Settings → Community plugins*.

## Using it

- **Insert** a graph with the command *Insert graph of this note* or *Insert graph of the whole vault*, or type the code block yourself.
- **⚙** opens the settings panel (filters, groups, display, forces, and a syntax cheat sheet). Changes show up straight away and are saved into the code block about a second later. Text fields save when you leave them, so typing isn't interrupted.
- **Click** a node to open it. Ctrl/⌘-click or middle-click opens it in a new tab. Hovering with Ctrl/⌘ shows a page preview.
- **Right-click** a node to open it in a tab or split, center the graph on it, add it to the graph, or hide it (this adds it to `exclude`).
- **Navigate**: scrolling over a graph scrolls the note, so a graph never catches your scroll. To pan with a trackpad, click into the graph first; it gets an accent border, and two-finger drag pans it until the cursor leaves. Pinch (or Ctrl/⌘ + scroll) zooms at any time, and dragging the background pans. If scrolling should never move a graph, set *Settings → Embedded Graph View → Scrolling over a graph* to *Scroll the note*. The toolbar has *zoom to fit* and *fullscreen*. In fullscreen, two-finger drag pans straight away; Esc leaves fullscreen.
- The graph updates as you edit your vault.

## Settings in the code block

One `key: value` per line. Lines starting with `//` are comments. Settings left out use their defaults. The panel only writes values that differ from the defaults.

| key | default | meaning |
|---|---|---|
| `from` | `this` | which notes to start from (query, see below) |
| `exclude` | *(none)* | notes matching this query are never shown |
| `depth` | `1` | link hops followed from the `from` notes (0–10) |
| `direction` | `both` | `both`, `outgoing` / `out`, `incoming` / `in` / `backlinks`: which links to follow when expanding |
| `tags` | `false` | show tags as nodes |
| `attachments` | `false` | show linked non-note files |
| `unresolved` | `false` | show links to notes that don't exist |
| `orphans` | `true` | show notes without links in this graph |
| `group` | – | `QUERY => COLOR`, can be repeated, first match wins. COLOR is any CSS color |
| `height` | `400` | height in pixels |
| `labels` | `auto` | `auto` (show when zoomed in), `always`, `hover`, `never` |
| `label-color` | `theme` | label text color, any CSS color |
| `label-size` | `12` | label font size in pixels |
| `label-background` | `false` | draw a box with a border behind each label. A color here also turns it on and sets the box color |
| `label-background-color` | `theme` | box color, e.g. `rgba(0,0,0,0.7)` |
| `label-border-color` | `theme` | box border color |
| `arrows` | `false` | show link direction |
| `node-size` | `1` | node size multiplier |
| `link-width` | `1` | link thickness multiplier |
| `fit-padding` | `30` | free space in pixels between the drawn graph and the edge when zooming to fit (`0` = touching the edge) |
| `repel` | `1` | how strongly nodes push each other apart |
| `link-distance` | `50` | target length of links |
| `gravity` | `0.1` | pull towards the center |

Booleans accept `true/false`, `yes/no` and `on/off`. Color settings take any CSS color. `theme` means the current theme's color.

Labels are drawn on top of links, arrows and nodes. *Zoom to fit* counts the labels that are actually drawn at the resulting zoom (and their background boxes) as well as the nodes. Long labels stay inside the graph, and no extra space is added beyond `fit-padding`.

Links between any two shown notes are always drawn. `depth` and `direction` only decide which notes are pulled in.

## Query syntax

`from`, `exclude` and `group` use a small query language based on Dataview's `FROM`.

| term | matches |
|---|---|
| `this` | the note containing the graph |
| `all` or `*` | every note |
| `#tag` | notes with the tag, including nested tags (`#a` also matches `#a/b`). Tags in the note body and in frontmatter both count |
| `"Folder/Sub"` | notes in that folder and its subfolders, or one file if you give a file path |
| `[[Note]]` | one note |
| `[key]` | frontmatter has a non-empty `key` |
| `[key=value]` | frontmatter equals the value (case-insensitive; for lists, any item). `[[Links]]` in values are compared by name |
| `[key!=value]` `[key~=text]` | not equal / contains |
| `[key>3]` `[key<=2026-01-01]` | numeric comparison, or text comparison (which works for ISO dates) |
| `name:text` `name:"two words"` | file name contains the text |
| `/regex/` | file path matches the regular expression (case-insensitive) |
| `in(QUERY)` / `backlinks(QUERY)` | notes that link **to** any note the query matches |
| `out(QUERY)` / `links(QUERY)` | notes that any note the query matches links **to** |

Combine terms with `and`, `or`, `not` (or `&`, `|`, `-`, `!`) and parentheses. Terms written next to each other with no operator are joined with `and`.

```
from: #project and not #archive
from: "Projects" -[status=done]
from: in([[Home]]) or out([[Home]])
from: [type=person] and in(#project)
exclude: "Templates" or /\.excalidraw/
```

### Dashboard recipes

````markdown
```graph-view
// all active projects and the people linked to them
from: #project and [status=active]
depth: 1
direction: out
group: #person => #3e9bf5
group: #project => #f5a524
```
````

````markdown
```graph-view
// whole vault without journal notes
from: all
exclude: "Journal" or "Templates"
depth: 0
orphans: false
labels: hover
```
````

## Plugin settings

*Settings → Embedded Graph View* has:

- **Scrolling over a graph:** whether scrolling can pan a graph you've clicked into, or never moves it.
- **Graph defaults:** vault-wide values for every display setting (height, labels, label size, label color, label background and its colors, arrows, node size, link thickness, fit padding), the forces (center force, repel force, link distance), plus depth, tags and orphans.

A graph uses the vault-wide value unless its own code block sets that key. Changes apply to open graphs right away. The ↺ button next to each setting returns it to the built-in default. The graph's ⚙ panel only writes values that differ from the vault-wide defaults, so changing a default later also changes every graph that doesn't override it.

## Privacy

To build a graph, the plugin reads the list of notes in your vault and Obsidian's cached links, tags and frontmatter for them. Everything stays on your device: the plugin makes no network requests. Besides its own settings file, the only file it writes is the note that contains a graph, when you change that graph's settings.

## Development

```bash
npm install
npm run build      # type-check + bundle to main.js
npm run dev        # rebuild on change
npm test           # unit tests for the config parser, query language and graph builder
```

To try a local build, copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/embedded-graph-view/`. Then turn the plugin on under *Settings → Community plugins*.

`dev/` holds a browser harness that runs the graph against a mocked Obsidian API and a fake vault, so you can work on the UI without Obsidian. Build it with `npm run harness`, serve the project folder (e.g. `python3 -m http.server`), and open `/dev/index.html`.

### Releasing

1. Update `minAppVersion` in `manifest.json` if the plugin now needs a newer Obsidian.
2. Run `npm version patch` (or `minor` / `major`). This updates `package.json`, `manifest.json` and `versions.json`, commits, and creates a tag without a `v` prefix.
3. Run `git push --follow-tags`. The *Release* workflow builds the plugin and creates a draft GitHub release with `main.js`, `manifest.json` and `styles.css`.
4. Add release notes and publish the draft.

## License

[MIT](LICENSE)
