#!/usr/bin/env python3
"""Median, min and max over the run.json files: aggregate.py <out-dir> <meta.json>"""
import glob, json, os, statistics, sys

out, meta = sys.argv[1], json.load(open(sys.argv[2]))
runs = [json.load(open(p)) for p in sorted(glob.glob(f"{out}/run-*/run.json"))]
good = [r for r in runs if r.get("ok")]
keys = ["window_mapped_s", "content_visible_s", "rss_mib_mean", "pss_mib_mean", "cpu_percent_of_one_core"]
stats = {k: {"median": statistics.median(r[k] for r in good), "min": min(r[k] for r in good),
             "max": max(r[k] for r in good)} for k in keys} if good else {}
json.dump({**meta, "runs_total": len(runs), "runs_ok": len(good), "stats": stats, "runs": runs},
          open(f"{out}/results.json", "w"), indent=1)
for k, v in stats.items():
    print(f"{k}: median {v['median']:.3f} min {v['min']:.3f} max {v['max']:.3f}")
sys.exit(0 if good and len(good) == len(runs) else 2)
