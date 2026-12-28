# Lakehouse Lens

## Screenshots

![lakehouse-lens-hero.png](screenshots/lakehouse-lens-hero.png)
![lakehouse-lens-console.png](screenshots/lakehouse-lens-console.png)
![lakehouse-lens-profile.png](screenshots/lakehouse-lens-profile.png)
![lakehouse-lens-mobile.png](screenshots/lakehouse-lens-mobile.png)


A data pipeline quality observatory by Nour El Houda Bouajila. It profiles a
dataset, runs the checks a pipeline should run before anything reaches a
dashboard, quarantines the rows that fail, and shows exactly why.

Live demo data is generated locally with known defects, so every failure in
the console traces back to a real row. Nothing is faked to look clean.

## What it does

- Three demo datasets (orders, customers, product events) with injected
  defects: duplicate keys, missing required values, negative amounts,
  out-of-range percentages, unexpected category values, malformed emails,
  and daily volume anomalies.
- Quality checks per run: primary key uniqueness, completeness per required
  column, numeric ranges, accepted values, email format, and daily volume
  anomaly detection with z-scores.
- Column profiling: inferred type, null count and percentage, unique count,
  numeric range or top value, and a completeness bar.
- Schema drift comparison between a contract (v1) and the observed file:
  added, removed and retyped columns.
- Quarantine: failing rows are separated, and the clean set, the quarantine
  set and a JSON report can all be downloaded.
- Checks emitted as warehouse-ready SQL, copyable from the console.
- Upload your own CSV: it is parsed in the browser and never leaves it. A
  contract is inferred from the file and the same checks run against it.

## Architecture

| Piece | Role |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | Browser console. Profiling, checks, anomaly detection, chart and exports run locally. Pure logic functions are exported for Node tests. |
| `pipeline.py` | Command line runner with the same rule set. Standard library only. Writes a JSON report and a quarantine CSV, ready for cron or CI. |
| `data/orders.csv` | Sample input for the Python runner, generated from the same seeded demo data as the console. |
| `tests/test_pipeline.py` | Unit tests for quarantine, profiling and volume anomaly detection. |
| `Dockerfile` | Packages the Python runner. No cloud account or credentials needed. |

The design follows a dark cinematic direction: near-black navy base,
off-white type, one bold mint accent reserved for the main action and glow,
oversized layered headline over a drifting data-node field, and a cursor
glare that sweeps the surface.

## Run it

Browser console, any static server:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Python pipeline:

```bash
python3 pipeline.py data/orders.csv \
  --id order_id --date order_date \
  --required order_id,order_date,city,amount_cad,customer_email \
  --range amount_cad:0:100000 --range discount_pct:0:100 \
  --email customer_email \
  --allowed channel:web,mobile,partner,store
```

Tests:

```bash
python3 -m unittest discover -s tests -v
```

Docker:

```bash
docker build -t lakehouse-lens .
docker run --rm lakehouse-lens
```

## What it proves

Data engineering judgement, not just chart drawing: contracts before
dashboards, quarantine instead of silent drops, anomaly detection on volume,
schema drift as a first-class failure, and rules that can move from a
browser demo into SQL, dbt tests or a scheduled warehouse job without being
rewritten. Stack: JavaScript, Python, SQL generation, Docker, data
profiling and visualisation.
