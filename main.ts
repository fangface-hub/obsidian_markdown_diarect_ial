import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import {
    App,
    MarkdownView,
    Notice,
    Plugin,
    PluginSettingTab,
    Setting,
    SettingDefinitionItem,
    TFile,
    editorLivePreviewField
} from "obsidian";

interface IALSettings {
  enableOnSave: boolean;
  allowId: boolean;
  allowClass: boolean;
  allowKeyValue: boolean;
}

interface ParsedIAL {
  id?: string;
  classes: string[];
  attrs: Array<{ key: string; value: string }>;
}

const IAL_ID_RE = /^#[A-Za-z][\w:-]*$/;
const IAL_CLASS_RE = /^\.[A-Za-z][\w:-]*$/;
const IAL_KEY_RE = /^[A-Za-z_][\w:.-]*$/;
const SAFE_NON_DATA_ATTRIBUTE_KEYS = new Set([
  "id",
  "class",
  "title",
  "lang",
  "dir",
  "role"
]);

function isSafeRenderableAttribute(key: string): boolean {
  const normalizedKey = key.toLowerCase();
  if (SAFE_NON_DATA_ATTRIBUTE_KEYS.has(normalizedKey)) {
    return true;
  }

  return /^data-[a-z0-9_.:-]+$/.test(normalizedKey)
    || /^aria-[a-z0-9_.:-]+$/.test(normalizedKey);
}

const DEFAULT_SETTINGS: IALSettings = {
  enableOnSave: true,
  allowId: true,
  allowClass: true,
  allowKeyValue: true
};

const SETTING_OPTIONS: Array<{ key: keyof IALSettings; name: string; desc: string }> = [
  { key: "enableOnSave", name: "Enable filter on save", desc: "Apply IAL item filters automatically when Markdown files are saved." },
  { key: "allowId", name: "Allow id (#id)", desc: "Keep Pandoc IAL id tokens." },
  { key: "allowClass", name: "Allow class (.class)", desc: "Keep Pandoc IAL class tokens." },
  { key: "allowKeyValue", name: "Allow key=value", desc: "Keep Pandoc IAL key/value tokens." }
];

function isNodeType<T extends Node>(node: Node, type: { new(): T }, name: "HTMLElement" | "HTMLParagraphElement" | "HTMLAnchorElement" | "Element"): node is T {
  const win = node.ownerDocument?.defaultView;
  return node instanceof type || (win !== null && win !== undefined && node instanceof win[name]);
}

function splitIALTokens(content: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];

    if (ch === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      current += ch;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote && /\s/.test(ch)) {
      if (current.trim().length > 0) {
        tokens.push(current.trim());
      }
      current = "";
      continue;
    }

    current += ch;
  }

  if (current.trim().length > 0) {
    tokens.push(current.trim());
  }

  return tokens;
}

function shouldKeepToken(token: string, settings: IALSettings): boolean {
  if (IAL_ID_RE.test(token)) {
    return settings.allowId;
  }

  if (IAL_CLASS_RE.test(token)) {
    return settings.allowClass;
  }

  if (token.includes("=")) {
    const eqIndex = token.indexOf("=");
    const key = token.slice(0, eqIndex).trim();
    if (!IAL_KEY_RE.test(key)) {
      return false;
    }
    return settings.allowKeyValue;
  }

  return false;
}

function isIALToken(token: string): boolean {
  if (IAL_ID_RE.test(token)) {
    return true;
  }

  if (IAL_CLASS_RE.test(token)) {
    return true;
  }

  const eqIndex = token.indexOf("=");
  if (eqIndex > 0) {
    const key = token.slice(0, eqIndex).trim();
    return IAL_KEY_RE.test(key);
  }

  return false;
}

function filterPandocIAL(text: string, settings: IALSettings): string {
  const ialPattern = /\{([^{}\n]+)\}/g;

  return text.replace(ialPattern, (fullMatch, rawContent: string) => {
    const trimmed = rawContent.trim();
    if (trimmed.length === 0) {
      return fullMatch;
    }

    const tokens = splitIALTokens(trimmed);
    if (tokens.length === 0) {
      return fullMatch;
    }

    const looksLikeIAL = tokens.some((token) => isIALToken(token));
    if (!looksLikeIAL) {
      return fullMatch;
    }

    const kept = tokens.filter((token) => shouldKeepToken(token, settings));
    if (kept.length === 0) {
      return "";
    }

    return `{${kept.join(" ")}}`;
  });
}

function unquote(value: string): string {
  if (value.length < 2) {
    return value;
  }

  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }

  return value;
}

function parseIAL(raw: string, settings: IALSettings): ParsedIAL {
  const parsed: ParsedIAL = {
    classes: [],
    attrs: []
  };

  const tokens = splitIALTokens(raw);
  for (const token of tokens) {
    if (IAL_ID_RE.test(token)) {
      if (settings.allowId) {
        const id = token.slice(1).trim();
        if (id.length > 0) {
          parsed.id = id;
        }
      }
      continue;
    }

    if (IAL_CLASS_RE.test(token)) {
      if (settings.allowClass) {
        const className = token.slice(1).trim();
        if (className.length > 0) {
          parsed.classes.push(className);
        }
      }
      continue;
    }

    const eqIndex = token.indexOf("=");
    if (eqIndex > 0) {
      if (settings.allowKeyValue) {
        const key = token.slice(0, eqIndex).trim();
        if (!IAL_KEY_RE.test(key)) {
          continue;
        }
        if (!isSafeRenderableAttribute(key)) {
          continue;
        }
        const value = unquote(token.slice(eqIndex + 1).trim());
        if (key.length > 0) {
          parsed.attrs.push({ key, value });
        }
      }
      continue;
    }
  }

  return parsed;
}

function hasRenderableIAL(parsed: ParsedIAL): boolean {
  return Boolean(parsed.id) || parsed.classes.length > 0 || parsed.attrs.length > 0;
}

function isEligibleBlockTarget(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase();
  return [
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "blockquote",
    "pre",
    "ul",
    "ol",
    "li",
    "table"
  ].includes(tag);
}

function applyIALToElement(target: HTMLElement, parsed: ParsedIAL): void {
  if (parsed.id && parsed.id.length > 0) {
    target.id = parsed.id;
  }

  for (const className of parsed.classes) {
    target.classList.add(className);
  }

  for (const attr of parsed.attrs) {
    if (attr.key.toLowerCase() === "id") {
      target.id = attr.value;
      continue;
    }

    if (attr.key.toLowerCase() === "class") {
      for (const cls of attr.value.split(/\s+/).filter(Boolean)) {
        target.classList.add(cls);
      }
      continue;
    }

    target.setAttribute(attr.key, attr.value);
  }
}

function findLastTextNode(root: HTMLElement): Text | null {
  const walker = root.doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let node = walker.nextNode();

  while (node) {
    const textNode = node as Text;
    if (textNode.nodeValue && textNode.nodeValue.length > 0) {
      last = textNode;
    }
    node = walker.nextNode();
  }

  return last;
}

function processTrailingIALOnElement(element: HTMLElement, settings: IALSettings): void {
  if (!isEligibleBlockTarget(element)) {
    return;
  }

  const lastText = findLastTextNode(element);
  if (!lastText?.nodeValue) {
    return;
  }

  const match = /\s*\{([^{}\n]+)\}\s*$/.exec(lastText.nodeValue);
  if (!match) {
    return;
  }

  const parsed = parseIAL(match[1].trim(), settings);
  if (!hasRenderableIAL(parsed)) {
    return;
  }

  applyIALToElement(element, parsed);
  const cleanedText = lastText.nodeValue.slice(0, match.index).replace(/\s+$/, "");
  lastText.nodeValue = cleanedText;

  // Obsidian uses data-heading for heading metadata in Reading View.
  // Keep it aligned with the visible text after removing trailing IAL.
  if (/^h[1-6]$/i.test(element.tagName) && element.hasAttribute("data-heading")) {
    const heading = element.getAttribute("data-heading") ?? "";
    const cleanedHeading = heading.replace(/\s*\{([^{}\n]+)\}\s*$/, "").trimEnd();
    element.setAttribute("data-heading", cleanedHeading);
  }
}

function parseLeadingIAL(text: string, settings: IALSettings): {
  parsed: ParsedIAL;
  matchText: string;
  rest: string;
} | null {
  const match = /^\s*\{([^{}\n]+)\}/.exec(text);
  if (!match) {
    return null;
  }

  const parsed = parseIAL(match[1].trim(), settings);
  if (!hasRenderableIAL(parsed)) {
    return null;
  }

  const matchText = match[0];
  const rest = text.slice(matchText.length);
  return { parsed, matchText, rest };
}

function processInlineIAL(root: HTMLElement, settings: IALSettings): void {
  const inlineTargets = root.querySelectorAll("a, img, span");
  inlineTargets.forEach((targetNode) => {
    if (!isNodeType(targetNode, HTMLElement, "HTMLElement")) {
      return;
    }

    const target = targetNode;
    if (target.closest("pre, code")) {
      return;
    }

    const next = target.nextSibling;
    if (!next || next.nodeType !== Node.TEXT_NODE) {
      return;
    }

    const textNode = next as Text;
    const value = textNode.nodeValue ?? "";
    if (!value) {
      return;
    }

    const parsedLeading = parseLeadingIAL(value, settings);
    if (!parsedLeading) {
      return;
    }

    applyIALToElement(target, parsedLeading.parsed);
    textNode.nodeValue = parsedLeading.rest;

    if ((textNode.nodeValue ?? "").length === 0) {
      textNode.remove();
    }
  });
}

function getParagraphTextOnly(paragraph: HTMLElement): string | null {
  const hasElementChildren = Array.from(paragraph.childNodes).some((node) => node.nodeType === Node.ELEMENT_NODE);
  if (hasElementChildren) {
    return null;
  }

  return paragraph.textContent?.trim() ?? "";
}

function processTableCaptions(root: HTMLElement, settings: IALSettings): void {
  const tables = root.querySelectorAll("table");
  tables.forEach((tableNode) => {
    if (!isNodeType(tableNode, HTMLElement, "HTMLElement")) {
      return;
    }

    const table = tableNode;
    if (table.querySelector(":scope > caption")) {
      return;
    }

    const candidates = [table.previousElementSibling, table.nextElementSibling];
    let captionParagraph: HTMLElement | null = null;
    let captionBody = "";

    for (const candidate of candidates) {
      if (!candidate || !isNodeType(candidate, HTMLParagraphElement, "HTMLParagraphElement")) {
        continue;
      }

      const paragraphText = getParagraphTextOnly(candidate);
      if (paragraphText === null) {
        continue;
      }

      const captionMatch = /^Table:\s*(.+)$/i.exec(paragraphText);
      if (!captionMatch) {
        continue;
      }

      captionParagraph = candidate;
      captionBody = captionMatch[1].trim();
      break;
    }

    if (!captionParagraph || captionBody.length === 0) {
      return;
    }

    let captionParsed: ParsedIAL | null = null;
    const trailingIAL = /\s*\{([^{}\n]+)\}\s*$/.exec(captionBody);
    if (trailingIAL) {
      const parsed = parseIAL(trailingIAL[1].trim(), settings);
      if (hasRenderableIAL(parsed)) {
        captionParsed = parsed;
      }
      captionBody = captionBody.slice(0, trailingIAL.index).trimEnd();
    }

    const captionEl = table.createEl("caption", { text: captionBody });
    if (captionParsed) {
      applyIALToElement(captionEl, captionParsed);
    }

    table.prepend(captionEl);
    captionParagraph.remove();
  });
}

function normalizeFencedDivIAL(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return trimmed.slice(1, -1).trim();
  }

  return trimmed;
}

function processFencedDivsInContainer(container: HTMLElement, settings: IALSettings): void {
  let current = container.firstElementChild;

  while (current) {
    const nextFromCurrent = current.nextElementSibling;
    if (!isNodeType(current, HTMLParagraphElement, "HTMLParagraphElement")) {
      current = nextFromCurrent;
      continue;
    }

    const openerText = getParagraphTextOnly(current);
    if (!openerText) {
      current = nextFromCurrent;
      continue;
    }

    const openerMatch = /^:::\s*(.*)$/.exec(openerText);
    if (!openerMatch) {
      current = nextFromCurrent;
      continue;
    }

    const openerTail = openerMatch[1].trim();
    if (!openerTail || openerTail === ":::") {
      current = nextFromCurrent;
      continue;
    }

    let end: Element | null = current.nextElementSibling;
    while (end) {
      if (isNodeType(end, HTMLParagraphElement, "HTMLParagraphElement")) {
        const endText = getParagraphTextOnly(end) ?? "";
        if (/^:::\s*$/.test(endText)) {
          break;
        }
      }
      end = end.nextElementSibling;
    }

    if (!end) {
      current = nextFromCurrent;
      continue;
    }

    const fencedDiv = container.createEl("div");
    const ialContent = normalizeFencedDivIAL(openerTail);
    if (ialContent.length > 0) {
      const parsed = parseIAL(ialContent, settings);
      if (hasRenderableIAL(parsed)) {
        applyIALToElement(fencedDiv, parsed);
      }
    }

    container.insertBefore(fencedDiv, current);

    let mover = current.nextSibling;
    while (mover && mover !== end) {
      const nextMover = mover.nextSibling;
      fencedDiv.appendChild(mover);
      mover = nextMover;
    }

    current.remove();
    end.remove();

    processFencedDivsInContainer(fencedDiv, settings);
    current = fencedDiv.nextElementSibling;
  }
}

function processFencedDivs(root: HTMLElement, settings: IALSettings): void {
  processFencedDivsInContainer(root, settings);
}

function processStandaloneIALParagraph(root: HTMLElement, settings: IALSettings): void {
  const paragraphs = root.querySelectorAll("p");
  paragraphs.forEach((paragraph) => {
    const text = paragraph.textContent?.trim() ?? "";
    const match = /^\{([^{}\n]+)\}$/.exec(text);
    if (!match) {
      return;
    }

    const parsed = parseIAL(match[1].trim(), settings);
    if (!hasRenderableIAL(parsed)) {
      paragraph.remove();
      return;
    }

    let target = paragraph.previousElementSibling;
    if (!target) {
      return;
    }

    // If previous sibling is an empty line wrapper, walk backward once more.
    if (target.tagName.toLowerCase() === "br") {
      target = target.previousElementSibling;
    }

    if (!target || !isNodeType(target, HTMLElement, "HTMLElement")) {
      return;
    }

    if (!isEligibleBlockTarget(target)) {
      return;
    }

    applyIALToElement(target, parsed);
    paragraph.remove();
  });
}

function applyPandocIALToRenderedDOM(root: HTMLElement, settings: IALSettings): void {
  processFencedDivs(root, settings);
  processTableCaptions(root, settings);

  const selectors = "h1, h2, h3, h4, h5, h6, p, li, blockquote, ul, ol, table, caption";
  root.querySelectorAll(selectors).forEach((node) => {
    if (isNodeType(node, HTMLElement, "HTMLElement")) {
      processTrailingIALOnElement(node, settings);
    }
  });

  processStandaloneIALParagraph(root, settings);
  processInlineIAL(root, settings);
}

function getRenderableId(parsed: ParsedIAL): string | null {
  if (parsed.id && parsed.id.length > 0) {
    return parsed.id;
  }

  for (const attr of parsed.attrs) {
    if (attr.key.toLowerCase() === "id" && attr.value.trim().length > 0) {
      return attr.value.trim();
    }
  }

  return null;
}

function getRenderableClasses(parsed: ParsedIAL): string[] {
  const classes: string[] = [...parsed.classes];

  for (const attr of parsed.attrs) {
    if (attr.key.toLowerCase() !== "class") {
      continue;
    }

    classes.push(...attr.value.split(/\s+/).filter(Boolean));
  }

  return [...new Set(classes)];
}

function getRenderableAttributes(parsed: ParsedIAL): Record<string, string> {
  const attrs: Record<string, string> = {};

  for (const attr of parsed.attrs) {
    const key = attr.key.trim();
    if (!key) {
      continue;
    }

    const lowerKey = key.toLowerCase();
    if (lowerKey === "id" || lowerKey === "class") {
      continue;
    }
    if (!isSafeRenderableAttribute(key)) {
      continue;
    }

    attrs[key] = attr.value;
  }

  return attrs;
}

function isLineInSelection(view: EditorView, lineFrom: number, lineTo: number): boolean {
  return view.state.selection.ranges.some((range) => {
    return range.from <= lineTo && range.to >= lineFrom;
  });
}

function buildLivePreviewIALDecorations(view: EditorView, settings: IALSettings): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();

  for (const range of view.visibleRanges) {
    let pos = range.from;
    while (pos <= range.to) {
      const line = view.state.doc.lineAt(pos);
      const match = /\s*\{([^{}\n]+)\}\s*$/.exec(line.text);
      if (match && match.index >= 0) {
        const parsed = parseIAL(match[1].trim(), settings);
        if (hasRenderableIAL(parsed)) {
          const resolvedId = getRenderableId(parsed);
          const resolvedClasses = getRenderableClasses(parsed);
          const lineAttributes: Record<string, string> = {
            "data-md-ial-id": "true",
            ...getRenderableAttributes(parsed)
          };

          if (resolvedId) {
            lineAttributes.id = resolvedId;
          }

          const lineDecorationSpec: {
            attributes: Record<string, string>;
            class?: string;
          } = {
            attributes: lineAttributes
          };

          if (resolvedClasses.length > 0) {
            lineDecorationSpec.class = resolvedClasses.join(" ");
          }

          builder.add(line.from, line.from, Decoration.line(lineDecorationSpec));

          // Keep IAL visible while the cursor/selection is on this line so it remains editable.
          if (!isLineInSelection(view, line.from, line.to)) {
            const hideFrom = line.from + match.index;
            builder.add(hideFrom, line.to, Decoration.replace({}));
          }
        }
      }

      if (line.to >= range.to) {
        break;
      }
      pos = line.to + 1;
    }
  }

  return builder.finish();
}

function buildLivePreviewIALDecorationsSafe(view: EditorView, settings: IALSettings): DecorationSet {
  try {
    return buildLivePreviewIALDecorations(view, settings);
  } catch (error) {
    console.error("markdown-dialect-ial: live preview decoration failed", error);
    return Decoration.none;
  }
}

export default class MarkdownDialectIALPlugin extends Plugin {
  settings: IALSettings = DEFAULT_SETTINGS;
  private processingFiles = new Set<string>();
  private restoreOpenLinkText: (() => void) | null = null;

  onload(): void {
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    await this.loadSettings();

    this.addSettingTab(new MarkdownDialectIALSettingTab(this.app, this));

    this.addCommand({
      id: "apply-ial-filters-active-file",
      name: "Apply IAL filters to active file",
      callback: async () => {
        const activeFile = this.app.workspace.getActiveFile();
        if (!(activeFile instanceof TFile) || activeFile.extension !== "md") {
          new Notice("No active Markdown file.");
          return;
        }

        const changed = await this.processFile(activeFile);
        new Notice(changed ? "IAL filters applied." : "No IAL changes were needed.");
      }
    });

    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (!(file instanceof TFile) || file.extension !== "md") {
        return;
      }

      if (!this.settings.enableOnSave) {
        return;
      }

      void this.processFile(file);
    }));

    const getCurrentSettings = (): IALSettings => this.settings;

    this.registerEditorExtension(ViewPlugin.fromClass(class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        const isLivePreview = Boolean(view.state.field(editorLivePreviewField, false));
        this.decorations = isLivePreview
          ? buildLivePreviewIALDecorationsSafe(view, getCurrentSettings())
          : Decoration.none;
      }

      update(update: ViewUpdate): void {
        const isLivePreview = Boolean(update.view.state.field(editorLivePreviewField, false));
        if (!isLivePreview) {
          if (this.decorations !== Decoration.none) {
            this.decorations = Decoration.none;
          }
          return;
        }

        const wasLivePreview = Boolean(update.startState.field(editorLivePreviewField, false));
        if (
          wasLivePreview !== isLivePreview
          || update.docChanged
          || update.viewportChanged
          || update.selectionSet
          || update.focusChanged
        ) {
          this.decorations = buildLivePreviewIALDecorationsSafe(update.view, getCurrentSettings());
        }
      }
    }, {
      decorations: (plugin) => plugin.decorations,
      eventHandlers: {
        mousedown: (event: MouseEvent): boolean => this.handleInDocumentHashLink(event),
        click: (event: MouseEvent): boolean => this.handleInDocumentHashLink(event)
      }
    }));

    this.registerMarkdownPostProcessor((element) => {
      applyPandocIALToRenderedDOM(element, this.settings);
      this.attachHashLinkHandlersToElement(element);
    });

    this.installHashLinkCaptureHandlers();
    this.patchOpenLinkTextForCustomIds();
  }

  onunload(): void {
    this.processingFiles.clear();
    this.restoreOpenLinkText?.();
    this.restoreOpenLinkText = null;
  }

  private async processFile(file: TFile): Promise<boolean> {
    if (this.processingFiles.has(file.path)) {
      return false;
    }

    const content = await this.app.vault.cachedRead(file);
    const filtered = filterPandocIAL(content, this.settings);

    if (filtered === content) {
      return false;
    }

    this.processingFiles.add(file.path);
    try {
      await this.app.vault.process(file, () => filtered);
      return true;
    } finally {
      this.processingFiles.delete(file.path);
    }
  }

  private async loadSettings(): Promise<void> {
    const loaded: unknown = await this.loadData();
    const loadedSettings = loaded && typeof loaded === "object"
      ? (loaded as Partial<IALSettings>)
      : {};
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...loadedSettings
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private installHashLinkCaptureHandlers(): void {
    const handler = (event: Event): void => {
      if (event instanceof MouseEvent) {
        this.handleInDocumentHashLink(event);
      }
    };

    const container = this.app.workspace.containerEl;
    container.addEventListener("pointerdown", handler, true);
    container.addEventListener("mousedown", handler, true);
    container.addEventListener("click", handler, true);

    this.register(() => {
      container.removeEventListener("pointerdown", handler, true);
      container.removeEventListener("mousedown", handler, true);
      container.removeEventListener("click", handler, true);
    });
  }

  private attachHashLinkHandlersToElement(root: HTMLElement): void {
    const links = root.querySelectorAll("a[href^='#'], a.internal-link[data-href^='#']");
    links.forEach((link) => {
      if (!isNodeType(link, HTMLAnchorElement, "HTMLAnchorElement")) {
        return;
      }

      const anchor = link;
      if (anchor.dataset.mdIalHashHandled === "true") {
        return;
      }

      const handler = (event: Event): void => {
        if (event instanceof MouseEvent) {
          this.handleInDocumentHashLink(event);
        }
      };

      anchor.addEventListener("mousedown", handler, true);
      anchor.addEventListener("click", handler, true);
      anchor.dataset.mdIalHashHandled = "true";

      this.register(() => {
        anchor.removeEventListener("mousedown", handler, true);
        anchor.removeEventListener("click", handler, true);
      });
    });
  }

  private handleInDocumentHashLink(event: MouseEvent): boolean {
    const anchor = this.findHashAnchorFromEvent(event);
    if (!anchor) {
      return false;
    }

    const rawHref = anchor.getAttribute("data-href") ?? anchor.getAttribute("href") ?? "";
    if (!rawHref.startsWith("#") || rawHref.length < 2) {
      return false;
    }

    const rawId = decodeURIComponent(rawHref.slice(1)).trim();
    if (!rawId) {
      return false;
    }

    const escapeCss = (value: string): string => {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
        return CSS.escape(value);
      }
      return value.replace(/([ !"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
    };

    const selector = `#${escapeCss(rawId)}`;
    const activeMarkdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const localRoot =
      anchor.closest<HTMLElement>(".markdown-source-view.mod-cm6") ??
      anchor.closest<HTMLElement>(".markdown-reading-view") ??
      anchor.closest<HTMLElement>(".workspace-leaf-content");

    const destination =
      localRoot?.querySelector<HTMLElement>(selector) ??
      activeMarkdownView?.containerEl.querySelector<HTMLElement>(selector) ??
      this.app.workspace.containerEl.querySelector<HTMLElement>(selector) ??
      activeDocument.getElementById(rawId);

    if (!destination) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const scrollContainer = destination.closest<HTMLElement>(".cm-scroller");
    if (scrollContainer) {
      const top = destination.offsetTop - 24;
      scrollContainer.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      return true;
    }

    destination.scrollIntoView({ block: "start", behavior: "smooth" });
    return true;
  }

  private patchOpenLinkTextForCustomIds(): void {
    const workspace = this.app.workspace as {
      openLinkText: (
        linktext: string,
        sourcePath: string,
        newLeaf?: unknown,
        openViewState?: unknown
      ) => Promise<void>;
    };

    const original = workspace.openLinkText.bind(this.app.workspace);
    workspace.openLinkText = async (
      linktext: string,
      sourcePath: string,
      newLeaf?: unknown,
      openViewState?: unknown
    ): Promise<void> => {
      const handled = await this.tryNavigateCustomHash(linktext, sourcePath);
      if (handled) {
        return;
      }

      await original(linktext, sourcePath, newLeaf, openViewState);
    };

    this.restoreOpenLinkText = () => {
      workspace.openLinkText = original;
    };
  }

  private async tryNavigateCustomHash(linktext: string, sourcePath: string): Promise<boolean> {
    const hashIndex = linktext.indexOf("#");
    if (hashIndex < 0) {
      return false;
    }

    const pathPart = linktext.slice(0, hashIndex).trim();
    const rawId = decodeURIComponent(linktext.slice(hashIndex + 1)).trim();
    if (!rawId) {
      return false;
    }

    let targetFile: TFile | null = null;
    if (!pathPart) {
      const active = this.app.workspace.getActiveFile();
      if (active instanceof TFile) {
        targetFile = active;
      }
    } else {
      const resolved = this.app.metadataCache.getFirstLinkpathDest(pathPart, sourcePath);
      if (resolved instanceof TFile) {
        targetFile = resolved;
      }
    }

    if (!targetFile) {
      return false;
    }

    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile || activeFile.path !== targetFile.path) {
      const leaf = this.app.workspace.getMostRecentLeaf() ?? this.app.workspace.getLeaf(false);
      await leaf.openFile(targetFile);
    }

    return this.scrollToIdInActiveView(rawId);
  }

  private async scrollToIdInActiveView(id: string): Promise<boolean> {
    const escapeCss = (value: string): string => {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
        return CSS.escape(value);
      }
      return value.replace(/([ !"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1");
    };

    const selector = `#${escapeCss(id)}`;
    for (let i = 0; i < 10; i += 1) {
      const activeMarkdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
      const destination =
        activeMarkdownView?.containerEl.querySelector<HTMLElement>(selector) ??
        this.app.workspace.containerEl.querySelector<HTMLElement>(selector) ??
        activeDocument.getElementById(id);

      if (destination) {
        const scrollContainer = destination.closest<HTMLElement>(".cm-scroller");
        if (scrollContainer) {
          const top = destination.offsetTop - 24;
          scrollContainer.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
        } else {
          destination.scrollIntoView({ block: "start", behavior: "smooth" });
        }
        return true;
      }

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 50);
      });
    }

    return false;
  }

  private findHashAnchorFromEvent(event: MouseEvent): HTMLAnchorElement | null {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const node of path) {
      if (!(node instanceof Node)) {
        continue;
      }

      if (isNodeType(node, HTMLAnchorElement, "HTMLAnchorElement")) {
        const href = node.getAttribute("data-href") ?? node.getAttribute("href") ?? "";
        if (href.startsWith("#")) {
          return node;
        }
      }

      if (!isNodeType(node, Element, "Element")) {
        continue;
      }

      const closest = node.closest<HTMLAnchorElement>("a[href^='#'], a.internal-link[data-href^='#']");
      if (closest) {
        return closest;
      }
    }

    const target = event.target;
    if (target instanceof Node && isNodeType(target, Element, "Element")) {
      return target.closest<HTMLAnchorElement>("a[href^='#'], a.internal-link[data-href^='#']");
    }

    return null;
  }
}

class MarkdownDialectIALSettingTab extends PluginSettingTab {
  plugin: MarkdownDialectIALPlugin;

  constructor(app: App, plugin: MarkdownDialectIALPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [{
      type: "group",
      heading: "Pandoc IAL",
      items: SETTING_OPTIONS.map(({ key, name, desc }) => ({
        name,
        description: desc,
        control: { type: "toggle", key, defaultValue: DEFAULT_SETTINGS[key] }
      }))
    }];
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Pandoc IAL").setHeading();

    for (const { key, name, desc } of SETTING_OPTIONS) {
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((toggle) => {
          toggle.setValue(this.plugin.settings[key]).onChange(async (value) => {
            this.plugin.settings[key] = value;
            await this.plugin.saveSettings();
          });
        });
    }
  }
}
