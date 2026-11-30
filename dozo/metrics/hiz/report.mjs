import { median, percentile, topDiagnostics } from "./stats.mjs";

const num = (v, digits = 0) => (v === null || v === undefined ? "-" : v.toFixed(digits));

/** One page x preset: the medians of its valid runs. */
export function summarize(runs) {
  const ok = runs.filter((r) => r.ok);
  const pick = (key) => median(ok.map((r) => r.metrics[key]));
  const scored = [...ok].sort((a, b) => a.metrics.score - b.metrics.score);
  return {
    runs: runs.length,
    valid: ok.length,
    score: pick("score"),
    lcpMs: pick("lcpMs"),
    fcpMs: pick("fcpMs"),
    tbtMs: pick("tbtMs"),
    cls: pick("cls"),
    speedIndexMs: pick("speedIndexMs"),
    jsKB: pick("jsKB"),
    medianRun: scored.length ? scored[(scored.length - 1) >> 1] : null,
  };
}

/** Per procedure (and overall) p50 and p95 of duration and time to first byte over the finished calls. */
export function rpcStats(calls) {
  const group = (items) => ({
    n: items.length,
    durationP50: median(items.map((c) => c.durationMs)),
    durationP95: percentile(
      items.map((c) => c.durationMs),
      95,
    ),
    ttfbP50: median(items.map((c) => c.ttfbMs)),
    ttfbP95: percentile(
      items.map((c) => c.ttfbMs),
      95,
    ),
  });
  const byProcedure = Object.groupBy(calls, (call) => call.procedure);
  return {
    overall: group(calls),
    procedures: Object.fromEntries(
      Object.entries(byProcedure).map(([name, items]) => [name, group(items)]),
    ),
  };
}

function rpcRows(stats) {
  const slowest = Object.entries(stats.procedures)
    .sort((a, b) => (b[1].durationP95 ?? 0) - (a[1].durationP95 ?? 0))
    .slice(0, 5);
  const row = (name, s) =>
    `| ${name} | ${s.n} | ${num(s.durationP50)} | ${num(s.durationP95)} | ${num(s.ttfbP50)} | ${num(s.ttfbP95)} |`;
  return [row("tüm çağrılar", stats.overall), ...slowest.map(([name, s]) => row(name, s))];
}

export function markdown(results) {
  const out = [`# Hız ölçümü`, ""];
  out.push(
    `- Zaman: ${results.startedAt}`,
    `- Site: ${results.siteUrl}, uygulama: ${results.appUrl}`,
    `- Lighthouse ${results.tools.lighthouse}, Chromium ${results.tools.chromium}, puppeteer-core ${results.tools.puppeteerCore}`,
    `- benchmarkIndex: ${results.benchmarkIndex.map((b) => num(b, 0)).join(", ") || "-"} (medyan ${num(median(results.benchmarkIndex), 0)})`,
    `- Tarayıcı kimliği: ${results.userAgentNote}`,
    `- Koşu sayısı: sayfa x ön ayar başına ${results.runsPerCell}; değerler medyan`,
    "",
    "## Lighthouse (medyan)",
    "",
    "| Sayfa | Ön ayar | Geçerli/koşu | Skor | LCP s | FCP s | TBT ms | CLS | SI s | JS KB |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const page of results.pages) {
    if (page.skipped) {
      out.push(`| ${page.label} | - | ölçülmedi | ${page.skipped} | | | | | | |`);
      continue;
    }
    for (const [preset, runs] of Object.entries(page.presets)) {
      const s = summarize(runs);
      out.push(
        `| ${page.label} | ${preset} | ${s.valid}/${s.runs} | ${num(s.score)} | ${num(s.lcpMs / 1000, 2)} | ${num(s.fcpMs / 1000, 2)} | ${num(s.tbtMs)} | ${num(s.cls, 3)} | ${num(s.speedIndexMs / 1000, 2)} | ${num(s.jsKB)} |`,
      );
    }
  }
  const slowLoads = results.pages
    .flatMap((p) => Object.values(p.presets ?? {}).flat())
    .filter((r) => r.warnings?.some((w) => /too slowly/.test(w))).length;
  if (slowLoads)
    out.push(
      "",
      `${slowLoads} koşuda Lighthouse yük zaman sınırına (20 s) ulaştı: uygulamanın açık akışı ağı hiç sakinleştirmez, ölçümler sınıra kadarki izden alınır.`,
    );
  const failures = results.failures;
  if (failures.length) out.push("", "## Sayılmayan koşular", "", ...failures.map((f) => `- ${f}`));

  out.push("", "## RPC (ikinci geçiş)", "");
  for (const rpc of results.rpc) {
    if (rpc.skipped) {
      out.push(`### ${rpc.label}`, "", `ölçülmedi: ${rpc.skipped}`, "");
      continue;
    }
    const stats = rpcStats(rpc.calls);
    out.push(
      `### ${rpc.label} (${rpc.loads} yükleme)`,
      "",
      `Belge TTFB medyan ${num(median(rpc.documents.map((d) => d.ttfbMs)))} ms, p95 ${num(
        percentile(
          rpc.documents.map((d) => d.ttfbMs),
          95,
        ),
      )} ms. Süreler ms.`,
      "",
      "| Çağrı | n | süre p50 | süre p95 | TTFB p50 | TTFB p95 |",
      "|---|---|---|---|---|---|",
      ...rpcRows(stats),
      "",
    );
    for (const [name, streams] of Object.entries(Object.groupBy(rpc.streams, (s) => s.procedure))) {
      out.push(
        `Akış ${name}: ilk bayt medyan ${num(median(streams.map((s) => s.ttfbMs)))} ms (${streams.length} bağlantı)`,
      );
    }
    out.push("");
  }

  out.push("## 90 altındaki sayfaların başlıca tanıları (medyan koşu)", "");
  for (const page of results.pages) {
    for (const [preset, runs] of Object.entries(page.presets ?? {})) {
      const s = summarize(runs);
      if (!s.medianRun || s.score >= 90) continue;
      out.push(`### ${page.label} ${preset} (skor ${num(s.score)})`, "");
      for (const d of topDiagnostics(s.medianRun.diagnostics, 5)) {
        const items = d.items.map((i) => i.url ?? i.element).join(", ");
        out.push(
          `- ${d.title}${d.displayValue ? ` (${d.displayValue})` : ""}: kazanç ${num(d.savingsMs)} ms, ${num(d.savingsBytes / 1024)} KB. ${items}`,
        );
      }
      out.push("");
    }
  }
  return `${out.join("\n")}\n`;
}
