import {
  makeResizable,
  MorphicBlocks,
  type MorphicPresetDefinition,
  type MorphicRejectedValue,
} from "morphic-blocks";
import { define, pick, standard as standardBlocks } from "@morphicblocks/blocks";
import { go, javascript, python, rust } from "@morphicblocks/languages";
import { standard } from "@morphicblocks/themes";
import definitions from "./definitions.json";
import { behaviors } from "./behaviors";
import "./style.css";

// Open the sandbox with ?rtl to try a right to left page and workspace.
const RTL = new URLSearchParams(location.search).has("rtl");
if (RTL) document.documentElement.dir = "rtl";
// ?touch=off and ?keyboard=off turn the toolbox's touch dragging and
// keyboard use off, to compare with the defaults; ?tabs shows the categories
// as tabs, ?scrollbar keeps the toolbox's scrollbar.
const query = new URLSearchParams(location.search);

// The JSON import goes to the engine as is; mount() validates it. The Arabic
// test block and the preset that shows its concept text in the codespace only
// appear in the right to left sandbox.
const own = RTL
  ? definitions
  : {
      ...definitions,
      blocks: definitions.blocks.filter((block) => block.identifier !== "rtl_test"),
      presets: definitions.presets?.filter((preset) => preset.name !== "arabic-preset"),
    };
// Three standard blocks from @morphicblocks/blocks next to the sandbox's own,
// written by the packaged languages: the three the sandbox has as elements,
// and Rust as a new one. definitions.json adds their concept text and tile
// elements; the sandbox's own `code` settings win over the languages'.
const { definitions: format, behaviors: allBehaviors } = define(
  { blocks: pick(standardBlocks, ["if_else", "while", "math_random"]), languages: { python, javascript, go, rust } },
  own,
  behaviors,
);
const presets = format.presets ?? [];

// Enable drag-to-resize dividers between the panes.
const RESIZABLE_PANES = true;

// Auto-discover mode CSS files by filename
const modeStyles = import.meta.glob("./modes/*.css", {
  eager: true,
  query: "?url",
});

// ── DOM ────────────────────────────────────────────────

const toolboxPanel = document.getElementById("toolbox-panel")!;
const codeEditorContainer = document.getElementById("code-editor")!;
const workspacePane = document.getElementById("workspace-pane")!;
const codespacePane = document.getElementById("codespace-pane")!;
const previewPane = document.getElementById("preview-pane")!;
const outputPanel = document.getElementById("output-panel")!;
const gutterToolbox = document.getElementById("gutter-toolbox")!;
const gutterCodespace = document.getElementById("gutter-codespace")!;
const gutterPreview = document.getElementById("gutter-preview")!;
const gutterOutput = document.getElementById("gutter-output")!;
const outputEl = document.getElementById("output")!;
// Every view in the definitions' `views` has a pane here; a preset shows the
// ones it names. Read only codespaces take the preview colours.
// The views by name, and the page part each one sits in (its id prefix).
const viewParts: Record<string, string> = {
  "editor-pane": "workspace",
  "text-pane": "codespace",
  "read-pane": "preview",
  "text2-pane": "code2",
  "read2-pane": "second",
  "mirror-pane": "mirror1",
  "mirror-read-pane": "mirror2",
};
const viewNames = Object.keys(viewParts);
const readOnlyTextViews = new Set(["read-pane", "read2-pane"]);
const textViews = ["text-pane", "read-pane", "text2-pane", "read2-pane"];
const byId = (id: string) => document.getElementById(id)!;
const viewContainers = Object.fromEntries(viewNames.map((name) => [name, byId(`${viewParts[name]}-container`)]));
const viewToolbars = Object.fromEntries(viewNames.map((name) => [name, byId(`${viewParts[name]}-toolbar`)]));
const themeOf = (name: string, theme: ThemeName) =>
  readOnlyTextViews.has(name) ? previewThemeFor(theme) : editorThemeFor(theme);
const modeButtonsContainer = document.getElementById("mode-buttons")!;
const runBtn = document.getElementById("run-btn")!;
const codeBtn = document.getElementById("code-btn")!;
const clearBtn = document.getElementById("clear-btn")!;
const themeSelect = document.getElementById("theme-select") as HTMLSelectElement;

// ── Theme ──────────────────────────────────────────────

type ThemeName = "dark" | "creme" | "light";

const THEME_STORAGE_KEY = "morphic-sandbox-theme";

// Open the sandbox with ?packaged-themes to try @morphicblocks/themes in the text views.
const PACKAGED_THEMES = query.has("packaged-themes");

const editorThemeFor = (name: ThemeName) => {
  if (PACKAGED_THEMES) return name === "dark" ? standard.dark : standard.light;
  if (name === "dark") {
    return {
      background: "#0f1117",
      foreground: "#d4d4d4",
      gutterBackground: "#0f1117",
      gutterForeground: "#5d677a",
      selectionBackground: "#264f78",
      dropIndicator: "#55bdcb",
    };
  }
  if (name === "light") {
    return {
      background: "#ffffff",
      foreground: "#000000",
      gutterBackground: "#e5e5e5",
      gutterForeground: "#666666",
      selectionBackground: "#55bdcb",
      dropIndicator: "#00509b",
    };
  }
  return {
    background: "#f5efdc",
    foreground: "#3d3a30",
    gutterBackground: "#f5efdc",
    gutterForeground: "#a59c80",
    selectionBackground: "#e0d9c2",
    dropIndicator: "#8a6d3b",
  };
};

const previewThemeFor = (name: ThemeName) => {
  if (PACKAGED_THEMES) return name === "dark" ? standard.dark : standard.light;
  if (name === "dark") {
    return {
      background: "#161a24",
      foreground: "#bfc7d9",
      gutterBackground: "#161a24",
      gutterForeground: "#5d677a",
      selectionBackground: "#264f78",
    };
  }
  if (name === "light") {
    return {
      background: "#ffffff",
      foreground: "#000000",
      gutterBackground: "#e5e5e5",
      gutterForeground: "#666666",
      selectionBackground: "#55bdcb",
    };
  }
  return {
    background: "#ebe5d2",
    foreground: "#3d3a30",
    gutterBackground: "#ebe5d2",
    gutterForeground: "#a59c80",
    selectionBackground: "#e0d9c2",
  };
};

function readInitialTheme(): ThemeName {
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  if (stored === "dark" || stored === "creme") return stored;
  return "light";
}

let currentTheme: ThemeName = readInitialTheme();

function applyTheme(theme: ThemeName, syncEditors: boolean): void {
  currentTheme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  themeSelect.value = theme;
  if (syncEditors) {
    engine.setCodeEditorTheme(editorThemeFor(theme));
    for (const name of textViews) engine.setViewTheme(name, themeOf(name, theme));
  }
  localStorage.setItem(THEME_STORAGE_KEY, theme);
}

applyTheme(currentTheme, false);

// How the text views show groups of blocks; the classes come from the
// framework, the looks are the examples from the docs.
const groupsSelect = document.getElementById("groups-select") as HTMLSelectElement;
groupsSelect.addEventListener("change", () => {
  document.documentElement.dataset.groups = groupsSelect.value;
});

themeSelect.addEventListener("change", () => {
  applyTheme(themeSelect.value as ThemeName, true);
});

// ── Engine Setup ───────────────────────────────────────

const engine = new MorphicBlocks(format, allBehaviors);

// The "info" element (custom) on tiles: a button that tells what the block does.
function infoButton(content: string): HTMLElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tile-info";
  button.textContent = "i";
  button.title = content;
  button.setAttribute("aria-label", `About this block: ${content}`);
  button.addEventListener("click", () => window.alert(content));
  return button;
}

// Remembered codespace width (px) from a divider drag; re-applied across
// presets since a preset switch otherwise resets the codespace flex.
// Declared before mount() because onPresetApplied fires during mount.
let codespaceBasisPx: number | null = null;

const mounted = engine.mount({
  containers: viewContainers,
  toolboxContainer: toolboxPanel,
  codeEditorContainer,
  toolbars: viewToolbars,
  editorTheme: editorThemeFor(currentTheme),
  themes: Object.fromEntries([...readOnlyTextViews].map((name) => [name, previewThemeFor(currentTheme)])),
  preset: presets[0]?.name,
  onPresetApplied: handlePresetApplied,
  onValueRejected: showRejectedValue,
  modesFolder: modeStyles,
  toolbox: {
    touch: query.get("touch") !== "off",
    keyboard: query.get("keyboard") !== "off",
    layout: query.has("tabs") ? "tabs" : "stacked",
    scrollbar: query.has("scrollbar"),
    // Screen readers name tiles after the hidden "spoken" element where a block has one.
    label: "spoken",
    custom: { info: infoButton },
  },
  blockly: {
    rtl: RTL,
    scrollbars: true,
    trashcan: true,
    zoom: {
      controls: true,
      wheel: true,
      startScale: 1.0,
      maxScale: 3,
      minScale: 0.3,
      scaleSpeed: 1.2,
    },
    grid: {
      spacing: 20,
      length: 3,
      colour: "#2a3345",
      snap: true,
    },
  },
});


// ── Typed values ───────────────────────────────────────
// The framework says why a typed value was not taken; the words are the app's.

function showRejectedValue(rejected: MorphicRejectedValue): void {
  const notice = document.getElementById("value-notice") ?? document.body.appendChild(document.createElement("div"));
  notice.id = "value-notice";
  notice.setAttribute("role", "status");
  notice.textContent = {
    "unknown-name": `There is no "${rejected.name}" here yet. Create it first.`,
    "no-block": `No block writes "${rejected.text}".`,
    "wrong-slot": `"${rejected.text}" does not fit this slot.`,
  }[rejected.reason];
  notice.hidden = false;
  window.clearTimeout(Number(notice.dataset.timer));
  notice.dataset.timer = String(window.setTimeout(() => (notice.hidden = true), 4000));
}

// ── Preset Buttons ─────────────────────────────────────

function handlePresetApplied(preset: MorphicPresetDefinition): void {
  const shown = (name: string) => name in preset.views;
  const showWorkspace = shown("editor-pane");
  const showCodespace = shown("text-pane");
  const showPreview = shown("read-pane");
  workspacePane.style.display = showWorkspace ? "" : "none";
  codespacePane.style.display = showCodespace ? "" : "none";
  codespacePane.style.flex =
    showCodespace && !showWorkspace
      ? "1 1 0"
      : codespaceBasisPx != null
        ? `0 0 ${codespaceBasisPx}px`
        : "";
  previewPane.style.display = showPreview ? "" : "none";
  for (const name of ["text2-pane", "read2-pane", "mirror-pane", "mirror-read-pane"]) {
    byId(`${viewParts[name]}-pane`).style.display = shown(name) ? "" : "none";
  }

  if (RESIZABLE_PANES) {
    gutterCodespace.hidden = !(showWorkspace && showCodespace);
    gutterPreview.hidden = !(showPreview && (showWorkspace || showCodespace));
  }

  updateActiveButton();
}

function updateActiveButton(): void {
  const buttons = modeButtonsContainer.querySelectorAll<HTMLButtonElement>("button");
  buttons.forEach((b) =>
    b.classList.toggle("active", b.dataset.preset === engine.getActivePreset()?.name),
  );
}

modeButtonsContainer.innerHTML = "";
presets.forEach((preset) => {
  const btn = document.createElement("button");
  btn.textContent = preset.label ?? preset.name;
  btn.dataset.preset = preset.name;
  btn.addEventListener("click", () => engine.applyPreset(preset.name));
  modeButtonsContainer.appendChild(btn);
});

updateActiveButton();

// ── Tile elements and block font (to try setModeElements and refresh) ──

const tileElementsList = document.getElementById("tile-elements-list")!;
const toolboxModeName = (): string | undefined => engine.getActivePreset()?.toolbox;

function renderTileElements(): void {
  const mode = definitions.modes?.find((m) => m.name === toolboxModeName());
  if (!mode) return;
  const shown = new Set(tileElementsShown.get(mode.name) ?? mode.elements);
  tileElementsList.innerHTML = "";
  for (const name of Object.keys(definitions.elementTypes ?? {})) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = shown.has(name);
    box.addEventListener("change", () => {
      const checked = Array.from(tileElementsList.querySelectorAll<HTMLInputElement>("input:checked"))
        .map((input) => input.value);
      try {
        engine.setModeElements(mode.name, checked);
        tileElementsShown.set(mode.name, checked);
      } catch (error) {
        box.checked = !box.checked;
        console.warn(error);
      }
    });
    box.value = name;
    label.append(box, name);
    tileElementsList.appendChild(label);
  }
}

const tileElementsShown = new Map<string, string[]>();
modeButtonsContainer.addEventListener("click", renderTileElements);
renderTileElements();

// Block font size in points; null keeps the size the mode CSS sets.
let blockFontPt: number | null = null;
const blockFontStyle = document.head.appendChild(document.createElement("style"));

function changeBlockFont(stepPt: number): void {
  // Blockly's own size is 11pt; stay within sizes people really use.
  blockFontPt = Math.min(16, Math.max(8, (blockFontPt ?? 11) + stepPt));
  blockFontStyle.textContent = `.blocklyText { font-size: ${blockFontPt}pt !important; }`;
  engine.refresh();
}

document.getElementById("font-smaller")!.addEventListener("click", () => changeBlockFont(-1));
document.getElementById("font-bigger")!.addEventListener("click", () => changeBlockFont(1));

// Draggable pane dividers (opt-in). The toolbox and output gutters are always
// present; the codespace/preview gutters are toggled per preset above.
if (RESIZABLE_PANES) {
  gutterToolbox.hidden = false;
  gutterOutput.hidden = false;
  makeResizable(gutterToolbox, { target: toolboxPanel, axis: "x", min: 160 });
  makeResizable(gutterCodespace, {
    target: codespacePane,
    axis: "x",
    min: 200,
    invert: true,
    onResize: (size) => {
      codespaceBasisPx = size;
    },
  });
  makeResizable(gutterPreview, { target: previewPane, axis: "x", min: 180, invert: true });
  makeResizable(gutterOutput, { target: outputPanel, axis: "y", min: 80, invert: true });
}

// ── Side panel: the generated code, the program as text, or nothing ──

const textBtn = byId("text-btn");
const textPanel = byId("text-panel");
const textElement = byId("text-element") as HTMLSelectElement;
const textInput = byId("text-input") as HTMLTextAreaElement;
const textError = byId("text-error");
const codeElements = Object.entries(format.elementTypes ?? {})
  .filter(([, type]) => (typeof type === "string" ? type : type.type) === "code")
  .map(([name]) => name);
for (const name of codeElements) textElement.add(new Option(name, name));

let sidePanel: "code" | "text" | null = null;
// Text someone has typed stays until it is loaded or the panel is opened again.
let textEdited = false;
const writeProgramText = (): void => {
  textInput.value = engine.generateText(textElement.value);
  textError.textContent = "";
  textEdited = false;
};
const showSidePanel = (panel: typeof sidePanel): void => {
  sidePanel = panel;
  if (panel === "code") engine.showCodeEditor();
  else if (engine.isCodeEditorVisible()) engine.hideCodeEditor();
  codeEditorContainer.classList.toggle("visible", panel === "code");
  textPanel.classList.toggle("visible", panel === "text");
  for (const [button, name] of [[codeBtn, "code"], [textBtn, "text"]] as const) {
    button.classList.toggle("active", panel === name);
    button.setAttribute("aria-pressed", String(panel === name));
  }
  if (panel === "text") writeProgramText();
};
codeBtn.addEventListener("click", () => showSidePanel(sidePanel === "code" ? null : "code"));
textBtn.addEventListener("click", () => showSidePanel(sidePanel === "text" ? null : "text"));

// Text to blocks: change the text and load it back. A line that fits no block
// is reported and nothing changes.
textElement.addEventListener("change", writeProgramText);
textInput.addEventListener("input", () => {
  textEdited = true;
});
byId("text-load").addEventListener("click", () => {
  const result = engine.loadText(textInput.value, { element: textElement.value });
  if (result.ok) writeProgramText();
  else textError.textContent = `Line ${result.line}: ${result.message}`;
});
// The open panel follows the blocks, as long as nobody has typed in it.
void mounted.then(() =>
  engine.getWorkspace()?.addChangeListener((event) => {
    if (sidePanel === "text" && !textEdited && !event.isUiEvent) writeProgramText();
  }),
);

// ── Code Execution ─────────────────────────────────────

runBtn.addEventListener("click", () => {
  const { output, error } = engine.runJavaScript();
  const logs = output.map((line) =>
    line.level === "log" ? line.text : `[${line.level}] ${line.text}`,
  );
  if (error) {
    outputEl.textContent =
      logs.join("\n") + (logs.length ? "\n" : "") + `Error: ${error.message}`;
    outputEl.style.color = "#e74c3c";
  } else {
    outputEl.textContent = logs.length > 0 ? logs.join("\n") : "(no output)";
    outputEl.style.color = "";
  }
});

clearBtn.addEventListener("click", () => {
  outputEl.textContent = "";
  outputEl.style.color = "";
});
