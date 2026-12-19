/**
 * Minimal OTLP ExportTraceServiceRequest protobuf decoder.
 * Uses public OTLP proto field numbers (Apache-2.0 OTel spec) via protobufjs.
 * Clean-room: no Phoenix code.
 */
import protobuf from "protobufjs";

const OTLP_TRACE_PROTO = `
syntax = "proto3";
package opentelemetry.proto.collector.trace.v1;

message ExportTraceServiceRequest {
  repeated ResourceSpans resource_spans = 1;
}

message ResourceSpans {
  Resource resource = 1;
  repeated ScopeSpans scope_spans = 2;
  string schema_url = 3;
}

message ScopeSpans {
  InstrumentationScope scope = 1;
  repeated Span spans = 2;
  string schema_url = 3;
}

message Resource {
  repeated KeyValue attributes = 1;
  uint32 dropped_attributes_count = 2;
}

message InstrumentationScope {
  string name = 1;
  string version = 2;
  repeated KeyValue attributes = 3;
  uint32 dropped_attributes_count = 4;
}

message Span {
  bytes trace_id = 1;
  bytes span_id = 2;
  string trace_state = 3;
  bytes parent_span_id = 4;
  fixed32 flags = 16;
  string name = 5;
  SpanKind kind = 6;
  fixed64 start_time_unix_nano = 7;
  fixed64 end_time_unix_nano = 8;
  repeated KeyValue attributes = 9;
  uint32 dropped_attributes_count = 10;
  repeated Event events = 11;
  uint32 dropped_events_count = 12;
  repeated Link links = 13;
  uint32 dropped_links_count = 14;
  Status status = 15;
}

enum SpanKind {
  SPAN_KIND_UNSPECIFIED = 0;
  SPAN_KIND_INTERNAL = 1;
  SPAN_KIND_SERVER = 2;
  SPAN_KIND_CLIENT = 3;
  SPAN_KIND_PRODUCER = 4;
  SPAN_KIND_CONSUMER = 5;
}

message Status {
  string message = 2;
  StatusCode code = 3;
}

enum StatusCode {
  STATUS_CODE_UNSET = 0;
  STATUS_CODE_OK = 1;
  STATUS_CODE_ERROR = 2;
}

message Event {
  fixed64 time_unix_nano = 1;
  string name = 2;
  repeated KeyValue attributes = 3;
  uint32 dropped_attributes_count = 4;
}

message Link {
  bytes trace_id = 1;
  bytes span_id = 2;
  string trace_state = 3;
  repeated KeyValue attributes = 4;
  uint32 dropped_attributes_count = 5;
  fixed32 flags = 6;
}

message KeyValue {
  string key = 1;
  AnyValue value = 2;
}

message AnyValue {
  oneof value {
    string string_value = 1;
    bool bool_value = 2;
    int64 int_value = 3;
    double double_value = 4;
    ArrayValue array_value = 5;
    KeyValueList kvlist_value = 6;
    bytes bytes_value = 7;
  }
}

message ArrayValue {
  repeated AnyValue values = 1;
}

message KeyValueList {
  repeated KeyValue values = 1;
}
`;

let rootPromise: Promise<protobuf.Type> | null = null;

async function getExportType(): Promise<protobuf.Type> {
  if (!rootPromise) {
    rootPromise = (async () => {
      const parsed = protobuf.parse(OTLP_TRACE_PROTO);
      return parsed.root.lookupType(
        "opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest"
      );
    })();
  }
  return rootPromise;
}

function bytesToHex(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return Buffer.from(value, "base64").toString("hex");
  if (Buffer.isBuffer(value)) return value.toString("hex");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  return "";
}

function longToString(v: unknown): string {
  if (v == null) return "0";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (typeof v === "object" && v !== null && "toString" in v) {
    return String((v as { toString(): string }).toString());
  }
  return "0";
}

function convertAnyValue(v: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!v) return {};
  if (v.stringValue != null || v.string_value != null)
    return { stringValue: v.stringValue ?? v.string_value };
  if (v.boolValue != null || v.bool_value != null)
    return { boolValue: v.boolValue ?? v.bool_value };
  if (v.intValue != null || v.int_value != null)
    return { intValue: Number(v.intValue ?? v.int_value) };
  if (v.doubleValue != null || v.double_value != null)
    return { doubleValue: Number(v.doubleValue ?? v.double_value) };
  if (v.bytesValue != null || v.bytes_value != null)
    return { bytesValue: bytesToHex(v.bytesValue ?? v.bytes_value) };
  if (v.arrayValue || v.array_value) {
    const arr = (v.arrayValue ?? v.array_value) as { values?: unknown[] };
    return {
      arrayValue: {
        values: (arr.values ?? []).map((x) => convertAnyValue(x as Record<string, unknown>)),
      },
    };
  }
  if (v.kvlistValue || v.kvlist_value) {
    const kv = (v.kvlistValue ?? v.kvlist_value) as { values?: unknown[] };
    return {
      kvlistValue: {
        values: (kv.values ?? []).map((item) => {
          const o = item as Record<string, unknown>;
          return {
            key: o.key,
            value: convertAnyValue(o.value as Record<string, unknown>),
          };
        }),
      },
    };
  }
  return {};
}

function convertKeyValues(list: unknown): Array<{ key: string; value: Record<string, unknown> }> {
  if (!Array.isArray(list)) return [];
  return list.map((item) => {
    const o = item as Record<string, unknown>;
    return {
      key: String(o.key ?? ""),
      value: convertAnyValue(o.value as Record<string, unknown>),
    };
  });
}

/** Decode OTLP protobuf bytes into a JSON-shaped ExportTraceServiceRequest. */
export async function decodeOtlpProtobuf(bytes: Buffer | Uint8Array): Promise<unknown> {
  const type = await getExportType();
  const message = type.decode(bytes);
  const obj = type.toObject(message, {
    longs: String,
    enums: Number,
    bytes: Buffer,
    defaults: false,
    arrays: true,
    objects: true,
    oneofs: true,
  }) as Record<string, unknown>;

  const resourceSpans = (obj.resourceSpans ?? obj.resource_spans ?? []) as unknown[];
  return {
    resourceSpans: resourceSpans.map((rs) => {
      const r = rs as Record<string, unknown>;
      const resource = (r.resource ?? {}) as Record<string, unknown>;
      const scopeSpans = (r.scopeSpans ?? r.scope_spans ?? []) as unknown[];
      return {
        resource: {
          attributes: convertKeyValues(resource.attributes),
        },
        scopeSpans: scopeSpans.map((ss) => {
          const s = ss as Record<string, unknown>;
          const spans = (s.spans ?? []) as unknown[];
          return {
            spans: spans.map((sp) => {
              const span = sp as Record<string, unknown>;
              const status = (span.status ?? {}) as Record<string, unknown>;
              const events = (span.events ?? []) as unknown[];
              return {
                traceId: bytesToHex(span.traceId ?? span.trace_id),
                spanId: bytesToHex(span.spanId ?? span.span_id),
                parentSpanId: bytesToHex(span.parentSpanId ?? span.parent_span_id) || undefined,
                name: span.name,
                kind: span.kind,
                startTimeUnixNano: longToString(
                  span.startTimeUnixNano ?? span.start_time_unix_nano
                ),
                endTimeUnixNano: longToString(span.endTimeUnixNano ?? span.end_time_unix_nano),
                attributes: convertKeyValues(span.attributes),
                events: events.map((ev) => {
                  const e = ev as Record<string, unknown>;
                  return {
                    timeUnixNano: longToString(e.timeUnixNano ?? e.time_unix_nano),
                    name: e.name,
                    attributes: convertKeyValues(e.attributes),
                  };
                }),
                status: {
                  code: status.code ?? 0,
                  message: status.message ?? "",
                },
              };
            }),
          };
        }),
      };
    }),
  };
}

/** Encode a JSON-shaped ExportTraceServiceRequest to OTLP protobuf (for tests). */
export async function encodeOtlpProtobuf(json: unknown): Promise<Uint8Array> {
  const type = await getExportType();

  function toBytes(hex: string | undefined): Buffer | undefined {
    if (!hex) return undefined;
    return Buffer.from(hex, "hex");
  }

  function toKv(attrs: unknown): unknown[] {
    if (!Array.isArray(attrs)) return [];
    return attrs.map((a) => {
      const o = a as Record<string, unknown>;
      const val = (o.value ?? {}) as Record<string, unknown>;
      const anyVal: Record<string, unknown> = {};
      if (val.stringValue != null) anyVal.stringValue = val.stringValue;
      else if (val.intValue != null) anyVal.intValue = val.intValue;
      else if (val.doubleValue != null) anyVal.doubleValue = val.doubleValue;
      else if (val.boolValue != null) anyVal.boolValue = val.boolValue;
      return { key: o.key, value: anyVal };
    });
  }

  const root = json as Record<string, unknown>;
  const resourceSpans = (root.resourceSpans ?? []) as unknown[];
  const shaped = {
    resourceSpans: resourceSpans.map((rs) => {
      const r = rs as Record<string, unknown>;
      const resource = (r.resource ?? {}) as Record<string, unknown>;
      const scopeSpans = (r.scopeSpans ?? []) as unknown[];
      return {
        resource: { attributes: toKv(resource.attributes) },
        scopeSpans: scopeSpans.map((ss) => {
          const s = ss as Record<string, unknown>;
          const spans = (s.spans ?? []) as unknown[];
          return {
            spans: spans.map((sp) => {
              const span = sp as Record<string, unknown>;
              const status = (span.status ?? {}) as Record<string, unknown>;
              return {
                traceId: toBytes(String(span.traceId ?? "")),
                spanId: toBytes(String(span.spanId ?? "")),
                parentSpanId: span.parentSpanId
                  ? toBytes(String(span.parentSpanId))
                  : undefined,
                name: span.name,
                kind: span.kind ?? 1,
                startTimeUnixNano: span.startTimeUnixNano,
                endTimeUnixNano: span.endTimeUnixNano,
                attributes: toKv(span.attributes),
                events: Array.isArray(span.events)
                  ? span.events.map((ev) => {
                      const e = ev as Record<string, unknown>;
                      return {
                        timeUnixNano: e.timeUnixNano,
                        name: e.name,
                        attributes: toKv(e.attributes),
                      };
                    })
                  : [],
                status: {
                  code: status.code ?? 0,
                  message: status.message ?? "",
                },
              };
            }),
          };
        }),
      };
    }),
  };

  function asFixed64(v: unknown): { low: number; high: number; unsigned: boolean } {
    const big = BigInt(typeof v === "number" || typeof v === "string" ? v : 0);
    const mask = 0xffffffffn;
    return {
      low: Number(big & mask) | 0,
      high: Number((big >> 32n) & mask) | 0,
      unsigned: true,
    };
  }

  for (const rs of shaped.resourceSpans) {
    for (const ss of rs.scopeSpans) {
      for (const span of ss.spans) {
        (span as { startTimeUnixNano: unknown }).startTimeUnixNano = asFixed64(
          span.startTimeUnixNano
        );
        (span as { endTimeUnixNano: unknown }).endTimeUnixNano = asFixed64(
          span.endTimeUnixNano
        );
        for (const ev of span.events ?? []) {
          (ev as { timeUnixNano: unknown }).timeUnixNano = asFixed64(ev.timeUnixNano);
        }
      }
    }
  }

  const message = type.fromObject(shaped);
  return type.encode(message).finish();
}
