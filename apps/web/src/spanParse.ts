import type { SpanRow } from "./types";
import { parseJson, tryParse } from "./format";

export function spanAttrs(span: SpanRow): Record<string, unknown> {
  return parseJson<Record<string, unknown>>(span.attributes_json, {});
}

export function spanEvents(span: SpanRow): Array<{
  name?: string;
  timeUnixNano?: number;
  attributes?: Record<string, unknown>;
}> {
  return parseJson(span.events_json, []);
}

export interface ChatMessage {
  role: string;
  content: string;
}

function collectMessages(
  attrs: Record<string, unknown>,
  prefix: string
): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < 40; i++) {
    const role = attrs[`${prefix}.${i}.message.role`] ?? attrs[`${prefix}.${i}.role`];
    const content =
      attrs[`${prefix}.${i}.message.content`] ?? attrs[`${prefix}.${i}.content`];
    if (role == null && content == null) {
      if (i > 0) break;
      continue;
    }
    out.push({
      role: String(role ?? "message"),
      content: String(content ?? ""),
    });
  }
  return out;
}

/** Parse GenAI / OpenInference message blobs stored as JSON strings or arrays. */
function parseMessageBlob(raw: unknown, fallbackRole: string): ChatMessage[] {
  const parsed = tryParse(raw);
  if (parsed == null) return [];

  const toMsg = (item: unknown, i: number): ChatMessage | null => {
    if (item == null) return null;
    if (typeof item === "string") {
      return { role: fallbackRole, content: item };
    }
    if (typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const role = obj.role ?? obj["message.role"] ?? fallbackRole;
      let content = obj.content ?? obj["message.content"] ?? obj.text ?? obj.value;
      if (content != null && typeof content !== "string") {
        try {
          content = JSON.stringify(content);
        } catch {
          content = String(content);
        }
      }
      if (content == null && obj.message && typeof obj.message === "object") {
        const msg = obj.message as Record<string, unknown>;
        return {
          role: String(msg.role ?? role),
          content: String(msg.content ?? ""),
        };
      }
      return {
        role: String(role),
        content: content != null ? String(content) : prettyFallback(obj),
      };
    }
    return { role: fallbackRole, content: String(item) };
  };

  if (Array.isArray(parsed)) {
    return parsed
      .map((item, i) => toMsg(item, i))
      .filter((m): m is ChatMessage => m != null);
  }
  if (typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    // Some exporters nest under `.messages`
    if (Array.isArray(obj.messages)) {
      return parseMessageBlob(obj.messages, fallbackRole);
    }
    const single = toMsg(obj, 0);
    return single ? [single] : [];
  }
  if (typeof parsed === "string" && parsed.trim()) {
    return [{ role: fallbackRole, content: parsed }];
  }
  return [];
}

function prettyFallback(obj: Record<string, unknown>): string {
  try {
    return JSON.stringify(obj, null, 2);
  } catch {
    return String(obj);
  }
}

function formatPayloadContent(raw: unknown): string {
  if (raw == null) return "";
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        return raw;
      }
    }
    return raw;
  }
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

export function extractMessages(span: SpanRow): { input: ChatMessage[]; output: ChatMessage[] } {
  const attrs = spanAttrs(span);
  const input = [
    ...collectMessages(attrs, "llm.input_messages"),
    ...collectMessages(attrs, "gen_ai.prompt"),
    ...parseMessageBlob(attrs["gen_ai.input.messages"], "input"),
    ...parseMessageBlob(attrs["gen_ai.prompt"], "input"),
  ];
  const output = [
    ...collectMessages(attrs, "llm.output_messages"),
    ...collectMessages(attrs, "gen_ai.completion"),
    ...parseMessageBlob(attrs["gen_ai.output.messages"], "output"),
    ...parseMessageBlob(attrs["gen_ai.completion"], "output"),
  ];

  // Deduplicate identical role+content pairs (numbered keys + blob overlap).
  const dedupe = (msgs: ChatMessage[]): ChatMessage[] => {
    const seen = new Set<string>();
    const out: ChatMessage[] = [];
    for (const m of msgs) {
      const key = `${m.role}\0${m.content}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ role: m.role, content: formatPayloadContent(m.content) });
    }
    return out;
  };

  const inputDeduped = dedupe(input);
  const outputDeduped = dedupe(output);

  // Fall back to previews / input.value only when no structured messages exist.
  // Callers must NOT also append input_preview / output_preview (avoids duplicates).
  if (inputDeduped.length === 0 && span.input_preview) {
    inputDeduped.push({ role: "input", content: formatPayloadContent(span.input_preview) });
  } else if (inputDeduped.length === 0 && attrs["input.value"] != null) {
    inputDeduped.push({
      role: "input",
      content: formatPayloadContent(attrs["input.value"]),
    });
  }

  if (outputDeduped.length === 0 && span.output_preview) {
    outputDeduped.push({
      role: "output",
      content: formatPayloadContent(span.output_preview),
    });
  } else if (outputDeduped.length === 0 && attrs["output.value"] != null) {
    outputDeduped.push({
      role: "output",
      content: formatPayloadContent(attrs["output.value"]),
    });
  }

  return { input: inputDeduped, output: outputDeduped };
}

/** Normalize tool names like `tool.search_knowledge` → `search_knowledge`. */
export function normalizeToolName(name: string | null | undefined): string | null {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith("tool.")) {
    return trimmed.slice(5) || trimmed;
  }
  return trimmed;
}

export function extractToolArgs(span: SpanRow): {
  name: string | null;
  input: unknown;
  output: unknown;
} {
  const attrs = spanAttrs(span);
  const rawName =
    (typeof attrs["tool.name"] === "string" && attrs["tool.name"]) ||
    (typeof attrs["gen_ai.tool.name"] === "string" && attrs["gen_ai.tool.name"]) ||
    (span.span_kind === "tool" ? span.name : null);
  const name = normalizeToolName(rawName ? String(rawName) : null);
  const rawIn = attrs["input.value"] ?? attrs["tool.parameters"] ?? span.input_preview;
  const rawOut = attrs["output.value"] ?? span.output_preview;
  return {
    name,
    input: tryParse(rawIn),
    output: tryParse(rawOut),
  };
}

export function extractDocuments(span: SpanRow): Array<Record<string, unknown>> {
  const attrs = spanAttrs(span);
  const raw =
    attrs["retrieval.documents"] ??
    attrs["retriever.documents"] ??
    attrs["output.value"];
  const parsed = tryParse(raw);
  if (Array.isArray(parsed)) {
    return parsed.map((d, i) =>
      d && typeof d === "object" ? (d as Record<string, unknown>) : { id: String(i), content: String(d) }
    );
  }
  return [];
}

export interface SpanNode {
  span: SpanRow;
  children: SpanNode[];
  depth: number;
}

export function buildSpanTree(spans: SpanRow[]): SpanNode[] {
  const byId = new Map<string, SpanNode>();
  for (const span of spans) {
    byId.set(span.span_id, { span, children: [], depth: 0 });
  }
  const roots: SpanNode[] = [];
  for (const node of byId.values()) {
    const parentId = node.span.parent_span_id;
    if (parentId && byId.has(parentId)) {
      byId.get(parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortRec = (nodes: SpanNode[], depth: number) => {
    nodes.sort((a, b) => a.span.start_time_ns - b.span.start_time_ns);
    for (const n of nodes) {
      n.depth = depth;
      sortRec(n.children, depth + 1);
    }
  };
  sortRec(roots, 0);
  return roots;
}

export function flattenTree(nodes: SpanNode[]): SpanRow[] {
  const out: SpanRow[] = [];
  const walk = (list: SpanNode[]) => {
    for (const n of list) {
      out.push(n.span);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

export function flattenTreeNodes(nodes: SpanNode[]): SpanNode[] {
  const out: SpanNode[] = [];
  const walk = (list: SpanNode[]) => {
    for (const n of list) {
      out.push(n);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}
