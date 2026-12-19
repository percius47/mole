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

export function extractMessages(span: SpanRow): { input: ChatMessage[]; output: ChatMessage[] } {
  const attrs = spanAttrs(span);
  const input = [
    ...collectMessages(attrs, "llm.input_messages"),
    ...collectMessages(attrs, "gen_ai.prompt"),
  ];
  const output = [
    ...collectMessages(attrs, "llm.output_messages"),
    ...collectMessages(attrs, "gen_ai.completion"),
  ];

  if (input.length === 0 && span.input_preview) {
    input.push({ role: "input", content: span.input_preview });
  } else if (input.length === 0 && typeof attrs["input.value"] === "string") {
    input.push({ role: "input", content: String(attrs["input.value"]) });
  }

  if (output.length === 0 && span.output_preview) {
    output.push({ role: "output", content: span.output_preview });
  } else if (output.length === 0 && typeof attrs["output.value"] === "string") {
    output.push({ role: "output", content: String(attrs["output.value"]) });
  }

  return { input, output };
}

export function extractToolArgs(span: SpanRow): {
  name: string | null;
  input: unknown;
  output: unknown;
} {
  const attrs = spanAttrs(span);
  const name =
    (typeof attrs["tool.name"] === "string" && attrs["tool.name"]) ||
    (typeof attrs["gen_ai.tool.name"] === "string" && attrs["gen_ai.tool.name"]) ||
    (span.span_kind === "tool" ? span.name : null);
  const rawIn = attrs["input.value"] ?? attrs["tool.parameters"] ?? span.input_preview;
  const rawOut = attrs["output.value"] ?? span.output_preview;
  return {
    name: name ? String(name) : null,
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
