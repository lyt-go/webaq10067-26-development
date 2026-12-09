var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// trace.test.mjs
import assert from "node:assert/strict";

// ../frontend/src/domain/trace-parser.ts
var WHITE_SPACE = /* @__PURE__ */ new Set([" ", "	", "\n", "\r"]);
function salvageTrace(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    return { events: [], complete: false, truncatedFragments: 0, rawLength: text.length };
  }
  try {
    const parsed = JSON.parse(trimmed);
    const events = normalizeTraceContainer(parsed);
    if (events) {
      return { events, complete: true, truncatedFragments: 0, rawLength: text.length };
    }
  } catch {
  }
  return scanTopLevelEvents(text);
}
function normalizeTraceContainer(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    const wrapped = parsed.traceEvents;
    if (Array.isArray(wrapped)) return wrapped;
  }
  return null;
}
function scanTopLevelEvents(text) {
  const events = [];
  let truncatedFragments = 0;
  const length = text.length;
  let i = 0;
  const skipWs = () => {
    while (i < length && WHITE_SPACE.has(text[i])) i += 1;
  };
  skipWs();
  if (text[i] === "{") {
    const marker = '"traceEvents"';
    const markerAt = text.indexOf(marker, i);
    if (markerAt >= 0) {
      i = markerAt + marker.length;
      skipWs();
      if (text[i] === ":") i += 1;
      skipWs();
    }
  }
  skipWs();
  if (text[i] !== "[") {
    return { events, complete: false, truncatedFragments: 0, rawLength: length };
  }
  i += 1;
  while (i < length) {
    skipWs();
    if (text[i] === "]") break;
    if (text[i] === ",") {
      i += 1;
      continue;
    }
    if (text[i] !== "{") {
      truncatedFragments += 1;
      break;
    }
    const start = i;
    const closed = skipBalancedObject(text, i);
    if (closed < 0) {
      truncatedFragments += 1;
      i = length;
      break;
    }
    i = closed + 1;
    const sliceText = text.slice(start, i);
    try {
      const event = JSON.parse(sliceText);
      if (event && typeof event === "object") events.push(event);
    } catch {
      truncatedFragments += 1;
    }
  }
  return { events, complete: false, truncatedFragments, rawLength: length };
}
function skipBalancedObject(text, openIndex) {
  const length = text.length;
  let depth = 0;
  let i = openIndex;
  let inString = false;
  let escaped = false;
  while (i < length) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      depth += 1;
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

// ../frontend/src/domain/trace-extract.ts
var NAV_EVENT_NAMES = /* @__PURE__ */ new Set(["NavigationTiming", "navigation", "FrameCommittedInstant"]);
var SEND_EVENT = "ResourceWillBeSent";
var RESPONSE_EVENT = "ResourceReceiveResponse";
var FINISH_EVENT = "ResourceFinish";
var NAV_MERGE_WINDOW_US = 2e6;
function extractRun(events, truncated) {
  const timeOriginTs = events.reduce(
    (min, event) => typeof event.ts === "number" && event.ts < min ? event.ts : min,
    events.length ? Number.POSITIVE_INFINITY : 0
  );
  const safeOrigin = Number.isFinite(timeOriginTs) ? timeOriginTs : 0;
  const navSignals = collectNavigationSignals(events);
  const resources = collectResources(events);
  const navigations = buildWindows(navSignals, resources);
  const fingerprint = buildFingerprint(events, navSignals, resources);
  return {
    navigations,
    eventCount: events.length,
    timeOriginTs: safeOrigin,
    truncated,
    fingerprint
  };
}
function eventData(event) {
  const args = event.args;
  if (args && typeof args === "object" && args.data && typeof args.data === "object") {
    return args.data;
  }
  return {};
}
function asText(value) {
  return typeof value === "string" ? value : "";
}
function collectNavigationSignals(events) {
  const signals = [];
  for (const event of events) {
    if (typeof event.ts !== "number") continue;
    const data = eventData(event);
    if (NAV_EVENT_NAMES.has(asText(event.name))) {
      const url = asText(data.documentLoaderURL) || asText(data.url) || asText(data.documentURL);
      if (url) signals.push({ ts: event.ts, url, kind: asText(event.name) || "navigation" });
      continue;
    }
    if (event.name === SEND_EVENT && data.requestId) {
      const isMainFrame = data.isMainFrame === true;
      const resourceType = asText(data.resourceType);
      if (isMainFrame && (resourceType === "Document" || resourceType === "")) {
        const url = asText(data.url);
        if (url) signals.push({ ts: event.ts, url, kind: "main-frame-document" });
      }
    }
  }
  signals.sort((a, b) => a.ts - b.ts);
  return dedupeSignals(signals);
}
function dedupeSignals(signals) {
  const result = [];
  for (const signal of signals) {
    const last = result[result.length - 1];
    if (last && last.url === signal.url && signal.ts - last.ts < NAV_MERGE_WINDOW_US) {
      if (signal.ts < last.ts) last.ts = signal.ts;
      if (last.kind === "main-frame-document" && signal.kind !== "main-frame-document") {
        last.kind = signal.kind;
      }
      continue;
    }
    result.push({ ...signal });
  }
  return result;
}
function collectResources(events) {
  const byId = /* @__PURE__ */ new Map();
  const ensure = (requestId) => {
    let item = byId.get(requestId);
    if (!item) {
      item = {
        requestId,
        url: "",
        startTs: Number.POSITIVE_INFINITY,
        responseTs: null,
        finishTs: null,
        resourceType: "",
        isDocument: false,
        complete: false
      };
      byId.set(requestId, item);
    }
    return item;
  };
  for (const event of events) {
    if (typeof event.ts !== "number") continue;
    const data = eventData(event);
    const requestId = asText(data.requestId);
    if (!requestId) continue;
    const item = ensure(requestId);
    if (event.name === SEND_EVENT) {
      item.url = item.url || asText(data.url);
      item.startTs = Math.min(item.startTs, event.ts);
      item.resourceType = item.resourceType || asText(data.resourceType);
      item.isDocument = item.isDocument || asText(data.resourceType) === "Document";
    } else if (event.name === RESPONSE_EVENT) {
      item.responseTs = item.responseTs === null ? event.ts : Math.min(item.responseTs, event.ts);
      if (!item.url) item.url = asText(data.url);
      if (data.mimeType && !item.resourceType) item.resourceType = asText(data.mimeType);
      if (data.statusCode !== void 0) {
      }
    } else if (event.name === FINISH_EVENT) {
      item.finishTs = item.finishTs === null ? event.ts : Math.min(item.finishTs, event.ts);
    }
  }
  const result = [...byId.values()].filter((item) => Number.isFinite(item.startTs) && item.url);
  for (const item of result) {
    item.complete = item.responseTs !== null && item.finishTs !== null;
  }
  result.sort((a, b) => a.startTs - b.startTs);
  return result;
}
function buildWindows(signals, resources) {
  if (!signals.length) return [];
  const windows = [];
  signals.forEach((signal, index) => {
    const nextStart = index + 1 < signals.length ? signals[index + 1].ts : Number.POSITIVE_INFINITY;
    const inWindow = resources.filter(
      (resource) => resource.startTs >= signal.ts && resource.startTs < nextStart
    );
    const finished = inWindow.filter((resource) => resource.complete);
    const hasDocument = inWindow.some((resource) => resource.isDocument && resource.complete);
    let evidenceStatus;
    let evidenceReason;
    if (hasDocument) {
      evidenceStatus = "\u5DF2\u786E\u8BC1";
      evidenceReason = "\u4E3B\u6587\u6863\u8D44\u6E90\u5177\u5907\u5B8C\u6574\u7684\u8BF7\u6C42-\u54CD\u5E94-\u7ED3\u675F\u4E8B\u4EF6";
    } else if (finished.length > 0) {
      evidenceStatus = "\u5DF2\u786E\u8BC1";
      evidenceReason = `\u5BFC\u822A\u540E\u6709 ${finished.length} \u6761\u8D44\u6E90\u5B8C\u6210\u5B8C\u6574\u8BF7\u6C42\u751F\u547D\u5468\u671F`;
    } else {
      evidenceStatus = "\u5F85\u8BC1\u5B9E";
      evidenceReason = "\u4EC5\u89C2\u5BDF\u5230\u5BFC\u822A\uFF0C\u8BB0\u5F55\u5728\u8D44\u6E90\u54CD\u5E94/\u7ED3\u675F\u4E8B\u4EF6\u843D\u5730\u524D\u4E2D\u65AD\uFF0C\u8BE5\u65F6\u95F4\u6BB5\u7F3A\u5C11\u53EF\u590D\u6838\u8BC1\u636E";
    }
    const endTs = computeWindowEnd(signal, inWindow);
    windows.push({
      index: index + 1,
      url: signal.url,
      startTs: signal.ts,
      endTs,
      evidenceStatus,
      evidenceReason,
      resourceCount: inWindow.length,
      finishedCount: finished.length,
      resources: inWindow
    });
  });
  return windows;
}
function computeWindowEnd(signal, resources) {
  let end = signal.ts;
  for (const resource of resources) {
    const last = resource.finishTs ?? resource.responseTs ?? resource.startTs;
    if (Number.isFinite(last) && last > end) end = last;
  }
  return end;
}
function relativeMs(ts, originTs) {
  return Math.round((ts - originTs) / 1e3);
}
function buildFingerprint(events, signals, resources) {
  const pids = [...new Set(events.map((event) => Number(event.pid)).filter((n) => Number.isFinite(n)))].sort(
    (a, b) => a - b
  );
  const parts = [
    `pids:${pids.join(",")}`,
    `nav0:${signals[0]?.url ?? ""}@${signals[0]?.ts ?? 0}`,
    `navCount:${signals.length}`,
    `resources:${resources.map((resource) => resource.url).slice(0, 50).join("|")}`
  ];
  return fnv1a(parts.join("\n"));
}
function fnv1a(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

// ../frontend/src/data/seed.ts
var SEED_ROWS = {
  "profile": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u5256\u9762\u540D\u79F0": "\u9996\u9875\u9996\u5C4F\u6027\u80FD\u5256\u9762", "\u91C7\u96C6\u65F6\u523B": "2025-11-20 09:30:00", "\u9875\u9762URL": "https://example.com/home", "\u767B\u8BB0\u7F16\u53F7": "PROF-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u9996\u6B21\u91C7\u96C6\u57FA\u51C6" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u5256\u9762\u540D\u79F0": "\u5546\u54C1\u8BE6\u60C5\u9875\u9762\u8BD5\u5256", "\u91C7\u96C6\u65F6\u523B": "2025-11-21 14:00:00", "\u9875\u9762URL": "https://example.com/product/123", "\u767B\u8BB0\u7F16\u53F7": "PROF-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u4EA7\u54C1\u56FE\u5927\u91CF\u52A0\u8F7D" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5256\u9762\u540D\u79F0": "\u641C\u7D22\u5217\u8868\u9875\u5256\u9762", "\u91C7\u96C6\u65F6\u523B": "2025-11-22 10:00:00", "\u9875\u9762URL": "https://example.com/search?q=phone", "\u767B\u8BB0\u7F16\u53F7": "PROF-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u542B\u7011\u5E03\u6D41\u61D2\u52A0\u8F7D" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5256\u9762\u540D\u79F0": "\u7528\u6237\u4E2D\u5FC3\u5256\u9762", "\u91C7\u96C6\u65F6\u523B": "2025-11-23 08:00:00", "\u9875\u9762URL": "https://example.com/profile", "\u767B\u8BB0\u7F16\u53F7": "PROF-0004", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u9759\u6001\u9875\u9762\u9A8C\u8BC1" }
  ],
  "bundle": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u6346\u5305\u540D\u79F0": "vendor-utils", "\u6587\u4EF6\u6570\u91CF": 15, "\u603B\u4F53\u79EF": "2.5MB", "\u767B\u8BB0\u7F16\u53F7": "BUND-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u516C\u5171\u5DE5\u5177\u5E93\u6346\u5305" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u6346\u5305\u540D\u79F0": "product-detail", "\u6587\u4EF6\u6570\u91CF": 45, "\u603B\u4F53\u79EF": "8.2MB", "\u767B\u8BB0\u7F16\u53F7": "BUND-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u5546\u54C1\u8BE6\u60C5\u9875\u6346\u5305\u8FC7\u5927" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u6346\u5305\u540D\u79F0": "search-bundle", "\u6587\u4EF6\u6570\u91CF": 22, "\u603B\u4F53\u79EF": "3.1MB", "\u767B\u8BB0\u7F16\u53F7": "BUND-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u9875\u6346\u5305\u5DF2\u4F18\u5316" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u6346\u5305\u540D\u79F0": "common-shared", "\u6587\u4EF6\u6570\u91CF": 30, "\u603B\u4F53\u79EF": "5.0MB", "\u767B\u8BB0\u7F16\u53F7": "BUND-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u8DE8\u9875\u9762\u5171\u4EAB\u6346\u5305" }
  ],
  "chunk": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u5206\u7247\u7F16\u53F7": "CHUN-0001", "\u6240\u5C5E\u6346\u5305": "vendor-utils", "\u5206\u7247\u5C3A\u5BF8": "128KB", "\u767B\u8BB0\u7F16\u53F7": "CHUN-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "lodash\u5B50\u96C6\u5206\u7247" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u5206\u7247\u7F16\u53F7": "CHUN-0002", "\u6240\u5C5E\u6346\u5305": "product-detail", "\u5206\u7247\u5C3A\u5BF8": "512KB", "\u767B\u8BB0\u7F16\u53F7": "CHUN-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u56FE\u7247\u7EC4\u4EF6\u5206\u7247\u4F53\u79EF\u5927" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5206\u7247\u7F16\u53F7": "CHUN-0003", "\u6240\u5C5E\u6346\u5305": "search-bundle", "\u5206\u7247\u5C3A\u5BF8": "64KB", "\u767B\u8BB0\u7F16\u53F7": "CHUN-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u7ED3\u679C\u5206\u7247" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5206\u7247\u7F16\u53F7": "CHUN-0004", "\u6240\u5C5E\u6346\u5305": "common-shared", "\u5206\u7247\u5C3A\u5BF8": "200KB", "\u767B\u8BB0\u7F16\u53F7": "CHUN-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u516C\u5171\u7EC4\u4EF6\u5206\u7247" }
  ],
  "waterfall": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u8BF7\u6C42\u7F16\u53F7": "WATE-0001", "\u8D44\u6E90\u8DEF\u5F84": "/api/home/config", "\u8017\u65F6\u6BEB\u79D2": 350, "\u767B\u8BB0\u7F16\u53F7": "WATE-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u4E3B\u914D\u7F6E\u63A5\u53E3" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u8BF7\u6C42\u7F16\u53F7": "WATE-0002", "\u8D44\u6E90\u8DEF\u5F84": "/static/product-gallery.js", "\u8017\u65F6\u6BEB\u79D2": 8200, "\u767B\u8BB0\u7F16\u53F7": "WATE-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u957F\u8017\u65F6\u811A\u672C\u52A0\u8F7D" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8BF7\u6C42\u7F16\u53F7": "WATE-0003", "\u8D44\u6E90\u8DEF\u5F84": "/api/search/query", "\u8017\u65F6\u6BEB\u79D2": 220, "\u767B\u8BB0\u7F16\u53F7": "WATE-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22API\u8C03\u7528" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8BF7\u6C42\u7F16\u53F7": "WATE-0004", "\u8D44\u6E90\u8DEF\u5F84": "/static/font-roboto.woff2", "\u8017\u65F6\u6BEB\u79D2": 450, "\u767B\u8BB0\u7F16\u53F7": "WATE-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u5B57\u4F53\u8D44\u6E90\u52A0\u8F7D" }
  ],
  "scriptcost": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u811A\u672C\u8DEF\u5F84": "/static/vendor.js", "\u89E3\u6790\u8017\u65F6": 85, "\u6267\u884C\u8017\u65F6": 320, "\u767B\u8BB0\u7F16\u53F7": "SCRI-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u57FA\u7840\u5E93\u811A\u672C" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u811A\u672C\u8DEF\u5F84": "/static/product-detail.js", "\u89E3\u6790\u8017\u65F6": 240, "\u6267\u884C\u8017\u65F6": 1560, "\u767B\u8BB0\u7F16\u53F7": "SCRI-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u8BE6\u60C5\u9875\u811A\u672C\u8017\u65F6\u9AD8" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u811A\u672C\u8DEF\u5F84": "/static/search.js", "\u89E3\u6790\u8017\u65F6": 55, "\u6267\u884C\u8017\u65F6": 180, "\u767B\u8BB0\u7F16\u53F7": "SCRI-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u9875\u811A\u672C\u5DF2\u4F18\u5316" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u811A\u672C\u8DEF\u5F84": "https://cdn.thirdparty.com/analytics.js", "\u89E3\u6790\u8017\u65F6": 30, "\u6267\u884C\u8017\u65F6": 45, "\u767B\u8BB0\u7F16\u53F7": "SCRI-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u4E09\u65B9\u7EDF\u8BA1\u811A\u672C" }
  ],
  "layout": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u504F\u79FB\u5206\u6570": "0.02", "\u89E6\u53D1\u5143\u7D20": ".header-banner", "\u8BB0\u5F55\u65F6\u523B": "2025-11-20 09:30:05", "\u767B\u8BB0\u7F16\u53F7": "LAYO-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u6A2A\u5E45\u8F7B\u5FAE\u6296\u52A8" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u504F\u79FB\u5206\u6570": "0.35", "\u89E6\u53D1\u5143\u7D20": ".product-image", "\u8BB0\u5F55\u65F6\u523B": "2025-11-21 14:00:02", "\u767B\u8BB0\u7F16\u53F7": "LAYO-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u5546\u54C1\u56FE\u4E25\u91CD\u504F\u79FB" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u504F\u79FB\u5206\u6570": "0.01", "\u89E6\u53D1\u5143\u7D20": ".search-result", "\u8BB0\u5F55\u65F6\u523B": "2025-11-22 10:00:01", "\u767B\u8BB0\u7F16\u53F7": "LAYO-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u5217\u8868\u7A33\u5B9A" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u504F\u79FB\u5206\u6570": "0.05", "\u89E6\u53D1\u5143\u7D20": ".sidebar-menu", "\u8BB0\u5F55\u65F6\u523B": "2025-11-23 08:00:01", "\u767B\u8BB0\u7F16\u53F7": "LAYO-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u4FA7\u8FB9\u680F\u5C0F\u504F\u79FB" }
  ],
  "paint": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u4E8B\u4EF6\u7C7B\u578B": "FCP", "\u6D89\u53CA\u5143\u7D20": "#root", "\u53D1\u751F\u65F6\u523B": "2025-11-20 09:30:02", "\u767B\u8BB0\u7F16\u53F7": "PAIN-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u9996\u6B21\u5185\u5BB9\u7ED8\u5236" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u4E8B\u4EF6\u7C7B\u578B": "LCP", "\u6D89\u53CA\u5143\u7D20": "img.product-hero", "\u53D1\u751F\u65F6\u523B": "2025-11-21 14:00:03", "\u767B\u8BB0\u7F16\u53F7": "PAIN-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u6700\u5927\u5185\u5BB9\u7ED8\u5236\u56FE\u7247\u6162" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u4E8B\u4EF6\u7C7B\u578B": "FCP", "\u6D89\u53CA\u5143\u7D20": "#app", "\u53D1\u751F\u65F6\u523B": "2025-11-22 10:00:01", "\u767B\u8BB0\u7F16\u53F7": "PAIN-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u9875\u9996\u7ED8\u5408\u683C" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u4E8B\u4EF6\u7C7B\u578B": "LCP", "\u6D89\u53CA\u5143\u7D20": "div.user-avatar", "\u53D1\u751F\u65F6\u523B": "2025-11-23 08:00:03", "\u767B\u8BB0\u7F16\u53F7": "PAIN-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u7528\u6237\u9875\u9762LCP\u5408\u683C" }
  ],
  "cache": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u8D44\u6E90\u8DEF\u5F84": "/static/vendor.js", "\u7F13\u5B58\u547D\u4E2D": "hit", "\u8FC7\u671F\u7B56\u7565": "max-age=31536000", "\u767B\u8BB0\u7F16\u53F7": "CACH-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u957F\u7F13\u5B58vendor" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u8D44\u6E90\u8DEF\u5F84": "/api/product/info", "\u7F13\u5B58\u547D\u4E2D": "miss", "\u8FC7\u671F\u7B56\u7565": "no-cache", "\u767B\u8BB0\u7F16\u53F7": "CACH-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u5546\u54C1API\u672A\u7F13\u5B58" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8D44\u6E90\u8DEF\u5F84": "/static/search.css", "\u7F13\u5B58\u547D\u4E2D": "hit", "\u8FC7\u671F\u7B56\u7565": "max-age=604800", "\u767B\u8BB0\u7F16\u53F7": "CACH-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22CSS\u7F13\u5B58\u4E00\u5468" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8D44\u6E90\u8DEF\u5F84": "/static/logo.png", "\u7F13\u5B58\u547D\u4E2D": "hit", "\u8FC7\u671F\u7B56\u7565": "immutable", "\u767B\u8BB0\u7F16\u53F7": "CACH-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "Logo\u6C38\u4E45\u7F13\u5B58" }
  ],
  "prefetch": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u76EE\u6807\u8DEF\u5F84": "/static/product-list.js", "\u9884\u8F7D\u7B56\u7565": "prefetch", "\u89E6\u53D1\u65F6\u673A": "viewport", "\u767B\u8BB0\u7F16\u53F7": "PREF-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u5217\u8868\u9875\u53EF\u89C1\u9884\u53D6" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u76EE\u6807\u8DEF\u5F84": "/static/checkout.js", "\u9884\u8F7D\u7B56\u7565": "preload", "\u89E6\u53D1\u65F6\u673A": "click", "\u767B\u8BB0\u7F16\u53F7": "PREF-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u7ED3\u7B97\u9875\u70B9\u51FB\u9884\u52A0\u8F7D" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u76EE\u6807\u8DEF\u5F84": "/static/search-results.js", "\u9884\u8F7D\u7B56\u7565": "dns-prefetch", "\u89E6\u53D1\u65F6\u673A": "hover", "\u767B\u8BB0\u7F16\u53F7": "PREF-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u7ED3\u679CDNS\u9884\u89E3\u6790" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u76EE\u6807\u8DEF\u5F84": "https://api.example.com", "\u9884\u8F7D\u7B56\u7565": "preconnect", "\u89E6\u53D1\u65F6\u673A": "idle", "\u767B\u8BB0\u7F16\u53F7": "PREF-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "API\u57DF\u540D\u7A7A\u95F2\u9884\u8FDE\u63A5" }
  ],
  "font": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u5B57\u4F53\u540D\u79F0": "Roboto-Regular", "\u6587\u4EF6\u683C\u5F0F": "woff2", "\u52A0\u8F7D\u8017\u65F6": 450, "\u767B\u8BB0\u7F16\u53F7": "FONT-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u4E3B\u5B57\u4F53\u5DF2\u4F18\u5316" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u5B57\u4F53\u540D\u79F0": "NotoSans-Bold", "\u6587\u4EF6\u683C\u5F0F": "ttf", "\u52A0\u8F7D\u8017\u65F6": 3200, "\u767B\u8BB0\u7F16\u53F7": "FONT-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "TTF\u5B57\u4F53\u52A0\u8F7D\u6162\u5E94\u8F6CWOFF2" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5B57\u4F53\u540D\u79F0": "OpenSans-Regular", "\u6587\u4EF6\u683C\u5F0F": "woff2", "\u52A0\u8F7D\u8017\u65F6": 280, "\u767B\u8BB0\u7F16\u53F7": "FONT-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u8F85\u52A9\u5B57\u4F53\u5FEB\u901F\u52A0\u8F7D" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5B57\u4F53\u540D\u79F0": "IconFont", "\u6587\u4EF6\u683C\u5F0F": "woff2", "\u52A0\u8F7D\u8017\u65F6": 150, "\u767B\u8BB0\u7F16\u53F7": "FONT-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u56FE\u6807\u5B57\u4F53\u52A0\u8F7D\u5FEB\u901F" }
  ],
  "image": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u56FE\u7247\u8DEF\u5F84": "/static/banner.jpg", "\u539F\u59CB\u5C3A\u5BF8": "1920x640", "\u538B\u7F29\u6BD4": "0.65", "\u767B\u8BB0\u7F16\u53F7": "IMAG-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u9996\u9875\u6A2A\u5E45\u5DF2\u538B\u7F29" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u56FE\u7247\u8DEF\u5F84": "/static/product-hero.png", "\u539F\u59CB\u5C3A\u5BF8": "2400x1600", "\u538B\u7F29\u6BD4": "0.92", "\u767B\u8BB0\u7F16\u53F7": "IMAG-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u4E3B\u56FE\u51E0\u4E4E\u672A\u538B\u7F29" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u56FE\u7247\u8DEF\u5F84": "/static/search-thumb.jpg", "\u539F\u59CB\u5C3A\u5BF8": "400x300", "\u538B\u7F29\u6BD4": "0.30", "\u767B\u8BB0\u7F16\u53F7": "IMAG-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u7F29\u7565\u56FE\u9AD8\u538B\u7F29" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u56FE\u7247\u8DEF\u5F84": "/static/avatar.webp", "\u539F\u59CB\u5C3A\u5BF8": "128x128", "\u538B\u7F29\u6BD4": "0.45", "\u767B\u8BB0\u7F16\u53F7": "IMAG-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u5934\u50CFWebP\u683C\u5F0F" }
  ],
  "thirdparty": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u811A\u672C\u6765\u6E90": "https://www.googletagmanager.com/gtm.js", "\u6CE8\u5165\u65B9\u5F0F": "script", "\u52A0\u8F7D\u540E\u679C": "async", "\u767B\u8BB0\u7F16\u53F7": "THIR-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "GTM\u5F02\u6B65\u52A0\u8F7D" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u811A\u672C\u6765\u6E90": "https://cdn.ads.com/tracker.js", "\u6CE8\u5165\u65B9\u5F0F": "eval", "\u52A0\u8F7D\u540E\u679C": "blocking", "\u767B\u8BB0\u7F16\u53F7": "THIR-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u5E7F\u544A\u811A\u672Ceval\u6CE8\u5165\u963B\u585E" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u811A\u672C\u6765\u6E90": "https://platform.twitter.com/widgets.js", "\u6CE8\u5165\u65B9\u5F0F": "script", "\u52A0\u8F7D\u540E\u679C": "async", "\u767B\u8BB0\u7F16\u53F7": "THIR-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u793E\u4EA4\u7EC4\u4EF6\u5F02\u6B65" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u811A\u672C\u6765\u6E90": "https://cdn.sentry.io/sdk.js", "\u6CE8\u5165\u65B9\u5F0F": "script", "\u52A0\u8F7D\u540E\u679C": "monitored", "\u767B\u8BB0\u7F16\u53F7": "THIR-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "Sentry\u76D1\u63A7\u811A\u672C" }
  ],
  "dom": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u8282\u70B9\u6807\u7B7E": "div", "\u5B50\u8282\u70B9\u6570": 120, "\u6E32\u67D3\u65F6\u523B": "2025-11-20 09:30:01", "\u767B\u8BB0\u7F16\u53F7": "DOM-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u4E3B\u5BB9\u5668\u8282\u70B9" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u8282\u70B9\u6807\u7B7E": "ul", "\u5B50\u8282\u70B9\u6570": 600, "\u6E32\u67D3\u65F6\u523B": "2025-11-21 14:00:01", "\u767B\u8BB0\u7F16\u53F7": "DOM-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u8BC4\u8BBA\u5217\u8868\u8282\u70B9\u81A8\u80C0" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8282\u70B9\u6807\u7B7E": "section", "\u5B50\u8282\u70B9\u6570": 35, "\u6E32\u67D3\u65F6\u523B": "2025-11-22 10:00:01", "\u767B\u8BB0\u7F16\u53F7": "DOM-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u7ED3\u679C\u533A\u5757" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8282\u70B9\u6807\u7B7E": "article", "\u5B50\u8282\u70B9\u6570": 25, "\u6E32\u67D3\u65F6\u523B": "2025-11-23 08:00:01", "\u767B\u8BB0\u7F16\u53F7": "DOM-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u7528\u6237\u4FE1\u606F\u533A\u57DF" }
  ],
  "lazy": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u7EC4\u4EF6\u8DEF\u5F84": "components/InfiniteScroll.vue", "\u53EF\u89C1\u9608\u503C": "0.2", "\u89E6\u53D1\u6EDA\u52A8": 300, "\u767B\u8BB0\u7F16\u53F7": "LAZY-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u65E0\u9650\u6EDA\u52A8\u7EC4\u4EF6" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u7EC4\u4EF6\u8DEF\u5F84": "components/ReviewsSection.vue", "\u53EF\u89C1\u9608\u503C": "0.9", "\u89E6\u53D1\u6EDA\u52A8": 1500, "\u767B\u8BB0\u7F16\u53F7": "LAZY-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u8BC4\u8BBA\u7EC4\u4EF6\u52A0\u8F7D\u8FC7\u665A" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u7EC4\u4EF6\u8DEF\u5F84": "components/ProductGallery.vue", "\u53EF\u89C1\u9608\u503C": "0.1", "\u89E6\u53D1\u6EDA\u52A8": 500, "\u767B\u8BB0\u7F16\u53F7": "LAZY-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u56FE\u7247\u753B\u5ECA\u61D2\u52A0\u8F7D" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u7EC4\u4EF6\u8DEF\u5F84": "components/UserPosts.vue", "\u53EF\u89C1\u9608\u503C": "0.3", "\u89E6\u53D1\u6EDA\u52A8": 200, "\u767B\u8BB0\u7F16\u53F7": "LAZY-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u7528\u6237\u52A8\u6001\u61D2\u52A0\u8F7D" }
  ],
  "tree": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u5165\u53E3\u6A21\u5757": "src/main.ts", "\u79FB\u9664\u5BFC\u51FA": 42, "\u56DE\u6536\u4F53\u79EF": "128KB", "\u767B\u8BB0\u7F16\u53F7": "TREE-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u4E3B\u5165\u53E3\u6447\u6811\u4F18\u5316" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u5165\u53E3\u6A21\u5757": "src/pages/Product.ts", "\u79FB\u9664\u5BFC\u51FA": 85, "\u56DE\u6536\u4F53\u79EF": "340KB", "\u767B\u8BB0\u7F16\u53F7": "TREE-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u5546\u54C1\u9875\u5927\u91CF\u79FB\u9664" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5165\u53E3\u6A21\u5757": "src/pages/Search.ts", "\u79FB\u9664\u5BFC\u51FA": 18, "\u56DE\u6536\u4F53\u79EF": "56KB", "\u767B\u8BB0\u7F16\u53F7": "TREE-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u9875\u6447\u6811\u7ED3\u679C" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u5165\u53E3\u6A21\u5757": "src/pages/User.ts", "\u79FB\u9664\u5BFC\u51FA": 65, "\u56DE\u6536\u4F53\u79EF": "185KB", "\u767B\u8BB0\u7F16\u53F7": "TREE-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u7528\u6237\u9875\u6447\u6811\u4F18\u5316" }
  ],
  "report": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u62A5\u544A\u6807\u9898": "2025\u5E7411\u6708\u6027\u80FD\u6708\u62A5", "\u8986\u76D6\u7248\u672C": "1.2.x", "\u751F\u6210\u65F6\u523B": "2025-11-30", "\u767B\u8BB0\u7F16\u53F7": "REPO-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "\u6708\u5EA6\u6C47\u603B" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u62A5\u544A\u6807\u9898": "\u5546\u54C1\u8BE6\u60C5\u9875\u6027\u80FD\u4E13\u9879", "\u8986\u76D6\u7248\u672C": "1.2.1", "\u751F\u6210\u65F6\u523B": "2025-11-25", "\u767B\u8BB0\u7F16\u53F7": "REPO-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u8BE6\u60C5\u9875\u5F02\u5E38\u5206\u6790" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u62A5\u544A\u6807\u9898": "\u641C\u7D22\u529F\u80FD\u6027\u80FD\u4F18\u5316\u62A5\u544A", "\u8986\u76D6\u7248\u672C": "1.3.0", "\u751F\u6210\u65F6\u523B": "2025-11-28", "\u767B\u8BB0\u7F16\u53F7": "REPO-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22\u4F18\u5316\u5BF9\u6BD4" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u62A5\u544A\u6807\u9898": "\u9759\u6001\u9875\u9762\u6027\u80FD\u57FA\u7EBF\u62A5\u544A", "\u8986\u76D6\u7248\u672C": "1.3.0", "\u751F\u6210\u65F6\u523B": "2025-12-01", "\u767B\u8BB0\u7F16\u53F7": "REPO-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u9759\u6001\u9875\u57FA\u7EBF\u5EFA\u7ACB" }
  ],
  "baseline": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u57FA\u7EBF\u7248\u672C": "1.2.0", "\u6D4B\u91CF\u6307\u6807": "FCP", "\u57FA\u7EBF\u6570\u503C": "1500", "\u767B\u8BB0\u7F16\u53F7": "BASE-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.0", "\u9644\u6CE8": "FCP\u57FA\u7EBF1500ms" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u57FA\u7EBF\u7248\u672C": "1.2.1", "\u6D4B\u91CF\u6307\u6807": "LCP", "\u57FA\u7EBF\u6570\u503C": "6500", "\u767B\u8BB0\u7F16\u53F7": "BASE-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "LCP\u8FC7\u9AD8\u9700\u4F18\u5316" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u57FA\u7EBF\u7248\u672C": "1.3.0", "\u6D4B\u91CF\u6307\u6807": "CLS", "\u57FA\u7EBF\u6570\u503C": "0.05", "\u767B\u8BB0\u7F16\u53F7": "BASE-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "CLS\u57FA\u7EBF\u5408\u683C" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u57FA\u7EBF\u7248\u672C": "1.3.0", "\u6D4B\u91CF\u6307\u6807": "TTI", "\u57FA\u7EBF\u6570\u503C": "3200", "\u767B\u8BB0\u7F16\u53F7": "BASE-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "TTI\u57FA\u7EBF\u53EF\u4F18\u5316\u7A7A\u95F4" }
  ],
  "compare": [
    { "id": 1, "status": "\u8349\u7A3F", "pending": true, "abnormal": false, "\u57FA\u51C6\u5256\u9762": "\u9996\u9875\u9996\u5C4F\u6027\u80FD\u5256\u9762", "\u76EE\u6807\u5256\u9762": "\u5546\u54C1\u8BE6\u60C5\u9875\u9762\u8BD5\u5256", "\u5DEE\u5F02\u6BD4\u7387": "12.5", "\u767B\u8BB0\u7F16\u53F7": "COMP-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.2.1", "\u9644\u6CE8": "\u9996\u9875vs\u8BE6\u60C5\u9875" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u57FA\u51C6\u5256\u9762": "\u9996\u9875\u9996\u5C4F\u6027\u80FD\u5256\u9762", "\u76EE\u6807\u5256\u9762": "\u641C\u7D22\u5217\u8868\u9875\u5256\u9762", "\u5DEE\u5F02\u6BD4\u7387": "-8.3", "\u767B\u8BB0\u7F16\u53F7": "COMP-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u9996\u9875vs\u641C\u7D22" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u57FA\u51C6\u5256\u9762": "\u641C\u7D22\u5217\u8868\u9875\u5256\u9762", "\u76EE\u6807\u5256\u9762": "\u7528\u6237\u4E2D\u5FC3\u5256\u9762", "\u5DEE\u5F02\u6BD4\u7387": "5.2", "\u767B\u8BB0\u7F16\u53F7": "COMP-0003", "\u8D1F\u8D23\u4EBA": "lisi", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u641C\u7D22vs\u7528\u6237" },
    { "id": 4, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u57FA\u51C6\u5256\u9762": "\u5546\u54C1\u8BE6\u60C5\u9875\u9762\u8BD5\u5256", "\u76EE\u6807\u5256\u9762": "\u641C\u7D22\u5217\u8868\u9875\u5256\u9762", "\u5DEE\u5F02\u6BD4\u7387": "15.8", "\u767B\u8BB0\u7F16\u53F7": "COMP-0004", "\u8D1F\u8D23\u4EBA": "wangwu", "\u751F\u6548\u7248\u672C": "1.3.0", "\u9644\u6CE8": "\u8BE6\u60C5vs\u641C\u7D22" }
  ],
  "traceimport": [
    { "id": 1, "status": "\u811A\u672C\u590D\u6838\u5F85\u529E", "pending": true, "abnormal": true, "\u5BFC\u5165\u7F16\u53F7": "TRAC-0001", "\u811A\u672C\u540D\u79F0": "gallery-section-profile", "\u91C7\u96C6\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u6765\u6E90\u6587\u4EF6\u540D": "gallery-cold-open-trace.json", "\u5BFC\u822A\u6761\u6570": 2, "\u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5": 1, "\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5": 1, "\u6587\u4EF6\u5B8C\u6574\u6027": "\u5C3E\u90E8\u4E2D\u65AD", "\u5185\u5BB9\u6307\u7EB9": "7f3a9c21", "\u5BFC\u5165\u65F6\u523B": "2025-12-05 09:31:40", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "\u751F\u4EA7\u56FE\u518C\u51B7\u6253\u5F00\u540E\u70B9\u51FB\u6CBF\u7EBF\u5256\u9762\uFF0C\u5173\u95ED\u9875\u9762\u5BFC\u81F4\u8BB0\u5F55\u4E2D\u65AD\uFF1B\u4EC5\u524D\u7F00\u5BFC\u822A\u5DF2\u786E\u8BC1" },
    { "id": 2, "status": "\u5F85\u590D\u6D4B", "pending": true, "abnormal": false, "\u5BFC\u5165\u7F16\u53F7": "TRAC-0002", "\u811A\u672C\u540D\u79F0": "gallery-section-profile", "\u91C7\u96C6\u8F6E\u6B21": "RUN-20251205-093105-gallery-sectio-d4e5f6", "\u6765\u6E90\u6587\u4EF6\u540D": "gallery-cold-open-trace.json", "\u5BFC\u822A\u6761\u6570": 1, "\u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5": 1, "\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5": 0, "\u6587\u4EF6\u5B8C\u6574\u6027": "\u5B8C\u6574", "\u5185\u5BB9\u6307\u7EB9": "2b81e07d", "\u5BFC\u5165\u65F6\u523B": "2025-12-05 09:32:05", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "\u5E76\u53D1\u7684\u53E6\u4E00\u91C7\u96C6\u8F6E\u6B21\uFF0C\u540C\u540D\u811A\u672C\uFF1B\u72EC\u7ACB\u8F6E\u6B21\uFF0C\u672A\u4E0E\u4E0A\u4E00\u8F6E\u4E92\u76F8\u62FC\u5C3E\u6BB5" }
  ],
  "tracewindow": [
    { "id": 1, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u65F6\u95F4\u6BB5\u7F16\u53F7": "WIND-0001", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u5BFC\u5165\u7F16\u53F7": "TRAC-0001", "\u5BFC\u822A\u5E8F\u53F7": 1, "\u9875\u9762URL": "https://gallery.example.com/cold-open", "\u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2": 0, "\u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2": 1840, "\u8BC1\u636E\u72B6\u6001": "\u5DF2\u786E\u8BC1", "\u8D44\u6E90\u6761\u6570": 14, "\u5B8C\u6574\u8D44\u6E90\u6570": 14, "\u8BC1\u636E\u8BF4\u660E": "\u4E3B\u6587\u6863\u8D44\u6E90\u5177\u5907\u5B8C\u6574\u7684\u8BF7\u6C42-\u54CD\u5E94-\u7ED3\u675F\u4E8B\u4EF6", "\u767B\u8BB0\u7F16\u53F7": "WIND-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "\u590D\u67E5\u4EBA\u53EF\u6309\u6B64\u539F\u65F6\u95F4\u6BB5\u5B9E\u9645\u91CD\u6D4B" },
    { "id": 2, "status": "\u5F85\u786E\u8BA4", "pending": true, "abnormal": true, "\u65F6\u95F4\u6BB5\u7F16\u53F7": "WIND-0002", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u5BFC\u5165\u7F16\u53F7": "TRAC-0001", "\u5BFC\u822A\u5E8F\u53F7": 2, "\u9875\u9762URL": "https://gallery.example.com/section-profile", "\u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2": 1860, "\u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2": 1860, "\u8BC1\u636E\u72B6\u6001": "\u5F85\u8BC1\u5B9E", "\u8D44\u6E90\u6761\u6570": 1, "\u5B8C\u6574\u8D44\u6E90\u6570": 0, "\u8BC1\u636E\u8BF4\u660E": "\u4EC5\u89C2\u5BDF\u5230\u5BFC\u822A\uFF0C\u8BB0\u5F55\u5728\u8D44\u6E90\u54CD\u5E94/\u7ED3\u675F\u4E8B\u4EF6\u843D\u5730\u524D\u4E2D\u65AD\uFF0C\u8BE5\u65F6\u95F4\u6BB5\u7F3A\u5C11\u53EF\u590D\u6838\u8BC1\u636E", "\u767B\u8BB0\u7F16\u53F7": "WIND-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "\u987B\u7B49\u539F\u8F6E\u5B8C\u6574\u6587\u4EF6\u8865\u9F50\u540E\u624D\u80FD\u53D6\u5F97\u590D\u6D4B\u8D44\u683C" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u65F6\u95F4\u6BB5\u7F16\u53F7": "WIND-0003", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093105-gallery-sectio-d4e5f6", "\u5BFC\u5165\u7F16\u53F7": "TRAC-0002", "\u5BFC\u822A\u5E8F\u53F7": 1, "\u9875\u9762URL": "https://gallery.example.com/cold-open", "\u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2": 0, "\u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2": 1620, "\u8BC1\u636E\u72B6\u6001": "\u5DF2\u786E\u8BC1", "\u8D44\u6E90\u6761\u6570": 12, "\u5B8C\u6574\u8D44\u6E90\u6570": 12, "\u8BC1\u636E\u8BF4\u660E": "\u5BFC\u822A\u540E\u6709 12 \u6761\u8D44\u6E90\u5B8C\u6210\u5B8C\u6574\u8BF7\u6C42\u751F\u547D\u5468\u671F", "\u767B\u8BB0\u7F16\u53F7": "WIND-0003", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "\u53E6\u4E00\u5E76\u53D1\u8F6E\u6B21\u7684\u72EC\u7ACB\u89C2\u5BDF" }
  ],
  "traceclaim": [
    { "id": 1, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u9886\u7528\u7F16\u53F7": "CLAI-0001", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u5BFC\u5165\u7F16\u53F7": "TRAC-0001", "\u65F6\u95F4\u6BB5\u7F16\u53F7": "WIND-0001", "\u811A\u672C\u540D\u79F0": "gallery-section-profile", "\u590D\u6D4B\u4EBA": "lisi", "\u9886\u7528\u65F6\u523B": "2025-12-05 10:02:11", "\u590D\u6D4B\u8D44\u683C": "\u5141\u8BB8\u6309\u5DF2\u786E\u8BC1\u6BB5\u590D\u6D4B", "\u4F9D\u636E\u8BF4\u660E": "\u65F6\u95F4\u6BB5WIND-0001\u5177\u5907\u5B8C\u6574\u8D44\u6E90\u751F\u547D\u5468\u671F\u8BC1\u636E\uFF0C\u53EF\u6309\u539F\u65F6\u95F4\u6BB5\uFF080ms~1840ms\uFF09\u5B9E\u9645\u590D\u6D4B", "\u767B\u8BB0\u7F16\u53F7": "CLAI-0001", "\u8D1F\u8D23\u4EBA": "lisi", "\u9644\u6CE8": "\u5DF2\u636E\u9886\u7528\u8BB0\u5F55\u786E\u8BA4\u524D\u7F00\u6BB5\u4ECD\u53EF\u4F7F\u7528" },
    { "id": 2, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": true, "\u9886\u7528\u7F16\u53F7": "CLAI-0002", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u5BFC\u5165\u7F16\u53F7": "TRAC-0001", "\u65F6\u95F4\u6BB5\u7F16\u53F7": "WIND-0002", "\u811A\u672C\u540D\u79F0": "gallery-section-profile", "\u590D\u6D4B\u4EBA": "lisi", "\u9886\u7528\u65F6\u523B": "2025-12-05 10:05:47", "\u590D\u6D4B\u8D44\u683C": "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C", "\u4F9D\u636E\u8BF4\u660E": "\u65F6\u95F4\u6BB5WIND-0002\u5BFC\u5165\u65F6\u65E0\u5B8C\u6574\u8D44\u6E90\u8BC1\u636E\uFF0C\u4E0D\u80FD\u636E\u6B64\u590D\u6D4B\uFF1B\u987B\u786E\u8BA4\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u65B0\u53D6\u5F97\u8D44\u683C", "\u767B\u8BB0\u7F16\u53F7": "CLAI-0002", "\u8D1F\u8D23\u4EBA": "lisi", "\u9644\u6CE8": "\u7981\u6B62\u62FF\u5E76\u53D1\u53E6\u4E00\u8F6E\u5C3E\u6BB5\u8865\u672C\u8F6E" }
  ],
  "traceactivity": [
    { "id": 1, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": true, "\u8BB0\u5F55\u7F16\u53F7": "ACTV-0001", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u6D3B\u52A8\u7C7B\u578B": "\u8F68\u8FF9\u5BFC\u5165", "\u6D3B\u52A8\u65F6\u523B": "2025-12-05 09:31:40", "\u64CD\u4F5C\u4EBA": "zhangsan", "\u6D89\u53CA\u65F6\u95F4\u6BB5": "WIND-0001,WIND-0002", "\u8BC1\u636E\u7ED3\u8BBA": "1\u6BB5\u5DF2\u786E\u8BC1\uFF0C1\u6BB5\u65E0\u8BC1\u636E", "\u6D3B\u52A8\u8BF4\u660E": "\u5BFC\u5165gallery-cold-open-trace.json\uFF08\u5C3E\u90E8\u4E2D\u65AD\uFF09\uFF0C\u8BC6\u522B2\u6B21\u5BFC\u822A", "\u767B\u8BB0\u7F16\u53F7": "ACTV-0001", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "" },
    { "id": 2, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": false, "\u8BB0\u5F55\u7F16\u53F7": "ACTV-0002", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u6D3B\u52A8\u7C7B\u578B": "\u5BFC\u822A\u8BC1\u636E\u767B\u8BB0", "\u6D3B\u52A8\u65F6\u523B": "2025-12-05 09:31:40", "\u64CD\u4F5C\u4EBA": "zhangsan", "\u6D89\u53CA\u65F6\u95F4\u6BB5": "WIND-0001", "\u8BC1\u636E\u7ED3\u8BBA": "\u5DF2\u786E\u8BC1", "\u6D3B\u52A8\u8BF4\u660E": "\u5BFC\u822A#1 https://gallery.example.com/cold-open\uFF1A\u4E3B\u6587\u6863\u8D44\u6E90\u5177\u5907\u5B8C\u6574\u7684\u8BF7\u6C42-\u54CD\u5E94-\u7ED3\u675F\u4E8B\u4EF6", "\u767B\u8BB0\u7F16\u53F7": "ACTV-0002", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "" },
    { "id": 3, "status": "\u5DF2\u786E\u8BA4", "pending": false, "abnormal": true, "\u8BB0\u5F55\u7F16\u53F7": "ACTV-0003", "\u6240\u5C5E\u8F6E\u6B21": "RUN-20251205-093012-gallery-sectio-a1b2c3", "\u6D3B\u52A8\u7C7B\u578B": "\u5BFC\u822A\u8BC1\u636E\u767B\u8BB0", "\u6D3B\u52A8\u65F6\u523B": "2025-12-05 09:31:40", "\u64CD\u4F5C\u4EBA": "zhangsan", "\u6D89\u53CA\u65F6\u95F4\u6BB5": "WIND-0002", "\u8BC1\u636E\u7ED3\u8BBA": "\u65E0\u8BC1\u636E", "\u6D3B\u52A8\u8BF4\u660E": "\u5BFC\u822A#2 https://gallery.example.com/section-profile\uFF1A\u4EC5\u89C2\u5BDF\u5230\u5BFC\u822A\uFF0C\u8BB0\u5F55\u5728\u8D44\u6E90\u54CD\u5E94/\u7ED3\u675F\u4E8B\u4EF6\u843D\u5730\u524D\u4E2D\u65AD", "\u767B\u8BB0\u7F16\u53F7": "ACTV-0003", "\u8D1F\u8D23\u4EBA": "zhangsan", "\u9644\u6CE8": "\u65E7\u6D3B\u52A8\u8BB0\u5F55\uFF0C\u957F\u671F\u4FDD\u7559\u8BC1\u636E\u7F3A\u53E3" }
  ]
};

// ../frontend/src/data/local-store.ts
var STORAGE_KEY = "perf-profile-desk:entries";
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function readStorage() {
  const fallback = clone(SEED_ROWS);
  if (typeof window === "undefined" || !window.localStorage) {
    return fallback;
  }
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
    return fallback;
  }
  try {
    const parsed = JSON.parse(raw);
    return { ...fallback, ...parsed };
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
    return fallback;
  }
}
var cache = null;
function allRows() {
  if (cache === null) {
    cache = readStorage();
  }
  return cache;
}
function listRows(key) {
  return allRows()[key] ?? [];
}
function saveRows(key, rows) {
  const next = { ...allRows(), [key]: rows };
  cache = next;
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
}

// ../frontend/src/api/trace-service.ts
var TRACE_IMPORT_MODULE = "traceimport";
var WINDOW_MODULE = "tracewindow";
var CLAIM_MODULE = "traceclaim";
var ACTIVITY_MODULE = "traceactivity";
function nextId(moduleKey) {
  const rows = listRows(moduleKey);
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1;
}
function nowText() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", " ");
}
function scriptNameFromFilename(filename) {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  return base.replace(/\.[^.]+$/, "");
}
function makeRunId(scriptName) {
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 8);
  const safeName = scriptName.replace(/\W+/g, "-").slice(0, 24) || "script";
  return `RUN-${stamp}-${safeName}-${suffix}`;
}
function appendActivity(values) {
  const id = nextId(ACTIVITY_MODULE);
  const row = {
    id,
    ...Object.fromEntries(
      [
        "\u8BB0\u5F55\u7F16\u53F7",
        "\u6240\u5C5E\u8F6E\u6B21",
        "\u6D3B\u52A8\u7C7B\u578B",
        "\u6D3B\u52A8\u65F6\u523B",
        "\u64CD\u4F5C\u4EBA",
        "\u6D89\u53CA\u65F6\u95F4\u6BB5",
        "\u8BC1\u636E\u7ED3\u8BBA",
        "\u6D3B\u52A8\u8BF4\u660E",
        "\u767B\u8BB0\u7F16\u53F7",
        "\u8D1F\u8D23\u4EBA",
        "\u9644\u6CE8"
      ].map((field) => [field, values[field] ?? ""])
    ),
    status: "\u5DF2\u786E\u8BA4",
    pending: false,
    abnormal: String(values["\u8BC1\u636E\u7ED3\u8BBA"]).includes("\u65E0\u8BC1\u636E")
  };
  if (!row["\u8BB0\u5F55\u7F16\u53F7"]) row["\u8BB0\u5F55\u7F16\u53F7"] = `ACTV-${String(id).padStart(4, "0")}`;
  saveRows(ACTIVITY_MODULE, [...listRows(ACTIVITY_MODULE), row]);
}
function importTrace(file, operator, scriptName = "") {
  const salvaged = salvageTrace(file.text);
  if (!salvaged.events.length) {
    return {
      ok: false,
      message: "\u6587\u4EF6\u4E2D\u6CA1\u6709\u62A2\u6551\u51FA\u4EFB\u4F55\u5B8C\u6574 trace \u4E8B\u4EF6\uFF08\u7A7A\u6587\u4EF6\u6216\u5185\u5BB9\u4E0D\u662F Chrome \u6027\u80FD\u8BB0\u5F55\uFF09",
      runId: "",
      importId: "",
      importRowId: 0,
      windowIds: [],
      provenCount: 0,
      unprovenCount: 0,
      truncated: !salvaged.complete,
      fingerprint: ""
    };
  }
  const run = extractRun(salvaged.events, !salvaged.complete);
  if (!run.navigations.length) {
    return {
      ok: false,
      message: "\u8F68\u8FF9\u91CC\u6CA1\u6709\u8BC6\u522B\u5230\u5BFC\u822A\u4E8B\u4EF6\uFF0C\u65E0\u6CD5\u786E\u5B9A\u6D4F\u89C8\u5668\u8FD0\u884C\u7684\u539F\u65F6\u95F4\u6BB5",
      runId: "",
      importId: "",
      importRowId: 0,
      windowIds: [],
      provenCount: 0,
      unprovenCount: 0,
      truncated: run.truncated,
      fingerprint: run.fingerprint
    };
  }
  const name = scriptName.trim() || scriptNameFromFilename(file.filename);
  const runId = makeRunId(name);
  const importRowId = nextId(TRACE_IMPORT_MODULE);
  const importId = `TRAC-${String(importRowId).padStart(4, "0")}`;
  const proven = run.navigations.filter((window2) => window2.evidenceStatus === "\u5DF2\u786E\u8BC1");
  const unproven = run.navigations.filter((window2) => window2.evidenceStatus === "\u5F85\u8BC1\u5B9E");
  const windowIds = persistWindows(run, runId, importId, operator);
  const importRow = {
    id: importRowId,
    \u5BFC\u5165\u7F16\u53F7: importId,
    \u811A\u672C\u540D\u79F0: name,
    \u91C7\u96C6\u8F6E\u6B21: runId,
    \u6765\u6E90\u6587\u4EF6\u540D: file.filename,
    \u5BFC\u822A\u6761\u6570: run.navigations.length,
    \u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5: proven.length,
    \u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5: unproven.length,
    \u6587\u4EF6\u5B8C\u6574\u6027: run.truncated ? "\u5C3E\u90E8\u4E2D\u65AD" : "\u5B8C\u6574",
    \u5185\u5BB9\u6307\u7EB9: run.fingerprint,
    \u5BFC\u5165\u65F6\u523B: nowText(),
    \u8D1F\u8D23\u4EBA: operator,
    \u9644\u6CE8: run.truncated ? `\u6587\u4EF6\u5C3E\u90E8\u4E2D\u65AD\uFF0C\u62A2\u6551${salvaged.events.length}\u4E2A\u5B8C\u6574\u4E8B\u4EF6\u3001\u8DF3\u8FC7${salvaged.truncatedFragments}\u4E2A\u6B8B\u7247\uFF1B\u7ED3\u8BBA\u4EC5\u8986\u76D6\u5DF2\u786E\u8BC1\u524D\u7F00` : `\u89E3\u6790${salvaged.events.length}\u4E2A\u4E8B\u4EF6\uFF0C\u6587\u4EF6\u7ED3\u6784\u5B8C\u6574`,
    // 导入即落“脚本复核待办”
    status: "\u811A\u672C\u590D\u6838\u5F85\u529E",
    pending: true,
    abnormal: unproven.length > 0 || run.truncated
  };
  saveRows(TRACE_IMPORT_MODULE, [...listRows(TRACE_IMPORT_MODULE), importRow]);
  appendActivity({
    \u6240\u5C5E\u8F6E\u6B21: runId,
    \u6D3B\u52A8\u7C7B\u578B: "\u8F68\u8FF9\u5BFC\u5165",
    \u6D3B\u52A8\u65F6\u523B: nowText(),
    \u64CD\u4F5C\u4EBA: operator,
    \u6D89\u53CA\u65F6\u95F4\u6BB5: windowIds.join(","),
    \u8BC1\u636E\u7ED3\u8BBA: unproven.length ? `${proven.length}\u6BB5\u5DF2\u786E\u8BC1\uFF0C${unproven.length}\u6BB5\u65E0\u8BC1\u636E` : `${proven.length}\u6BB5\u5168\u90E8\u5DF2\u786E\u8BC1`,
    \u6D3B\u52A8\u8BF4\u660E: `\u5BFC\u5165${file.filename}\uFF08${run.truncated ? "\u5C3E\u90E8\u4E2D\u65AD" : "\u5B8C\u6574"}\uFF09\uFF0C\u8BC6\u522B${run.navigations.length}\u6B21\u5BFC\u822A`,
    \u8D1F\u8D23\u4EBA: operator
  });
  run.navigations.forEach((window2) => {
    appendActivity({
      \u6240\u5C5E\u8F6E\u6B21: runId,
      \u6D3B\u52A8\u7C7B\u578B: "\u5BFC\u822A\u8BC1\u636E\u767B\u8BB0",
      \u6D3B\u52A8\u65F6\u523B: nowText(),
      \u64CD\u4F5C\u4EBA: operator,
      \u6D89\u53CA\u65F6\u95F4\u6BB5: windowIds[window2.index - 1],
      \u8BC1\u636E\u7ED3\u8BBA: window2.evidenceStatus === "\u5DF2\u786E\u8BC1" ? "\u5DF2\u786E\u8BC1" : "\u65E0\u8BC1\u636E",
      \u6D3B\u52A8\u8BF4\u660E: `\u5BFC\u822A#${window2.index} ${window2.url}\uFF1A${window2.evidenceReason}`,
      \u8D1F\u8D23\u4EBA: operator
    });
  });
  return {
    ok: true,
    message: run.truncated ? `\u6587\u4EF6\u5C3E\u90E8\u4E2D\u65AD\u4ECD\u6210\u529F\u5BFC\u5165\uFF1A\u62A2\u6551${salvaged.events.length}\u4E2A\u4E8B\u4EF6\uFF0C${proven.length}\u4E2A\u5BFC\u822A\u6BB5\u5DF2\u786E\u8BC1\u3001${unproven.length}\u4E2A\u5F85\u8BC1\u5B9E` : `\u5BFC\u5165\u6210\u529F\uFF1A${proven.length}\u4E2A\u5BFC\u822A\u6BB5\u5DF2\u786E\u8BC1\u3001${unproven.length}\u4E2A\u5F85\u8BC1\u5B9E`,
    runId,
    importId,
    importRowId,
    windowIds,
    provenCount: proven.length,
    unprovenCount: unproven.length,
    truncated: run.truncated,
    fingerprint: run.fingerprint
  };
}
function persistWindows(run, runId, importId, operator) {
  const existing = listRows(WINDOW_MODULE);
  const added = [];
  const ids = [];
  let nextRowId = nextId(WINDOW_MODULE);
  run.navigations.forEach((window2) => {
    const id = nextRowId;
    nextRowId += 1;
    const windowId = `WIND-${String(id).padStart(4, "0")}`;
    ids.push(windowId);
    const row = {
      id,
      \u65F6\u95F4\u6BB5\u7F16\u53F7: windowId,
      \u6240\u5C5E\u8F6E\u6B21: runId,
      \u5BFC\u5165\u7F16\u53F7: importId,
      \u5BFC\u822A\u5E8F\u53F7: window2.index,
      \u9875\u9762URL: window2.url,
      \u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2: relativeMs(window2.startTs, run.timeOriginTs),
      \u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2: relativeMs(window2.endTs, run.timeOriginTs),
      \u8BC1\u636E\u72B6\u6001: window2.evidenceStatus,
      \u8D44\u6E90\u6761\u6570: window2.resourceCount,
      \u5B8C\u6574\u8D44\u6E90\u6570: window2.finishedCount,
      \u8BC1\u636E\u8BF4\u660E: window2.evidenceReason,
      \u767B\u8BB0\u7F16\u53F7: windowId,
      \u8D1F\u8D23\u4EBA: operator,
      \u9644\u6CE8: "",
      // 已确证段直接可被复查人选取；待证实段保持待确认，不产生复测资格
      status: window2.evidenceStatus === "\u5DF2\u786E\u8BC1" ? "\u5DF2\u786E\u8BA4" : "\u5F85\u786E\u8BA4",
      pending: window2.evidenceStatus !== "\u5DF2\u786E\u8BC1",
      abnormal: window2.evidenceStatus !== "\u5DF2\u786E\u8BC1"
    };
    added.push(row);
  });
  saveRows(WINDOW_MODULE, [...existing, ...added]);
  return ids;
}
function completeTrace(runId, file, operator) {
  const imports = listRows(TRACE_IMPORT_MODULE);
  const target = imports.find((row) => String(row["\u91C7\u96C6\u8F6E\u6B21"]) === runId);
  if (!target) {
    return { ok: false, message: `\u6CA1\u6709\u627E\u5230\u91C7\u96C6\u8F6E\u6B21 ${runId}\uFF0C\u8865\u9F50\u6587\u4EF6\u5FC5\u987B\u5BF9\u5E94\u5DF2\u5BFC\u5165\u7684\u539F\u8F6E`, runId, promotedWindows: [], stillUnproven: [] };
  }
  const salvaged = salvageTrace(file.text);
  if (!salvaged.events.length) {
    return { ok: false, message: "\u8865\u9F50\u6587\u4EF6\u4E2D\u6CA1\u6709\u62A2\u6551\u51FA\u4EFB\u4F55\u5B8C\u6574\u4E8B\u4EF6", runId, promotedWindows: [], stillUnproven: [] };
  }
  const run = extractRun(salvaged.events, !salvaged.complete);
  const windows = listRows(WINDOW_MODULE);
  const promoted = [];
  const stillUnproven = [];
  const updated = windows.map((row) => {
    if (String(row["\u6240\u5C5E\u8F6E\u6B21"]) !== runId) return row;
    const seq = Number(row["\u5BFC\u822A\u5E8F\u53F7"]);
    const fresh = run.navigations.find((window2) => window2.index === seq);
    if (!fresh) return row;
    if (String(row["\u8BC1\u636E\u72B6\u6001"]) === "\u5F85\u8BC1\u5B9E" && fresh.evidenceStatus === "\u5DF2\u786E\u8BC1") {
      promoted.push(String(row["\u65F6\u95F4\u6BB5\u7F16\u53F7"]));
      return {
        ...row,
        \u8BC1\u636E\u72B6\u6001: "\u5DF2\u786E\u8BC1",
        \u8BC1\u636E\u8BF4\u660E: fresh.evidenceReason,
        \u8D44\u6E90\u6761\u6570: fresh.resourceCount,
        \u5B8C\u6574\u8D44\u6E90\u6570: fresh.finishedCount,
        \u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2: relativeMs(fresh.startTs, run.timeOriginTs),
        \u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2: relativeMs(fresh.endTs, run.timeOriginTs),
        status: "\u5DF2\u786E\u8BA4",
        pending: false,
        abnormal: false
      };
    }
    if (String(row["\u8BC1\u636E\u72B6\u6001"]) === "\u5F85\u8BC1\u5B9E") {
      stillUnproven.push(String(row["\u65F6\u95F4\u6BB5\u7F16\u53F7"]));
    }
    return row;
  });
  saveRows(WINDOW_MODULE, updated);
  const importIndex = imports.findIndex((row) => String(row["\u91C7\u96C6\u8F6E\u6B21"]) === runId);
  const nextImports = [...imports];
  const provenNow = updated.filter((row) => String(row["\u6240\u5C5E\u8F6E\u6B21"]) === runId && row["\u8BC1\u636E\u72B6\u6001"] === "\u5DF2\u786E\u8BC1").length;
  const unprovenNow = updated.filter((row) => String(row["\u6240\u5C5E\u8F6E\u6B21"]) === runId && row["\u8BC1\u636E\u72B6\u6001"] === "\u5F85\u8BC1\u5B9E").length;
  nextImports[importIndex] = {
    ...target,
    \u6587\u4EF6\u5B8C\u6574\u6027: salvaged.complete ? "\u5B8C\u6574" : "\u5C3E\u90E8\u4E2D\u65AD",
    \u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5: provenNow,
    \u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5: unprovenNow,
    \u5185\u5BB9\u6307\u7EB9: run.fingerprint,
    \u9644\u6CE8: `\u539F\u8F6E\u5DF2\u7528\u8865\u9F50\u6587\u4EF6\u56DE\u586B\uFF08${file.filename}\uFF09\uFF1B\u6D3B\u52A8\u6D41\u6C34\u4FDD\u7559\u5BFC\u5165\u5F53\u65F6\u7684\u8BC1\u636E\u7ED3\u8BBA`,
    abnormal: unprovenNow > 0 || !salvaged.complete
  };
  saveRows(TRACE_IMPORT_MODULE, nextImports);
  appendActivity({
    \u6240\u5C5E\u8F6E\u6B21: runId,
    \u6D3B\u52A8\u7C7B\u578B: "\u8865\u9F50\u6587\u4EF6",
    \u6D3B\u52A8\u65F6\u523B: nowText(),
    \u64CD\u4F5C\u4EBA: operator,
    \u6D89\u53CA\u65F6\u95F4\u6BB5: [...promoted, ...stillUnproven].join(","),
    \u8BC1\u636E\u7ED3\u8BBA: promoted.length ? `${promoted.length}\u6BB5\u8865\u8BC1\u6210\u529F${stillUnproven.length ? `\uFF0C${stillUnproven.length}\u6BB5\u4ECD\u65E0\u8BC1\u636E` : ""}` : stillUnproven.length ? "\u4ECD\u65E0\u6BB5\u83B7\u5F97\u5B8C\u6574\u8BC1\u636E" : "\u65E0\u5F85\u8BC1\u5B9E\u6BB5\u9700\u8981\u56DE\u586B",
    \u6D3B\u52A8\u8BF4\u660E: `\u6309\u539F\u8F6E\u6B21\u56DE\u586B${file.filename}\uFF0C\u672A\u4E0E\u4EFB\u4F55\u5176\u5B83\u8F6E\u6B21\u62FC\u63A5`,
    \u8D1F\u8D23\u4EBA: operator
  });
  return {
    ok: true,
    message: promoted.length ? `\u8F6E\u6B21${runId}\u8865\u9F50\u5B8C\u6210\uFF1A${promoted.length}\u6BB5\u63D0\u5347\u4E3A\u5DF2\u786E\u8BC1${stillUnproven.length ? `\uFF0C${stillUnproven.length}\u6BB5\u4ECD\u5F85\u8BC1\u5B9E` : ""}` : `\u8F6E\u6B21${runId}\u5DF2\u56DE\u586B\uFF0C\u4F46\u6CA1\u6709\u65B0\u7684\u65F6\u95F4\u6BB5\u83B7\u5F97\u5B8C\u6574\u8BC1\u636E`,
    runId,
    promotedWindows: promoted,
    stillUnproven
  };
}
function claimWindow(runId, windowId, reviewer) {
  const windows = listRows(WINDOW_MODULE);
  const windowRow = windows.find(
    (row2) => String(row2["\u65F6\u95F4\u6BB5\u7F16\u53F7"]) === windowId && String(row2["\u6240\u5C5E\u8F6E\u6B21"]) === runId
  );
  if (!windowRow) {
    return { ok: false, message: `\u8F6E\u6B21${runId}\u4E0B\u6CA1\u6709\u65F6\u95F4\u6BB5 ${windowId}`, claimId: "", eligibility: "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C" };
  }
  const proven = String(windowRow["\u8BC1\u636E\u72B6\u6001"]) === "\u5DF2\u786E\u8BC1";
  const eligibility = proven ? "\u5141\u8BB8\u6309\u5DF2\u786E\u8BC1\u6BB5\u590D\u6D4B" : "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C";
  const imports = listRows(TRACE_IMPORT_MODULE);
  const importRow = imports.find((row2) => String(row2["\u91C7\u96C6\u8F6E\u6B21"]) === runId);
  const scriptName = String(importRow?.["\u811A\u672C\u540D\u79F0"] ?? "");
  const claimRowId = nextId(CLAIM_MODULE);
  const claimId = `CLAI-${String(claimRowId).padStart(4, "0")}`;
  const row = {
    id: claimRowId,
    \u9886\u7528\u7F16\u53F7: claimId,
    \u6240\u5C5E\u8F6E\u6B21: runId,
    \u5BFC\u5165\u7F16\u53F7: String(windowRow["\u5BFC\u5165\u7F16\u53F7"] ?? ""),
    \u65F6\u95F4\u6BB5\u7F16\u53F7: windowId,
    \u811A\u672C\u540D\u79F0: scriptName,
    \u590D\u6D4B\u4EBA: reviewer,
    \u9886\u7528\u65F6\u523B: nowText(),
    \u590D\u6D4B\u8D44\u683C: eligibility,
    \u4F9D\u636E\u8BF4\u660E: proven ? `\u65F6\u95F4\u6BB5${windowId}\u5177\u5907\u5B8C\u6574\u8D44\u6E90\u751F\u547D\u5468\u671F\u8BC1\u636E\uFF0C\u53EF\u6309\u539F\u65F6\u95F4\u6BB5\uFF08${windowRow["\u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2"]}ms~${windowRow["\u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2"]}ms\uFF09\u5B9E\u9645\u590D\u6D4B` : `\u65F6\u95F4\u6BB5${windowId}\u5BFC\u5165\u65F6\u65E0\u5B8C\u6574\u8D44\u6E90\u8BC1\u636E\uFF0C\u4E0D\u80FD\u636E\u6B64\u590D\u6D4B\uFF1B\u987B\u786E\u8BA4\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u65B0\u53D6\u5F97\u8D44\u683C`,
    \u767B\u8BB0\u7F16\u53F7: claimId,
    \u8D1F\u8D23\u4EBA: reviewer,
    \u9644\u6CE8: "",
    status: "\u5DF2\u786E\u8BA4",
    pending: false,
    abnormal: !proven
  };
  saveRows(CLAIM_MODULE, [...listRows(CLAIM_MODULE), row]);
  appendActivity({
    \u6240\u5C5E\u8F6E\u6B21: runId,
    \u6D3B\u52A8\u7C7B\u578B: proven ? "\u9886\u7528\u590D\u6D4B" : "\u9886\u7528\u88AB\u51BB\u7ED3",
    \u6D3B\u52A8\u65F6\u523B: nowText(),
    \u64CD\u4F5C\u4EBA: reviewer,
    \u6D89\u53CA\u65F6\u95F4\u6BB5: windowId,
    \u8BC1\u636E\u7ED3\u8BBA: proven ? "\u5DF2\u786E\u8BC1" : "\u65E0\u8BC1\u636E",
    \u6D3B\u52A8\u8BF4\u660E: proven ? `${reviewer} \u9886\u7528${windowId}\u8FDB\u884C\u5B9E\u9645\u590D\u6D4B` : `${reviewer} \u7533\u8BF7\u9886\u7528${windowId}\uFF0C\u56E0\u8BC1\u636E\u7F3A\u53E3\u51BB\u7ED3\u590D\u6D4B\u8D44\u683C`,
    \u8D1F\u8D23\u4EBA: reviewer
  });
  return {
    ok: true,
    message: proven ? `\u9886\u7528\u6210\u529F\uFF1A${windowId} \u5DF2\u786E\u8BC1\uFF0C\u53EF\u6309\u539F\u65F6\u95F4\u6BB5\u5B9E\u9645\u590D\u6D4B` : `\u5DF2\u767B\u8BB0\u9886\u7528\u4F46\u8D44\u683C\u51BB\u7ED3\uFF1A${windowId} \u65E0\u8BC1\u636E\uFF0C\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C`,
    claimId,
    eligibility
  };
}
function windowsOfRun(runId) {
  return listRows(WINDOW_MODULE).filter((row) => String(row["\u6240\u5C5E\u8F6E\u6B21"]) === runId).sort((a, b) => Number(a["\u5BFC\u822A\u5E8F\u53F7"]) - Number(b["\u5BFC\u822A\u5E8F\u53F7"]));
}

// ../frontend/src/data/modules.ts
var MODULES = [
  {
    key: "profile",
    name: "\u5256\u6790\u5256\u9762",
    entity: "\u5256\u6790\u5256\u9762",
    desc: "\u8D1F\u8D23\u4EBA\u6838\u5BF9\u5256\u9762\u540D\u79F0\u4E0E\u91C7\u96C6\u65F6\u523B\u540E\u6267\u884C\u786E\u8BA4\u5256\u9762\u3002",
    fields: ["\u5256\u9762\u540D\u79F0", "\u91C7\u96C6\u65F6\u523B", "\u9875\u9762URL", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u5256\u9762", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u5256\u9762": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u5256\u6790\u5256\u9762\u603B\u6570", "\u5F85\u786E\u8BA4\u5256\u6790\u5256\u9762", "\u5DF2\u786E\u8BA4\u5256\u6790\u5256\u9762"]
  },
  {
    key: "bundle",
    name: "\u8D44\u6E90\u6346\u5305",
    entity: "\u8D44\u6E90\u6346\u5305",
    desc: "\u6838\u5BF9\u6346\u5305\u540D\u79F0\u4E0E\u6587\u4EF6\u6570\u91CF\u540E\u6267\u884C\u786E\u8BA4\u6346\u5305\u3002",
    fields: ["\u6346\u5305\u540D\u79F0", "\u6587\u4EF6\u6570\u91CF", "\u603B\u4F53\u79EF", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u6346\u5305", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u6346\u5305": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u8D44\u6E90\u6346\u5305\u603B\u6570", "\u5F85\u786E\u8BA4\u8D44\u6E90\u6346\u5305", "\u5DF2\u786E\u8BA4\u8D44\u6E90\u6346\u5305"]
  },
  {
    key: "chunk",
    name: "\u62C6\u5305\u5206\u7247",
    entity: "\u62C6\u5305\u5206\u7247",
    desc: "\u6838\u5BF9\u5206\u7247\u7F16\u53F7\u4E0E\u6240\u5C5E\u6346\u5305\u540E\u6267\u884C\u786E\u8BA4\u5206\u7247\u3002",
    fields: ["\u5206\u7247\u7F16\u53F7", "\u6240\u5C5E\u6346\u5305", "\u5206\u7247\u5C3A\u5BF8", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u5206\u7247", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u5206\u7247": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u62C6\u5305\u5206\u7247\u603B\u6570", "\u5F85\u786E\u8BA4\u62C6\u5305\u5206\u7247", "\u5DF2\u786E\u8BA4\u62C6\u5305\u5206\u7247"]
  },
  {
    key: "waterfall",
    name: "\u52A0\u8F7D\u65F6\u5E8F",
    entity: "\u52A0\u8F7D\u65F6\u5E8F",
    desc: "\u6838\u5BF9\u8BF7\u6C42\u7F16\u53F7\u4E0E\u8D44\u6E90\u8DEF\u5F84\u540E\u6267\u884C\u8BB0\u5F55\u65F6\u5E8F\u3002",
    fields: ["\u8BF7\u6C42\u7F16\u53F7", "\u8D44\u6E90\u8DEF\u5F84", "\u8017\u65F6\u6BEB\u79D2", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u8BB0\u5F55\u65F6\u5E8F", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u8BB0\u5F55\u65F6\u5E8F": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u52A0\u8F7D\u65F6\u5E8F\u603B\u6570", "\u5F85\u786E\u8BA4\u52A0\u8F7D\u65F6\u5E8F", "\u5DF2\u786E\u8BA4\u52A0\u8F7D\u65F6\u5E8F"]
  },
  {
    key: "scriptcost",
    name: "\u811A\u672C\u5F00\u9500",
    entity: "\u811A\u672C\u5F00\u9500",
    desc: "\u6838\u5BF9\u811A\u672C\u8DEF\u5F84\u4E0E\u89E3\u6790\u8017\u65F6\u540E\u6267\u884C\u786E\u8BA4\u5F00\u9500\u3002",
    fields: ["\u811A\u672C\u8DEF\u5F84", "\u89E3\u6790\u8017\u65F6", "\u6267\u884C\u8017\u65F6", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u5F00\u9500", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u5F00\u9500": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u811A\u672C\u5F00\u9500\u603B\u6570", "\u5F85\u786E\u8BA4\u811A\u672C\u5F00\u9500", "\u5DF2\u786E\u8BA4\u811A\u672C\u5F00\u9500"]
  },
  {
    key: "layout",
    name: "\u5E03\u5C40\u504F\u79FB",
    entity: "\u5E03\u5C40\u504F\u79FB",
    desc: "\u6838\u5BF9\u504F\u79FB\u5206\u6570\u4E0E\u89E6\u53D1\u5143\u7D20\u540E\u6267\u884C\u767B\u8BB0\u504F\u79FB\u3002",
    fields: ["\u504F\u79FB\u5206\u6570", "\u89E6\u53D1\u5143\u7D20", "\u8BB0\u5F55\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u767B\u8BB0\u504F\u79FB", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u767B\u8BB0\u504F\u79FB": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u5E03\u5C40\u504F\u79FB\u603B\u6570", "\u5F85\u786E\u8BA4\u5E03\u5C40\u504F\u79FB", "\u5DF2\u786E\u8BA4\u5E03\u5C40\u504F\u79FB"]
  },
  {
    key: "paint",
    name: "\u7ED8\u5236\u4E8B\u4EF6",
    entity: "\u7ED8\u5236\u4E8B\u4EF6",
    desc: "\u6838\u5BF9\u4E8B\u4EF6\u7C7B\u578B\u4E0E\u6D89\u53CA\u5143\u7D20\u540E\u6267\u884C\u8BB0\u5F55\u4E8B\u4EF6\u3002",
    fields: ["\u4E8B\u4EF6\u7C7B\u578B", "\u6D89\u53CA\u5143\u7D20", "\u53D1\u751F\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u8BB0\u5F55\u4E8B\u4EF6", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u8BB0\u5F55\u4E8B\u4EF6": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u7ED8\u5236\u4E8B\u4EF6\u603B\u6570", "\u5F85\u786E\u8BA4\u7ED8\u5236\u4E8B\u4EF6", "\u5DF2\u786E\u8BA4\u7ED8\u5236\u4E8B\u4EF6"]
  },
  {
    key: "cache",
    name: "\u7F13\u5B58\u7B56\u7565",
    entity: "\u7F13\u5B58\u7B56\u7565",
    desc: "\u6838\u5BF9\u8D44\u6E90\u8DEF\u5F84\u4E0E\u7F13\u5B58\u547D\u4E2D\u540E\u6267\u884C\u786E\u8BA4\u7B56\u7565\u3002",
    fields: ["\u8D44\u6E90\u8DEF\u5F84", "\u7F13\u5B58\u547D\u4E2D", "\u8FC7\u671F\u7B56\u7565", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u7B56\u7565", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u7B56\u7565": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u7F13\u5B58\u7B56\u7565\u603B\u6570", "\u5F85\u786E\u8BA4\u7F13\u5B58\u7B56\u7565", "\u5DF2\u786E\u8BA4\u7F13\u5B58\u7B56\u7565"]
  },
  {
    key: "prefetch",
    name: "\u9884\u52A0\u8F7D\u9879",
    entity: "\u9884\u52A0\u8F7D\u9879",
    desc: "\u6838\u5BF9\u76EE\u6807\u8DEF\u5F84\u4E0E\u9884\u8F7D\u7B56\u7565\u540E\u6267\u884C\u786E\u8BA4\u9884\u8F7D\u3002",
    fields: ["\u76EE\u6807\u8DEF\u5F84", "\u9884\u8F7D\u7B56\u7565", "\u89E6\u53D1\u65F6\u673A", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u9884\u8F7D", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u9884\u8F7D": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u9884\u52A0\u8F7D\u9879\u603B\u6570", "\u5F85\u786E\u8BA4\u9884\u52A0\u8F7D\u9879", "\u5DF2\u786E\u8BA4\u9884\u52A0\u8F7D\u9879"]
  },
  {
    key: "font",
    name: "\u5B57\u4F53\u52A0\u8F7D",
    entity: "\u5B57\u4F53\u52A0\u8F7D",
    desc: "\u6838\u5BF9\u5B57\u4F53\u540D\u79F0\u4E0E\u52A0\u8F7D\u8017\u65F6\u540E\u6267\u884C\u786E\u8BA4\u5B57\u4F53\u3002",
    fields: ["\u5B57\u4F53\u540D\u79F0", "\u6587\u4EF6\u683C\u5F0F", "\u52A0\u8F7D\u8017\u65F6", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u5B57\u4F53", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u5B57\u4F53": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u5B57\u4F53\u52A0\u8F7D\u603B\u6570", "\u5F85\u786E\u8BA4\u5B57\u4F53\u52A0\u8F7D", "\u5DF2\u786E\u8BA4\u5B57\u4F53\u52A0\u8F7D"]
  },
  {
    key: "image",
    name: "\u56FE\u7247\u52A0\u8F7D",
    entity: "\u56FE\u7247\u52A0\u8F7D",
    desc: "\u6838\u5BF9\u56FE\u7247\u8DEF\u5F84\u4E0E\u538B\u7F29\u6BD4\u540E\u6267\u884C\u786E\u8BA4\u56FE\u7247\u3002",
    fields: ["\u56FE\u7247\u8DEF\u5F84", "\u539F\u59CB\u5C3A\u5BF8", "\u538B\u7F29\u6BD4", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u56FE\u7247", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u56FE\u7247": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u56FE\u7247\u52A0\u8F7D\u603B\u6570", "\u5F85\u786E\u8BA4\u56FE\u7247\u52A0\u8F7D", "\u5DF2\u786E\u8BA4\u56FE\u7247\u52A0\u8F7D"]
  },
  {
    key: "thirdparty",
    name: "\u4E09\u65B9\u811A\u672C",
    entity: "\u4E09\u65B9\u811A\u672C",
    desc: "\u6838\u5BF9\u811A\u672C\u6765\u6E90\u4E0E\u6CE8\u5165\u65B9\u5F0F\u540E\u6267\u884C\u786E\u8BA4\u4E09\u65B9\u3002",
    fields: ["\u811A\u672C\u6765\u6E90", "\u6CE8\u5165\u65B9\u5F0F", "\u52A0\u8F7D\u540E\u679C", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u4E09\u65B9", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u4E09\u65B9": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u4E09\u65B9\u811A\u672C\u603B\u6570", "\u5F85\u786E\u8BA4\u4E09\u65B9\u811A\u672C", "\u5DF2\u786E\u8BA4\u4E09\u65B9\u811A\u672C"]
  },
  {
    key: "dom",
    name: "DOM\u8282\u70B9",
    entity: "DOM\u8282\u70B9",
    desc: "\u6838\u5BF9\u8282\u70B9\u6807\u7B7E\u4E0E\u5B50\u8282\u70B9\u6570\u540E\u6267\u884C\u786E\u8BA4\u8282\u70B9\u3002",
    fields: ["\u8282\u70B9\u6807\u7B7E", "\u5B50\u8282\u70B9\u6570", "\u6E32\u67D3\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u8282\u70B9", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u8282\u70B9": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["DOM\u8282\u70B9\u603B\u6570", "\u5F85\u786E\u8BA4DOM\u8282\u70B9", "\u5DF2\u786E\u8BA4DOM\u8282\u70B9"]
  },
  {
    key: "lazy",
    name: "\u61D2\u52A0\u8F7D\u9879",
    entity: "\u61D2\u52A0\u8F7D\u9879",
    desc: "\u6838\u5BF9\u7EC4\u4EF6\u8DEF\u5F84\u4E0E\u53EF\u89C1\u9608\u503C\u540E\u6267\u884C\u786E\u8BA4\u61D2\u8F7D\u3002",
    fields: ["\u7EC4\u4EF6\u8DEF\u5F84", "\u53EF\u89C1\u9608\u503C", "\u89E6\u53D1\u6EDA\u52A8", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u61D2\u8F7D", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u61D2\u8F7D": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u61D2\u52A0\u8F7D\u9879\u603B\u6570", "\u5F85\u786E\u8BA4\u61D2\u52A0\u8F7D\u9879", "\u5DF2\u786E\u8BA4\u61D2\u52A0\u8F7D\u9879"]
  },
  {
    key: "tree",
    name: "\u6447\u6811\u7ED3\u679C",
    entity: "\u6447\u6811\u7ED3\u679C",
    desc: "\u6838\u5BF9\u5165\u53E3\u6A21\u5757\u4E0E\u79FB\u9664\u5BFC\u51FA\u540E\u6267\u884C\u786E\u8BA4\u6447\u6811\u3002",
    fields: ["\u5165\u53E3\u6A21\u5757", "\u79FB\u9664\u5BFC\u51FA", "\u56DE\u6536\u4F53\u79EF", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u6447\u6811", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u6447\u6811": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u6447\u6811\u7ED3\u679C\u603B\u6570", "\u5F85\u786E\u8BA4\u6447\u6811\u7ED3\u679C", "\u5DF2\u786E\u8BA4\u6447\u6811\u7ED3\u679C"]
  },
  {
    key: "report",
    name: "\u6027\u80FD\u62A5\u544A",
    entity: "\u6027\u80FD\u62A5\u544A",
    desc: "\u6838\u5BF9\u62A5\u544A\u6807\u9898\u4E0E\u8986\u76D6\u7248\u672C\u540E\u6267\u884C\u53D1\u5E03\u62A5\u544A\u3002",
    fields: ["\u62A5\u544A\u6807\u9898", "\u8986\u76D6\u7248\u672C", "\u751F\u6210\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u53D1\u5E03\u62A5\u544A", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u53D1\u5E03\u62A5\u544A": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u6027\u80FD\u62A5\u544A\u603B\u6570", "\u5F85\u786E\u8BA4\u6027\u80FD\u62A5\u544A", "\u5DF2\u786E\u8BA4\u6027\u80FD\u62A5\u544A"]
  },
  {
    key: "baseline",
    name: "\u6027\u80FD\u57FA\u7EBF",
    entity: "\u6027\u80FD\u57FA\u7EBF",
    desc: "\u6838\u5BF9\u57FA\u7EBF\u7248\u672C\u4E0E\u57FA\u7EBF\u6570\u503C\u540E\u6267\u884C\u767B\u8BB0\u57FA\u7EBF\u3002",
    fields: ["\u57FA\u7EBF\u7248\u672C", "\u6D4B\u91CF\u6307\u6807", "\u57FA\u7EBF\u6570\u503C", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u767B\u8BB0\u57FA\u7EBF", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u767B\u8BB0\u57FA\u7EBF": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u6027\u80FD\u57FA\u7EBF\u603B\u6570", "\u5F85\u786E\u8BA4\u6027\u80FD\u57FA\u7EBF", "\u5DF2\u786E\u8BA4\u6027\u80FD\u57FA\u7EBF"]
  },
  {
    key: "compare",
    name: "\u5BF9\u6BD4\u5206\u6790",
    entity: "\u5BF9\u6BD4\u5206\u6790",
    desc: "\u6838\u5BF9\u57FA\u51C6\u5256\u9762\u4E0E\u76EE\u6807\u5256\u9762\u540E\u6267\u884C\u751F\u6210\u5BF9\u6BD4\u3002",
    fields: ["\u57FA\u51C6\u5256\u9762", "\u76EE\u6807\u5256\u9762", "\u5DEE\u5F02\u6BD4\u7387", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u751F\u6210\u5BF9\u6BD4", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u751F\u6210\u5BF9\u6BD4": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u5BF9\u6BD4\u5206\u6790\u603B\u6570", "\u5F85\u786E\u8BA4\u5BF9\u6BD4\u5206\u6790", "\u5DF2\u786E\u8BA4\u5BF9\u6BD4\u5206\u6790"]
  },
  {
    key: "traceimport",
    name: "\u6D4F\u89C8\u5668\u8F68\u8FF9\u5BFC\u5165",
    entity: "\u6D4F\u89C8\u5668\u8F68\u8FF9\u5BFC\u5165",
    desc: "\u5BFC\u5165\u771F\u5B9E\u6D4F\u89C8\u5668\u6027\u80FD\u8BB0\u5F55\uFF08\u5BB9\u5FCD\u5C3E\u90E8\u4E2D\u65AD\uFF09\uFF0C\u62BD\u53D6\u5BFC\u822A\u4E0E\u8D44\u6E90\u8BC1\u636E\uFF0C\u5BFC\u5165\u5373\u843D\u811A\u672C\u590D\u6838\u5F85\u529E\u3002",
    fields: ["\u5BFC\u5165\u7F16\u53F7", "\u811A\u672C\u540D\u79F0", "\u91C7\u96C6\u8F6E\u6B21", "\u6765\u6E90\u6587\u4EF6\u540D", "\u5BFC\u822A\u6761\u6570", "\u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5", "\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5", "\u6587\u4EF6\u5B8C\u6574\u6027", "\u5185\u5BB9\u6307\u7EB9", "\u5BFC\u5165\u65F6\u523B", "\u8D1F\u8D23\u4EBA", "\u9644\u6CE8"],
    statuses: ["\u811A\u672C\u590D\u6838\u5F85\u529E", "\u5F85\u590D\u6D4B", "\u590D\u6D4B\u901A\u8FC7", "\u590D\u6D4B\u9A73\u56DE", "\u5DF2\u4F5C\u5E9F"],
    actions: ["\u63D0\u4EA4\u590D\u6838", "\u9886\u7528\u590D\u6D4B", "\u590D\u6D4B\u901A\u8FC7", "\u590D\u6D4B\u9A73\u56DE", "\u4F5C\u5E9F"],
    hold: {
      action: "\u590D\u6D4B\u901A\u8FC7",
      source: "tracewindow",
      match_field: "\u91C7\u96C6\u8F6E\u6B21",
      source_match_field: "\u6240\u5C5E\u8F6E\u6B21",
      source_status: "\u5F85\u786E\u8BA4",
      message: "\u8BE5\u8F6E\u6B21\u4ECD\u6709\u5BFC\u822A\u65F6\u95F4\u6BB5\u672A\u786E\u8BC1\uFF08\u5F85\u8BC1\u5B9E/\u5F85\u786E\u8BA4\uFF09\uFF0C\u4E0D\u80FD\u590D\u6D4B\u901A\u8FC7\uFF1A\u5148\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u6216\u4EC5\u5BF9\u5DF2\u786E\u8BC1\u6BB5\u9886\u7528"
    },
    actionTargets: { "\u63D0\u4EA4\u590D\u6838": "\u811A\u672C\u590D\u6838\u5F85\u529E", "\u9886\u7528\u590D\u6D4B": "\u5F85\u590D\u6D4B", "\u590D\u6D4B\u901A\u8FC7": "\u590D\u6D4B\u901A\u8FC7", "\u590D\u6D4B\u9A73\u56DE": "\u590D\u6D4B\u9A73\u56DE", "\u4F5C\u5E9F": "\u5DF2\u4F5C\u5E9F" },
    metrics: ["\u8F68\u8FF9\u5BFC\u5165\u603B\u6570", "\u811A\u672C\u590D\u6838\u5F85\u529E", "\u5C3E\u90E8\u4E2D\u65AD\u5BFC\u5165"]
  },
  {
    key: "tracewindow",
    name: "\u5BFC\u822A\u65F6\u95F4\u6BB5",
    entity: "\u5BFC\u822A\u65F6\u95F4\u6BB5",
    desc: "\u4ECE\u8F68\u8FF9\u4E2D\u62BD\u53D6\u7684\u5BFC\u822A\u539F\u65F6\u95F4\u6BB5\uFF0C\u8BC1\u636E\u72B6\u6001\u6807\u660E\u662F\u5426\u5177\u5907\u5B8C\u6574\u8D44\u6E90\u751F\u547D\u5468\u671F\uFF0C\u4F9B\u590D\u67E5\u4EBA\u9009\u53D6\u590D\u6D4B\u3002",
    fields: ["\u65F6\u95F4\u6BB5\u7F16\u53F7", "\u6240\u5C5E\u8F6E\u6B21", "\u5BFC\u5165\u7F16\u53F7", "\u5BFC\u822A\u5E8F\u53F7", "\u9875\u9762URL", "\u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2", "\u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2", "\u8BC1\u636E\u72B6\u6001", "\u8D44\u6E90\u6761\u6570", "\u5B8C\u6574\u8D44\u6E90\u6570", "\u8BC1\u636E\u8BF4\u660E", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u786E\u8BA4\u65F6\u95F4\u6BB5", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u786E\u8BA4\u65F6\u95F4\u6BB5": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u5BFC\u822A\u65F6\u95F4\u6BB5\u603B\u6570", "\u5F85\u786E\u8BA4\u65F6\u95F4\u6BB5", "\u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5"]
  },
  {
    key: "traceclaim",
    name: "\u590D\u6D4B\u9886\u7528\u8BB0\u5F55",
    entity: "\u590D\u6D4B\u9886\u7528\u8BB0\u5F55",
    desc: "\u590D\u67E5\u4EBA\u5BF9\u5BFC\u822A\u65F6\u95F4\u6BB5\u7684\u9886\u7528\u4E0E\u590D\u6D4B\u8D44\u683C\u5224\u5B9A\uFF1B\u5DF2\u786E\u8BC1\u6BB5\u53EF\u76F4\u63A5\u590D\u6D4B\uFF0C\u65E0\u8BC1\u636E\u6BB5\u987B\u7B49\u5B8C\u6574\u6587\u4EF6\u3002",
    fields: ["\u9886\u7528\u7F16\u53F7", "\u6240\u5C5E\u8F6E\u6B21", "\u5BFC\u5165\u7F16\u53F7", "\u65F6\u95F4\u6BB5\u7F16\u53F7", "\u811A\u672C\u540D\u79F0", "\u590D\u6D4B\u4EBA", "\u9886\u7528\u65F6\u523B", "\u590D\u6D4B\u8D44\u683C", "\u4F9D\u636E\u8BF4\u660E", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u767B\u8BB0\u9886\u7528", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u767B\u8BB0\u9886\u7528": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u9886\u7528\u8BB0\u5F55\u603B\u6570", "\u5F85\u786E\u8BA4\u9886\u7528", "\u5141\u8BB8\u590D\u6D4B\u9886\u7528"]
  },
  {
    key: "traceactivity",
    name: "\u8F68\u8FF9\u6D3B\u52A8\u8BB0\u5F55",
    entity: "\u8F68\u8FF9\u6D3B\u52A8\u8BB0\u5F55",
    desc: "\u8F68\u8FF9\u5BFC\u5165\u3001\u9886\u7528\u3001\u8865\u9F50\u7684\u4E0D\u53EF\u53D8\u4E8B\u5B9E\u6D41\u6C34\uFF1B\u65E7\u8BB0\u5F55\u4ECD\u80FD\u6307\u51FA\u5F53\u65F6\u54EA\u4E9B\u5B9E\u9645\u65F6\u95F4\u6BB5\u6CA1\u6709\u8BC1\u636E\u3002",
    fields: ["\u8BB0\u5F55\u7F16\u53F7", "\u6240\u5C5E\u8F6E\u6B21", "\u6D3B\u52A8\u7C7B\u578B", "\u6D3B\u52A8\u65F6\u523B", "\u64CD\u4F5C\u4EBA", "\u6D89\u53CA\u65F6\u95F4\u6BB5", "\u8BC1\u636E\u7ED3\u8BBA", "\u6D3B\u52A8\u8BF4\u660E", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u9644\u6CE8"],
    statuses: ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"],
    actions: ["\u5F52\u6863\u8BB0\u5F55", "\u63D0\u4EA4\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55"],
    hold: null,
    actionTargets: { "\u5F52\u6863\u8BB0\u5F55": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" },
    metrics: ["\u6D3B\u52A8\u8BB0\u5F55\u603B\u6570", "\u5F85\u786E\u8BA4\u6D3B\u52A8", "\u5DF2\u5F52\u6863\u6D3B\u52A8"]
  }
];
var MODULE_BY_KEY = new Map(
  MODULES.map((item) => [item.key, item])
);

// ../frontend/src/domain/profile.ts
var profile_exports = {};
__export(profile_exports, {
  ACTION_RULES: () => ACTION_RULES,
  ENTITY: () => ENTITY,
  FIELDS: () => FIELDS,
  MODULE: () => MODULE,
  NAME: () => NAME,
  OPERATION_TERM: () => OPERATION_TERM,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS,
  STATUS_ORDER: () => STATUS_ORDER,
  actionTarget: () => actionTarget,
  aggregations: () => aggregations,
  compareMetrics: () => compareMetrics,
  detectAnomalies: () => detectAnomalies,
  domainSnapshot: () => domainSnapshot,
  exportProfileReport: () => exportProfileReport,
  validate: () => validate,
  validateCrossModule: () => validateCrossModule
});
var MODULE = "profile";
var ENTITY = "\u5256\u6790\u5256\u9762";
var NAME = "\u5256\u6790\u5256\u9762";
var OPERATION_TERM = "\u786E\u8BA4\u5256\u9762";
var FIELDS = ["\u5256\u9762\u540D\u79F0", "\u91C7\u96C6\u65F6\u523B", "\u9875\u9762URL", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS = ["\u5256\u9762\u540D\u79F0", "\u91C7\u96C6\u65F6\u523B", "\u9875\u9762URL"];
var STATUS_ORDER = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES = { "\u786E\u8BA4\u5256\u9762": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate(values) {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim());
  const warnings = [];
  const urlValue = (values["\u9875\u9762URL"] || "").trim();
  if (urlValue && !/^https?:\/\/.+/.test(urlValue)) {
    warnings.push("\u9875\u9762URL\u5E94\u4EE5http://\u6216https://\u5F00\u5934");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^PROF-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3APROF-XXXX");
  }
  const versionValue = (values["\u751F\u6548\u7248\u672C"] || "").trim();
  if (versionValue && !/^\d+\.\d+\.\d+$/.test(versionValue)) {
    warnings.push("\u751F\u6548\u7248\u672C\u683C\u5F0F\u5E94\u4E3Ax.y.z");
  }
  const profiles = listRows(MODULE);
  if (registeredId && profiles.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  if (!missing.length && !values["\u91C7\u96C6\u65F6\u523B"]?.trim()) {
    const now = (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", " ");
    missing.push("\u91C7\u96C6\u65F6\u523B\u4E0D\u53EF\u4E3A\u7A7A");
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule(values) {
  const issues = [];
  const url = (values["\u9875\u9762URL"] || "").trim();
  if (url) {
    const waterfalls = listRows("waterfall");
    const relatedWaterfalls = waterfalls.filter((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || "").includes(url));
    if (!relatedWaterfalls.length && waterfalls.length > 0) {
      issues.push("\u672A\u627E\u5230\u4E0E\u8BE5\u9875\u9762URL\u5339\u914D\u7684\u52A0\u8F7D\u65F6\u5E8F\u8BB0\u5F55");
    }
    const baselines = listRows("baseline");
    const relatedBaselines = baselines.filter((row) => String(row["\u57FA\u7EBF\u7248\u672C"] || "").includes(values["\u751F\u6548\u7248\u672C"] || ""));
    if (!relatedBaselines.length && baselines.length > 0) {
      issues.push("\u672A\u627E\u5230\u4E0E\u5F53\u524D\u7248\u672C\u5339\u914D\u7684\u6027\u80FD\u57FA\u7EBF");
    }
  }
  return issues;
}
function aggregations(rows) {
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const totalScriptCost = listRows("scriptcost").reduce((sum, row) => {
    const cost = parseFloat(String(row["\u6267\u884C\u8017\u65F6"] || "0"));
    return sum + (isNaN(cost) ? 0 : cost);
  }, 0);
  const totalLayoutShifts = listRows("layout").filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const totalPaintEvents = listRows("paint").filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  return {
    confirmedProfiles: confirmed,
    relatedScriptCost: totalScriptCost,
    relatedLayoutShifts: totalLayoutShifts,
    relatedPaintEvents: totalPaintEvents,
    avgCostPerProfile: confirmed > 0 ? Math.round(totalScriptCost / confirmed) : 0,
    healthScore: calculateProfileHealth(rows)
  };
}
function calculateProfileHealth(rows) {
  if (!rows.length) return 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const abnormal = rows.filter((row) => row.abnormal).length;
  const base = confirmed / rows.length * 60 + (rows.length - abnormal) / rows.length * 40;
  return Math.round(Math.min(100, Math.max(0, base)));
}
function domainSnapshot(rows) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations(rows)
  };
}
function compareMetrics(a, b) {
  return {
    before: aggregations(a),
    after: aggregations(b),
    delta: {
      profiles: b.length - a.length,
      confirmed: aggregations(b).confirmedProfiles - aggregations(a).confirmedProfiles,
      health: aggregations(b).healthScore - aggregations(a).healthScore
    }
  };
}
function exportProfileReport(rows) {
  const headers = [...FIELDS, "status", "pending", "abnormal", "healthScore"];
  const aggs = aggregations(rows);
  const data = rows.map((row) => {
    const fieldValues = FIELDS.map((f) => String(row[f] ?? ""));
    return [...fieldValues, String(row.status), String(row.pending), String(row.abnormal), String(aggs.healthScore)];
  });
  return { headers, data };
}
function actionTarget(action) {
  return ACTION_RULES[action];
}
function detectAnomalies(rows) {
  const anomalies = [];
  for (const row of rows) {
    const url = String(row["\u9875\u9762URL"] || "");
    const registeredId = String(row["\u767B\u8BB0\u7F16\u53F7"] || "");
    if (url && !url.startsWith("http")) {
      anomalies.push({ rowId: Number(row.id), message: `\u7F16\u53F7${registeredId}\u7684\u9875\u9762URL\u683C\u5F0F\u5F02\u5E38` });
    }
    const duplicates = rows.filter((r) => r["\u767B\u8BB0\u7F16\u53F7"] === registeredId);
    if (duplicates.length > 1) {
      anomalies.push({ rowId: Number(row.id), message: `\u767B\u8BB0\u7F16\u53F7${registeredId}\u5B58\u5728\u91CD\u590D` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/bundle.ts
var bundle_exports = {};
__export(bundle_exports, {
  ACTION_RULES: () => ACTION_RULES2,
  ENTITY: () => ENTITY2,
  FIELDS: () => FIELDS2,
  MODULE: () => MODULE2,
  NAME: () => NAME2,
  OPERATION_TERM: () => OPERATION_TERM2,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS2,
  STATUS_ORDER: () => STATUS_ORDER2,
  actionTarget: () => actionTarget2,
  aggregations: () => aggregations2,
  compareBundles: () => compareBundles,
  detectAnomalies: () => detectAnomalies2,
  domainSnapshot: () => domainSnapshot2,
  validate: () => validate2,
  validateCrossModule: () => validateCrossModule2
});
var MODULE2 = "bundle";
var ENTITY2 = "\u8D44\u6E90\u6346\u5305";
var NAME2 = "\u8D44\u6E90\u6346\u5305";
var OPERATION_TERM2 = "\u786E\u8BA4\u6346\u5305";
var FIELDS2 = ["\u6346\u5305\u540D\u79F0", "\u6587\u4EF6\u6570\u91CF", "\u603B\u4F53\u79EF", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS2 = ["\u6346\u5305\u540D\u79F0", "\u6587\u4EF6\u6570\u91CF", "\u603B\u4F53\u79EF"];
var STATUS_ORDER2 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES2 = { "\u786E\u8BA4\u6346\u5305": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate2(values) {
  const missing = REQUIRED_FIELDS2.filter((field) => !values[field]?.trim());
  const warnings = [];
  const fileCount = parseInt((values["\u6587\u4EF6\u6570\u91CF"] || "").trim(), 10);
  if (isNaN(fileCount) || fileCount < 1) {
    warnings.push("\u6587\u4EF6\u6570\u91CF\u5FC5\u987B\u4E3A\u4E0D\u5C0F\u4E8E1\u7684\u6574\u6570");
  }
  if (fileCount > 1e4) {
    warnings.push("\u6587\u4EF6\u6570\u91CF\u8D85\u8FC710000\uFF0C\u8BF7\u786E\u8BA4\u6570\u636E");
  }
  const volume = (values["\u603B\u4F53\u79EF"] || "").trim();
  if (volume && !/(\d+)\s*(KB|MB|GB|bytes?)/i.test(volume)) {
    warnings.push("\u603B\u4F53\u79EF\u8BF7\u5305\u542B\u5355\u4F4D\uFF0C\u5982 2.5MB");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^BUND-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ABUND-XXXX");
  }
  const bundles = listRows(MODULE2);
  if (registeredId && bundles.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule2(values) {
  const issues = [];
  const bundleName = (values["\u6346\u5305\u540D\u79F0"] || "").trim();
  if (bundleName) {
    const chunks = listRows("chunk");
    const relatedChunks = chunks.filter((row) => String(row["\u6240\u5C5E\u6346\u5305"] || "").includes(bundleName));
    if (!relatedChunks.length && chunks.length > 0) {
      issues.push("\u672A\u627E\u5230\u5C5E\u4E8E\u8BE5\u6346\u5305\u7684\u62C6\u5305\u5206\u7247");
    }
  }
  return issues;
}
function aggregations2(rows) {
  const totalFiles = rows.reduce((sum, row) => {
    const count = parseInt(String(row["\u6587\u4EF6\u6570\u91CF"] || "0"), 10);
    return sum + (isNaN(count) ? 0 : count);
  }, 0);
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const relatedChunks = listRows("chunk").reduce((count, row) => {
    const chunkBundle = String(row["\u6240\u5C5E\u6346\u5305"] || "");
    return count + (rows.some((r) => chunkBundle.includes(String(r["\u6346\u5305\u540D\u79F0"] || ""))) ? 1 : 0);
  }, 0);
  const volumeStats = computeVolumeStats(rows);
  return {
    totalFiles,
    avgFilesPerBundle: rows.length ? Math.round(totalFiles / rows.length) : 0,
    confirmedBundles: confirmed,
    relatedChunks,
    totalVolumeMB: volumeStats.totalMB,
    minBundleMB: volumeStats.minMB,
    maxBundleMB: volumeStats.maxMB,
    densityScore: calculateBundleDensity(rows)
  };
}
function parseVolumeMB(volume) {
  const match = volume.match(/([\d.]+)\s*(KB|MB|GB|bytes?)/i);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  const multipliers = { BYTES: 1e-6, KB: 1e-3, MB: 1, GB: 1e3 };
  return value * (multipliers[unit] || 0);
}
function computeVolumeStats(rows) {
  let totalMB = 0;
  let minMB = Infinity;
  let maxMB = 0;
  for (const row of rows) {
    const mb = parseVolumeMB(String(row["\u603B\u4F53\u79EF"] || "0"));
    totalMB += mb;
    if (mb < minMB) minMB = mb;
    if (mb > maxMB) maxMB = mb;
  }
  return { totalMB: Math.round(totalMB * 100) / 100, minMB: minMB === Infinity ? 0 : minMB, maxMB };
}
function calculateBundleDensity(rows) {
  if (!rows.length) return 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const totalFiles = rows.reduce((sum, row) => {
    const count = parseInt(String(row["\u6587\u4EF6\u6570\u91CF"] || "0"), 10);
    return sum + (isNaN(count) ? 0 : count);
  }, 0);
  const ratio = rows.length ? confirmed / rows.length : 0;
  const fileFactor = Math.min(1, totalFiles / 100);
  return Math.round((ratio * 60 + fileFactor * 40) * 100) / 100;
}
function domainSnapshot2(rows) {
  return {
    module: MODULE2,
    entity: ENTITY2,
    artifact: `${ENTITY2}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER2.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations2(rows)
  };
}
function compareBundles(a, b) {
  const aAgg = aggregations2(a);
  const bAgg = aggregations2(b);
  return {
    before: aAgg,
    after: bAgg,
    volumeChange: bAgg.totalVolumeMB - aAgg.totalVolumeMB,
    fileCountChange: bAgg.totalFiles - aAgg.totalFiles
  };
}
function actionTarget2(action) {
  return ACTION_RULES2[action];
}
function detectAnomalies2(rows) {
  const anomalies = [];
  for (const row of rows) {
    const count = parseInt(String(row["\u6587\u4EF6\u6570\u91CF"] || "0"), 10);
    if (count === 0) {
      anomalies.push({ rowId: Number(row.id), message: `\u6346\u5305${row["\u6346\u5305\u540D\u79F0"]}\u6587\u4EF6\u6570\u91CF\u4E3A0` });
    }
    const mb = parseVolumeMB(String(row["\u603B\u4F53\u79EF"] || ""));
    if (mb === 0) {
      anomalies.push({ rowId: Number(row.id), message: `\u6346\u5305${row["\u6346\u5305\u540D\u79F0"]}\u603B\u4F53\u79EF\u8BA1\u7B97\u5F02\u5E38` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/chunk.ts
var chunk_exports = {};
__export(chunk_exports, {
  ACTION_RULES: () => ACTION_RULES3,
  ENTITY: () => ENTITY3,
  FIELDS: () => FIELDS3,
  MODULE: () => MODULE3,
  NAME: () => NAME3,
  OPERATION_TERM: () => OPERATION_TERM3,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS3,
  STATUS_ORDER: () => STATUS_ORDER3,
  actionTarget: () => actionTarget3,
  aggregations: () => aggregations3,
  detectAnomalies: () => detectAnomalies3,
  domainSnapshot: () => domainSnapshot3,
  validate: () => validate3,
  validateCrossModule: () => validateCrossModule3
});
var MODULE3 = "chunk";
var ENTITY3 = "\u62C6\u5305\u5206\u7247";
var NAME3 = "\u62C6\u5305\u5206\u7247";
var OPERATION_TERM3 = "\u786E\u8BA4\u5206\u7247";
var FIELDS3 = ["\u5206\u7247\u7F16\u53F7", "\u6240\u5C5E\u6346\u5305", "\u5206\u7247\u5C3A\u5BF8", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS3 = ["\u5206\u7247\u7F16\u53F7", "\u6240\u5C5E\u6346\u5305", "\u5206\u7247\u5C3A\u5BF8"];
var STATUS_ORDER3 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES3 = { "\u786E\u8BA4\u5206\u7247": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate3(values) {
  const missing = REQUIRED_FIELDS3.filter((field) => !values[field]?.trim());
  const warnings = [];
  const chunkId = (values["\u5206\u7247\u7F16\u53F7"] || "").trim();
  if (chunkId && !/^CHUN-\d{4}$/.test(chunkId)) {
    warnings.push("\u5206\u7247\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ACHUN-XXXX");
  }
  const size = (values["\u5206\u7247\u5C3A\u5BF8"] || "").trim();
  if (size && !/(\d+)\s*(KB|MB|bytes?)/i.test(size)) {
    warnings.push("\u5206\u7247\u5C3A\u5BF8\u8BF7\u5305\u542B\u5355\u4F4D\uFF0C\u5982128KB");
  }
  const bundleName = (values["\u6240\u5C5E\u6346\u5305"] || "").trim();
  if (bundleName) {
    const bundles = listRows("bundle");
    if (!bundles.some((row) => String(row["\u6346\u5305\u540D\u79F0"] || "").includes(bundleName) || String(row["\u767B\u8BB0\u7F16\u53F7"] || "") === bundleName)) {
      warnings.push(`\u6240\u5C5E\u6346\u5305"${bundleName}"\u5728\u8D44\u6E90\u6346\u5305\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  const chunks = listRows(MODULE3);
  if (registeredId && chunks.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule3(values) {
  const issues = [];
  const bundleName = (values["\u6240\u5C5E\u6346\u5305"] || "").trim();
  if (bundleName) {
    const bundles = listRows("bundle");
    const matchedBundle = bundles.find((row) => String(row["\u6346\u5305\u540D\u79F0"] || "").includes(bundleName));
    if (matchedBundle && matchedBundle.status !== "\u5DF2\u786E\u8BA4") {
      issues.push(`\u5173\u8054\u6346\u5305"${bundleName}"\u5C1A\u672A\u786E\u8BA4`);
    }
  }
  return issues;
}
function aggregations3(rows) {
  const totalSizeKB = rows.reduce((sum, row) => {
    const sizeMatch = String(row["\u5206\u7247\u5C3A\u5BF8"] || "").match(/([\d.]+)\s*(KB|MB|bytes?)/i);
    if (!sizeMatch) return sum;
    const value = parseFloat(sizeMatch[1]);
    const unit = sizeMatch[2].toUpperCase();
    return sum + (unit === "MB" ? value * 1024 : unit === "BYTES" ? value / 1024 : value);
  }, 0);
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const bundlesReferenced = new Set(rows.map((row) => String(row["\u6240\u5C5E\u6346\u5305"] || ""))).size;
  return {
    totalSizeKB: Math.round(totalSizeKB * 100) / 100,
    totalSizeMB: Math.round(totalSizeKB / 1024 * 100) / 100,
    confirmedChunks: confirmed,
    bundlesReferenced,
    avgChunkSizeKB: rows.length ? Math.round(totalSizeKB / rows.length * 100) / 100 : 0,
    fragmentationIndex: calculateFragmentation(rows)
  };
}
function calculateFragmentation(rows) {
  if (!rows.length) return 0;
  const sizes = rows.map((row) => {
    const match = String(row["\u5206\u7247\u5C3A\u5BF8"] || "").match(/([\d.]+)\s*(KB|MB|bytes?)/i);
    if (!match) return 0;
    const value = parseFloat(match[1]);
    return match[2].toUpperCase() === "MB" ? value * 1024 : match[2].toUpperCase() === "BYTES" ? value / 1024 : value;
  });
  const avg = sizes.reduce((a, b) => a + b, 0) / sizes.length;
  if (!avg) return 0;
  const variance = sizes.reduce((a, b) => a + (b - avg) ** 2, 0) / sizes.length;
  return Math.round(Math.sqrt(variance) / avg * 100) / 100;
}
function domainSnapshot3(rows) {
  return {
    module: MODULE3,
    entity: ENTITY3,
    artifact: `${ENTITY3}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER3.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations3(rows)
  };
}
function actionTarget3(action) {
  return ACTION_RULES3[action];
}
function detectAnomalies3(rows) {
  const anomalies = [];
  const bundleRefs = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const bundleName = String(row["\u6240\u5C5E\u6346\u5305"] || "");
    const sizeMatch = String(row["\u5206\u7247\u5C3A\u5BF8"] || "").match(/([\d.]+)\s*(KB|MB|bytes?)/i);
    if (!sizeMatch) {
      anomalies.push({ rowId: Number(row.id), message: `\u5206\u7247${row["\u5206\u7247\u7F16\u53F7"]}\u5C3A\u5BF8\u683C\u5F0F\u65E0\u6CD5\u89E3\u6790` });
    }
    bundleRefs.set(bundleName, (bundleRefs.get(bundleName) || 0) + 1);
  }
  for (const [bundle, count] of bundleRefs) {
    if (count > 100) {
      anomalies.push({ rowId: 0, message: `\u6346\u5305${bundle}\u5305\u542B${count}\u4E2A\u5206\u7247\uFF0C\u8D85\u8FC7100` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/waterfall.ts
var waterfall_exports = {};
__export(waterfall_exports, {
  ACTION_RULES: () => ACTION_RULES4,
  ENTITY: () => ENTITY4,
  FIELDS: () => FIELDS4,
  MODULE: () => MODULE4,
  NAME: () => NAME4,
  OPERATION_TERM: () => OPERATION_TERM4,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS4,
  STATUS_ORDER: () => STATUS_ORDER4,
  actionTarget: () => actionTarget4,
  aggregations: () => aggregations4,
  detectAnomalies: () => detectAnomalies4,
  domainSnapshot: () => domainSnapshot4,
  validate: () => validate4,
  validateCrossModule: () => validateCrossModule4
});
var MODULE4 = "waterfall";
var ENTITY4 = "\u52A0\u8F7D\u65F6\u5E8F";
var NAME4 = "\u52A0\u8F7D\u65F6\u5E8F";
var OPERATION_TERM4 = "\u8BB0\u5F55\u65F6\u5E8F";
var FIELDS4 = ["\u8BF7\u6C42\u7F16\u53F7", "\u8D44\u6E90\u8DEF\u5F84", "\u8017\u65F6\u6BEB\u79D2", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS4 = ["\u8BF7\u6C42\u7F16\u53F7", "\u8D44\u6E90\u8DEF\u5F84", "\u8017\u65F6\u6BEB\u79D2"];
var STATUS_ORDER4 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES4 = { "\u8BB0\u5F55\u65F6\u5E8F": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate4(values) {
  const missing = REQUIRED_FIELDS4.filter((field) => !values[field]?.trim());
  const warnings = [];
  const requestId = (values["\u8BF7\u6C42\u7F16\u53F7"] || "").trim();
  if (requestId && !/^WATE-\d{4}$/.test(requestId)) {
    warnings.push("\u8BF7\u6C42\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3AWATE-XXXX");
  }
  const cost = parseInt((values["\u8017\u65F6\u6BEB\u79D2"] || "").trim(), 10);
  if (isNaN(cost) || cost < 0) {
    warnings.push("\u8017\u65F6\u6BEB\u79D2\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  }
  if (cost > 6e4) {
    warnings.push("\u5355\u8BF7\u6C42\u8017\u65F6\u8D85\u8FC760\u79D2\uFF0C\u8BF7\u786E\u8BA4\u662F\u5426\u4E3A\u957F\u8F6E\u8BE2\u6216\u6162\u8BF7\u6C42");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  const waterfalls = listRows(MODULE4);
  if (registeredId && waterfalls.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule4(values) {
  const issues = [];
  const resourcePath = (values["\u8D44\u6E90\u8DEF\u5F84"] || "").trim();
  if (resourcePath) {
    const caches = listRows("cache");
    if (caches.length && !caches.some((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || "").includes(resourcePath))) {
      issues.push("\u672A\u627E\u5230\u4E0E\u8BE5\u8D44\u6E90\u8DEF\u5F84\u5339\u914D\u7684\u7F13\u5B58\u7B56\u7565");
    }
  }
  return issues;
}
function aggregations4(rows) {
  const totalCost = rows.reduce((sum, row) => {
    const cost = parseInt(String(row["\u8017\u65F6\u6BEB\u79D2"] || "0"), 10);
    return sum + (isNaN(cost) ? 0 : cost);
  }, 0);
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const slowRequests = rows.filter((row) => {
    const cost = parseInt(String(row["\u8017\u65F6\u6BEB\u79D2"] || "0"), 10);
    return !isNaN(cost) && cost > 5e3;
  }).length;
  const resourceTypes = categorizeResources(rows);
  return {
    totalCostMs: totalCost,
    totalCostSec: Math.round(totalCost / 1e3 * 100) / 100,
    avgCostMs: rows.length ? Math.round(totalCost / rows.length) : 0,
    slowRequests,
    confirmedTimelines: confirmed,
    resourceTypes,
    p50: calcPercentile(rows, 50),
    p90: calcPercentile(rows, 90),
    p99: calcPercentile(rows, 99),
    waterfallScore: calcWaterfallHealth(rows)
  };
}
function categorizeResources(rows) {
  const cats = {};
  for (const row of rows) {
    const path = String(row["\u8D44\u6E90\u8DEF\u5F84"] || "");
    let category = "other";
    if (/\.(js|mjs)($|\?)/i.test(path)) category = "js";
    else if (/\.(css)($|\?)/i.test(path)) category = "css";
    else if (/\.(png|jpg|jpeg|gif|svg|webp|avif)($|\?)/i.test(path)) category = "image";
    else if (/\.(woff2?|ttf|otf|eot)($|\?)/i.test(path)) category = "font";
    else if (/\.(json|xml)($|\?)/i.test(path)) category = "data";
    else if (/\/api\//i.test(path)) category = "api";
    cats[category] = (cats[category] || 0) + 1;
  }
  return cats;
}
function calcPercentile(rows, p) {
  if (!rows.length) return 0;
  const costs = rows.map((row) => {
    const cost = parseInt(String(row["\u8017\u65F6\u6BEB\u79D2"] || "0"), 10);
    return isNaN(cost) ? 0 : cost;
  }).sort((a, b) => a - b);
  const idx = Math.ceil(p / 100 * costs.length) - 1;
  return costs[Math.max(0, Math.min(idx, costs.length - 1))];
}
function calcWaterfallHealth(rows) {
  if (!rows.length) return 0;
  const avg = parseInt(String(rows.reduce((s, r) => {
    const c = parseInt(String(r["\u8017\u65F6\u6BEB\u79D2"] || "0"), 10);
    return s + (isNaN(c) ? 0 : c);
  }, 0) / rows.length));
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const perfScore = Math.max(0, 100 - Math.min(avg / 10, 100));
  const statusScore = rows.length ? confirmed / rows.length * 100 : 0;
  return Math.round(perfScore * 0.6 + statusScore * 0.4);
}
function domainSnapshot4(rows) {
  return {
    module: MODULE4,
    entity: ENTITY4,
    artifact: `${ENTITY4}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER4.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations4(rows)
  };
}
function actionTarget4(action) {
  return ACTION_RULES4[action];
}
function detectAnomalies4(rows) {
  const anomalies = [];
  for (const row of rows) {
    const cost = parseInt(String(row["\u8017\u65F6\u6BEB\u79D2"] || "0"), 10);
    if (!isNaN(cost) && cost > 3e4) {
      anomalies.push({ rowId: Number(row.id), message: `\u8BF7\u6C42${row["\u8BF7\u6C42\u7F16\u53F7"]}\u8017\u65F6${cost}ms\uFF0C\u8D85\u8FC730\u79D2` });
    }
    if (!isNaN(cost) && cost === 0) {
      anomalies.push({ rowId: Number(row.id), message: `\u8BF7\u6C42${row["\u8BF7\u6C42\u7F16\u53F7"]}\u8017\u65F6\u4E3A0\uFF0C\u53EF\u80FD\u4E3A\u7F13\u5B58\u547D\u4E2D` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/scriptcost.ts
var scriptcost_exports = {};
__export(scriptcost_exports, {
  ACTION_RULES: () => ACTION_RULES5,
  ENTITY: () => ENTITY5,
  FIELDS: () => FIELDS5,
  MODULE: () => MODULE5,
  NAME: () => NAME5,
  OPERATION_TERM: () => OPERATION_TERM5,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS5,
  STATUS_ORDER: () => STATUS_ORDER5,
  actionTarget: () => actionTarget5,
  aggregations: () => aggregations5,
  detectAnomalies: () => detectAnomalies5,
  domainSnapshot: () => domainSnapshot5,
  validate: () => validate5,
  validateCrossModule: () => validateCrossModule5
});
var MODULE5 = "scriptcost";
var ENTITY5 = "\u811A\u672C\u5F00\u9500";
var NAME5 = "\u811A\u672C\u5F00\u9500";
var OPERATION_TERM5 = "\u786E\u8BA4\u5F00\u9500";
var FIELDS5 = ["\u811A\u672C\u8DEF\u5F84", "\u89E3\u6790\u8017\u65F6", "\u6267\u884C\u8017\u65F6", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS5 = ["\u811A\u672C\u8DEF\u5F84", "\u89E3\u6790\u8017\u65F6", "\u6267\u884C\u8017\u65F6"];
var STATUS_ORDER5 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES5 = { "\u786E\u8BA4\u5F00\u9500": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate5(values) {
  const missing = REQUIRED_FIELDS5.filter((field) => !values[field]?.trim());
  const warnings = [];
  const scriptPath = (values["\u811A\u672C\u8DEF\u5F84"] || "").trim();
  if (scriptPath && !scriptPath.startsWith("/") && !/^https?:\/\//.test(scriptPath)) {
    warnings.push('\u811A\u672C\u8DEF\u5F84\u5E94\u4EE5"/"\u6216"http"\u5F00\u5934');
  }
  const parseCost = parseInt((values["\u89E3\u6790\u8017\u65F6"] || "").trim(), 10);
  const execCost = parseInt((values["\u6267\u884C\u8017\u65F6"] || "").trim(), 10);
  if (isNaN(parseCost) || parseCost < 0) warnings.push("\u89E3\u6790\u8017\u65F6\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  if (isNaN(execCost) || execCost < 0) warnings.push("\u6267\u884C\u8017\u65F6\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  if (!isNaN(parseCost) && !isNaN(execCost) && execCost < parseCost * 0.1) {
    warnings.push("\u6267\u884C\u8017\u65F6\u8FDC\u5C0F\u4E8E\u89E3\u6790\u8017\u65F6\uFF0C\u53EF\u80FD\u5B58\u5728\u7F13\u5B58\u9884\u70ED");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^SCRI-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ASCRI-XXXX");
  }
  const rows = listRows(MODULE5);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule5(values) {
  const issues = [];
  const scriptPath = (values["\u811A\u672C\u8DEF\u5F84"] || "").trim();
  if (scriptPath) {
    const thirdParties = listRows("thirdparty");
    if (thirdParties.length && !thirdParties.some((row) => String(row["\u811A\u672C\u6765\u6E90"] || "").includes(scriptPath))) {
      issues.push("\u8BE5\u811A\u672C\u8DEF\u5F84\u672A\u5728\u4E09\u65B9\u811A\u672C\u6A21\u5757\u4E2D\u767B\u8BB0");
    }
    const bundles = listRows("bundle");
    if (bundles.length && !bundles.some((row) => {
      const name = String(row["\u6346\u5305\u540D\u79F0"] || "");
      return name && scriptPath.includes(name);
    })) {
      issues.push("\u8BE5\u811A\u672C\u8DEF\u5F84\u672A\u5173\u8054\u4EFB\u4F55\u5DF2\u77E5\u8D44\u6E90\u6346\u5305");
    }
  }
  return issues;
}
function aggregations5(rows) {
  let totalParse = 0;
  let totalExec = 0;
  for (const row of rows) {
    const parse = parseInt(String(row["\u89E3\u6790\u8017\u65F6"] || "0"), 10);
    const exec = parseInt(String(row["\u6267\u884C\u8017\u65F6"] || "0"), 10);
    totalParse += isNaN(parse) ? 0 : parse;
    totalExec += isNaN(exec) ? 0 : exec;
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const blockedScripts = rows.filter((row) => {
    const total = parseInt(String(row["\u89E3\u6790\u8017\u65F6"] || "0"), 10) + parseInt(String(row["\u6267\u884C\u8017\u65F6"] || "0"), 10);
    return !isNaN(total) && total > 1e3;
  }).length;
  return {
    totalParseMs: totalParse,
    totalExecMs: totalExec,
    totalCostMs: totalParse + totalExec,
    avgParseMs: rows.length ? Math.round(totalParse / rows.length) : 0,
    avgExecMs: rows.length ? Math.round(totalExec / rows.length) : 0,
    confirmedCostItems: confirmed,
    blockedScripts,
    parseToExecRatio: totalExec ? Math.round(totalParse / totalExec * 100) / 100 : 0,
    costScore: calcScriptCostScore(rows)
  };
}
function calcScriptCostScore(rows) {
  if (!rows.length) return 0;
  let totalCost = 0;
  for (const row of rows) {
    const parse = parseInt(String(row["\u89E3\u6790\u8017\u65F6"] || "0"), 10);
    const exec = parseInt(String(row["\u6267\u884C\u8017\u65F6"] || "0"), 10);
    totalCost += isNaN(parse) ? 0 : parse;
    totalCost += isNaN(exec) ? 0 : exec;
  }
  const avgCost = totalCost / rows.length;
  return Math.round(Math.max(0, 100 - avgCost / 5));
}
function domainSnapshot5(rows) {
  return {
    module: MODULE5,
    entity: ENTITY5,
    artifact: `${ENTITY5}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER5.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations5(rows)
  };
}
function actionTarget5(action) {
  return ACTION_RULES5[action];
}
function detectAnomalies5(rows) {
  const anomalies = [];
  const paths = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const path = String(row["\u811A\u672C\u8DEF\u5F84"] || "");
    paths.set(path, (paths.get(path) || 0) + 1);
    const parse = parseInt(String(row["\u89E3\u6790\u8017\u65F6"] || "0"), 10);
    const exec = parseInt(String(row["\u6267\u884C\u8017\u65F6"] || "0"), 10);
    if (!isNaN(parse) && !isNaN(exec)) {
      if (exec === 0 && parse > 100) {
        anomalies.push({ rowId: Number(row.id), message: `${path}\u6709\u89E3\u6790\u8017\u65F6\u4F46\u65E0\u6267\u884C\u8017\u65F6\uFF0C\u7591\u4F3C\u88AB\u62E6\u622A` });
      }
    }
  }
  for (const [path, count] of paths) {
    if (count > 1) {
      anomalies.push({ rowId: 0, message: `\u811A\u672C\u8DEF\u5F84${path}\u5B58\u5728${count}\u6761\u91CD\u590D\u8BB0\u5F55` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/layout.ts
var layout_exports = {};
__export(layout_exports, {
  ACTION_RULES: () => ACTION_RULES6,
  ENTITY: () => ENTITY6,
  FIELDS: () => FIELDS6,
  MODULE: () => MODULE6,
  NAME: () => NAME6,
  OPERATION_TERM: () => OPERATION_TERM6,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS6,
  STATUS_ORDER: () => STATUS_ORDER6,
  actionTarget: () => actionTarget6,
  aggregations: () => aggregations6,
  detectAnomalies: () => detectAnomalies6,
  domainSnapshot: () => domainSnapshot6,
  validate: () => validate6,
  validateCrossModule: () => validateCrossModule6
});
var MODULE6 = "layout";
var ENTITY6 = "\u5E03\u5C40\u504F\u79FB";
var NAME6 = "\u5E03\u5C40\u504F\u79FB";
var OPERATION_TERM6 = "\u767B\u8BB0\u504F\u79FB";
var FIELDS6 = ["\u504F\u79FB\u5206\u6570", "\u89E6\u53D1\u5143\u7D20", "\u8BB0\u5F55\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS6 = ["\u504F\u79FB\u5206\u6570", "\u89E6\u53D1\u5143\u7D20", "\u8BB0\u5F55\u65F6\u523B"];
var STATUS_ORDER6 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES6 = { "\u767B\u8BB0\u504F\u79FB": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate6(values) {
  const missing = REQUIRED_FIELDS6.filter((field) => !values[field]?.trim());
  const warnings = [];
  const cls = parseFloat((values["\u504F\u79FB\u5206\u6570"] || "").trim());
  if (isNaN(cls) || cls < 0 || cls > 1) {
    warnings.push("CLS\u504F\u79FB\u5206\u6570\u5E94\u57280\u52301\u4E4B\u95F4");
  }
  if (!isNaN(cls) && cls > 0.25) {
    warnings.push("\u504F\u79FB\u5206\u6570>0.25\uFF0C\u6807\u8BB0\u4E3A\u4E25\u91CD\u5E03\u5C40\u504F\u79FB");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^LAYO-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ALAYO-XXXX");
  }
  const rows = listRows(MODULE6);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule6(values) {
  const issues = [];
  const element = (values["\u89E6\u53D1\u5143\u7D20"] || "").trim();
  if (element) {
    const domNodes = listRows("dom");
    if (domNodes.length && !domNodes.some((row) => String(row["\u8282\u70B9\u6807\u7B7E"] || "").includes(element))) {
      issues.push(`\u89E6\u53D1\u5143\u7D20"${element}"\u5728DOM\u8282\u70B9\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
  }
  return issues;
}
function aggregations6(rows) {
  const scores = rows.map((row) => parseFloat(String(row["\u504F\u79FB\u5206\u6570"] || "0"))).filter((v) => !isNaN(v));
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const severeShifts = scores.filter((v) => v > 0.25).length;
  const avgScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return {
    totalShifts: rows.length,
    confirmedShifts: confirmed,
    severeShifts,
    avgCLS: Math.round(avgScore * 1e4) / 1e4,
    maxCLS: scores.length ? Math.max(...scores) : 0,
    minCLS: scores.length ? Math.min(...scores) : 0,
    stabilityScore: calcLayoutStability(scores)
  };
}
function calcLayoutStability(scores) {
  if (!scores.length) return 100;
  const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
  return Math.round(Math.max(0, 100 - avg * 100));
}
function domainSnapshot6(rows) {
  return {
    module: MODULE6,
    entity: ENTITY6,
    artifact: `${ENTITY6}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER6.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations6(rows)
  };
}
function actionTarget6(action) {
  return ACTION_RULES6[action];
}
function detectAnomalies6(rows) {
  const anomalies = [];
  for (const row of rows) {
    const cls = parseFloat(String(row["\u504F\u79FB\u5206\u6570"] || ""));
    if (!isNaN(cls) && cls > 0.5) {
      anomalies.push({ rowId: Number(row.id), message: `\u504F\u79FB\u5206\u6570${cls}>0.5\uFF0C\u4E25\u91CD\u5E03\u5C40\u6296\u52A8` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/paint.ts
var paint_exports = {};
__export(paint_exports, {
  ACTION_RULES: () => ACTION_RULES7,
  ENTITY: () => ENTITY7,
  FIELDS: () => FIELDS7,
  MODULE: () => MODULE7,
  NAME: () => NAME7,
  OPERATION_TERM: () => OPERATION_TERM7,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS7,
  STATUS_ORDER: () => STATUS_ORDER7,
  actionTarget: () => actionTarget7,
  aggregations: () => aggregations7,
  detectAnomalies: () => detectAnomalies7,
  domainSnapshot: () => domainSnapshot7,
  validate: () => validate7,
  validateCrossModule: () => validateCrossModule7
});
var MODULE7 = "paint";
var ENTITY7 = "\u7ED8\u5236\u4E8B\u4EF6";
var NAME7 = "\u7ED8\u5236\u4E8B\u4EF6";
var OPERATION_TERM7 = "\u8BB0\u5F55\u4E8B\u4EF6";
var FIELDS7 = ["\u4E8B\u4EF6\u7C7B\u578B", "\u6D89\u53CA\u5143\u7D20", "\u53D1\u751F\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS7 = ["\u4E8B\u4EF6\u7C7B\u578B", "\u6D89\u53CA\u5143\u7D20", "\u53D1\u751F\u65F6\u523B"];
var STATUS_ORDER7 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES7 = { "\u8BB0\u5F55\u4E8B\u4EF6": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
var VALID_EVENT_TYPES = ["FP", "FCP", "LCP", "FMP", "TTI", "INP", "layout", "paint", "composite", "style", "measure"];
function validate7(values) {
  const missing = REQUIRED_FIELDS7.filter((field) => !values[field]?.trim());
  const warnings = [];
  const eventType = (values["\u4E8B\u4EF6\u7C7B\u578B"] || "").trim();
  if (eventType && !VALID_EVENT_TYPES.includes(eventType)) {
    warnings.push(`\u4E8B\u4EF6\u7C7B\u578B\u5E94\u4E3A\u6807\u51C6Web Vitals\u6307\u6807\u4E4B\u4E00\uFF08${VALID_EVENT_TYPES.slice(0, 6).join(",")}\u7B49\uFF09`);
  }
  const timestamp = (values["\u53D1\u751F\u65F6\u523B"] || "").trim();
  if (timestamp && !/\d{4}-\d{2}-\d{2}/.test(timestamp) && !/\d+/.test(timestamp)) {
    warnings.push("\u53D1\u751F\u65F6\u523B\u683C\u5F0F\u5F02\u5E38\uFF0C\u5E94\u4E3A\u65E5\u671F\u65F6\u95F4\u683C\u5F0F");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^PAIN-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3APAIN-XXXX");
  }
  const rows = listRows(MODULE7);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule7(values) {
  const issues = [];
  const element = (values["\u6D89\u53CA\u5143\u7D20"] || "").trim();
  if (element) {
    const domNodes = listRows("dom");
    if (domNodes.length && !domNodes.some((row) => String(row["\u8282\u70B9\u6807\u7B7E"] || "").includes(element))) {
      issues.push(`\u6D89\u53CA\u5143\u7D20"${element}"\u5728DOM\u8282\u70B9\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
    const layouts = listRows("layout");
    if (layouts.length && layouts.some((row) => String(row["\u89E6\u53D1\u5143\u7D20"] || "").includes(element))) {
      issues.push(`\u6D89\u53CA\u5143\u7D20"${element}"\u4E0E\u5E03\u5C40\u504F\u79FB\u6A21\u5757\u4E2D\u7684\u89E6\u53D1\u5143\u7D20\u91CD\u53E0`);
    }
  }
  return issues;
}
function aggregations7(rows) {
  const eventCounts = {};
  for (const row of rows) {
    const type = String(row["\u4E8B\u4EF6\u7C7B\u578B"] || "unknown");
    eventCounts[type] = (eventCounts[type] || 0) + 1;
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const criticalEvents = rows.filter((row) => ["LCP", "FCP", "INP"].includes(String(row["\u4E8B\u4EF6\u7C7B\u578B"] || ""))).length;
  return {
    confirmedEvents: confirmed,
    eventTypeDistribution: eventCounts,
    criticalEvents,
    uniqueElements: new Set(rows.map((row) => String(row["\u6D89\u53CA\u5143\u7D20"] || ""))).size,
    paintHealthScore: calcPaintHealth(rows)
  };
}
function calcPaintHealth(rows) {
  if (!rows.length) return 0;
  const hasLCP = rows.some((row) => String(row["\u4E8B\u4EF6\u7C7B\u578B"]) === "LCP");
  const hasFCP = rows.some((row) => String(row["\u4E8B\u4EF6\u7C7B\u578B"]) === "FCP");
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  let score = 30 + (hasLCP ? 30 : 0) + (hasFCP ? 20 : 0);
  score += confirmed / rows.length * 20;
  return Math.round(Math.min(100, score));
}
function domainSnapshot7(rows) {
  return {
    module: MODULE7,
    entity: ENTITY7,
    artifact: `${ENTITY7}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER7.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations7(rows)
  };
}
function actionTarget7(action) {
  return ACTION_RULES7[action];
}
function detectAnomalies7(rows) {
  const anomalies = [];
  if (!rows.some((row) => String(row["\u4E8B\u4EF6\u7C7B\u578B"]) === "LCP")) {
    anomalies.push({ rowId: 0, message: "\u7F3A\u5C11LCP\uFF08\u6700\u5927\u5185\u5BB9\u7ED8\u5236\uFF09\u4E8B\u4EF6\u8BB0\u5F55" });
  }
  for (const row of rows) {
    const eventType = String(row["\u4E8B\u4EF6\u7C7B\u578B"] || "");
    if (!VALID_EVENT_TYPES.includes(eventType)) {
      anomalies.push({ rowId: Number(row.id), message: `\u4E8B\u4EF6\u7C7B\u578B"${eventType}"\u975E\u6807\u51C6\u6307\u6807` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/cache.ts
var cache_exports = {};
__export(cache_exports, {
  ACTION_RULES: () => ACTION_RULES8,
  ENTITY: () => ENTITY8,
  FIELDS: () => FIELDS8,
  MODULE: () => MODULE8,
  NAME: () => NAME8,
  OPERATION_TERM: () => OPERATION_TERM8,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS8,
  STATUS_ORDER: () => STATUS_ORDER8,
  actionTarget: () => actionTarget8,
  aggregations: () => aggregations8,
  detectAnomalies: () => detectAnomalies8,
  domainSnapshot: () => domainSnapshot8,
  validate: () => validate8,
  validateCrossModule: () => validateCrossModule8
});
var MODULE8 = "cache";
var ENTITY8 = "\u7F13\u5B58\u7B56\u7565";
var NAME8 = "\u7F13\u5B58\u7B56\u7565";
var OPERATION_TERM8 = "\u786E\u8BA4\u7B56\u7565";
var FIELDS8 = ["\u8D44\u6E90\u8DEF\u5F84", "\u7F13\u5B58\u547D\u4E2D", "\u8FC7\u671F\u7B56\u7565", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS8 = ["\u8D44\u6E90\u8DEF\u5F84", "\u7F13\u5B58\u547D\u4E2D", "\u8FC7\u671F\u7B56\u7565"];
var STATUS_ORDER8 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES8 = { "\u786E\u8BA4\u7B56\u7565": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
var VALID_CACHE_RESULTS = ["hit", "miss", "partial", "revalidated", "stale", "bypass"];
var VALID_EXPIRY = ["max-age", "no-cache", "no-store", "must-revalidate", "immutable", "public", "private"];
function validate8(values) {
  const missing = REQUIRED_FIELDS8.filter((field) => !values[field]?.trim());
  const warnings = [];
  const hitResult = (values["\u7F13\u5B58\u547D\u4E2D"] || "").trim().toLowerCase();
  if (hitResult && !VALID_CACHE_RESULTS.includes(hitResult)) {
    warnings.push(`\u7F13\u5B58\u547D\u4E2D\u5E94\u4E3A${VALID_CACHE_RESULTS.join(",")}\u4E4B\u4E00`);
  }
  const expiry = (values["\u8FC7\u671F\u7B56\u7565"] || "").trim().toLowerCase();
  if (expiry && !VALID_EXPIRY.includes(expiry) && !/^\d+$/.test(expiry)) {
    warnings.push(`\u8FC7\u671F\u7B56\u7565\u5E94\u4E3A${VALID_EXPIRY.join(",")}\u6216\u6570\u5B57\u79D2\u6570`);
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^CACH-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ACACH-XXXX");
  }
  const rows = listRows(MODULE8);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule8(values) {
  const issues = [];
  const resourcePath = (values["\u8D44\u6E90\u8DEF\u5F84"] || "").trim();
  if (resourcePath) {
    const waterfalls = listRows("waterfall");
    if (waterfalls.length && !waterfalls.some((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || "").includes(resourcePath))) {
      issues.push("\u8BE5\u8D44\u6E90\u8DEF\u5F84\u5728\u52A0\u8F7D\u65F6\u5E8F\u6A21\u5757\u4E2D\u672A\u627E\u5230");
    }
    const fonts = listRows("font");
    if (fonts.length && fonts.some((row) => String(row["\u5B57\u4F53\u540D\u79F0"] || "").includes(resourcePath))) {
      issues.push("\u8BE5\u8D44\u6E90\u8DEF\u5F84\u5728\u5B57\u4F53\u52A0\u8F7D\u6A21\u5757\u4E2D\u5DF2\u5B58\u5728");
    }
  }
  return issues;
}
function aggregations8(rows) {
  const hitCount = rows.filter((row) => String(row["\u7F13\u5B58\u547D\u4E2D"] || "").toLowerCase() === "hit").length;
  const missCount = rows.filter((row) => String(row["\u7F13\u5B58\u547D\u4E2D"] || "").toLowerCase() === "miss").length;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const hitRate = rows.length ? hitCount / rows.length : 0;
  const uniqueResources = new Set(rows.map((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || ""))).size;
  const expiryDist = {};
  for (const row of rows) {
    const e = String(row["\u8FC7\u671F\u7B56\u7565"] || "unknown");
    expiryDist[e] = (expiryDist[e] || 0) + 1;
  }
  return {
    hitRate: Math.round(hitRate * 1e4) / 100,
    hitCount,
    missCount,
    confirmedPolicies: confirmed,
    uniqueResources,
    expiryDistribution: expiryDist,
    cacheEfficiencyScore: calcCacheEfficiency(hitRate, confirmed, rows.length)
  };
}
function calcCacheEfficiency(hitRate, confirmed, total) {
  if (!total) return 0;
  const statusScore = total ? confirmed / total * 40 : 0;
  const hitScore = hitRate * 60;
  return Math.round(Math.min(100, statusScore + hitScore));
}
function domainSnapshot8(rows) {
  return {
    module: MODULE8,
    entity: ENTITY8,
    artifact: `${ENTITY8}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER8.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations8(rows)
  };
}
function actionTarget8(action) {
  return ACTION_RULES8[action];
}
function detectAnomalies8(rows) {
  const anomalies = [];
  for (const row of rows) {
    const hit = String(row["\u7F13\u5B58\u547D\u4E2D"] || "").toLowerCase();
    if (hit && !VALID_CACHE_RESULTS.includes(hit)) {
      anomalies.push({ rowId: Number(row.id), message: `\u7F13\u5B58\u547D\u4E2D\u7684\u503C"${hit}"\u65E0\u6548` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/prefetch.ts
var prefetch_exports = {};
__export(prefetch_exports, {
  ACTION_RULES: () => ACTION_RULES9,
  ENTITY: () => ENTITY9,
  FIELDS: () => FIELDS9,
  MODULE: () => MODULE9,
  NAME: () => NAME9,
  OPERATION_TERM: () => OPERATION_TERM9,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS9,
  STATUS_ORDER: () => STATUS_ORDER9,
  actionTarget: () => actionTarget9,
  aggregations: () => aggregations9,
  detectAnomalies: () => detectAnomalies9,
  domainSnapshot: () => domainSnapshot9,
  validate: () => validate9,
  validateCrossModule: () => validateCrossModule9
});
var MODULE9 = "prefetch";
var ENTITY9 = "\u9884\u52A0\u8F7D\u9879";
var NAME9 = "\u9884\u52A0\u8F7D\u9879";
var OPERATION_TERM9 = "\u786E\u8BA4\u9884\u8F7D";
var FIELDS9 = ["\u76EE\u6807\u8DEF\u5F84", "\u9884\u8F7D\u7B56\u7565", "\u89E6\u53D1\u65F6\u673A", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS9 = ["\u76EE\u6807\u8DEF\u5F84", "\u9884\u8F7D\u7B56\u7565", "\u89E6\u53D1\u65F6\u673A"];
var STATUS_ORDER9 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES9 = { "\u786E\u8BA4\u9884\u8F7D": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
var VALID_STRATEGIES = ["preload", "prefetch", "preconnect", "dns-prefetch", "prerender"];
var VALID_TRIGGERS = ["viewport", "hover", "click", "idle", "immediate", "load", "scroll", "custom"];
function validate9(values) {
  const missing = REQUIRED_FIELDS9.filter((field) => !values[field]?.trim());
  const warnings = [];
  const strategy = (values["\u9884\u8F7D\u7B56\u7565"] || "").trim().toLowerCase();
  if (strategy && !VALID_STRATEGIES.includes(strategy)) {
    warnings.push(`\u9884\u8F7D\u7B56\u7565\u5E94\u4E3A${VALID_STRATEGIES.join(",")}\u4E4B\u4E00`);
  }
  const trigger = (values["\u89E6\u53D1\u65F6\u673A"] || "").trim().toLowerCase();
  if (trigger && !VALID_TRIGGERS.includes(trigger)) {
    warnings.push(`\u89E6\u53D1\u65F6\u673A\u5E94\u4E3A${VALID_TRIGGERS.join(",")}\u4E4B\u4E00`);
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^PREF-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3APREF-XXXX");
  }
  const rows = listRows(MODULE9);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule9(values) {
  const issues = [];
  const targetPath = (values["\u76EE\u6807\u8DEF\u5F84"] || "").trim();
  if (targetPath) {
    const waterfalls = listRows("waterfall");
    if (waterfalls.length && !waterfalls.some((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || "").includes(targetPath))) {
      issues.push("\u8BE5\u76EE\u6807\u8DEF\u5F84\u5728\u52A0\u8F7D\u65F6\u5E8F\u4E2D\u672A\u627E\u5230");
    }
    const images = listRows("image");
    if (images.length && images.some((row) => String(row["\u56FE\u7247\u8DEF\u5F84"] || "").includes(targetPath))) {
      issues.push("\u8BE5\u76EE\u6807\u8DEF\u5F84\u5DF2\u5728\u56FE\u7247\u52A0\u8F7D\u6A21\u5757\u4E2D\u5B58\u5728");
    }
  }
  return issues;
}
function aggregations9(rows) {
  const strategyDist = {};
  const triggerDist = {};
  for (const row of rows) {
    const s = String(row["\u9884\u8F7D\u7B56\u7565"] || "other");
    const t = String(row["\u89E6\u53D1\u65F6\u673A"] || "other");
    strategyDist[s] = (strategyDist[s] || 0) + 1;
    triggerDist[t] = (triggerDist[t] || 0) + 1;
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const preloadCount = rows.filter((row) => String(row["\u9884\u8F7D\u7B56\u7565"] || "").toLowerCase() === "preload").length;
  return {
    confirmedPrefetches: confirmed,
    strategyDistribution: strategyDist,
    triggerDistribution: triggerDist,
    preloadRatio: rows.length ? Math.round(preloadCount / rows.length * 100) : 0,
    uniquePaths: new Set(rows.map((row) => String(row["\u76EE\u6807\u8DEF\u5F84"] || ""))).size,
    prefetchCoverage: calcPrefetchCoverage(rows)
  };
}
function calcPrefetchCoverage(rows) {
  if (!rows.length) return 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const preloadRatio = rows.filter((row) => String(row["\u9884\u8F7D\u7B56\u7565"] || "").toLowerCase() === "preload").length / rows.length;
  return Math.round((confirmed / rows.length * 40 + preloadRatio * 60) * 100) / 100;
}
function domainSnapshot9(rows) {
  return {
    module: MODULE9,
    entity: ENTITY9,
    artifact: `${ENTITY9}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER9.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations9(rows)
  };
}
function actionTarget9(action) {
  return ACTION_RULES9[action];
}
function detectAnomalies9(rows) {
  const anomalies = [];
  for (const row of rows) {
    const strategy = String(row["\u9884\u8F7D\u7B56\u7565"] || "").toLowerCase();
    if (strategy && !VALID_STRATEGIES.includes(strategy)) {
      anomalies.push({ rowId: Number(row.id), message: `\u9884\u8F7D\u7B56\u7565"${strategy}"\u65E0\u6548` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/font.ts
var font_exports = {};
__export(font_exports, {
  ACTION_RULES: () => ACTION_RULES10,
  ENTITY: () => ENTITY10,
  FIELDS: () => FIELDS10,
  MODULE: () => MODULE10,
  NAME: () => NAME10,
  OPERATION_TERM: () => OPERATION_TERM10,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS10,
  STATUS_ORDER: () => STATUS_ORDER10,
  actionTarget: () => actionTarget10,
  aggregations: () => aggregations10,
  detectAnomalies: () => detectAnomalies10,
  domainSnapshot: () => domainSnapshot10,
  validate: () => validate10,
  validateCrossModule: () => validateCrossModule10
});
var MODULE10 = "font";
var ENTITY10 = "\u5B57\u4F53\u52A0\u8F7D";
var NAME10 = "\u5B57\u4F53\u52A0\u8F7D";
var OPERATION_TERM10 = "\u786E\u8BA4\u5B57\u4F53";
var FIELDS10 = ["\u5B57\u4F53\u540D\u79F0", "\u6587\u4EF6\u683C\u5F0F", "\u52A0\u8F7D\u8017\u65F6", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS10 = ["\u5B57\u4F53\u540D\u79F0", "\u6587\u4EF6\u683C\u5F0F", "\u52A0\u8F7D\u8017\u65F6"];
var STATUS_ORDER10 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES10 = { "\u786E\u8BA4\u5B57\u4F53": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
var VALID_FORMATS = ["woff2", "woff", "ttf", "otf", "eot", "svg"];
function validate10(values) {
  const missing = REQUIRED_FIELDS10.filter((field) => !values[field]?.trim());
  const warnings = [];
  const format = (values["\u6587\u4EF6\u683C\u5F0F"] || "").trim().toLowerCase();
  if (format && !VALID_FORMATS.includes(format)) {
    warnings.push(`\u6587\u4EF6\u683C\u5F0F\u5E94\u4E3A${VALID_FORMATS.join(",")}\u4E4B\u4E00`);
  }
  const cost = parseInt((values["\u52A0\u8F7D\u8017\u65F6"] || "").trim(), 10);
  if (isNaN(cost) || cost < 0) warnings.push("\u52A0\u8F7D\u8017\u65F6\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  if (!isNaN(cost) && cost > 5e3) warnings.push("\u5B57\u4F53\u52A0\u8F7D\u8017\u65F6\u8D85\u8FC75\u79D2\uFF0C\u53EF\u80FD\u5F71\u54CD\u6E32\u67D3");
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^FONT-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3AFONT-XXXX");
  }
  const rows = listRows(MODULE10);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule10(values) {
  const issues = [];
  const fontName = (values["\u5B57\u4F53\u540D\u79F0"] || "").trim();
  if (fontName) {
    const caches = listRows("cache");
    if (caches.length && !caches.some((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || "").includes(fontName))) {
      issues.push(`\u5B57\u4F53"${fontName}"\u5728\u7F13\u5B58\u7B56\u7565\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
  }
  return issues;
}
function aggregations10(rows) {
  let totalCost = 0;
  const formatDist = {};
  for (const row of rows) {
    const cost = parseInt(String(row["\u52A0\u8F7D\u8017\u65F6"] || "0"), 10);
    totalCost += isNaN(cost) ? 0 : cost;
    const fmt = String(row["\u6587\u4EF6\u683C\u5F0F"] || "unknown");
    formatDist[fmt] = (formatDist[fmt] || 0) + 1;
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const slowFonts = rows.filter((row) => {
    const cost = parseInt(String(row["\u52A0\u8F7D\u8017\u65F6"] || "0"), 10);
    return !isNaN(cost) && cost > 3e3;
  }).length;
  return {
    totalLoadMs: totalCost,
    avgLoadMs: rows.length ? Math.round(totalCost / rows.length) : 0,
    confirmedFonts: confirmed,
    slowFonts,
    formatDistribution: formatDist,
    uniqueFonts: new Set(rows.map((row) => String(row["\u5B57\u4F53\u540D\u79F0"] || ""))).size,
    fontLoadScore: calcFontLoadScore(rows)
  };
}
function calcFontLoadScore(rows) {
  if (!rows.length) return 0;
  let totalCost = 0;
  for (const row of rows) {
    const cost = parseInt(String(row["\u52A0\u8F7D\u8017\u65F6"] || "0"), 10);
    totalCost += isNaN(cost) ? 0 : cost;
  }
  const avgCost = totalCost / rows.length;
  return Math.round(Math.max(0, 100 - avgCost / 10));
}
function domainSnapshot10(rows) {
  return {
    module: MODULE10,
    entity: ENTITY10,
    artifact: `${ENTITY10}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER10.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations10(rows)
  };
}
function actionTarget10(action) {
  return ACTION_RULES10[action];
}
function detectAnomalies10(rows) {
  const anomalies = [];
  for (const row of rows) {
    const cost = parseInt(String(row["\u52A0\u8F7D\u8017\u65F6"] || "0"), 10);
    if (!isNaN(cost) && cost > 1e4) {
      anomalies.push({ rowId: Number(row.id), message: `\u5B57\u4F53${row["\u5B57\u4F53\u540D\u79F0"]}\u52A0\u8F7D\u8017\u65F6\u8D85\u8FC710\u79D2` });
    }
    const format = String(row["\u6587\u4EF6\u683C\u5F0F"] || "").toLowerCase();
    if (format === "ttf") {
      anomalies.push({ rowId: Number(row.id), message: `\u5B57\u4F53${row["\u5B57\u4F53\u540D\u79F0"]}\u4F7F\u7528TTF\u683C\u5F0F\uFF0C\u5EFA\u8BAE\u5347\u7EA7\u4E3AWOFF2` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/image.ts
var image_exports = {};
__export(image_exports, {
  ACTION_RULES: () => ACTION_RULES11,
  ENTITY: () => ENTITY11,
  FIELDS: () => FIELDS11,
  MODULE: () => MODULE11,
  NAME: () => NAME11,
  OPERATION_TERM: () => OPERATION_TERM11,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS11,
  STATUS_ORDER: () => STATUS_ORDER11,
  actionTarget: () => actionTarget11,
  aggregations: () => aggregations11,
  detectAnomalies: () => detectAnomalies11,
  domainSnapshot: () => domainSnapshot11,
  validate: () => validate11,
  validateCrossModule: () => validateCrossModule11
});
var MODULE11 = "image";
var ENTITY11 = "\u56FE\u7247\u52A0\u8F7D";
var NAME11 = "\u56FE\u7247\u52A0\u8F7D";
var OPERATION_TERM11 = "\u786E\u8BA4\u56FE\u7247";
var FIELDS11 = ["\u56FE\u7247\u8DEF\u5F84", "\u539F\u59CB\u5C3A\u5BF8", "\u538B\u7F29\u6BD4", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS11 = ["\u56FE\u7247\u8DEF\u5F84", "\u539F\u59CB\u5C3A\u5BF8", "\u538B\u7F29\u6BD4"];
var STATUS_ORDER11 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES11 = { "\u786E\u8BA4\u56FE\u7247": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate11(values) {
  const missing = REQUIRED_FIELDS11.filter((field) => !values[field]?.trim());
  const warnings = [];
  const size = (values["\u539F\u59CB\u5C3A\u5BF8"] || "").trim();
  if (size && !/^\d+x\d+$/.test(size) && !/\d+\s*(KB|MB)/i.test(size)) {
    warnings.push("\u539F\u59CB\u5C3A\u5BF8\u683C\u5F0F\u5E94\u4E3AWxH\u6216\u6587\u4EF6\u4F53\u79EF(\u5982200KB)");
  }
  const ratio = parseFloat((values["\u538B\u7F29\u6BD4"] || "").trim());
  if (isNaN(ratio) || ratio < 0 || ratio > 1) {
    warnings.push("\u538B\u7F29\u6BD4\u5E94\u57280\u52301\u4E4B\u95F4");
  }
  if (!isNaN(ratio) && ratio > 0.9) {
    warnings.push("\u538B\u7F29\u6BD4\u63A5\u8FD1100%\uFF08\u51E0\u4E4E\u672A\u538B\u7F29\uFF09");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^IMAG-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3AIMAG-XXXX");
  }
  const rows = listRows(MODULE11);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule11(values) {
  const issues = [];
  const imagePath = (values["\u56FE\u7247\u8DEF\u5F84"] || "").trim();
  if (imagePath) {
    const prefetches = listRows("prefetch");
    if (prefetches.length && !prefetches.some((row) => String(row["\u76EE\u6807\u8DEF\u5F84"] || "").includes(imagePath))) {
      issues.push("\u8BE5\u56FE\u7247\u8DEF\u5F84\u5728\u9884\u52A0\u8F7D\u9879\u6A21\u5757\u4E2D\u672A\u627E\u5230");
    }
    const waterfalls = listRows("waterfall");
    if (waterfalls.length && !waterfalls.some((row) => String(row["\u8D44\u6E90\u8DEF\u5F84"] || "").includes(imagePath))) {
      issues.push("\u8BE5\u56FE\u7247\u8DEF\u5F84\u5728\u52A0\u8F7D\u65F6\u5E8F\u6A21\u5757\u4E2D\u672A\u627E\u5230");
    }
  }
  return issues;
}
function aggregations11(rows) {
  let totalCompressionSaved = 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const formats = {};
  for (const row of rows) {
    const path = String(row["\u56FE\u7247\u8DEF\u5F84"] || "");
    const ext = path.split(".").pop()?.toLowerCase() || "other";
    formats[ext] = (formats[ext] || 0) + 1;
    const ratio = parseFloat(String(row["\u538B\u7F29\u6BD4"] || "0"));
    totalCompressionSaved += isNaN(ratio) ? 0 : 1 - ratio;
  }
  const unoptimized = rows.filter((row) => {
    const ratio = parseFloat(String(row["\u538B\u7F29\u6BD4"] || "0"));
    return !isNaN(ratio) && ratio > 0.8;
  }).length;
  return {
    confirmedImages: confirmed,
    totalCompressionGain: Math.round(totalCompressionSaved * 100) / 100,
    unoptimizedCount: unoptimized,
    formatDistribution: formats,
    uniqueImages: new Set(rows.map((row) => String(row["\u56FE\u7247\u8DEF\u5F84"] || ""))).size,
    avgCompressionRatio: rows.length ? 1 - Math.round(totalCompressionSaved / rows.length * 100) / 100 : 0,
    imageOptimizationScore: calcImageScore(rows)
  };
}
function calcImageScore(rows) {
  if (!rows.length) return 0;
  let totalRatio = 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  for (const row of rows) {
    const ratio = parseFloat(String(row["\u538B\u7F29\u6BD4"] || "0"));
    totalRatio += isNaN(ratio) ? 0 : ratio;
  }
  const avgRatio = totalRatio / rows.length;
  const compressionScore = Math.max(0, (1 - avgRatio) * 80);
  const statusScore = rows.length ? confirmed / rows.length * 20 : 0;
  return Math.round(compressionScore + statusScore);
}
function domainSnapshot11(rows) {
  return {
    module: MODULE11,
    entity: ENTITY11,
    artifact: `${ENTITY11}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER11.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations11(rows)
  };
}
function actionTarget11(action) {
  return ACTION_RULES11[action];
}
function detectAnomalies11(rows) {
  const anomalies = [];
  for (const row of rows) {
    const ratio = parseFloat(String(row["\u538B\u7F29\u6BD4"] || "0"));
    if (!isNaN(ratio) && ratio > 0.95) {
      anomalies.push({ rowId: Number(row.id), message: `${row["\u56FE\u7247\u8DEF\u5F84"]}\u538B\u7F29\u6BD4>95%\uFF0C\u51E0\u4E4E\u672A\u4F18\u5316` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/thirdparty.ts
var thirdparty_exports = {};
__export(thirdparty_exports, {
  ACTION_RULES: () => ACTION_RULES12,
  ENTITY: () => ENTITY12,
  FIELDS: () => FIELDS12,
  MODULE: () => MODULE12,
  NAME: () => NAME12,
  OPERATION_TERM: () => OPERATION_TERM12,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS12,
  STATUS_ORDER: () => STATUS_ORDER12,
  actionTarget: () => actionTarget12,
  aggregations: () => aggregations12,
  detectAnomalies: () => detectAnomalies12,
  domainSnapshot: () => domainSnapshot12,
  validate: () => validate12,
  validateCrossModule: () => validateCrossModule12
});
var MODULE12 = "thirdparty";
var ENTITY12 = "\u4E09\u65B9\u811A\u672C";
var NAME12 = "\u4E09\u65B9\u811A\u672C";
var OPERATION_TERM12 = "\u786E\u8BA4\u4E09\u65B9";
var FIELDS12 = ["\u811A\u672C\u6765\u6E90", "\u6CE8\u5165\u65B9\u5F0F", "\u52A0\u8F7D\u540E\u679C", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS12 = ["\u811A\u672C\u6765\u6E90", "\u6CE8\u5165\u65B9\u5F0F", "\u52A0\u8F7D\u540E\u679C"];
var STATUS_ORDER12 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES12 = { "\u786E\u8BA4\u4E09\u65B9": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
var VALID_INJECT_METHODS = ["script", "iframe", "xhr", "fetch", "image", "link", "inline", "eval", "dom"];
var VALID_CONSEQUENCES = ["blocking", "async", "defer", "timeout", "error", "none", "monitored"];
function validate12(values) {
  const missing = REQUIRED_FIELDS12.filter((field) => !values[field]?.trim());
  const warnings = [];
  const method = (values["\u6CE8\u5165\u65B9\u5F0F"] || "").trim().toLowerCase();
  if (method && !VALID_INJECT_METHODS.includes(method)) {
    warnings.push(`\u6CE8\u5165\u65B9\u5F0F\u5E94\u4E3A${VALID_INJECT_METHODS.join(",")}\u4E4B\u4E00`);
  }
  const consequence = (values["\u52A0\u8F7D\u540E\u679C"] || "").trim().toLowerCase();
  if (consequence && !VALID_CONSEQUENCES.includes(consequence)) {
    warnings.push(`\u52A0\u8F7D\u540E\u679C\u5E94\u4E3A${VALID_CONSEQUENCES.join(",")}\u4E4B\u4E00`);
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^THIR-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ATHIR-XXXX");
  }
  const rows = listRows(MODULE12);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule12(values) {
  const issues = [];
  const source = (values["\u811A\u672C\u6765\u6E90"] || "").trim();
  if (source) {
    const scriptCosts = listRows("scriptcost");
    if (scriptCosts.length && source.includes("/") && !scriptCosts.some((row) => String(row["\u811A\u672C\u8DEF\u5F84"] || "").includes(source))) {
      issues.push("\u8BE5\u811A\u672C\u6765\u6E90\u5728\u811A\u672C\u5F00\u9500\u6A21\u5757\u4E2D\u672A\u627E\u5230");
    }
  }
  return issues;
}
function aggregations12(rows) {
  const sourceDist = {};
  const methodDist = {};
  const consequenceDist = {};
  for (const row of rows) {
    const s = String(row["\u811A\u672C\u6765\u6E90"] || "").replace(/^https?:\/\//, "").split("/")[0] || "other";
    sourceDist[s] = (sourceDist[s] || 0) + 1;
    methodDist[String(row["\u6CE8\u5165\u65B9\u5F0F"] || "other")] = (methodDist[String(row["\u6CE8\u5165\u65B9\u5F0F"] || "other")] || 0) + 1;
    consequenceDist[String(row["\u52A0\u8F7D\u540E\u679C"] || "other")] = (consequenceDist[String(row["\u52A0\u8F7D\u540E\u679C"] || "other")] || 0) + 1;
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const blockingCount = rows.filter((row) => String(row["\u52A0\u8F7D\u540E\u679C"] || "").toLowerCase() === "blocking").length;
  return {
    confirmedThirdParties: confirmed,
    blockingScripts: blockingCount,
    blockingRatio: rows.length ? Math.round(blockingCount / rows.length * 100) : 0,
    uniqueSources: new Set(rows.map((row) => String(row["\u811A\u672C\u6765\u6E90"] || ""))).size,
    sourceDistribution: sourceDist,
    methodDistribution: methodDist,
    consequenceDistribution: consequenceDist,
    thirdPartyRiskScore: calcThirdPartyRisk(rows)
  };
}
function calcThirdPartyRisk(rows) {
  if (!rows.length) return 0;
  const blockingCount = rows.filter((row) => String(row["\u52A0\u8F7D\u540E\u679C"] || "").toLowerCase() === "blocking").length;
  const evalInjected = rows.filter((row) => String(row["\u6CE8\u5165\u65B9\u5F0F"] || "").toLowerCase() === "eval").length;
  const riskRatio = (blockingCount * 3 + evalInjected * 5) / rows.length;
  return Math.round(Math.min(100, riskRatio * 20));
}
function domainSnapshot12(rows) {
  return {
    module: MODULE12,
    entity: ENTITY12,
    artifact: `${ENTITY12}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER12.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations12(rows)
  };
}
function actionTarget12(action) {
  return ACTION_RULES12[action];
}
function detectAnomalies12(rows) {
  const anomalies = [];
  for (const row of rows) {
    if (String(row["\u6CE8\u5165\u65B9\u5F0F"] || "").toLowerCase() === "eval") {
      anomalies.push({ rowId: Number(row.id), message: `\u6765\u6E90${row["\u811A\u672C\u6765\u6E90"]}\u4F7F\u7528eval\u6CE8\u5165\uFF0C\u9AD8\u98CE\u9669` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/dom.ts
var dom_exports = {};
__export(dom_exports, {
  ACTION_RULES: () => ACTION_RULES13,
  ENTITY: () => ENTITY13,
  FIELDS: () => FIELDS13,
  MODULE: () => MODULE13,
  NAME: () => NAME13,
  OPERATION_TERM: () => OPERATION_TERM13,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS13,
  STATUS_ORDER: () => STATUS_ORDER13,
  actionTarget: () => actionTarget13,
  aggregations: () => aggregations13,
  detectAnomalies: () => detectAnomalies13,
  domainSnapshot: () => domainSnapshot13,
  validate: () => validate13,
  validateCrossModule: () => validateCrossModule13
});
var MODULE13 = "dom";
var ENTITY13 = "DOM\u8282\u70B9";
var NAME13 = "DOM\u8282\u70B9";
var OPERATION_TERM13 = "\u786E\u8BA4\u8282\u70B9";
var FIELDS13 = ["\u8282\u70B9\u6807\u7B7E", "\u5B50\u8282\u70B9\u6570", "\u6E32\u67D3\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS13 = ["\u8282\u70B9\u6807\u7B7E", "\u5B50\u8282\u70B9\u6570", "\u6E32\u67D3\u65F6\u523B"];
var STATUS_ORDER13 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES13 = { "\u786E\u8BA4\u8282\u70B9": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
var KNOWN_TAGS = ["div", "span", "a", "p", "ul", "ol", "li", "table", "tr", "td", "th", "section", "article", "header", "footer", "nav", "main", "aside", "form", "input", "button", "label", "textarea", "select", "h1", "h2", "h3", "h4", "h5", "h6", "img", "video", "audio", "canvas", "svg", "script", "style", "link", "meta", "body", "html"];
function validate13(values) {
  const missing = REQUIRED_FIELDS13.filter((field) => !values[field]?.trim());
  const warnings = [];
  const tag = (values["\u8282\u70B9\u6807\u7B7E"] || "").trim().toLowerCase();
  if (tag && !KNOWN_TAGS.includes(tag)) {
    warnings.push(`\u8282\u70B9\u6807\u7B7E"${tag}"\u975E\u6807\u51C6HTML\u5143\u7D20`);
  }
  const childCount = parseInt((values["\u5B50\u8282\u70B9\u6570"] || "").trim(), 10);
  if (isNaN(childCount) || childCount < 0) warnings.push("\u5B50\u8282\u70B9\u6570\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  if (!isNaN(childCount) && childCount > 1e3) warnings.push("\u5B50\u8282\u70B9\u6570\u8D85\u8FC71000\uFF0C\u53EF\u80FD\u5B58\u5728DOM\u81A8\u80C0");
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^DOM-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ADOM-XXXX");
  }
  const rows = listRows(MODULE13);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule13(values) {
  const issues = [];
  const tag = (values["\u8282\u70B9\u6807\u7B7E"] || "").trim().toLowerCase();
  if (tag) {
    const layouts = listRows("layout");
    if (layouts.length && layouts.some((row) => String(row["\u89E6\u53D1\u5143\u7D20"] || "").toLowerCase().includes(tag))) {
      issues.push(`\u6807\u7B7E"${tag}"\u5728\u5E03\u5C40\u504F\u79FB\u6A21\u5757\u4E2D\u88AB\u6807\u8BB0\u4E3A\u89E6\u53D1\u5143\u7D20`);
    }
    const paints = listRows("paint");
    if (paints.length && paints.some((row) => String(row["\u6D89\u53CA\u5143\u7D20"] || "").toLowerCase().includes(tag))) {
      issues.push(`\u6807\u7B7E"${tag}"\u5728\u7ED8\u5236\u4E8B\u4EF6\u6A21\u5757\u4E2D\u88AB\u5F15\u7528`);
    }
  }
  return issues;
}
function aggregations13(rows) {
  let totalChildren = 0;
  const tagDist = {};
  for (const row of rows) {
    const count = parseInt(String(row["\u5B50\u8282\u70B9\u6570"] || "0"), 10);
    totalChildren += isNaN(count) ? 0 : count;
    const tag = String(row["\u8282\u70B9\u6807\u7B7E"] || "unknown");
    tagDist[tag] = (tagDist[tag] || 0) + 1;
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const largeNodes = rows.filter((row) => {
    const count = parseInt(String(row["\u5B50\u8282\u70B9\u6570"] || "0"), 10);
    return !isNaN(count) && count > 500;
  }).length;
  return {
    totalChildren,
    confirmedNodes: confirmed,
    largeNodes,
    avgChildrenPerNode: rows.length ? Math.round(totalChildren / rows.length) : 0,
    uniqueTags: Object.keys(tagDist).length,
    tagDistribution: tagDist,
    domComplexityScore: calcDomComplexity(rows)
  };
}
function calcDomComplexity(rows) {
  if (!rows.length) return 100;
  let totalChildren = 0;
  for (const row of rows) {
    const count = parseInt(String(row["\u5B50\u8282\u70B9\u6570"] || "0"), 10);
    totalChildren += isNaN(count) ? 0 : count;
  }
  const avgChildren = totalChildren / rows.length;
  return Math.round(Math.max(0, 100 - Math.min(avgChildren / 2, 100)));
}
function domainSnapshot13(rows) {
  return {
    module: MODULE13,
    entity: ENTITY13,
    artifact: `${ENTITY13}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER13.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations13(rows)
  };
}
function actionTarget13(action) {
  return ACTION_RULES13[action];
}
function detectAnomalies13(rows) {
  const anomalies = [];
  const tagCounts = {};
  for (const row of rows) {
    const tag = String(row["\u8282\u70B9\u6807\u7B7E"] || "");
    tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    const children = parseInt(String(row["\u5B50\u8282\u70B9\u6570"] || "0"), 10);
    if (!isNaN(children) && children > 1e3) {
      anomalies.push({ rowId: Number(row.id), message: `${tag}\u8282\u70B9\u5305\u542B${children}\u4E2A\u5B50\u8282\u70B9\uFF0C\u4E25\u91CDDOM\u81A8\u80C0` });
    }
  }
  if (Object.keys(tagCounts).length > 50) {
    anomalies.push({ rowId: 0, message: `DOM\u6807\u7B7E\u79CD\u7C7B\u8D85\u8FC750\u79CD\uFF08${Object.keys(tagCounts).length}\u79CD\uFF09` });
  }
  return anomalies;
}

// ../frontend/src/domain/lazy.ts
var lazy_exports = {};
__export(lazy_exports, {
  ACTION_RULES: () => ACTION_RULES14,
  ENTITY: () => ENTITY14,
  FIELDS: () => FIELDS14,
  MODULE: () => MODULE14,
  NAME: () => NAME14,
  OPERATION_TERM: () => OPERATION_TERM14,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS14,
  STATUS_ORDER: () => STATUS_ORDER14,
  actionTarget: () => actionTarget14,
  aggregations: () => aggregations14,
  detectAnomalies: () => detectAnomalies14,
  domainSnapshot: () => domainSnapshot14,
  validate: () => validate14,
  validateCrossModule: () => validateCrossModule14
});
var MODULE14 = "lazy";
var ENTITY14 = "\u61D2\u52A0\u8F7D\u9879";
var NAME14 = "\u61D2\u52A0\u8F7D\u9879";
var OPERATION_TERM14 = "\u786E\u8BA4\u61D2\u8F7D";
var FIELDS14 = ["\u7EC4\u4EF6\u8DEF\u5F84", "\u53EF\u89C1\u9608\u503C", "\u89E6\u53D1\u6EDA\u52A8", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS14 = ["\u7EC4\u4EF6\u8DEF\u5F84", "\u53EF\u89C1\u9608\u503C", "\u89E6\u53D1\u6EDA\u52A8"];
var STATUS_ORDER14 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES14 = { "\u786E\u8BA4\u61D2\u8F7D": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate14(values) {
  const missing = REQUIRED_FIELDS14.filter((field) => !values[field]?.trim());
  const warnings = [];
  const threshold = parseFloat((values["\u53EF\u89C1\u9608\u503C"] || "").trim());
  if (isNaN(threshold) || threshold < 0 || threshold > 1) {
    warnings.push("\u53EF\u89C1\u9608\u503C\u5E94\u57280\u52301\u4E4B\u95F4");
  }
  const scroll = parseInt((values["\u89E6\u53D1\u6EDA\u52A8"] || "").trim(), 10);
  if (isNaN(scroll) || scroll < 0) warnings.push("\u89E6\u53D1\u6EDA\u52A8\u50CF\u7D20\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^LAZY-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ALAZY-XXXX");
  }
  const rows = listRows(MODULE14);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule14(values) {
  const issues = [];
  const componentPath = (values["\u7EC4\u4EF6\u8DEF\u5F84"] || "").trim();
  if (componentPath) {
    const bundles = listRows("bundle");
    if (bundles.length && !bundles.some((row) => {
      const name = String(row["\u6346\u5305\u540D\u79F0"] || "");
      return name && componentPath.includes(name);
    })) {
      issues.push("\u8BE5\u7EC4\u4EF6\u8DEF\u5F84\u672A\u5728\u8D44\u6E90\u6346\u5305\u4E2D\u6CE8\u518C");
    }
    const prefetches = listRows("prefetch");
    if (prefetches.length && prefetches.some((row) => String(row["\u76EE\u6807\u8DEF\u5F84"] || "").includes(componentPath))) {
      issues.push("\u8BE5\u7EC4\u4EF6\u8DEF\u5F84\u5DF2\u5728\u9884\u52A0\u8F7D\u9879\u4E2D\uFF0C\u53EF\u80FD\u5B58\u5728\u91CD\u590D\u52A0\u8F7D");
    }
  }
  return issues;
}
function aggregations14(rows) {
  const thresholds = rows.map((row) => parseFloat(String(row["\u53EF\u89C1\u9608\u503C"] || "0"))).filter((v) => !isNaN(v));
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const lazyScrolls = rows.map((row) => parseInt(String(row["\u89E6\u53D1\u6EDA\u52A8"] || "0"), 10)).filter((v) => !isNaN(v));
  return {
    confirmedLazyItems: confirmed,
    avgThreshold: thresholds.length ? Math.round(thresholds.reduce((a, b) => a + b, 0) / thresholds.length * 100) / 100 : 0,
    uniqueComponents: new Set(rows.map((row) => String(row["\u7EC4\u4EF6\u8DEF\u5F84"] || ""))).size,
    lazyScore: calcLazyScore(rows),
    avgScrollTrigger: lazyScrolls.length ? Math.round(lazyScrolls.reduce((a, b) => a + b, 0) / lazyScrolls.length) : 0
  };
}
function calcLazyScore(rows) {
  if (!rows.length) return 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const thresholds = rows.map((row) => parseFloat(String(row["\u53EF\u89C1\u9608\u503C"] || "0"))).filter((v) => !isNaN(v));
  const avgThreshold = thresholds.length ? thresholds.reduce((a, b) => a + b, 0) / thresholds.length : 1;
  return Math.round(confirmed / rows.length * 40 + (1 - avgThreshold) * 60);
}
function domainSnapshot14(rows) {
  return {
    module: MODULE14,
    entity: ENTITY14,
    artifact: `${ENTITY14}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER14.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations14(rows)
  };
}
function actionTarget14(action) {
  return ACTION_RULES14[action];
}
function detectAnomalies14(rows) {
  const anomalies = [];
  for (const row of rows) {
    const threshold = parseFloat(String(row["\u53EF\u89C1\u9608\u503C"] || ""));
    if (!isNaN(threshold) && threshold > 0.8) {
      anomalies.push({ rowId: Number(row.id), message: `\u7EC4\u4EF6${row["\u7EC4\u4EF6\u8DEF\u5F84"]}\u53EF\u89C1\u9608\u503C>0.8\uFF0C\u61D2\u52A0\u8F7D\u89E6\u53D1\u8FC7\u665A` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/tree.ts
var tree_exports = {};
__export(tree_exports, {
  ACTION_RULES: () => ACTION_RULES15,
  ENTITY: () => ENTITY15,
  FIELDS: () => FIELDS15,
  MODULE: () => MODULE15,
  NAME: () => NAME15,
  OPERATION_TERM: () => OPERATION_TERM15,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS15,
  STATUS_ORDER: () => STATUS_ORDER15,
  actionTarget: () => actionTarget15,
  aggregations: () => aggregations15,
  detectAnomalies: () => detectAnomalies15,
  domainSnapshot: () => domainSnapshot15,
  validate: () => validate15,
  validateCrossModule: () => validateCrossModule15
});
var MODULE15 = "tree";
var ENTITY15 = "\u6447\u6811\u7ED3\u679C";
var NAME15 = "\u6447\u6811\u7ED3\u679C";
var OPERATION_TERM15 = "\u786E\u8BA4\u6447\u6811";
var FIELDS15 = ["\u5165\u53E3\u6A21\u5757", "\u79FB\u9664\u5BFC\u51FA", "\u56DE\u6536\u4F53\u79EF", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS15 = ["\u5165\u53E3\u6A21\u5757", "\u79FB\u9664\u5BFC\u51FA", "\u56DE\u6536\u4F53\u79EF"];
var STATUS_ORDER15 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES15 = { "\u786E\u8BA4\u6447\u6811": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate15(values) {
  const missing = REQUIRED_FIELDS15.filter((field) => !values[field]?.trim());
  const warnings = [];
  const removed = parseInt((values["\u79FB\u9664\u5BFC\u51FA"] || "").trim(), 10);
  if (isNaN(removed) || removed < 0) warnings.push("\u79FB\u9664\u5BFC\u51FA\u5FC5\u987B\u4E3A\u975E\u8D1F\u6574\u6570");
  const saved = (values["\u56DE\u6536\u4F53\u79EF"] || "").trim();
  if (saved && !/(\d+)\s*(KB|MB|bytes?)/i.test(saved)) {
    warnings.push("\u56DE\u6536\u4F53\u79EF\u8BF7\u5305\u542B\u5355\u4F4D\uFF0C\u5982 42KB");
  }
  if (removed === 0) warnings.push("\u79FB\u9664\u5BFC\u51FA\u4E3A0\uFF0C\u6447\u6811\u672A\u4EA7\u751F\u6548\u679C");
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^TREE-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ATREE-XXXX");
  }
  const rows = listRows(MODULE15);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule15(values) {
  const issues = [];
  const entryModule = (values["\u5165\u53E3\u6A21\u5757"] || "").trim();
  if (entryModule) {
    const bundles = listRows("bundle");
    if (bundles.length && !bundles.some((row) => {
      const name = String(row["\u6346\u5305\u540D\u79F0"] || "");
      return name && entryModule.includes(name);
    })) {
      issues.push(`\u5165\u53E3\u6A21\u5757"${entryModule}"\u672A\u5728\u8D44\u6E90\u6346\u5305\u4E2D\u6CE8\u518C`);
    }
  }
  return issues;
}
function aggregations15(rows) {
  let totalSavedKB = 0;
  let totalRemoved = 0;
  for (const row of rows) {
    const removed = parseInt(String(row["\u79FB\u9664\u5BFC\u51FA"] || "0"), 10);
    totalRemoved += isNaN(removed) ? 0 : removed;
    const saved = String(row["\u56DE\u6536\u4F53\u79EF"] || "");
    totalSavedKB += parseSavedKB(saved);
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  return {
    totalRemovedExports: totalRemoved,
    totalReclaimedKB: Math.round(totalSavedKB * 100) / 100,
    totalReclaimedMB: Math.round(totalSavedKB / 1024 * 100) / 100,
    confirmedTrees: confirmed,
    avgRemovedPerTree: rows.length ? Math.round(totalRemoved / rows.length) : 0,
    uniqueEntries: new Set(rows.map((row) => String(row["\u5165\u53E3\u6A21\u5757"] || ""))).size,
    treeShakingScore: calcTreeShakingScore(rows)
  };
}
function parseSavedKB(saved) {
  const match = saved.match(/([\d.]+)\s*(KB|MB|bytes?)/i);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  return unit === "MB" ? value * 1024 : unit === "BYTES" ? value / 1024 : value;
}
function calcTreeShakingScore(rows) {
  if (!rows.length) return 0;
  let totalRemoved = 0;
  let totalSaved = 0;
  for (const row of rows) {
    const removed = parseInt(String(row["\u79FB\u9664\u5BFC\u51FA"] || "0"), 10);
    totalRemoved += isNaN(removed) ? 0 : removed;
    totalSaved += parseSavedKB(String(row["\u56DE\u6536\u4F53\u79EF"] || ""));
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const removalScore = Math.min(100, totalRemoved * 2);
  const savedScore = Math.min(100, totalSaved / 10);
  return Math.round(removalScore * 0.4 + savedScore * 0.4 + confirmed / rows.length * 20);
}
function domainSnapshot15(rows) {
  return {
    module: MODULE15,
    entity: ENTITY15,
    artifact: `${ENTITY15}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER15.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations15(rows)
  };
}
function actionTarget15(action) {
  return ACTION_RULES15[action];
}
function detectAnomalies15(rows) {
  const anomalies = [];
  for (const row of rows) {
    const removed = parseInt(String(row["\u79FB\u9664\u5BFC\u51FA"] || "0"), 10);
    if (!isNaN(removed) && removed > 500) {
      anomalies.push({ rowId: Number(row.id), message: `\u5165\u53E3${row["\u5165\u53E3\u6A21\u5757"]}\u79FB\u9664${removed}\u4E2A\u5BFC\u51FA\uFF0C\u8FDC\u8D85\u6B63\u5E38\u8303\u56F4` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/report.ts
var report_exports = {};
__export(report_exports, {
  ACTION_RULES: () => ACTION_RULES16,
  ENTITY: () => ENTITY16,
  FIELDS: () => FIELDS16,
  MODULE: () => MODULE16,
  NAME: () => NAME16,
  OPERATION_TERM: () => OPERATION_TERM16,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS16,
  STATUS_ORDER: () => STATUS_ORDER16,
  actionTarget: () => actionTarget16,
  aggregations: () => aggregations16,
  detectAnomalies: () => detectAnomalies16,
  domainSnapshot: () => domainSnapshot16,
  validate: () => validate16,
  validateCrossModule: () => validateCrossModule16
});
var MODULE16 = "report";
var ENTITY16 = "\u6027\u80FD\u62A5\u544A";
var NAME16 = "\u6027\u80FD\u62A5\u544A";
var OPERATION_TERM16 = "\u53D1\u5E03\u62A5\u544A";
var FIELDS16 = ["\u62A5\u544A\u6807\u9898", "\u8986\u76D6\u7248\u672C", "\u751F\u6210\u65F6\u523B", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS16 = ["\u62A5\u544A\u6807\u9898", "\u8986\u76D6\u7248\u672C", "\u751F\u6210\u65F6\u523B"];
var STATUS_ORDER16 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES16 = { "\u53D1\u5E03\u62A5\u544A": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate16(values) {
  const missing = REQUIRED_FIELDS16.filter((field) => !values[field]?.trim());
  const warnings = [];
  const version = (values["\u8986\u76D6\u7248\u672C"] || "").trim();
  if (version && !/^\d+\.\d+\.\d+$/.test(version)) {
    warnings.push("\u8986\u76D6\u7248\u672C\u683C\u5F0F\u5E94\u4E3Ax.y.z");
  }
  const timestamp = (values["\u751F\u6210\u65F6\u523B"] || "").trim();
  if (timestamp && !/\d{4}-\d{2}-\d{2}/.test(timestamp)) {
    warnings.push("\u751F\u6210\u65F6\u523B\u683C\u5F0F\u5E94\u4E3AYYYY-MM-DD");
  }
  const title = (values["\u62A5\u544A\u6807\u9898"] || "").trim();
  if (title && title.length < 3) {
    warnings.push("\u62A5\u544A\u6807\u9898\u81F3\u5C113\u4E2A\u5B57\u7B26");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^REPO-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3AREPO-XXXX");
  }
  const rows = listRows(MODULE16);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule16(values) {
  const issues = [];
  const version = (values["\u8986\u76D6\u7248\u672C"] || "").trim();
  if (version) {
    const baselines = listRows("baseline");
    if (baselines.length && !baselines.some((row) => String(row["\u57FA\u7EBF\u7248\u672C"] || "").includes(version))) {
      issues.push(`\u8986\u76D6\u7248\u672C"${version}"\u5728\u6027\u80FD\u57FA\u7EBF\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
    const profiles = listRows("profile");
    if (profiles.length && !profiles.some((row) => String(row["\u751F\u6548\u7248\u672C"] || "").includes(version))) {
      issues.push(`\u8986\u76D6\u7248\u672C"${version}"\u5728\u5256\u6790\u5256\u9762\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
  }
  return issues;
}
function aggregations16(rows) {
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const versions = new Set(rows.map((row) => String(row["\u8986\u76D6\u7248\u672C"] || ""))).size;
  const publishDates = {};
  for (const row of rows) {
    const date = String(row["\u751F\u6210\u65F6\u523B"] || "").slice(0, 7);
    if (date) publishDates[date] = (publishDates[date] || 0) + 1;
  }
  return {
    confirmedReports: confirmed,
    uniqueVersions: versions,
    publishDates,
    reportHealthScore: calcReportHealth(rows)
  };
}
function calcReportHealth(rows) {
  if (!rows.length) return 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const hasRecentReports = rows.some((row) => {
    const date = String(row["\u751F\u6210\u65F6\u523B"] || "");
    const d = new Date(date);
    return !isNaN(d.getTime()) && Date.now() - d.getTime() < 30 * 864e5;
  });
  return Math.round(confirmed / rows.length * 60 + (hasRecentReports ? 40 : 0));
}
function domainSnapshot16(rows) {
  return {
    module: MODULE16,
    entity: ENTITY16,
    artifact: `${ENTITY16}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER16.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations16(rows)
  };
}
function actionTarget16(action) {
  return ACTION_RULES16[action];
}
function detectAnomalies16(rows) {
  const anomalies = [];
  const titles = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const title = String(row["\u62A5\u544A\u6807\u9898"] || "");
    titles.set(title, (titles.get(title) || 0) + 1);
  }
  for (const [title, count] of titles) {
    if (count > 1) anomalies.push({ rowId: 0, message: `\u62A5\u544A\u6807\u9898"${title}"\u5B58\u5728${count}\u4EFD\u91CD\u590D\u62A5\u544A` });
  }
  return anomalies;
}

// ../frontend/src/domain/baseline.ts
var baseline_exports = {};
__export(baseline_exports, {
  ACTION_RULES: () => ACTION_RULES17,
  ENTITY: () => ENTITY17,
  FIELDS: () => FIELDS17,
  MODULE: () => MODULE17,
  NAME: () => NAME17,
  OPERATION_TERM: () => OPERATION_TERM17,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS17,
  STATUS_ORDER: () => STATUS_ORDER17,
  actionTarget: () => actionTarget17,
  aggregations: () => aggregations17,
  detectAnomalies: () => detectAnomalies17,
  domainSnapshot: () => domainSnapshot17,
  validate: () => validate17,
  validateCrossModule: () => validateCrossModule17
});
var MODULE17 = "baseline";
var ENTITY17 = "\u6027\u80FD\u57FA\u7EBF";
var NAME17 = "\u6027\u80FD\u57FA\u7EBF";
var OPERATION_TERM17 = "\u767B\u8BB0\u57FA\u7EBF";
var FIELDS17 = ["\u57FA\u7EBF\u7248\u672C", "\u6D4B\u91CF\u6307\u6807", "\u57FA\u7EBF\u6570\u503C", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS17 = ["\u57FA\u7EBF\u7248\u672C", "\u6D4B\u91CF\u6307\u6807", "\u57FA\u7EBF\u6570\u503C"];
var STATUS_ORDER17 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES17 = { "\u767B\u8BB0\u57FA\u7EBF": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate17(values) {
  const missing = REQUIRED_FIELDS17.filter((field) => !values[field]?.trim());
  const warnings = [];
  const version = (values["\u57FA\u7EBF\u7248\u672C"] || "").trim();
  if (version && !/^\d+\.\d+\.\d+$/.test(version)) {
    warnings.push("\u57FA\u7EBF\u7248\u672C\u683C\u5F0F\u5E94\u4E3Ax.y.z");
  }
  const value = parseFloat((values["\u57FA\u7EBF\u6570\u503C"] || "").trim());
  if (isNaN(value) || value < 0) {
    warnings.push("\u57FA\u7EBF\u6570\u503C\u5FC5\u987B\u4E3A\u975E\u8D1F\u6570\u503C");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^BASE-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ABASE-XXXX");
  }
  const rows = listRows(MODULE17);
  if (registeredId && rows.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule17(values) {
  const issues = [];
  const indicator = (values["\u6D4B\u91CF\u6307\u6807"] || "").trim();
  const reports = listRows("report");
  if (indicator && reports.length && !reports.some((row) => String(row["\u62A5\u544A\u6807\u9898"] || "").includes(indicator))) {
    issues.push(`\u6D4B\u91CF\u6307\u6807"${indicator}"\u5728\u6027\u80FD\u62A5\u544A\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
  }
  return issues;
}
function aggregations17(rows) {
  const indicatorValues = {};
  for (const row of rows) {
    const indicator = String(row["\u6D4B\u91CF\u6307\u6807"] || "other");
    const value = parseFloat(String(row["\u57FA\u7EBF\u6570\u503C"] || "0"));
    if (!indicatorValues[indicator]) indicatorValues[indicator] = [];
    indicatorValues[indicator].push(isNaN(value) ? 0 : value);
  }
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const indicatorStats = {};
  for (const [indicator, values] of Object.entries(indicatorValues)) {
    if (values.length) {
      indicatorStats[indicator] = {
        avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length * 100) / 100,
        min: Math.min(...values),
        max: Math.max(...values),
        count: values.length
      };
    }
  }
  return {
    confirmedBaselines: confirmed,
    uniqueIndicators: Object.keys(indicatorStats).length,
    indicatorStats,
    baselineStability: calcBaselineStability(indicatorStats)
  };
}
function calcBaselineStability(indicatorStats) {
  const variations = Object.values(indicatorStats).map((stats) => stats.avg ? (stats.max - stats.min) / stats.avg : 0);
  if (!variations.length) return 100;
  const avgVar = variations.reduce((a, b) => a + b, 0) / variations.length;
  return Math.round(Math.max(0, 100 - avgVar * 100));
}
function domainSnapshot17(rows) {
  return {
    module: MODULE17,
    entity: ENTITY17,
    artifact: `${ENTITY17}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER17.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations17(rows)
  };
}
function actionTarget17(action) {
  return ACTION_RULES17[action];
}
function detectAnomalies17(rows) {
  const anomalies = [];
  const indicatorValues = {};
  for (const row of rows) {
    const indicator = String(row["\u6D4B\u91CF\u6307\u6807"] || "");
    const value = parseFloat(String(row["\u57FA\u7EBF\u6570\u503C"] || "0"));
    if (!indicatorValues[indicator]) indicatorValues[indicator] = [];
    indicatorValues[indicator].push(isNaN(value) ? 0 : value);
  }
  for (const [indicator, values] of Object.entries(indicatorValues)) {
    if (values.length > 1) {
      const avg = values.reduce((a, b) => a + b, 0) / values.length;
      const maxDev = Math.max(...values.map((v) => Math.abs(v - avg)));
      if (avg && maxDev / avg > 0.5) {
        anomalies.push({ rowId: 0, message: `\u6307\u6807"${indicator}"\u57FA\u7EBF\u6CE2\u52A8\u8D85\u8FC750%` });
      }
    }
  }
  return anomalies;
}

// ../frontend/src/domain/compare.ts
var compare_exports = {};
__export(compare_exports, {
  ACTION_RULES: () => ACTION_RULES18,
  ENTITY: () => ENTITY18,
  FIELDS: () => FIELDS18,
  MODULE: () => MODULE18,
  NAME: () => NAME18,
  OPERATION_TERM: () => OPERATION_TERM18,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS18,
  STATUS_ORDER: () => STATUS_ORDER18,
  actionTarget: () => actionTarget18,
  aggregations: () => aggregations18,
  detectAnomalies: () => detectAnomalies18,
  domainSnapshot: () => domainSnapshot18,
  validate: () => validate18,
  validateCrossModule: () => validateCrossModule18
});
var MODULE18 = "compare";
var ENTITY18 = "\u5BF9\u6BD4\u5206\u6790";
var NAME18 = "\u5BF9\u6BD4\u5206\u6790";
var OPERATION_TERM18 = "\u751F\u6210\u5BF9\u6BD4";
var FIELDS18 = ["\u57FA\u51C6\u5256\u9762", "\u76EE\u6807\u5256\u9762", "\u5DEE\u5F02\u6BD4\u7387", "\u767B\u8BB0\u7F16\u53F7", "\u8D1F\u8D23\u4EBA", "\u751F\u6548\u7248\u672C", "\u9644\u6CE8"];
var REQUIRED_FIELDS18 = ["\u57FA\u51C6\u5256\u9762", "\u76EE\u6807\u5256\u9762", "\u5DEE\u5F02\u6BD4\u7387"];
var STATUS_ORDER18 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES18 = { "\u751F\u6210\u5BF9\u6BD4": "\u5DF2\u786E\u8BA4", "\u63D0\u4EA4\u786E\u8BA4": "\u5F85\u786E\u8BA4", "\u64A4\u56DE\u8BB0\u5F55": "\u5DF2\u64A4\u56DE" };
function validate18(values) {
  const missing = REQUIRED_FIELDS18.filter((field) => !values[field]?.trim());
  const warnings = [];
  const diffRatio = parseFloat((values["\u5DEE\u5F02\u6BD4\u7387"] || "").trim());
  if (isNaN(diffRatio) || diffRatio < -100 || diffRatio > 1e3) {
    warnings.push("\u5DEE\u5F02\u6BD4\u7387\u5E94\u5728-100%\u52301000%\u4E4B\u95F4");
  }
  const baseProfile = (values["\u57FA\u51C6\u5256\u9762"] || "").trim();
  const targetProfile = (values["\u76EE\u6807\u5256\u9762"] || "").trim();
  if (baseProfile && targetProfile && baseProfile === targetProfile) {
    warnings.push("\u57FA\u51C6\u5256\u9762\u4E0E\u76EE\u6807\u5256\u9762\u4E0D\u80FD\u76F8\u540C");
  }
  const registeredId = (values["\u767B\u8BB0\u7F16\u53F7"] || "").trim();
  if (registeredId && !/^COMP-\d{4}$/.test(registeredId)) {
    warnings.push("\u767B\u8BB0\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ACOMP-XXXX");
  }
  const compares = listRows(MODULE18);
  if (registeredId && compares.some((row) => row["\u767B\u8BB0\u7F16\u53F7"] === registeredId)) {
    warnings.push(`\u767B\u8BB0\u7F16\u53F7 ${registeredId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function validateCrossModule18(values) {
  const issues = [];
  const baseProfile = (values["\u57FA\u51C6\u5256\u9762"] || "").trim();
  if (baseProfile) {
    const profiles = listRows("profile");
    if (!profiles.some((row) => String(row["\u5256\u9762\u540D\u79F0"] || "").includes(baseProfile))) {
      issues.push(`\u57FA\u51C6\u5256\u9762"${baseProfile}"\u5728\u5256\u6790\u5256\u9762\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
  }
  const targetProfile = (values["\u76EE\u6807\u5256\u9762"] || "").trim();
  if (targetProfile) {
    const profiles = listRows("profile");
    if (!profiles.some((row) => String(row["\u5256\u9762\u540D\u79F0"] || "").includes(targetProfile))) {
      issues.push(`\u76EE\u6807\u5256\u9762"${targetProfile}"\u5728\u5256\u6790\u5256\u9762\u6A21\u5757\u4E2D\u672A\u627E\u5230`);
    }
  }
  return issues;
}
function aggregations18(rows) {
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const ratios = rows.map((row) => {
    const r = parseFloat(String(row["\u5DEE\u5F02\u6BD4\u7387"] || "0"));
    return isNaN(r) ? 0 : r;
  });
  const avgDiff = ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : 0;
  const improvements = ratios.filter((r) => r > 0).length;
  const degradations = ratios.filter((r) => r < 0).length;
  const uniqueBase = new Set(rows.map((row) => String(row["\u57FA\u51C6\u5256\u9762"] || ""))).size;
  const uniqueTarget = new Set(rows.map((row) => String(row["\u76EE\u6807\u5256\u9762"] || ""))).size;
  return {
    confirmedComparisons: confirmed,
    avgDiffRatio: Math.round(avgDiff * 100) / 100,
    improvements,
    degradations,
    uniqueBase,
    uniqueTarget,
    correlationScore: calcCompareCorrelation(rows)
  };
}
function calcCompareCorrelation(rows) {
  if (!rows.length) return 0;
  const confirmed = rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length;
  const improvements = rows.filter((row) => {
    const r = parseFloat(String(row["\u5DEE\u5F02\u6BD4\u7387"] || "0"));
    return !isNaN(r) && r > 0;
  }).length;
  return Math.round(confirmed / rows.length * 50 + improvements / Math.max(rows.length, 1) * 50);
}
function domainSnapshot18(rows) {
  return {
    module: MODULE18,
    entity: ENTITY18,
    artifact: `${ENTITY18}\u805A\u5408\u5FEB\u7167`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER18.map((status) => [status, rows.filter((row) => row.status === status).length])
    ),
    aggregations: aggregations18(rows)
  };
}
function actionTarget18(action) {
  return ACTION_RULES18[action];
}
function detectAnomalies18(rows) {
  const anomalies = [];
  for (const row of rows) {
    const ratio = parseFloat(String(row["\u5DEE\u5F02\u6BD4\u7387"] || "0"));
    if (!isNaN(ratio) && Math.abs(ratio) > 500) {
      anomalies.push({ rowId: Number(row.id), message: `\u5BF9\u6BD4\u5206\u6790${row["\u767B\u8BB0\u7F16\u53F7"]}\u5DEE\u5F02\u6BD4\u7387\u5F02\u5E38(${ratio}%)` });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/traceimport.ts
var traceimport_exports = {};
__export(traceimport_exports, {
  ACTION_RULES: () => ACTION_RULES19,
  ENTITY: () => ENTITY19,
  FIELDS: () => FIELDS19,
  MODULE: () => MODULE19,
  NAME: () => NAME19,
  OPERATION_TERM: () => OPERATION_TERM19,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS19,
  STATUS_ORDER: () => STATUS_ORDER19,
  actionTarget: () => actionTarget19,
  aggregations: () => aggregations19,
  detectAnomalies: () => detectAnomalies19,
  validate: () => validate19,
  validateCrossModule: () => validateCrossModule19
});
var MODULE19 = "traceimport";
var ENTITY19 = "\u6D4F\u89C8\u5668\u8F68\u8FF9\u5BFC\u5165";
var NAME19 = "\u6D4F\u89C8\u5668\u8F68\u8FF9\u5BFC\u5165";
var OPERATION_TERM19 = "\u63D0\u4EA4\u590D\u6838";
var FIELDS19 = [
  "\u5BFC\u5165\u7F16\u53F7",
  "\u811A\u672C\u540D\u79F0",
  "\u91C7\u96C6\u8F6E\u6B21",
  "\u6765\u6E90\u6587\u4EF6\u540D",
  "\u5BFC\u822A\u6761\u6570",
  "\u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5",
  "\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5",
  "\u6587\u4EF6\u5B8C\u6574\u6027",
  "\u5185\u5BB9\u6307\u7EB9",
  "\u5BFC\u5165\u65F6\u523B",
  "\u8D1F\u8D23\u4EBA",
  "\u9644\u6CE8"
];
var REQUIRED_FIELDS19 = ["\u811A\u672C\u540D\u79F0", "\u91C7\u96C6\u8F6E\u6B21", "\u6765\u6E90\u6587\u4EF6\u540D"];
var STATUS_ORDER19 = ["\u811A\u672C\u590D\u6838\u5F85\u529E", "\u5F85\u590D\u6D4B", "\u590D\u6D4B\u901A\u8FC7", "\u590D\u6D4B\u9A73\u56DE", "\u5DF2\u4F5C\u5E9F"];
var ACTION_RULES19 = {
  \u63D0\u4EA4\u590D\u6838: "\u811A\u672C\u590D\u6838\u5F85\u529E",
  \u9886\u7528\u590D\u6D4B: "\u5F85\u590D\u6D4B",
  \u590D\u6D4B\u901A\u8FC7: "\u590D\u6D4B\u901A\u8FC7",
  \u590D\u6D4B\u9A73\u56DE: "\u590D\u6D4B\u9A73\u56DE",
  \u4F5C\u5E9F: "\u5DF2\u4F5C\u5E9F"
};
function actionTarget19(action) {
  return ACTION_RULES19[action];
}
function validateCrossModule19() {
  return [];
}
function validate19(values) {
  const missing = REQUIRED_FIELDS19.filter((field) => !values[field]?.trim());
  const warnings = [];
  const importId = (values["\u5BFC\u5165\u7F16\u53F7"] || "").trim();
  if (importId && !/^TRAC-\d{4}$/.test(importId)) {
    warnings.push("\u5BFC\u5165\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ATRAC-XXXX");
  }
  const fingerprint = (values["\u5185\u5BB9\u6307\u7EB9"] || "").trim();
  const rows = listRows(MODULE19);
  const runId = (values["\u91C7\u96C6\u8F6E\u6B21"] || "").trim();
  if (runId && rows.some((row) => String(row["\u91C7\u96C6\u8F6E\u6B21"]) === runId && row.status !== "\u5DF2\u4F5C\u5E9F")) {
    warnings.push(`\u91C7\u96C6\u8F6E\u6B21 ${runId} \u5DF2\u5B58\u5728\u5BFC\u5165\u8BB0\u5F55\uFF0C\u91CD\u590D\u5BFC\u5165\u5E94\u8D70\u201C\u8865\u9F50\u6587\u4EF6\u201D\u800C\u4E0D\u662F\u65B0\u5EFA\u8F6E\u6B21`);
  }
  if (fingerprint && rows.some((row) => String(row["\u5185\u5BB9\u6307\u7EB9"]) === fingerprint && row.status !== "\u5DF2\u4F5C\u5E9F")) {
    warnings.push(`\u5185\u5BB9\u6307\u7EB9 ${fingerprint} \u4E0E\u5DF2\u6709\u5BFC\u5165\u76F8\u540C\uFF0C\u53EF\u80FD\u662F\u540C\u4E00\u6587\u4EF6\u91CD\u590D\u5BFC\u5165`);
  }
  return missing.length ? missing : warnings;
}
function aggregations19(rows) {
  const total = rows.length;
  const pendingReview = rows.filter((row) => row.status === "\u811A\u672C\u590D\u6838\u5F85\u529E").length;
  const awaitingRetest = rows.filter((row) => row.status === "\u5F85\u590D\u6D4B").length;
  const truncated = rows.filter((row) => String(row["\u6587\u4EF6\u5B8C\u6574\u6027"]) === "\u5C3E\u90E8\u4E2D\u65AD").length;
  const proven = rows.reduce(
    (sum, row) => sum + (parseInt(String(row["\u5DF2\u786E\u8BC1\u65F6\u95F4\u6BB5"] || "0"), 10) || 0),
    0
  );
  const unproven = rows.reduce(
    (sum, row) => sum + (parseInt(String(row["\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5"] || "0"), 10) || 0),
    0
  );
  return {
    totalImports: total,
    pendingReview,
    awaitingRetest,
    truncatedImports: truncated,
    provenWindows: proven,
    unprovenWindows: unproven
  };
}
function detectAnomalies19(rows) {
  const anomalies = [];
  for (const row of rows) {
    const unproven = parseInt(String(row["\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5"] || "0"), 10);
    if (Number.isFinite(unproven) && unproven > 0) {
      anomalies.push({
        rowId: Number(row.id),
        message: `\u8F6E\u6B21${row["\u91C7\u96C6\u8F6E\u6B21"]}\u6709 ${unproven} \u4E2A\u5BFC\u822A\u65F6\u95F4\u6BB5\u7F3A\u5C11\u5B8C\u6574\u8D44\u6E90\u8BC1\u636E\uFF0C\u4E0D\u80FD\u636E\u6B64\u590D\u6D4B`
      });
    }
    if (String(row["\u6587\u4EF6\u5B8C\u6574\u6027"]) === "\u5C3E\u90E8\u4E2D\u65AD") {
      anomalies.push({
        rowId: Number(row.id),
        message: `\u8F6E\u6B21${row["\u91C7\u96C6\u8F6E\u6B21"]}\u6765\u6E90\u6587\u4EF6\u5C3E\u90E8\u4E2D\u65AD\uFF0C\u7ED3\u8BBA\u4EC5\u8986\u76D6\u5DF2\u786E\u8BC1\u7684\u524D\u7F00\u65F6\u95F4\u6BB5`
      });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/tracewindow.ts
var tracewindow_exports = {};
__export(tracewindow_exports, {
  ACTION_RULES: () => ACTION_RULES20,
  ENTITY: () => ENTITY20,
  FIELDS: () => FIELDS20,
  MODULE: () => MODULE20,
  NAME: () => NAME20,
  OPERATION_TERM: () => OPERATION_TERM20,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS20,
  STATUS_ORDER: () => STATUS_ORDER20,
  actionTarget: () => actionTarget20,
  aggregations: () => aggregations20,
  detectAnomalies: () => detectAnomalies20,
  validate: () => validate20,
  validateCrossModule: () => validateCrossModule20
});
var MODULE20 = "tracewindow";
var ENTITY20 = "\u5BFC\u822A\u65F6\u95F4\u6BB5";
var NAME20 = "\u5BFC\u822A\u65F6\u95F4\u6BB5";
var OPERATION_TERM20 = "\u786E\u8BA4\u65F6\u95F4\u6BB5";
var FIELDS20 = [
  "\u65F6\u95F4\u6BB5\u7F16\u53F7",
  "\u6240\u5C5E\u8F6E\u6B21",
  "\u5BFC\u5165\u7F16\u53F7",
  "\u5BFC\u822A\u5E8F\u53F7",
  "\u9875\u9762URL",
  "\u8D77\u59CB\u76F8\u5BF9\u6BEB\u79D2",
  "\u7ED3\u675F\u76F8\u5BF9\u6BEB\u79D2",
  "\u8BC1\u636E\u72B6\u6001",
  "\u8D44\u6E90\u6761\u6570",
  "\u5B8C\u6574\u8D44\u6E90\u6570",
  "\u8BC1\u636E\u8BF4\u660E",
  "\u767B\u8BB0\u7F16\u53F7",
  "\u8D1F\u8D23\u4EBA",
  "\u9644\u6CE8"
];
var REQUIRED_FIELDS20 = ["\u6240\u5C5E\u8F6E\u6B21", "\u9875\u9762URL", "\u8BC1\u636E\u72B6\u6001"];
var STATUS_ORDER20 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES20 = {
  \u786E\u8BA4\u65F6\u95F4\u6BB5: "\u5DF2\u786E\u8BA4",
  \u63D0\u4EA4\u786E\u8BA4: "\u5F85\u786E\u8BA4",
  \u64A4\u56DE\u8BB0\u5F55: "\u5DF2\u64A4\u56DE"
};
function actionTarget20(action) {
  return ACTION_RULES20[action];
}
function validateCrossModule20() {
  return [];
}
function validate20(values) {
  const missing = REQUIRED_FIELDS20.filter((field) => !values[field]?.trim());
  const warnings = [];
  if (values["\u8BC1\u636E\u72B6\u6001"] && !["\u5DF2\u786E\u8BC1", "\u5F85\u8BC1\u5B9E"].includes(values["\u8BC1\u636E\u72B6\u6001"].trim())) {
    warnings.push("\u8BC1\u636E\u72B6\u6001\u53EA\u80FD\u662F\u201C\u5DF2\u786E\u8BC1\u201D\u6216\u201C\u5F85\u8BC1\u5B9E\u201D");
  }
  const windowId = (values["\u65F6\u95F4\u6BB5\u7F16\u53F7"] || "").trim();
  if (windowId && !/^WIND-\d{4}$/.test(windowId)) {
    warnings.push("\u65F6\u95F4\u6BB5\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3AWIND-XXXX");
  }
  const rows = listRows(MODULE20);
  if (windowId && rows.some((row) => row["\u65F6\u95F4\u6BB5\u7F16\u53F7"] === windowId)) {
    warnings.push(`\u65F6\u95F4\u6BB5\u7F16\u53F7 ${windowId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function aggregations20(rows) {
  const proven = rows.filter((row) => String(row["\u8BC1\u636E\u72B6\u6001"]) === "\u5DF2\u786E\u8BC1").length;
  const unproven = rows.filter((row) => String(row["\u8BC1\u636E\u72B6\u6001"]) === "\u5F85\u8BC1\u5B9E").length;
  return {
    totalWindows: rows.length,
    provenWindows: proven,
    unprovenWindows: unproven,
    confirmedProven: rows.filter(
      (row) => String(row["\u8BC1\u636E\u72B6\u6001"]) === "\u5DF2\u786E\u8BC1" && row.status === "\u5DF2\u786E\u8BA4"
    ).length
  };
}
function detectAnomalies20(rows) {
  const anomalies = [];
  for (const row of rows) {
    if (String(row["\u8BC1\u636E\u72B6\u6001"]) === "\u5F85\u8BC1\u5B9E") {
      anomalies.push({
        rowId: Number(row.id),
        message: `\u8F6E\u6B21${row["\u6240\u5C5E\u8F6E\u6B21"]}\u7B2C ${row["\u5BFC\u822A\u5E8F\u53F7"]} \u4E2A\u5BFC\u822A\u65F6\u95F4\u6BB5\u65E0\u5B8C\u6574\u8D44\u6E90\u8BC1\u636E\uFF0C\u590D\u6D4B\u8D44\u683C\u9700\u7B49\u5B8C\u6574\u6587\u4EF6`
      });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/traceclaim.ts
var traceclaim_exports = {};
__export(traceclaim_exports, {
  ACTION_RULES: () => ACTION_RULES21,
  ENTITY: () => ENTITY21,
  FIELDS: () => FIELDS21,
  MODULE: () => MODULE21,
  NAME: () => NAME21,
  OPERATION_TERM: () => OPERATION_TERM21,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS21,
  STATUS_ORDER: () => STATUS_ORDER21,
  actionTarget: () => actionTarget21,
  aggregations: () => aggregations21,
  detectAnomalies: () => detectAnomalies21,
  validate: () => validate21,
  validateCrossModule: () => validateCrossModule21
});
var MODULE21 = "traceclaim";
var ENTITY21 = "\u590D\u6D4B\u9886\u7528\u8BB0\u5F55";
var NAME21 = "\u590D\u6D4B\u9886\u7528\u8BB0\u5F55";
var OPERATION_TERM21 = "\u767B\u8BB0\u9886\u7528";
var FIELDS21 = [
  "\u9886\u7528\u7F16\u53F7",
  "\u6240\u5C5E\u8F6E\u6B21",
  "\u5BFC\u5165\u7F16\u53F7",
  "\u65F6\u95F4\u6BB5\u7F16\u53F7",
  "\u811A\u672C\u540D\u79F0",
  "\u590D\u6D4B\u4EBA",
  "\u9886\u7528\u65F6\u523B",
  "\u590D\u6D4B\u8D44\u683C",
  "\u4F9D\u636E\u8BF4\u660E",
  "\u767B\u8BB0\u7F16\u53F7",
  "\u8D1F\u8D23\u4EBA",
  "\u9644\u6CE8"
];
var REQUIRED_FIELDS21 = ["\u6240\u5C5E\u8F6E\u6B21", "\u65F6\u95F4\u6BB5\u7F16\u53F7", "\u590D\u6D4B\u4EBA"];
var STATUS_ORDER21 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES21 = {
  \u767B\u8BB0\u9886\u7528: "\u5DF2\u786E\u8BA4",
  \u63D0\u4EA4\u786E\u8BA4: "\u5F85\u786E\u8BA4",
  \u64A4\u56DE\u8BB0\u5F55: "\u5DF2\u64A4\u56DE"
};
function actionTarget21(action) {
  return ACTION_RULES21[action];
}
function validateCrossModule21() {
  return [];
}
function validate21(values) {
  const missing = REQUIRED_FIELDS21.filter((field) => !values[field]?.trim());
  const warnings = [];
  const claimId = (values["\u9886\u7528\u7F16\u53F7"] || "").trim();
  if (claimId && !/^CLAI-\d{4}$/.test(claimId)) {
    warnings.push("\u9886\u7528\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3ACLAI-XXXX");
  }
  if (values["\u590D\u6D4B\u8D44\u683C"] && !["\u5141\u8BB8\u6309\u5DF2\u786E\u8BC1\u6BB5\u590D\u6D4B", "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C"].includes(values["\u590D\u6D4B\u8D44\u683C"].trim())) {
    warnings.push("\u590D\u6D4B\u8D44\u683C\u53D6\u503C\u4E0D\u5408\u6CD5");
  }
  const rows = listRows(MODULE21);
  if (claimId && rows.some((row) => row["\u9886\u7528\u7F16\u53F7"] === claimId)) {
    warnings.push(`\u9886\u7528\u7F16\u53F7 ${claimId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function aggregations21(rows) {
  const allowed = rows.filter((row) => String(row["\u590D\u6D4B\u8D44\u683C"]) === "\u5141\u8BB8\u6309\u5DF2\u786E\u8BC1\u6BB5\u590D\u6D4B").length;
  const blocked = rows.filter((row) => String(row["\u590D\u6D4B\u8D44\u683C"]) === "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C").length;
  return {
    totalClaims: rows.length,
    allowedRetest: allowed,
    blockedRetest: blocked,
    confirmedClaims: rows.filter((row) => row.status === "\u5DF2\u786E\u8BA4").length
  };
}
function detectAnomalies21(rows) {
  const anomalies = [];
  for (const row of rows) {
    if (String(row["\u590D\u6D4B\u8D44\u683C"]) === "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C") {
      anomalies.push({
        rowId: Number(row.id),
        message: `\u8F6E\u6B21${row["\u6240\u5C5E\u8F6E\u6B21"]}\u7684\u9886\u7528${row["\u9886\u7528\u7F16\u53F7"]}\u6682\u4E0D\u5177\u5907\u590D\u6D4B\u8D44\u683C\uFF0C\u9700\u786E\u8BA4\u5B8C\u6574\u6587\u4EF6`
      });
    }
  }
  return anomalies;
}

// ../frontend/src/domain/traceactivity.ts
var traceactivity_exports = {};
__export(traceactivity_exports, {
  ACTION_RULES: () => ACTION_RULES22,
  ENTITY: () => ENTITY22,
  FIELDS: () => FIELDS22,
  MODULE: () => MODULE22,
  NAME: () => NAME22,
  OPERATION_TERM: () => OPERATION_TERM22,
  REQUIRED_FIELDS: () => REQUIRED_FIELDS22,
  STATUS_ORDER: () => STATUS_ORDER22,
  actionTarget: () => actionTarget22,
  aggregations: () => aggregations22,
  detectAnomalies: () => detectAnomalies22,
  validate: () => validate22,
  validateCrossModule: () => validateCrossModule22
});
var MODULE22 = "traceactivity";
var ENTITY22 = "\u8F68\u8FF9\u6D3B\u52A8\u8BB0\u5F55";
var NAME22 = "\u8F68\u8FF9\u6D3B\u52A8\u8BB0\u5F55";
var OPERATION_TERM22 = "\u5F52\u6863\u8BB0\u5F55";
var FIELDS22 = [
  "\u8BB0\u5F55\u7F16\u53F7",
  "\u6240\u5C5E\u8F6E\u6B21",
  "\u6D3B\u52A8\u7C7B\u578B",
  "\u6D3B\u52A8\u65F6\u523B",
  "\u64CD\u4F5C\u4EBA",
  "\u6D89\u53CA\u65F6\u95F4\u6BB5",
  "\u8BC1\u636E\u7ED3\u8BBA",
  "\u6D3B\u52A8\u8BF4\u660E",
  "\u767B\u8BB0\u7F16\u53F7",
  "\u8D1F\u8D23\u4EBA",
  "\u9644\u6CE8"
];
var REQUIRED_FIELDS22 = ["\u6240\u5C5E\u8F6E\u6B21", "\u6D3B\u52A8\u7C7B\u578B", "\u6D3B\u52A8\u65F6\u523B"];
var STATUS_ORDER22 = ["\u8349\u7A3F", "\u5F85\u786E\u8BA4", "\u5DF2\u786E\u8BA4", "\u5DF2\u64A4\u56DE"];
var ACTION_RULES22 = {
  \u5F52\u6863\u8BB0\u5F55: "\u5DF2\u786E\u8BA4",
  \u63D0\u4EA4\u786E\u8BA4: "\u5F85\u786E\u8BA4",
  \u64A4\u56DE\u8BB0\u5F55: "\u5DF2\u64A4\u56DE"
};
function actionTarget22(action) {
  return ACTION_RULES22[action];
}
function validateCrossModule22() {
  return [];
}
function validate22(values) {
  const missing = REQUIRED_FIELDS22.filter((field) => !values[field]?.trim());
  const warnings = [];
  const recordId = (values["\u8BB0\u5F55\u7F16\u53F7"] || "").trim();
  if (recordId && !/^ACTV-\d{4}$/.test(recordId)) {
    warnings.push("\u8BB0\u5F55\u7F16\u53F7\u683C\u5F0F\u5E94\u4E3AACTV-XXXX");
  }
  const rows = listRows(MODULE22);
  if (recordId && rows.some((row) => row["\u8BB0\u5F55\u7F16\u53F7"] === recordId)) {
    warnings.push(`\u8BB0\u5F55\u7F16\u53F7 ${recordId} \u5DF2\u88AB\u4F7F\u7528`);
  }
  return missing.length ? missing : warnings;
}
function aggregations22(rows) {
  return {
    totalActivities: rows.length,
    importActivities: rows.filter((row) => String(row["\u6D3B\u52A8\u7C7B\u578B"]) === "\u8F68\u8FF9\u5BFC\u5165").length,
    claimActivities: rows.filter((row) => String(row["\u6D3B\u52A8\u7C7B\u578B"]).includes("\u9886\u7528")).length,
    completionActivities: rows.filter((row) => String(row["\u6D3B\u52A8\u7C7B\u578B"]).includes("\u8865\u9F50")).length
  };
}
function detectAnomalies22(rows) {
  return rows.filter((row) => String(row["\u8BC1\u636E\u7ED3\u8BBA"]).includes("\u65E0\u8BC1\u636E")).map((row) => ({
    rowId: Number(row.id),
    message: `\u8F6E\u6B21${row["\u6240\u5C5E\u8F6E\u6B21"]}\uFF1A${row["\u6D3B\u52A8\u8BF4\u660E"]}`
  }));
}

// ../frontend/src/domain/index.ts
var DOMAINS = {
  profile: profile_exports,
  bundle: bundle_exports,
  chunk: chunk_exports,
  waterfall: waterfall_exports,
  scriptcost: scriptcost_exports,
  layout: layout_exports,
  paint: paint_exports,
  cache: cache_exports,
  prefetch: prefetch_exports,
  font: font_exports,
  image: image_exports,
  thirdparty: thirdparty_exports,
  dom: dom_exports,
  lazy: lazy_exports,
  tree: tree_exports,
  report: report_exports,
  baseline: baseline_exports,
  compare: compare_exports,
  traceimport: traceimport_exports,
  tracewindow: tracewindow_exports,
  traceclaim: traceclaim_exports,
  traceactivity: traceactivity_exports
};
function domainFor(key) {
  const domain = DOMAINS[key];
  if (!domain) throw new Error(`\u6CA1\u6709\u767B\u8BB0\u540D\u4E3A ${key} \u7684\u672C\u5730\u9886\u57DF\u6A21\u5757`);
  return domain;
}

// ../frontend/src/api/local-service.ts
var NEGATIVE_ACTIONS = ["\u64A4\u56DE", "\u64A4\u9500", "\u4F5C\u5E9F", "\u62D2\u7EDD", "\u9A73\u56DE", "\u505C\u7528", "\u5FFD\u7565", "\u4E0B\u7EBF", "\u56DE\u6EDA"];
function moduleMeta(key) {
  const meta = MODULE_BY_KEY.get(key);
  if (!meta) throw new Error(`\u6CA1\u6709\u767B\u8BB0\u540D\u4E3A ${key} \u7684\u4E1A\u52A1\u6A21\u5757`);
  return meta;
}
function runAction(key, id, action) {
  const meta = moduleMeta(key);
  const domain = domainFor(key);
  const target = domain.actionTarget(action);
  if (!target) return { ok: false, message: `${meta.entity}\u6CA1\u6709\u767B\u8BB0\u300C${action}\u300D\u8FD9\u4E2A\u52A8\u4F5C` };
  const rows = listRows(key);
  const index = rows.findIndex((row) => Number(row.id) === id);
  if (index < 0) return { ok: false, message: `\u6CA1\u6709\u627E\u5230\u7F16\u53F7\u4E3A ${id} \u7684${meta.entity}` };
  const hold = meta.hold;
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field];
    const sourceField = hold.source_match_field ?? hold.match_field;
    if (!link || listRows(hold.source).some((row) => row[sourceField] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message };
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1];
  const updated = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== "\u5DF2\u786E\u8BA4",
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))
  };
  const next = [...rows];
  next[index] = updated;
  saveRows(key, next);
  if (key === "profile" && action === "\u786E\u8BA4\u5256\u9762") {
    syncBaselineOnProfileConfirm(updated);
  }
  if (key === "bundle" && action === "\u786E\u8BA4\u6346\u5305") {
    syncChunksOnBundleConfirm(updated);
  }
  return { ok: true, message: `${meta.entity}\u5DF2${action}\uFF0C\u5F53\u524D\u72B6\u6001\u300C${target}\u300D` };
}
function syncBaselineOnProfileConfirm(profile) {
  const version = String(profile["\u751F\u6548\u7248\u672C"] || "").trim();
  if (!version) return;
  const baselines = listRows("baseline");
  const hasBaseline = baselines.some((row) => String(row["\u57FA\u7EBF\u7248\u672C"] || "") === version);
  if (!hasBaseline) {
    const newId = Math.max(0, ...baselines.map((r) => Number(r.id) || 0)) + 1;
    const baselineEntry = {
      id: newId,
      \u57FA\u7EBF\u7248\u672C: version,
      \u6D4B\u91CF\u6307\u6807: "profile_confirm_auto",
      \u57FA\u7EBF\u6570\u503C: "0",
      \u767B\u8BB0\u7F16\u53F7: `BASE-${String(newId).padStart(4, "0")}`,
      \u8D1F\u8D23\u4EBA: String(profile["\u8D1F\u8D23\u4EBA"] || "system"),
      \u751F\u6548\u7248\u672C: version,
      \u9644\u6CE8: `\u7531${profile["\u5256\u9762\u540D\u79F0"]}\u786E\u8BA4\u65F6\u81EA\u52A8\u751F\u6210`,
      status: "\u8349\u7A3F",
      pending: true,
      abnormal: false
    };
    saveRows("baseline", [...baselines, baselineEntry]);
  }
}
function syncChunksOnBundleConfirm(bundle) {
  const bundleName = String(bundle["\u6346\u5305\u540D\u79F0"] || "").trim();
  if (!bundleName) return;
  const chunks = listRows("chunk");
  const affectedChunks = chunks.filter((row) => String(row["\u6240\u5C5E\u6346\u5305"] || "").includes(bundleName));
  if (!affectedChunks.length) return;
  const updatedChunks = chunks.map((row) => {
    if (String(row["\u6240\u5C5E\u6346\u5305"] || "").includes(bundleName) && row.status === "\u8349\u7A3F") {
      return { ...row, status: "\u5F85\u786E\u8BA4", pending: true };
    }
    return row;
  });
  saveRows("chunk", updatedChunks);
}

// fixtures/traces.mjs
var BASE = 1e6;
function navEvent(ts, url, extras = {}) {
  return {
    name: "NavigationTiming",
    cat: "devtools.timeline",
    ph: "R",
    ts,
    pid: 100,
    tid: 1,
    args: { data: { documentLoaderURL: url, ...extras } }
  };
}
function sendEvent(ts, requestId, url, resourceType, isMainFrame = false) {
  return {
    name: "ResourceWillBeSent",
    cat: "devtools.timeline",
    ph: "I",
    ts,
    pid: 100,
    tid: 1,
    args: { data: { requestId, url, resourceType, isMainFrame } }
  };
}
function responseEvent(ts, requestId, url) {
  return {
    name: "ResourceReceiveResponse",
    cat: "devtools.timeline",
    ph: "I",
    ts,
    pid: 100,
    tid: 1,
    args: { data: { requestId, url, statusCode: 200, mimeType: "text/html" } }
  };
}
function finishEvent(ts, requestId) {
  return {
    name: "ResourceFinish",
    cat: "devtools.timeline",
    ph: "I",
    ts,
    pid: 100,
    tid: 1,
    args: { data: { requestId } }
  };
}
function fullTrace() {
  return [
    navEvent(BASE + 1e3, "https://gallery.example.com/cold-open"),
    sendEvent(BASE + 1100, "req-1", "https://gallery.example.com/cold-open", "Document", true),
    responseEvent(BASE + 1400, "req-1", "https://gallery.example.com/cold-open"),
    finishEvent(BASE + 2e3, "req-1"),
    sendEvent(BASE + 2100, "req-2", "https://gallery.example.com/app.js", "Script"),
    responseEvent(BASE + 2300, "req-2", "https://gallery.example.com/app.js"),
    finishEvent(BASE + 2600, "req-2"),
    // 第二次导航：点击“沿线剖面”
    navEvent(BASE + 3e3, "https://gallery.example.com/section-profile"),
    sendEvent(BASE + 3100, "req-3", "https://gallery.example.com/section-profile", "Document", true),
    responseEvent(BASE + 3400, "req-3", "https://gallery.example.com/section-profile"),
    finishEvent(BASE + 4e3, "req-3"),
    sendEvent(BASE + 4100, "req-4", "https://gallery.example.com/profile.js", "Script"),
    responseEvent(BASE + 4300, "req-4", "https://gallery.example.com/profile.js"),
    finishEvent(BASE + 4600, "req-4")
  ];
}
function truncatedTrace() {
  const events = [
    navEvent(BASE + 1e3, "https://gallery.example.com/cold-open"),
    sendEvent(BASE + 1100, "req-1", "https://gallery.example.com/cold-open", "Document", true),
    responseEvent(BASE + 1400, "req-1", "https://gallery.example.com/cold-open"),
    finishEvent(BASE + 2e3, "req-1"),
    sendEvent(BASE + 2100, "req-2", "https://gallery.example.com/app.js", "Script"),
    responseEvent(BASE + 2300, "req-2", "https://gallery.example.com/app.js"),
    finishEvent(BASE + 2600, "req-2"),
    navEvent(BASE + 3e3, "https://gallery.example.com/section-profile"),
    sendEvent(BASE + 3100, "req-3", "https://gallery.example.com/section-profile", "Document", true)
  ];
  const completePart = JSON.stringify(events);
  const fragment = ',{"name":"ResourceReceiveResponse","cat":"devtools.timeline","ph":"I","ts":' + String(BASE + 3400) + ',"pid":100,"tid":1,"args":{"data":{"requestId":"req-3","url":"https://gallery.example.com/section-';
  return "[" + completePart.slice(1, -1) + fragment;
}
function completedTrace() {
  return [
    navEvent(BASE + 1e3, "https://gallery.example.com/cold-open"),
    sendEvent(BASE + 1100, "req-1", "https://gallery.example.com/cold-open", "Document", true),
    responseEvent(BASE + 1400, "req-1", "https://gallery.example.com/cold-open"),
    finishEvent(BASE + 2e3, "req-1"),
    sendEvent(BASE + 2100, "req-2", "https://gallery.example.com/app.js", "Script"),
    responseEvent(BASE + 2300, "req-2", "https://gallery.example.com/app.js"),
    finishEvent(BASE + 2600, "req-2"),
    navEvent(BASE + 3e3, "https://gallery.example.com/section-profile"),
    sendEvent(BASE + 3100, "req-3", "https://gallery.example.com/section-profile", "Document", true),
    responseEvent(BASE + 3450, "req-3", "https://gallery.example.com/section-profile"),
    finishEvent(BASE + 4050, "req-3"),
    sendEvent(BASE + 4150, "req-4", "https://gallery.example.com/profile.js", "Script"),
    responseEvent(BASE + 4350, "req-4", "https://gallery.example.com/profile.js"),
    finishEvent(BASE + 4650, "req-4")
  ];
}
function concurrentTrace() {
  const pid = 200;
  return [
    { ...navEvent(BASE + 5e3, "https://gallery.example.com/cold-open?run=B"), pid },
    { ...sendEvent(BASE + 5100, "req-b1", "https://gallery.example.com/cold-open?run=B", "Document", true), pid },
    { ...responseEvent(BASE + 5400, "req-b1", "https://gallery.example.com/cold-open?run=B"), pid },
    { ...finishEvent(BASE + 6e3, "req-b1"), pid }
  ];
}
function trickyStringTrace() {
  return [
    navEvent(BASE + 1e3, 'https://gallery.example.com/cold-open?q=\\"weird}][{'),
    sendEvent(BASE + 1100, "req-1", "https://gallery.example.com/doc", "Document", true),
    responseEvent(BASE + 1400, "req-1", "https://gallery.example.com/doc"),
    finishEvent(BASE + 2e3, "req-1")
  ];
}

// trace.test.mjs
var passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } catch (error) {
    console.error(`  \u2717 ${name}`);
    console.error(error);
    process.exitCode = 1;
  }
}
function resetStore() {
  saveRows("traceimport", structuredClone(SEED_ROWS.traceimport ?? []));
  saveRows("tracewindow", structuredClone(SEED_ROWS.tracewindow ?? []));
  saveRows("traceclaim", structuredClone(SEED_ROWS.traceclaim ?? []));
  saveRows("traceactivity", structuredClone(SEED_ROWS.traceactivity ?? []));
}
console.log("\u5BB9\u9519\u89E3\u6790 salvageTrace");
test("\u5B8C\u6574\u6587\u4EF6\u8D70\u5FEB\u8DEF\u5F84\uFF0C\u4E8B\u4EF6\u5168\u90E8\u4FDD\u7559", () => {
  const result = salvageTrace(JSON.stringify(fullTrace()));
  assert.equal(result.complete, true);
  assert.equal(result.truncatedFragments, 0);
  assert.equal(result.events.length, fullTrace().length);
});
test("\u5C3E\u90E8\u4E2D\u65AD\u6587\u4EF6\uFF1A\u666E\u901A JSON.parse \u5931\u8D25\uFF0C\u4F46\u80FD\u62A2\u6551\u51FA\u5DF2\u5199\u5B8C\u7684\u5B8C\u6574\u4E8B\u4EF6", () => {
  const text = truncatedTrace();
  assert.throws(() => JSON.parse(text), SyntaxError);
  const result = salvageTrace(text);
  assert.equal(result.complete, false);
  assert.ok(result.truncatedFragments >= 1);
  assert.equal(result.events.length, 9);
});
test("\u5E26\u5305\u88C5\u5BF9\u8C61\u7684 traceEvents \u4E2D\u65AD\u6587\u4EF6\u540C\u6837\u53EF\u62A2\u6551", () => {
  const text = truncatedTrace();
  const wrapped = '{"traceEvents":' + text;
  const result = salvageTrace(wrapped);
  assert.equal(result.complete, false);
  assert.equal(result.events.length, 9);
});
test("\u5B57\u7B26\u4E32\u91CC\u7684\u5F15\u53F7\u548C\u62EC\u53F7\u4E0D\u4F1A\u5E72\u6270\u62EC\u53F7\u914D\u5E73", () => {
  const result = salvageTrace(JSON.stringify(trickyStringTrace()));
  assert.equal(result.complete, true);
  assert.equal(result.events.length, trickyStringTrace().length);
  const run = extractRun(result.events, false);
  assert.equal(run.navigations[0].url, 'https://gallery.example.com/cold-open?q=\\"weird}][{');
});
test("\u7A7A\u6587\u672C\u4E0E\u975E JSON \u6587\u672C\u5B89\u5168\u8FD4\u56DE\u7A7A\u7ED3\u679C\u800C\u4E0D\u662F\u629B\u9519", () => {
  assert.equal(salvageTrace("").events.length, 0);
  assert.equal(salvageTrace("not a trace at all").events.length, 0);
});
console.log("\u5BFC\u822A\u4E0E\u8BC1\u636E\u62BD\u53D6 extractRun");
test("\u5B8C\u6574\u8BB0\u5F55\u7684\u6BCF\u4E2A\u5BFC\u822A\u6BB5\u90FD\u5224\u4E3A\u5DF2\u786E\u8BC1", () => {
  const run = extractRun(fullTrace(), false);
  assert.equal(run.navigations.length, 2);
  assert.deepEqual(run.navigations.map((w) => w.evidenceStatus), ["\u5DF2\u786E\u8BC1", "\u5DF2\u786E\u8BC1"]);
  assert.ok(run.navigations[0].resources.some((r) => r.isDocument && r.complete));
});
test("\u4E2D\u65AD\u8BB0\u5F55\uFF1A\u7B2C\u4E00\u6BB5\u5DF2\u786E\u8BC1\uFF0C\u7B2C\u4E8C\u6BB5\uFF08\u4EC5\u53D1\u9001\u672A\u54CD\u5E94\uFF09\u5224\u4E3A\u5F85\u8BC1\u5B9E", () => {
  const { events, complete } = salvageTrace(truncatedTrace());
  const run = extractRun(events, !complete);
  assert.equal(run.truncated, true);
  assert.equal(run.navigations.length, 2);
  assert.equal(run.navigations[0].evidenceStatus, "\u5DF2\u786E\u8BC1");
  assert.equal(run.navigations[1].evidenceStatus, "\u5F85\u8BC1\u5B9E");
  assert.equal(run.navigations[1].finishedCount, 0);
  assert.ok(run.navigations[1].evidenceReason.includes("\u4E2D\u65AD"));
});
test("\u5185\u5BB9\u6307\u7EB9\u5BF9\u540C\u4E00\u8F6E\u7A33\u5B9A\u3001\u5BF9\u4E0D\u540C\u8F6E\u4E0D\u540C", () => {
  const runA = extractRun(fullTrace(), false);
  const runB = extractRun(concurrentTrace(), false);
  assert.equal(runA.fingerprint, extractRun(fullTrace(), false).fingerprint);
  assert.notEqual(runA.fingerprint, runB.fingerprint);
});
console.log("\u5BFC\u5165\u843D\u5E93 importTrace");
test("\u4E2D\u65AD\u6587\u4EF6\u5BFC\u5165\u6210\u529F\u5E76\u843D\u201C\u811A\u672C\u590D\u6838\u5F85\u529E\u201D\uFF0C\u53EA\u627F\u8BA4\u5DF2\u786E\u8BC1\u524D\u7F00", () => {
  resetStore();
  const result = importTrace(
    { filename: "gallery-cold-open-trace.json", text: truncatedTrace() },
    "zhangsan",
    "gallery-section-profile"
  );
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.equal(result.provenCount, 1);
  assert.equal(result.unprovenCount, 1);
  const imports = listRows("traceimport");
  const created = imports.find((r) => r["\u91C7\u96C6\u8F6E\u6B21"] === result.runId);
  assert.equal(created.status, "\u811A\u672C\u590D\u6838\u5F85\u529E");
  assert.equal(created["\u6587\u4EF6\u5B8C\u6574\u6027"], "\u5C3E\u90E8\u4E2D\u65AD");
  assert.equal(created["\u811A\u672C\u540D\u79F0"], "gallery-section-profile");
  const windows = windowsOfRun(result.runId);
  assert.equal(windows.length, 2);
  assert.equal(windows[0]["\u8BC1\u636E\u72B6\u6001"], "\u5DF2\u786E\u8BC1");
  assert.equal(windows[0].status, "\u5DF2\u786E\u8BA4");
  assert.equal(windows[1]["\u8BC1\u636E\u72B6\u6001"], "\u5F85\u8BC1\u5B9E");
  assert.equal(windows[1].status, "\u5F85\u786E\u8BA4");
});
test("\u5BFC\u5165\u5373\u5199\u6D3B\u52A8\u6D41\u6C34\uFF0C\u9010\u6BB5\u4FDD\u7559\u201C\u65E0\u8BC1\u636E\u201D\u7ED3\u8BBA", () => {
  resetStore();
  const result = importTrace(
    { filename: "t.json", text: truncatedTrace() },
    "zhangsan"
  );
  const activities = listRows("traceactivity").filter((r) => r["\u6240\u5C5E\u8F6E\u6B21"] === result.runId);
  const noEvidence = activities.filter((r) => String(r["\u8BC1\u636E\u7ED3\u8BBA"]).includes("\u65E0\u8BC1\u636E"));
  assert.ok(noEvidence.length >= 1, "\u5E94\u4FDD\u7559\u81F3\u5C11\u4E00\u6761\u65E0\u8BC1\u636E\u6D3B\u52A8\u8BB0\u5F55");
  assert.ok(activities.some((r) => r["\u6D3B\u52A8\u7C7B\u578B"] === "\u8F68\u8FF9\u5BFC\u5165"));
});
test("\u6CA1\u6709\u5BFC\u822A\u6216\u6CA1\u6709\u4E8B\u4EF6\u7684\u6587\u4EF6\u88AB\u62D2\u7EDD", () => {
  resetStore();
  const empty = importTrace({ filename: "e.json", text: "[]" }, "x");
  assert.equal(empty.ok, false);
  const noNav = importTrace(
    { filename: "n.json", text: JSON.stringify([{ name: "SomethingElse", ts: 1 }]) },
    "x"
  );
  assert.equal(noNav.ok, false);
});
console.log("\u8F6E\u6B21\u9694\u79BB\uFF08\u540C\u540D\u811A\u672C\u5E76\u53D1\uFF09");
test("\u540C\u540D\u811A\u672C\u4E24\u6B21\u5BFC\u5165\u4EA7\u751F\u4E0D\u540C runId\uFF0C\u5C3E\u6BB5\u4E0D\u4F1A\u8865\u7ED9\u524D\u4E00\u8F6E", () => {
  resetStore();
  const first = importTrace(
    { filename: "gallery-cold-open-trace.json", text: truncatedTrace() },
    "zhangsan",
    "gallery-section-profile"
  );
  const second = importTrace(
    { filename: "gallery-cold-open-trace.json", text: JSON.stringify(concurrentTrace()) },
    "zhangsan",
    "gallery-section-profile"
  );
  assert.notEqual(first.runId, second.runId);
  const firstWindows = windowsOfRun(first.runId);
  assert.equal(firstWindows[1]["\u8BC1\u636E\u72B6\u6001"], "\u5F85\u8BC1\u5B9E");
  assert.equal(windowsOfRun(second.runId).length, 1);
  assert.equal(windowsOfRun(second.runId)[0]["\u8BC1\u636E\u72B6\u6001"], "\u5DF2\u786E\u8BC1");
});
console.log("\u9886\u7528\u4E0E\u590D\u6D4B\u8D44\u683C claimWindow");
test("\u5DF2\u786E\u8BC1\u6BB5\u53EF\u9886\u7528\u5E76\u83B7\u5F97\u590D\u6D4B\u8D44\u683C\uFF0C\u9644\u539F\u65F6\u95F4\u6BB5", () => {
  resetStore();
  const imported = importTrace(
    { filename: "t.json", text: truncatedTrace() },
    "zhangsan"
  );
  const [proven] = windowsOfRun(imported.runId);
  const claim = claimWindow(imported.runId, String(proven["\u65F6\u95F4\u6BB5\u7F16\u53F7"]), "lisi");
  assert.equal(claim.ok, true);
  assert.equal(claim.eligibility, "\u5141\u8BB8\u6309\u5DF2\u786E\u8BC1\u6BB5\u590D\u6D4B");
  const claims = listRows("traceclaim").filter((r) => r["\u6240\u5C5E\u8F6E\u6B21"] === imported.runId);
  assert.equal(claims.at(-1)["\u590D\u6D4B\u8D44\u683C"], "\u5141\u8BB8\u6309\u5DF2\u786E\u8BC1\u6BB5\u590D\u6D4B");
  assert.ok(String(claims.at(-1)["\u4F9D\u636E\u8BF4\u660E"]).includes("\u5B9E\u9645\u590D\u6D4B"));
});
test("\u5F85\u8BC1\u5B9E\u6BB5\u9886\u7528\u53EA\u767B\u8BB0\u5E76\u51BB\u7ED3\u8D44\u683C\uFF0C\u8981\u6C42\u8865\u9F50\u5B8C\u6574\u6587\u4EF6", () => {
  resetStore();
  const imported = importTrace(
    { filename: "t.json", text: truncatedTrace() },
    "zhangsan"
  );
  const windows = windowsOfRun(imported.runId);
  const claim = claimWindow(imported.runId, String(windows[1]["\u65F6\u95F4\u6BB5\u7F16\u53F7"]), "lisi");
  assert.equal(claim.ok, true);
  assert.equal(claim.eligibility, "\u987B\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\u91CD\u53D6\u8D44\u683C");
  const frozen = listRows("traceclaim").filter((r) => r["\u6240\u5C5E\u8F6E\u6B21"] === imported.runId).at(-1);
  assert.equal(frozen.abnormal, true);
});
test("\u9886\u7528\u4E0D\u5B58\u5728\u7684\u65F6\u95F4\u6BB5\u88AB\u62D2\u7EDD", () => {
  resetStore();
  const claim = claimWindow("RUN-nope", "WIND-9999", "lisi");
  assert.equal(claim.ok, false);
});
console.log("\u8865\u9F50\u56DE\u586B completeTrace");
test("\u539F\u8F6E\u8865\u9F50\u5B8C\u6574\u6587\u4EF6\u540E\uFF0C\u5F85\u8BC1\u5B9E\u6BB5\u63D0\u5347\u4E3A\u5DF2\u786E\u8BC1\uFF0C\u4E14\u4E0D\u89E6\u78B0\u5176\u5B83\u8F6E", () => {
  resetStore();
  const first = importTrace(
    { filename: "gallery-cold-open-trace.json", text: truncatedTrace() },
    "zhangsan",
    "gallery-section-profile"
  );
  const second = importTrace(
    { filename: "gallery-cold-open-trace.json", text: JSON.stringify(concurrentTrace()) },
    "zhangsan",
    "gallery-section-profile"
  );
  const before = windowsOfRun(first.runId);
  assert.equal(before[1]["\u8BC1\u636E\u72B6\u6001"], "\u5F85\u8BC1\u5B9E");
  const completion = completeTrace(
    first.runId,
    { filename: "gallery-cold-open-trace-full.json", text: JSON.stringify(completedTrace()) },
    "zhangsan"
  );
  assert.equal(completion.ok, true);
  assert.deepEqual(completion.promotedWindows, [String(before[1]["\u65F6\u95F4\u6BB5\u7F16\u53F7"])]);
  const after = windowsOfRun(first.runId);
  assert.equal(after[1]["\u8BC1\u636E\u72B6\u6001"], "\u5DF2\u786E\u8BC1");
  assert.equal(after[1].status, "\u5DF2\u786E\u8BA4");
  const importRow = listRows("traceimport").find((r) => r["\u91C7\u96C6\u8F6E\u6B21"] === first.runId);
  assert.equal(importRow["\u6587\u4EF6\u5B8C\u6574\u6027"], "\u5B8C\u6574");
  assert.equal(windowsOfRun(second.runId).length, 1);
  assert.ok(listRows("traceactivity").some(
    (r) => r["\u6240\u5C5E\u8F6E\u6B21"] === first.runId && String(r["\u6D3B\u52A8\u7C7B\u578B"]).includes("\u8865\u9F50")
  ));
});
test("\u5411\u4E0D\u5B58\u5728\u7684\u8F6E\u6B21\u8865\u9F50\u88AB\u62D2\u7EDD", () => {
  resetStore();
  const result = completeTrace(
    "RUN-ghost",
    { filename: "x.json", text: JSON.stringify(completedTrace()) },
    "zhangsan"
  );
  assert.equal(result.ok, false);
});
test("\u8865\u9F50\u6587\u4EF6\u4ECD\u65E0\u5B8C\u6574\u8BC1\u636E\u65F6\uFF0C\u8D44\u683C\u7EE7\u7EED\u51BB\u7ED3\u5E76\u4FDD\u7559\u5F85\u8BC1\u5B9E", () => {
  resetStore();
  const imported = importTrace(
    { filename: "t.json", text: truncatedTrace() },
    "zhangsan"
  );
  const result = completeTrace(
    imported.runId,
    { filename: "t2.json", text: truncatedTrace() },
    "zhangsan"
  );
  assert.equal(result.ok, true);
  assert.equal(result.promotedWindows.length, 0);
  assert.ok(result.stillUnproven.length >= 1);
  assert.equal(windowsOfRun(imported.runId)[1]["\u8BC1\u636E\u72B6\u6001"], "\u5F85\u8BC1\u5B9E");
});
console.log("\u7F16\u53F7\u4E0E\u72B6\u6001\u673A\u89C4\u5219");
test("\u8FDE\u7EED\u591A\u8F6E\u5BFC\u5165\uFF1A\u884C id \u552F\u4E00\uFF0C\u65F6\u95F4\u6BB5/\u9886\u7528\u7F16\u53F7\u4E0E\u884C id \u5BF9\u9F50\u4E14\u4E0D\u649E\u53F7", () => {
  resetStore();
  importTrace({ filename: "a.json", text: truncatedTrace() }, "zhangsan");
  importTrace({ filename: "b.json", text: JSON.stringify(fullTrace()) }, "zhangsan");
  const windows = listRows("tracewindow");
  const windowIds = windows.map((r) => String(r["\u65F6\u95F4\u6BB5\u7F16\u53F7"]));
  assert.equal(new Set(windowIds).size, windowIds.length, "\u65F6\u95F4\u6BB5\u7F16\u53F7\u4E0D\u5F97\u91CD\u590D");
  for (const row of windows) {
    assert.equal(row["\u65F6\u95F4\u6BB5\u7F16\u53F7"], `WIND-${String(row.id).padStart(4, "0")}`);
  }
  const target = windows.find((r) => r["\u8BC1\u636E\u72B6\u6001"] === "\u5DF2\u786E\u8BC1");
  claimWindow(String(target["\u6240\u5C5E\u8F6E\u6B21"]), String(target["\u65F6\u95F4\u6BB5\u7F16\u53F7"]), "lisi");
  const claims = listRows("traceclaim");
  for (const row of claims) {
    assert.equal(row["\u9886\u7528\u7F16\u53F7"], `CLAI-${String(row.id).padStart(4, "0")}`);
  }
  assert.equal(new Set(claims.map((r) => r["\u9886\u7528\u7F16\u53F7"])).size, claims.length);
});
console.log("\u72B6\u6001\u673A hold \u89C4\u5219");
test("\u8F6E\u6B21\u5185\u4ECD\u6709\u5F85\u8BC1\u5B9E\u65F6\u95F4\u6BB5\u65F6\uFF0C\u201C\u590D\u6D4B\u901A\u8FC7\u201D\u88AB\u62E6\u622A", () => {
  resetStore();
  const imported = importTrace(
    { filename: "t.json", text: truncatedTrace() },
    "zhangsan"
  );
  const importRow = listRows("traceimport").find((r) => r["\u91C7\u96C6\u8F6E\u6B21"] === imported.runId);
  const blocked = runAction("traceimport", Number(importRow.id), "\u590D\u6D4B\u901A\u8FC7");
  assert.equal(blocked.ok, false);
  assert.ok(blocked.message.includes("\u4E0D\u80FD\u590D\u6D4B\u901A\u8FC7"));
});
test("\u5168\u90E8\u65F6\u95F4\u6BB5\u786E\u8BC1\u540E\uFF0C\u201C\u590D\u6D4B\u901A\u8FC7\u201D\u653E\u884C", () => {
  resetStore();
  const imported = importTrace(
    { filename: "t.json", text: truncatedTrace() },
    "zhangsan"
  );
  completeTrace(
    imported.runId,
    { filename: "full.json", text: JSON.stringify(completedTrace()) },
    "zhangsan"
  );
  const importRow = listRows("traceimport").find((r) => r["\u91C7\u96C6\u8F6E\u6B21"] === imported.runId);
  const allowed = runAction("traceimport", Number(importRow.id), "\u590D\u6D4B\u901A\u8FC7");
  assert.equal(allowed.ok, true);
  assert.equal(importRow && listRows("traceimport").find((r) => r.id === importRow.id).status, "\u590D\u6D4B\u901A\u8FC7");
});
console.log(`
${passed} \u4E2A\u7528\u4F8B\u901A\u8FC7`);
