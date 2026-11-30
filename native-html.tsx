/** Renders an HTML answer as normal BB page content, with BB's own link components. Same as native-html.tsx in the Answer Panel plugin. */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Markdown, UrlLink, useBbNavigate, type ExperimentalLiveFileTarget } from "@get-bb/plugin-sdk/app";

/** Styles plain semantic HTML in BB's theme. The answer's own CSS comes after it and wins. */
const BASE_CSS = `
color:var(--foreground);font-size:14px;line-height:1.55;overflow-wrap:anywhere;
h1,h2,h3,h4{line-height:1.3;margin:1.2em 0 .5em;font-weight:600}
h1{font-size:1.35em}h2{font-size:1.15em}h3{font-size:1em}
>:first-child{margin-top:0}
p,ul,ol,table,pre{margin:.6em 0}
ul,ol{padding-left:1.4em}ul{list-style:disc}ol{list-style:decimal}li{margin:.25em 0}
hr{border:0;border-top:1px solid var(--border);margin:1.4em 0}
a{color:var(--primary);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
code{font-family:var(--font-mono,ui-monospace,monospace);font-size:.9em;background:var(--muted);border-radius:4px;padding:.1em .3em}
pre{background:var(--muted);border-radius:var(--radius,6px);padding:10px 12px;overflow:auto}
pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%!important;max-width:none!important;table-layout:auto!important;font-size:.95em}
th,td{border:1px solid var(--border);padding:4px 8px;text-align:left;vertical-align:top}
th,td,th :not(pre,pre *),td :not(pre,pre *){white-space:normal!important;overflow-wrap:break-word!important;word-break:normal!important}
.answer-pane-table-tight :is(th,td,th :not(pre,pre *),td :not(pre,pre *)){overflow-wrap:anywhere!important}
th,td{min-width:0!important;max-width:none!important}
th{background:var(--muted);font-weight:600}
.answer-pane-table{overflow-x:auto}
.answer-pane-resizable{position:relative}
.answer-pane-col-resize{position:absolute;top:0;right:-3px;width:6px;height:100%;cursor:col-resize;touch-action:none;user-select:none;z-index:1}
.answer-pane-col-resize:hover,.answer-pane-col-resize:active{background:var(--primary);opacity:.5}
blockquote{margin:.6em 0;padding-left:12px;border-left:3px solid var(--border);color:var(--muted-foreground)}
img,svg{max-width:100%}
b,strong{font-weight:600}
.answer-pane-file,.answer-pane-file *:not(svg,path){display:inline;margin:0;padding:0;font:inherit;color:inherit}
.answer-pane-topic{display:flex;align-items:baseline;gap:8px}
.answer-pane-topic-text{flex:1;min-width:0}
.answer-pane-done{flex:none;display:inline-flex;align-items:center;gap:4px;border:1px solid var(--border);border-radius:6px;padding:1px 8px;font-size:12px;font-weight:500;color:var(--muted-foreground);background:transparent;cursor:pointer}
.answer-pane-done:hover{color:var(--foreground);background:var(--muted)}
.answer-pane-hidden{display:none!important}
`;

const CHECK_ICON =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

/** Trimmed text with runs of whitespace collapsed; the identity of a topic heading. Same rule as the Answer Panel plugin. */
function headingKey(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isForYou(element: Element): boolean {
  return element.tagName === "H2" && headingKey(element.textContent ?? "").toLowerCase() === "for you";
}

interface ForYouSection {
  heading: Element;
  /** First element after the "For you" body: the <hr> before the next <h2>, the next <h2>, or null. */
  end: Element | null;
  /** The section divider <hr> to hide when the whole section hides. */
  rule: Element | null;
}

/** The "For you" <h2>, where its body ends, and its section divider <hr>. */
function forYouSection(container: HTMLElement): ForYouSection | null {
  const children = Array.from(container.children);
  const start = children.findIndex(isForYou);
  if (start < 0) return null;
  const nextH2Index = children.findIndex((child, index) => index > start && child.tagName === "H2");
  const nextH2 = nextH2Index >= 0 ? children[nextH2Index]! : null;
  const beforeNextH2 = nextH2Index > start + 1 ? children[nextH2Index - 1]! : null;
  const trailingRule = beforeNextH2?.tagName === "HR" ? beforeNextH2 : null;
  const before = children[start - 1];
  const leadingRule = nextH2 === null && before?.tagName === "HR" ? before : null;
  return {
    heading: children[start]!,
    end: trailingRule ?? nextH2,
    rule: trailingRule ?? leadingRule,
  };
}

/** The <h3> topic headings of the "For you" section: from <h2>For you</h2> to the next <h2>. */
function forYouHeadings(container: HTMLElement): HTMLElement[] {
  const children = Array.from(container.children);
  const start = children.findIndex(isForYou);
  if (start < 0) return [];
  const headings: HTMLElement[] = [];
  for (const child of children.slice(start + 1)) {
    if (child.tagName === "H2") break;
    if (child.tagName === "H3" && child instanceof HTMLElement) headings.push(child);
  }
  return headings;
}

/** Adds a Done button to each "For you" topic heading, and keeps the heading's key in `data-topic`. */
function addDoneButtons(container: HTMLElement, onDone: (key: string) => void): void {
  for (const heading of forYouHeadings(container)) {
    const key = headingKey(heading.textContent ?? "");
    if (key === "") continue;
    heading.dataset.topic = key;
    const text = document.createElement("span");
    text.className = "answer-pane-topic-text";
    text.append(...Array.from(heading.childNodes));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "answer-pane-done";
    button.title = "Mark as done";
    button.innerHTML = `${CHECK_ICON}Done`;
    button.addEventListener("click", () => onDone(key));
    heading.classList.add("answer-pane-topic");
    heading.append(text, button);
  }
}

const MIN_COLUMN_WIDTH = 40;

/** Column widths as fractions of the table width, by table header text, so that they stay when the agent rewrites the answer. */
type ColumnWidths = Map<string, number[]>;

function headerKey(row: HTMLTableRowElement): string {
  return Array.from(row.cells, (cell) => `${cell.colSpan}:${headingKey(cell.textContent ?? "")}`).join("|");
}

/** Gives the table fixed layout with a <colgroup> of widths in fractions of the table width, and returns its <col> elements. */
function setColumnWidths(table: HTMLTableElement, fractions: number[]): HTMLTableColElement[] {
  table.querySelectorAll("colgroup,col").forEach((element) => element.remove());
  const group = document.createElement("colgroup");
  const cols = fractions.map((fraction) => {
    const col = document.createElement("col");
    col.style.width = `${fraction * 100}%`;
    return col;
  });
  group.append(...cols);
  table.insertBefore(group, table.caption?.nextSibling ?? table.firstChild);
  table.style.setProperty("table-layout", "fixed", "important");
  return cols;
}

/** Current widths of the table's columns in pixels, measured from its first row. */
function measureColumns(row: HTMLTableRowElement): number[] {
  return Array.from(row.cells).flatMap((cell) => Array<number>(cell.colSpan).fill(cell.getBoundingClientRect().width / cell.colSpan));
}

/**
 * Puts each table in a horizontal scroll box and adds a drag handle between each two columns of its first row.
 * Dragging a handle moves width between the two columns beside it, so the table keeps the pane width.
 * Returns a function that stops watching the scroll boxes' widths.
 */
function makeColumnsResizable(container: HTMLElement, saved: ColumnWidths): () => void {
  // A collapsed card has no width, so the fit check runs again each time a scroll box gets a new width.
  const fit = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const table = target.firstElementChild;
      if (!(table instanceof HTMLTableElement) || target.clientWidth === 0) continue;
      table.classList.remove("answer-pane-table-tight");
      // Words break only between letters when the table cannot fit the pane otherwise.
      if (table.offsetWidth > target.clientWidth) table.classList.add("answer-pane-table-tight");
    }
  });
  for (const table of Array.from(container.querySelectorAll("table"))) {
    const header = table.rows[0];
    if (header === undefined || header.cells.length === 0) continue;
    const key = headerKey(header);
    const wrapper = document.createElement("div");
    wrapper.className = "answer-pane-table";
    table.replaceWith(wrapper);
    wrapper.append(table);
    fit.observe(wrapper);
    const cells = Array.from(header.cells);
    const count = cells.reduce((sum, cell) => sum + cell.colSpan, 0);
    const known = saved.get(key);
    if (known?.length === count) setColumnWidths(table, known);
    let column = 0;
    for (const cell of cells.slice(0, -1)) {
      column += cell.colSpan;
      const index = column - 1;
      const handle = document.createElement("span");
      handle.className = "answer-pane-col-resize";
      handle.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const widths = measureColumns(header);
        const total = widths.reduce((sum, width) => sum + width, 0);
        const fractions = widths.map((width) => width / total);
        const cols = setColumnWidths(table, fractions);
        const startX = event.clientX;
        const [left, right] = [widths[index]!, widths[index + 1]!];
        handle.setPointerCapture(event.pointerId);
        const onMove = (move: PointerEvent) => {
          const delta = Math.min(Math.max(move.clientX - startX, MIN_COLUMN_WIDTH - left), right - MIN_COLUMN_WIDTH);
          fractions[index] = (left + delta) / total;
          fractions[index + 1] = (right - delta) / total;
          cols[index]!.style.width = `${fractions[index] * 100}%`;
          cols[index + 1]!.style.width = `${fractions[index + 1] * 100}%`;
        };
        const onUp = () => {
          handle.removeEventListener("pointermove", onMove);
          handle.removeEventListener("pointerup", onUp);
          handle.removeEventListener("pointercancel", onUp);
          saved.set(key, [...fractions]);
        };
        handle.addEventListener("pointermove", onMove);
        handle.addEventListener("pointerup", onUp);
        handle.addEventListener("pointercancel", onUp);
      });
      cell.classList.add("answer-pane-resizable");
      cell.append(handle);
    }
  }
  return () => fit.disconnect();
}

const REMOVED_ELEMENTS = "script,iframe,frame,object,embed,base,meta,link,noscript,template,form";

/** Where a link in an answer points. */
type LinkTarget =
  | { kind: "url"; url: string }
  | { kind: "thread"; threadId: string }
  | { kind: "host-file"; path: string }
  | { kind: "storage-file"; path: string };

/**
 * Link forms: an http(s) URL, `thread:<id>` (also `@thread:<id>`), an absolute file path
 * on the thread's machine, or a path relative to the thread's storage folder.
 */
function resolveLink(href: string): LinkTarget | null {
  const value = href.trim();
  if (/^https?:\/\//i.test(value)) return { kind: "url", url: value };
  const thread = /^@?thread:(thr_[A-Za-z0-9_-]+)/.exec(value);
  if (thread) return { kind: "thread", threadId: thread[1]! };
  const local = value.replace(/^file:\/\//i, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(local)) return null;
  let path: string;
  try {
    path = decodeURI(local.split("#")[0]!);
  } catch {
    return null;
  }
  if (path === "") return null;
  if (path.startsWith("/")) return { kind: "host-file", path };
  if (path.split("/").includes("..")) return null;
  return { kind: "storage-file", path: path.replace(/^\.\//, "") };
}

interface Link {
  slot: HTMLElement;
  target: LinkTarget;
  html: string;
  title: string | null;
}

/** Parses the answer, removes active content, and returns the body, the CSS, and the links. */
function prepare(content: string, baseUrl: string): { body: HTMLElement; css: string; links: Omit<Link, "slot">[]; slots: HTMLElement[] } {
  const doc = new DOMParser().parseFromString(content, "text/html");
  const css = Array.from(doc.querySelectorAll("style"))
    .map((style) => style.textContent ?? "")
    .join("\n");
  doc.querySelectorAll("style").forEach((style) => style.remove());
  doc.querySelectorAll(REMOVED_ELEMENTS).forEach((element) => element.remove());
  const base = new URL(baseUrl, window.location.href);
  for (const element of Array.from(doc.body.querySelectorAll("*"))) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith("on") || /^\s*javascript:/i.test(value)) {
        element.removeAttribute(attribute.name);
      } else if (name === "src" && !/^(https?:|data:image\/)/i.test(value)) {
        element.setAttribute("src", new URL(value, base).href);
      }
    }
  }
  const links: Omit<Link, "slot">[] = [];
  const slots: HTMLElement[] = [];
  for (const anchor of Array.from(doc.body.querySelectorAll("a"))) {
    if (!(anchor instanceof HTMLAnchorElement)) continue;
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#")) continue;
    const target = resolveLink(href);
    const slot = doc.createElement("span");
    if (target === null) {
      slot.innerHTML = anchor.innerHTML;
    } else {
      links.push({ target, html: anchor.innerHTML, title: anchor.getAttribute("title") });
      slots.push(slot);
    }
    anchor.replaceWith(slot);
  }
  return { body: doc.body, css, links, slots };
}

/** Markdown link text: the link's plain text, with Markdown punctuation escaped. */
function markdownText(html: string): string {
  const element = document.createElement("span");
  element.innerHTML = html;
  const text = (element.textContent ?? "").replace(/\s+/g, " ").trim() || "link";
  return text.replace(/[\\`*_[\]<>]/g, (match) => `\\${match}`);
}

/**
 * A file link rendered by BB's chat Markdown, so that it has the chat's right-click menu.
 * A plain click opens the file in its default viewer, as in chat.
 */
function FileAnswerLink({
  html,
  target,
  absolutePath,
  threadId,
  storageRootPath,
}: {
  html: string;
  target: ExperimentalLiveFileTarget;
  absolutePath: string;
  threadId: string;
  storageRootPath: string;
}): ReactNode {
  const navigate = useBbNavigate();
  return (
    <span
      className="answer-pane-file"
      // Inside a plugin, the Markdown link's own click does not open the file.
      onClickCapture={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        // React also delivers clicks from the link's context menu, which BB renders in a portal.
        if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        navigate.experimental_openFilePreview({ target, location: null });
      }}
    >
      <Markdown
        content={`[${markdownText(html)}](<${absolutePath}>)`}
        experimental_document={{
          threadId,
          rootPath: storageRootPath,
          target: { kind: "thread-storage", threadId, path: "answer.html" },
        }}
      />
    </span>
  );
}

function AnswerLink({
  link,
  threadId,
  hostId,
  storageRootPath,
}: {
  link: Link;
  threadId: string;
  hostId: string;
  storageRootPath: string;
}): ReactNode {
  const navigate = useBbNavigate();
  const children = <span dangerouslySetInnerHTML={{ __html: link.html }} />;
  const title = link.title ?? undefined;
  switch (link.target.kind) {
    case "url":
      return (
        <UrlLink href={link.target.url} title={title}>
          {children}
        </UrlLink>
      );
    case "host-file":
      return (
        <FileAnswerLink
          html={link.html}
          target={{ kind: "host", hostId, path: link.target.path }}
          absolutePath={link.target.path}
          threadId={threadId}
          storageRootPath={storageRootPath}
        />
      );
    case "storage-file":
      return (
        <FileAnswerLink
          html={link.html}
          target={{ kind: "thread-storage", threadId, path: link.target.path }}
          absolutePath={`${storageRootPath}/${link.target.path}`}
          threadId={threadId}
          storageRootPath={storageRootPath}
        />
      );
    case "thread": {
      const target = link.target.threadId;
      return (
        <a
          href="#"
          title={title}
          onClick={(event) => {
            event.preventDefault();
            navigate.toThread(target);
          }}
        >
          {children}
        </a>
      );
    }
  }
}

export function NativeHtml({
  content,
  baseUrl,
  threadId,
  hostId,
  storageRootPath,
  hiddenTopics,
  onDone,
}: {
  content: string;
  baseUrl: string;
  threadId: string;
  hostId: string;
  storageRootPath: string;
  /** Keys of "For you" topics to hide. */
  hiddenTopics: ReadonlySet<string>;
  onDone: (key: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [links, setLinks] = useState<Link[]>([]);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const columnWidths = useRef<ColumnWidths>(new Map());

  useLayoutEffect(() => {
    const container = root.current;
    if (container === null) return;
    const { body, css, links: found, slots } = prepare(content, baseUrl);
    const style = document.createElement("style");
    // Nesting keeps the base styles and the answer's CSS inside the pane.
    style.textContent = `.answer-pane-html{${BASE_CSS}}\n.answer-pane-html{${css}}`;
    container.replaceChildren(style, ...Array.from(body.childNodes));
    addDoneButtons(container, (key) => onDoneRef.current(key));
    const stopFit = makeColumnsResizable(container, columnWidths.current);
    setLinks(found.map((link, index) => ({ ...link, slot: slots[index]! })));
    return stopFit;
  }, [content, baseUrl]);

  // A topic is its <h3> and the elements after it up to the next <h3> or the end of the "For you" section.
  // When every topic is hidden, the "For you" <h2> and its section divider <hr> hide too.
  useLayoutEffect(() => {
    const container = root.current;
    if (container === null) return;
    const section = forYouSection(container);
    if (section === null) return;
    const headings = forYouHeadings(container);
    const visible = headings.map((heading) => !hiddenTopics.has(heading.dataset.topic ?? ""));
    const lastVisible = visible.lastIndexOf(true);
    const allHidden = headings.length > 0 && lastVisible < 0;

    for (let i = 0; i < headings.length; i++) {
      const heading = headings[i]!;
      const hide = !visible[i];
      const stop: Node | null = headings[i + 1] ?? section.end;
      const elements: Element[] = [];
      for (let node: Node | null = heading; node !== null && node !== stop; node = node.nextSibling) {
        if (node instanceof Element) elements.push(node);
      }
      for (const element of elements) {
        element.classList.toggle("answer-pane-hidden", hide);
      }
      if (!hide && i === lastVisible && i < headings.length - 1) {
        const last = elements[elements.length - 1];
        if (last?.tagName === "HR") last.classList.add("answer-pane-hidden");
      }
    }
    for (
      let node: Node | null = section.heading;
      node !== null && node !== (headings[0] ?? section.end);
      node = node.nextSibling
    ) {
      if (node instanceof Element) node.classList.toggle("answer-pane-hidden", allHidden);
    }
    section.rule?.classList.toggle("answer-pane-hidden", allHidden);
  }, [content, baseUrl, hiddenTopics]);

  // In-page links (#id) scroll inside the pane and leave BB's URL alone.
  useLayoutEffect(() => {
    const container = root.current;
    if (container === null) return;
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href^='#']") : null;
      if (anchor === null || !container.contains(anchor)) return;
      event.preventDefault();
      const id = decodeURIComponent(anchor.getAttribute("href")!.slice(1));
      container.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
    };
    container.addEventListener("click", onClick);
    return () => container.removeEventListener("click", onClick);
  }, []);

  return (
    <>
      <div ref={root} className="answer-pane-html" />
      {links.map((link, index) =>
        createPortal(<AnswerLink link={link} threadId={threadId} hostId={hostId} storageRootPath={storageRootPath} />, link.slot, String(index)),
      )}
    </>
  );
}
