/** Small numeric helpers and the diagnostics digest, no imports, so they run anywhere. */

export function sorted(values) {
  return values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
}

export function median(values) {
  const s = sorted(values);
  if (!s.length) return null;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Nearest-rank percentile, p in 0..100. */
export function percentile(values, p) {
  const s = sorted(values);
  if (!s.length) return null;
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)];
}

/** Largest saving in ms an audit claims, from its metric savings or its opportunity details. */
export function savingsMs(audit) {
  const fromMetrics = Object.values(audit.metricSavings ?? {}).filter((v) => typeof v === "number");
  return Math.max(0, audit.details?.overallSavingsMs ?? 0, ...fromMetrics);
}

const KEPT_ITEM_KEYS = [
  "url",
  "totalBytes",
  "wastedBytes",
  "wastedMs",
  "transferSize",
  "cacheLifetimeMs",
  "score",
];

/** The concrete resources and elements an audit names, at most `limit`. */
export function namedItems(details, limit = 3) {
  const found = [];
  const walk = (node) => {
    if (found.length >= limit * 4 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const item = {};
    for (const key of KEPT_ITEM_KEYS)
      if (node[key] !== undefined && typeof node[key] !== "object") item[key] = node[key];
    const snippet = node.node?.snippet ?? node.node?.selector;
    if (snippet) item.element = String(snippet).slice(0, 160);
    if (
      (item.url || item.element) &&
      !found.some((f) => f.url === item.url && f.element === item.element)
    )
      found.push(item);
    for (const child of Object.values(node)) walk(child);
  };
  walk(details);
  return found.slice(0, limit);
}

/** Audits worth fixing first: biggest claimed saving in ms, then in bytes. */
export function topDiagnostics(diagnostics, limit = 5) {
  return [...diagnostics]
    .sort((a, b) => b.savingsMs - a.savingsMs || b.savingsBytes - a.savingsBytes)
    .slice(0, limit);
}
