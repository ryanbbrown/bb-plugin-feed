import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { FeedAnswer } from "./contract.js";

/** The Answer Panel plugin's `read` output: the thread's answer.md or answer.html, whichever was written last. */
const answerPanelReadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).passthrough(),
  z.object({ kind: z.literal("unchanged") }).passthrough(),
  z
    .object({
      kind: z.enum(["markdown", "html"]),
      version: z.string(),
      content: z.string(),
      baseUrl: z.string(),
      storageRootPath: z.string(),
      hostId: z.string(),
      done: z.array(z.string()),
    })
    .passthrough(),
]);

/**
 * The thread's answer file, or null when it has none or the Answer Panel plugin cannot read it.
 * When `known` is provided and its version matches, returns `known` without re-fetching content.
 */
export async function readAnswer(
  bb: BbPluginApi,
  threadId: string,
  known: FeedAnswer | null = null,
): Promise<FeedAnswer | null> {
  try {
    const result = await bb.sdk.plugins.callRpc({
      pluginId: "answer-panel",
      method: "read",
      input: { threadId, knownVersion: known?.version ?? null },
      outputSchema: answerPanelReadSchema,
    });
    if (result.kind === "unchanged") return known;
    if (result.kind !== "markdown" && result.kind !== "html") return null;
    return {
      kind: result.kind,
      version: result.version,
      content: result.content,
      baseUrl: result.baseUrl,
      storageRootPath: result.storageRootPath,
      hostId: result.hostId,
      done: result.done,
    };
  } catch {
    return null;
  }
}

const emptyObjectSchema = z.object({}).passthrough();

/** Marks one "For you" topic done in the Answer Panel plugin. */
export async function markAnswerDone(
  bb: BbPluginApi,
  threadId: string,
  heading: string,
): Promise<void> {
  await bb.sdk.plugins.callRpc({
    pluginId: "answer-panel",
    method: "markDone",
    input: { threadId, heading },
    outputSchema: emptyObjectSchema,
  });
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu,
    (match, entity: string) => {
      if (entity[0] === "#") {
        const code =
          entity[1] === "x" || entity[1] === "X"
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      return ENTITIES[entity.toLowerCase()] ?? match;
    },
  );
}

/** Trimmed text with runs of whitespace collapsed; the identity of a topic heading. */
function headingKey(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

interface Marker {
  tag: "h2" | "h3" | "hr" | "end";
  start: number;
  end: number;
  text: string;
}

/**
 * Removes "For you" topics whose headings are in `done` from HTML answer text.
 * When every "For you" topic is done, removes the "For you" heading as well.
 */
export function stripDoneTopics(html: string, done: readonly string[]): string {
  if (done.length === 0) return html;
  const hidden = new Set(done.map(headingKey).filter(Boolean));
  if (hidden.size === 0) return html;

  // Blank out comments and non-content elements so tags inside them do not count; offsets stay the same.
  const masked = html.replace(
    /<!--[\s\S]*?-->|<(style|script|template|noscript)\b[\s\S]*?<\/\1\s*>/giu,
    (match) => " ".repeat(match.length),
  );
  const markers: Marker[] = [];
  for (const match of masked.matchAll(
    /<(h[23])\b[^>]*>([\s\S]*?)<\/\1\s*>|<hr\b[^>]*>|<\/body\s*>/giu,
  )) {
    const start = match.index;
    const end = start + match[0].length;
    const tag = match[1]
      ? (match[1].toLowerCase() as "h2" | "h3")
      : /^<hr/iu.test(match[0])
        ? "hr"
        : "end";
    const text = match[2]
      ? headingKey(decodeEntities(match[2].replace(/<[^>]*>/gu, "")))
      : "";
    markers.push({ tag, start, end, text });
  }
  markers.push({ tag: "end", start: html.length, end: html.length, text: "" });

  const forYou = markers.findIndex(
    (marker) => marker.tag === "h2" && marker.text.toLowerCase() === "for you",
  );
  if (forYou < 0) return html;
  let sectionEnd = forYou + 1;
  while (markers[sectionEnd]!.tag !== "h2" && markers[sectionEnd]!.tag !== "end") {
    sectionEnd += 1;
  }
  const topics = markers
    .slice(forYou + 1, sectionEnd)
    .filter((marker) => marker.tag === "h3");
  if (topics.length === 0) return html;

  const hiddenIndices = topics
    .map((topic, index) => (hidden.has(topic.text) ? index : -1))
    .filter((index) => index >= 0);
  if (hiddenIndices.length === 0) return html;
  if (hiddenIndices.length === topics.length) {
    return (
      html.slice(0, markers[forYou]!.start) +
      html.slice(markers[sectionEnd]!.start)
    );
  }

  const hasNextH2 = markers[sectionEnd]!.tag === "h2";
  const lastBeforeEnd = sectionEnd > forYou + 1 ? markers[sectionEnd - 1]! : null;
  const trailingRule =
    hasNextH2 &&
    lastBeforeEnd?.tag === "hr" &&
    masked.slice(lastBeforeEnd.end, markers[sectionEnd]!.start).trim() === ""
      ? lastBeforeEnd
      : null;

  let result = html;
  for (let i = hiddenIndices.length - 1; i >= 0; i -= 1) {
    const index = hiddenIndices[i]!;
    const topicEnd =
      index < topics.length - 1
        ? topics[index + 1]!.start
        : (trailingRule ?? markers[sectionEnd]!).start;
    result = result.slice(0, topics[index]!.start) + result.slice(topicEnd);
  }
  return result;
}

/** Plain text of an HTML answer, for the summary call. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/giu, " ")
      .replace(/<!--[\s\S]*?-->/gu, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/giu, "\n")
      .replace(/<[^>]*>/gu, " "),
  )
    .replace(/[ \t]+/gu, " ")
    .replace(/\s*\n\s*/gu, "\n")
    .trim();
}

export function answerText(answer: FeedAnswer): string {
  return answer.kind === "html"
    ? htmlToText(stripDoneTopics(answer.content, answer.done))
    : answer.content;
}
