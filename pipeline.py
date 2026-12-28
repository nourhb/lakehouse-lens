#!/usr/bin/env python3
"""Lakehouse Lens command line runner.

Runs the same data quality rules as the browser console against a CSV file
and writes a JSON report plus a quarantine CSV with the rows that failed.

Usage:
    python3 pipeline.py data/orders.csv --id order_id --date order_date \
        --required order_id,order_date,city,amount_cad \
        --range amount_cad:0:100000 --report report.json

No third party packages. Standard library only.
"""

import argparse
import csv
import json
import math
import re
import sys
from collections import Counter, defaultdict

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def load_rows(path):
    with open(path, newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def profile(rows):
    if not rows:
        return []
    result = []
    for column in rows[0]:
        values = [row.get(column, "") for row in rows]
        present = [v for v in values if v not in ("", None)]
        result.append({
            "column": column,
            "nulls": len(values) - len(present),
            "unique": len(set(present)),
            "completeness_pct": round(len(present) / len(values) * 100, 1),
        })
    return result


def daily_volume(rows, date_column):
    by_day = Counter(row[date_column] for row in rows if row.get(date_column))
    days = sorted(by_day)
    counts = [by_day[d] for d in days]
    if not counts:
        return []
    mean = sum(counts) / len(counts)
    variance = sum((c - mean) ** 2 for c in counts) / len(counts)
    sd = math.sqrt(variance) or 1.0
    return [
        {"day": day, "rows": count, "z": round((count - mean) / sd, 2),
         "anomaly": abs((count - mean) / sd) >= 2}
        for day, count in zip(days, counts)
    ]


def run_checks(rows, id_column, required, ranges, email_column=None, allowed=None):
    checks = []
    quarantine = set()

    seen = set()
    duplicates = 0
    for index, row in enumerate(rows):
        key = row.get(id_column, "")
        if key in seen:
            duplicates += 1
            quarantine.add(index)
        seen.add(key)
    checks.append({
        "name": "Primary key uniqueness",
        "status": "fail" if duplicates else "pass",
        "detail": f"{duplicates} duplicate {id_column} value(s)",
    })

    for column in required:
        missing = [i for i, row in enumerate(rows) if not row.get(column)]
        quarantine.update(missing)
        checks.append({
            "name": f"Completeness: {column}",
            "status": "fail" if missing else "pass",
            "detail": f"{len(missing)} row(s) missing a required value",
        })

    for column, (low, high) in ranges.items():
        bad = []
        for index, row in enumerate(rows):
            value = row.get(column, "")
            if value == "":
                continue
            try:
                number = float(value)
            except ValueError:
                bad.append(index)
                continue
            if number < low or number > high:
                bad.append(index)
        quarantine.update(bad)
        checks.append({
            "name": f"Range: {column}",
            "status": "fail" if bad else "pass",
            "detail": f"{len(bad)} value(s) outside {low} to {high}",
        })

    if email_column:
        bad = [i for i, row in enumerate(rows)
               if row.get(email_column) and not EMAIL_RE.match(row[email_column])]
        quarantine.update(bad)
        checks.append({
            "name": "Email format",
            "status": "warn" if bad else "pass",
            "detail": f"{len(bad)} address(es) fail a basic format check",
        })

    for column, values in (allowed or {}).items():
        bad = [i for i, row in enumerate(rows)
               if row.get(column) and row[column] not in values]
        quarantine.update(bad)
        checks.append({
            "name": f"Accepted values: {column}",
            "status": "warn" if bad else "pass",
            "detail": f"{len(bad)} row(s) outside the accepted value list",
        })

    failed = sum(1 for c in checks if c["status"] == "fail")
    warned = sum(1 for c in checks if c["status"] == "warn")
    score = max(0, round(100 - failed * 4 - warned * 2
                         - min(5, (len(quarantine) / max(len(rows), 1)) * 100)))
    return checks, sorted(quarantine), score


def parse_ranges(items):
    ranges = {}
    for item in items or []:
        column, low, high = item.split(":")
        ranges[column] = (float(low), float(high))
    return ranges


def main(argv=None):
    parser = argparse.ArgumentParser(description="Lakehouse Lens data quality runner")
    parser.add_argument("csv_file")
    parser.add_argument("--id", required=True, help="primary key column")
    parser.add_argument("--date", help="date column for volume checks")
    parser.add_argument("--required", default="", help="comma separated required columns")
    parser.add_argument("--range", action="append", dest="ranges",
                        help="column:low:high, repeatable")
    parser.add_argument("--email", help="email column to format-check")
    parser.add_argument("--allowed", action="append",
                        help="column:value1,value2, repeatable")
    parser.add_argument("--report", default="report.json")
    parser.add_argument("--quarantine", default="quarantine.csv")
    args = parser.parse_args(argv)

    rows = load_rows(args.csv_file)
    if not rows:
        print("No data rows found.", file=sys.stderr)
        return 1

    required = [c.strip() for c in args.required.split(",") if c.strip()]
    allowed = {}
    for item in args.allowed or []:
        column, _, values = item.partition(":")
        allowed[column] = values.split(",")
    checks, quarantine, score = run_checks(
        rows, args.id, required, parse_ranges(args.ranges), args.email, allowed)
    volume = daily_volume(rows, args.date) if args.date else []
    anomalies = [v for v in volume if v["anomaly"]]
    if volume:
        checks.append({
            "name": "Daily volume anomaly",
            "status": "warn" if anomalies else "pass",
            "detail": "; ".join(f"{a['day']} ({a['rows']} rows, z={a['z']})"
                                 for a in anomalies) or "no anomaly day",
        })

    report = {
        "file": args.csv_file,
        "rows": len(rows),
        "quality_score": score,
        "quarantined_rows": len(quarantine),
        "checks": checks,
        "profile": profile(rows),
        "volume": volume,
    }
    with open(args.report, "w", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2)

    if quarantine:
        with open(args.quarantine, "w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader()
            for index in quarantine:
                writer.writerow(rows[index])

    print(f"{len(rows)} rows, score {score}/100, "
          f"{len(quarantine)} quarantined. Report: {args.report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
