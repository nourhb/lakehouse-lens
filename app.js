"use strict";
/* Lakehouse Lens: profiling, quality checks, anomaly and drift detection.
   Pure functions first (also exercised by tests), browser wiring at the end. */

function seededRandom(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const CITIES = ["Hamilton", "Burlington", "Oakville", "Brantford", "Cambridge", "Guelph", "Waterloo"];
const CHANNELS = ["web", "mobile", "partner", "store"];
const PLANS = ["free", "starter", "growth", "scale"];
const EVENTS = ["signup", "activate", "purchase", "invite", "export"];

function isoDay(offset) {
  const d = new Date(Date.UTC(2026, 11, 1 + offset));
  return d.toISOString().slice(0, 10);
}

function generateDataset(name) {
  const rnd = seededRandom(name === "orders" ? 42 : name === "customers" ? 7 : 99);
  const rows = [];
  if (name === "orders") {
    for (let day = 0; day < 28; day++) {
      const volume = day === 17 ? 14 : 46 + Math.round(rnd() * 26); // day 18: volume dip
      for (let i = 0; i < volume; i++) {
        const id = rows.length + 1;
        rows.push({
          order_id: "ORD-" + String(10000 + id),
          order_date: isoDay(day),
          city: CITIES[Math.floor(rnd() * CITIES.length)],
          channel: CHANNELS[Math.floor(rnd() * CHANNELS.length)],
          amount_cad: Math.round((18 + rnd() * 420) * 100) / 100,
          discount_pct: Math.round(rnd() * 30),
          customer_email: "customer" + (1 + Math.floor(rnd() * 900)) + "@example.ca",
        });
      }
    }
    // Known defects, injected on purpose so failures trace to real rows.
    rows[120].amount_cad = -49.99;
    rows[355].customer_email = "";
    rows[512].city = "";
    rows[700].discount_pct = 140;
    rows[901].order_id = rows[900].order_id;
    rows[1100].amount_cad = "";
    rows[1250].channel = "carrier-pigeon";
  } else if (name === "customers") {
    for (let i = 0; i < 840; i++) {
      rows.push({
        customer_id: "CUS-" + String(5000 + i),
        signup_date: isoDay(Math.floor(i / 30)),
        city: CITIES[Math.floor(rnd() * CITIES.length)],
        plan: PLANS[Math.floor(rnd() * PLANS.length)],
        seats: 1 + Math.floor(rnd() * 40),
        email: "user" + i + "@example.ca",
      });
    }
    rows[88].email = "not-an-email";
    rows[240].seats = 0;
    rows[401].plan = "";
    rows[602].customer_id = rows[601].customer_id;
    rows[733].city = "";
  } else {
    for (let day = 0; day < 28; day++) {
      const volume = day === 21 ? 310 : 120 + Math.round(rnd() * 60); // day 22: spike
      for (let i = 0; i < volume; i++) {
        rows.push({
          event_id: "EVT-" + String(900000 + rows.length),
          event_date: isoDay(day),
          event_name: EVENTS[Math.floor(rnd() * EVENTS.length)],
          user_id: "USR-" + (1 + Math.floor(rnd() * 2400)),
          session_seconds: Math.round(5 + rnd() * 900),
        });
      }
    }
    rows[300].session_seconds = -12;
    rows[1500].user_id = "";
    rows[2600].event_name = "teleport";
    rows[3300].event_id = rows[3299].event_id;
  }
  return rows;
}

const CONTRACTS = {
  orders: {
    table: "orders", id: "order_id", date: "order_date",
    columns: { order_id: "string", order_date: "date", city: "string", channel: "string", amount_cad: "number", discount_pct: "number", customer_email: "string" },
    required: ["order_id", "order_date", "city", "amount_cad", "customer_email"],
    ranges: { amount_cad: [0, 100000], discount_pct: [0, 100] },
    allowed: { channel: CHANNELS },
    email: "customer_email",
  },
  customers: {
    table: "customers", id: "customer_id", date: "signup_date",
    columns: { customer_id: "string", signup_date: "date", city: "string", plan: "string", seats: "number", email: "string" },
    required: ["customer_id", "signup_date", "city", "plan", "email"],
    ranges: { seats: [1, 10000] },
    allowed: { plan: PLANS },
    email: "email",
  },
  events: {
    table: "product_events", id: "event_id", date: "event_date",
    columns: { event_id: "string", event_date: "date", event_name: "string", user_id: "string", session_seconds: "number" },
    required: ["event_id", "event_date", "event_name", "user_id"],
    ranges: { session_seconds: [0, 86400] },
    allowed: { event_name: EVENTS },
    email: null,
  },
};

function isBlank(v) { return v === "" || v === null || v === undefined; }

function inferType(values) {
  const present = values.filter((v) => !isBlank(v));
  if (!present.length) return "empty";
  if (present.every((v) => !Number.isNaN(Number(v)))) return "number";
  if (present.every((v) => /^\d{4}-\d{2}-\d{2}/.test(String(v)))) return "date";
  return "string";
}

function profileColumns(rows) {
  if (!rows.length) return [];
  return Object.keys(rows[0]).map((col) => {
    const values = rows.map((r) => r[col]);
    const present = values.filter((v) => !isBlank(v));
    const type = inferType(values);
    let range = "no values";
    if (type === "number" && present.length) {
      const nums = present.map(Number);
      range = Math.min(...nums).toLocaleString("en-CA") + " to " + Math.max(...nums).toLocaleString("en-CA");
    } else if (present.length) {
      const counts = {};
      present.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      range = "top: " + top[0] + " (" + top[1] + ")";
    }
    return {
      column: col, type,
      nulls: values.length - present.length,
      nullPct: Math.round(((values.length - present.length) / values.length) * 1000) / 10,
      unique: new Set(present.map(String)).size,
      range,
      completeness: Math.round((present.length / values.length) * 1000) / 10,
    };
  });
}

function dailyVolume(rows, dateCol) {
  const byDay = {};
  rows.forEach((r) => { if (!isBlank(r[dateCol])) byDay[r[dateCol]] = (byDay[r[dateCol]] || 0) + 1; });
  const days = Object.keys(byDay).sort();
  const counts = days.map((d) => byDay[d]);
  const mean = counts.reduce((a, b) => a + b, 0) / (counts.length || 1);
  const sd = Math.sqrt(counts.reduce((a, b) => a + (b - mean) ** 2, 0) / (counts.length || 1)) || 1;
  return days.map((d, i) => ({
    day: d, rows: counts[i],
    z: Math.round(((counts[i] - mean) / sd) * 100) / 100,
    anomaly: Math.abs((counts[i] - mean) / sd) >= 2,
  }));
}

function runChecks(rows, contract) {
  const checks = [];
  const quarantine = new Set();
  const add = (name, status, detail, value) => checks.push({ name, status, detail, value });

  const seen = new Map();
  let dupes = 0;
  rows.forEach((r, i) => {
    const key = String(r[contract.id]);
    if (seen.has(key)) { dupes++; quarantine.add(i); }
    else seen.set(key, i);
  });
  add("Primary key uniqueness", dupes ? "fail" : "pass",
    dupes ? dupes + " duplicate " + contract.id + " value(s) quarantined" : contract.id + " is unique on every row",
    (rows.length - dupes) + "/" + rows.length);

  contract.required.forEach((col) => {
    let missing = 0;
    rows.forEach((r, i) => { if (isBlank(r[col])) { missing++; quarantine.add(i); } });
    add("Completeness: " + col, missing ? "fail" : "pass",
      missing ? missing + " row(s) missing a required value" : "no missing values",
      Math.round(((rows.length - missing) / rows.length) * 1000) / 10 + "%");
  });

  Object.entries(contract.ranges).forEach(([col, [lo, hi]]) => {
    let bad = 0;
    rows.forEach((r, i) => {
      if (!isBlank(r[col]) && (Number(r[col]) < lo || Number(r[col]) > hi)) { bad++; quarantine.add(i); }
    });
    add("Range: " + col, bad ? "fail" : "pass",
      bad ? bad + " value(s) outside " + lo + " to " + hi : "all values inside " + lo + " to " + hi,
      bad + " bad");
  });

  Object.entries(contract.allowed).forEach(([col, allowed]) => {
    let bad = 0;
    const examples = new Set();
    rows.forEach((r, i) => {
      if (!isBlank(r[col]) && !allowed.includes(String(r[col]))) { bad++; quarantine.add(i); examples.add(String(r[col])); }
    });
    add("Accepted values: " + col, bad ? "warn" : "pass",
      bad ? "unexpected value(s): " + [...examples].join(", ") : "only expected values present",
      bad + " rows");
  });

  if (contract.email) {
    let bad = 0;
    rows.forEach((r, i) => {
      if (!isBlank(r[contract.email]) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(r[contract.email]))) { bad++; quarantine.add(i); }
    });
    add("Email format", bad ? "warn" : "pass",
      bad ? bad + " address(es) fail a basic format check" : "every address is well formed",
      bad + " bad");
  }

  const volume = dailyVolume(rows, contract.date);
  const anomalies = volume.filter((v) => v.anomaly);
  add("Daily volume anomaly", anomalies.length ? "warn" : "pass",
    anomalies.length
      ? anomalies.map((a) => a.day + " (" + a.rows + " rows, z=" + a.z + ")").join("; ")
      : "no day is 2 standard deviations from the mean",
    anomalies.length + " day(s)");

  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => c.status === "warn").length;
  const score = Math.max(0, Math.round(100 - failed * 4 - warned * 2 - Math.min(5, (quarantine.size / Math.max(rows.length, 1)) * 100)));
  return { checks, quarantine: [...quarantine].sort((a, b) => a - b), volume, score };
}

function schemaDrift(rows, contract) {
  const observed = {};
  if (rows.length) Object.keys(rows[0]).forEach((c) => { observed[c] = inferType(rows.map((r) => r[c])); });
  const drift = [];
  Object.entries(contract.columns).forEach(([col, type]) => {
    if (!(col in observed)) drift.push({ kind: "removed", text: col + " is in the contract but missing from the file" });
    else if (observed[col] !== type) drift.push({ kind: "retyped", text: col + " changed from " + type + " to " + observed[col] });
  });
  Object.keys(observed).forEach((col) => {
    if (!(col in contract.columns)) drift.push({ kind: "added", text: col + " (" + observed[col] + ") is new and not in the contract" });
  });
  return { observed, drift };
}

function checksAsSql(contract) {
  const lines = ["-- Lakehouse Lens validation checks for " + contract.table, ""];
  lines.push("-- uniqueness");
  lines.push("select " + contract.id + ", count(*) as n");
  lines.push("from " + contract.table + " group by 1 having count(*) > 1;", "");
  contract.required.forEach((col) => {
    lines.push("-- completeness: " + col);
    lines.push("select count(*) as missing_" + col + " from " + contract.table + " where " + col + " is null;", "");
  });
  Object.entries(contract.ranges).forEach(([col, [lo, hi]]) => {
    lines.push("-- range: " + col);
    lines.push("select count(*) as out_of_range from " + contract.table);
    lines.push("where " + col + " < " + lo + " or " + col + " > " + hi + ";", "");
  });
  Object.entries(contract.allowed).forEach(([col, allowed]) => {
    lines.push("-- accepted values: " + col);
    lines.push("select distinct " + col + " from " + contract.table);
    lines.push("where " + col + " not in (" + allowed.map((a) => "'" + a + "'").join(", ") + ");", "");
  });
  lines.push("-- daily volume");
  lines.push("select " + contract.date + ", count(*) as rows_per_day");
  lines.push("from " + contract.table + " group by 1 order by 1;");
  return lines.join("\n");
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const split = (line) => {
    const out = []; let cur = ""; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted; }
      else if (ch === "," && !quoted) { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out.map((v) => v.trim());
  };
  const headers = split(lines[0]);
  return lines.slice(1).filter((l) => l.trim()).map((line) => {
    const values = split(line);
    const row = {};
    headers.forEach((h, i) => { row[h] = values[i] === undefined ? "" : values[i]; });
    return row;
  });
}

function toCsv(rows) {
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v) => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  return [headers.join(",")].concat(rows.map((r) => headers.map((h) => esc(r[h])).join(","))).join("\n");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { generateDataset, CONTRACTS, profileColumns, dailyVolume, runChecks, schemaDrift, checksAsSql, parseCsv, toCsv };
}

/* ---------------- browser wiring ---------------- */
if (typeof document !== "undefined") {
  const state = { dataset: "orders", rows: generateDataset("orders"), contract: CONTRACTS.orders, result: null, custom: false };
  const $ = (id) => document.getElementById(id);

  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  }

  function drawVolume(volume) {
    const canvas = $("volumeChart");
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height, pad = 44;
    ctx.clearRect(0, 0, W, H);
    if (!volume.length) return;
    const max = Math.max(...volume.map((v) => v.rows)) * 1.15;
    const bw = (W - pad * 2) / volume.length;
    ctx.strokeStyle = "#1d3a4f"; ctx.fillStyle = "#9db8c4"; ctx.font = "20px ui-monospace, monospace";
    ctx.beginPath(); ctx.moveTo(pad, H - pad); ctx.lineTo(W - pad, H - pad); ctx.stroke();
    volume.forEach((v, i) => {
      const h = (v.rows / max) * (H - pad * 2);
      const x = pad + i * bw;
      ctx.fillStyle = v.anomaly ? "#ffb454" : "#2ee6a8";
      ctx.globalAlpha = v.anomaly ? 1 : 0.72;
      ctx.fillRect(x + 2, H - pad - h, Math.max(bw - 5, 3), h);
      ctx.globalAlpha = 1;
      if (v.anomaly) {
        ctx.beginPath(); ctx.arc(x + bw / 2, H - pad - h - 14, 6, 0, Math.PI * 2);
        ctx.fillStyle = "#ffb454"; ctx.fill();
      }
      if (i % 7 === 0) { ctx.fillStyle = "#9db8c4"; ctx.fillText(v.day.slice(5), x, H - 14); }
    });
    const anomalies = volume.filter((v) => v.anomaly);
    $("chartRead").textContent = anomalies.length
      ? "Anomaly day(s): " + anomalies.map((a) => a.day + " with " + a.rows + " rows (z=" + a.z + ")").join("; ") + ". Everything else sits inside the normal band."
      : "Volume is steady across " + volume.length + " days. No anomaly day detected.";
  }

  function render() {
    const { rows, contract, result } = state;
    $("statScore").textContent = result.score + "/100";
    $("statRows").textContent = rows.length.toLocaleString("en-CA");
    $("statQuarantine").textContent = result.quarantine.length.toLocaleString("en-CA");
    const failed = result.checks.filter((c) => c.status === "fail").length;
    const warned = result.checks.filter((c) => c.status === "warn").length;
    $("checkSummary").textContent = result.checks.length + " checks, " + failed + " failed, " + warned + " warnings";
    $("checkList").innerHTML = result.checks.map((c) =>
      '<li><span class="badge ' + c.status + '">' + c.status.toUpperCase() + "</span><span><strong>" +
      c.name + "</strong><small>" + c.detail + '</small></span><span class="value">' + c.value + "</span></li>"
    ).join("");
    drawVolume(result.volume);
    $("profileBody").innerHTML = profileColumns(rows).map((p) =>
      "<tr><td>" + p.column + "</td><td>" + p.type + "</td><td>" + p.nulls + " (" + p.nullPct + "%)</td><td>" +
      p.unique.toLocaleString("en-CA") + "</td><td>" + p.range + '</td><td><div class="bar"><i style="width:' +
      p.completeness + '%"></i></div>' + p.completeness + "%</td></tr>"
    ).join("");
    const drift = schemaDrift(rows, contract);
    $("schemaV1").textContent = Object.entries(contract.columns).map(([c, t]) => c + "  " + t).join("\n");
    $("schemaNow").textContent = Object.entries(drift.observed).map(([c, t]) => c + "  " + t).join("\n");
    $("driftList").innerHTML = drift.drift.length
      ? drift.drift.map((d) => "<li><strong>" + d.kind + ":</strong> " + d.text + "</li>").join("")
      : "<li><strong>no drift:</strong> observed schema matches contract v1 exactly.</li>";
    $("sqlOut").textContent = checksAsSql(contract);
  }

  function run() {
    const stages = [...document.querySelectorAll("#stages li")];
    stages.forEach((li) => li.classList.remove("active", "done"));
    stages.forEach((li, i) => {
      setTimeout(() => {
        li.classList.add("active");
        setTimeout(() => { li.classList.remove("active"); li.classList.add("done"); }, 320);
      }, i * 340);
    });
    state.result = runChecks(state.rows, state.contract);
    setTimeout(render, stages.length * 340);
  }

  document.querySelectorAll("[data-dataset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-dataset]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.dataset = btn.dataset.dataset;
      state.custom = false;
      state.rows = generateDataset(state.dataset);
      state.contract = CONTRACTS[state.dataset];
      $("datasetNote").textContent = "Demo dataset generated locally with known defects, so every failure below can be traced to a real row. Uploaded CSV files are parsed in your browser and never leave it.";
      run();
    });
  });

  $("csvUpload").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    file.text().then((text) => {
      const rows = parseCsv(text);
      if (!rows.length) { $("datasetNote").textContent = "That file had no data rows. Nothing was changed."; return; }
      const cols = Object.keys(rows[0]);
      state.rows = rows;
      state.custom = true;
      state.contract = {
        table: file.name.replace(/\.csv$/i, "").replace(/[^a-z0-9_]/gi, "_"),
        id: cols[0],
        date: cols.find((c) => /date/i.test(c)) || cols[0],
        columns: Object.fromEntries(cols.map((c) => [c, inferType(rows.map((r) => r[c]))])),
        required: cols.slice(0, 4),
        ranges: {}, allowed: {},
        email: cols.find((c) => /email/i.test(c)) || null,
      };
      $("datasetNote").textContent = "Your file: " + file.name + " (" + rows.length + " rows). Parsed locally, never uploaded. Contract inferred from the file itself.";
      run();
    });
  });

  $("runBtn").addEventListener("click", run);
  $("runTop").addEventListener("click", () => { run(); document.getElementById("console").scrollIntoView({ behavior: "smooth" }); });
  $("exportReport").addEventListener("click", () => {
    if (!state.result) return;
    download("lakehouse-lens-report.json", JSON.stringify({
      dataset: state.custom ? "uploaded-csv" : state.dataset,
      generated_at: new Date().toISOString(),
      rows: state.rows.length,
      quality_score: state.result.score,
      quarantined_rows: state.result.quarantine.length,
      checks: state.result.checks,
      profile: profileColumns(state.rows),
      volume: state.result.volume,
    }, null, 2), "application/json");
  });
  $("exportClean").addEventListener("click", () => {
    if (!state.result) return;
    const bad = new Set(state.result.quarantine);
    download("clean.csv", toCsv(state.rows.filter((_, i) => !bad.has(i))), "text/csv");
  });
  $("exportQuarantine").addEventListener("click", () => {
    if (!state.result) return;
    download("quarantine.csv", toCsv(state.result.quarantine.map((i) => state.rows[i])), "text/csv");
  });
  $("copySql").addEventListener("click", () => {
    navigator.clipboard.writeText($("sqlOut").textContent).then(() => {
      $("copySql").textContent = "Copied";
      setTimeout(() => { $("copySql").textContent = "Copy SQL"; }, 1600);
    });
  });

  /* hero node field: data points drifting and linking, cursor glare on top */
  const canvas = $("nodes");
  const ctx = canvas.getContext("2d");
  let points = [];
  function sizeCanvas() {
    canvas.width = canvas.offsetWidth * devicePixelRatio;
    canvas.height = canvas.offsetHeight * devicePixelRatio;
    points = Array.from({ length: 70 }, () => ({
      x: Math.random() * canvas.width, y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35,
    }));
  }
  sizeCanvas();
  addEventListener("resize", sizeCanvas);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  (function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    points.forEach((p) => {
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > canvas.width) p.vx *= -1;
      if (p.y < 0 || p.y > canvas.height) p.vy *= -1;
    });
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const dx = points[i].x - points[j].x, dy = points[i].y - points[j].y;
        const dist = Math.hypot(dx, dy);
        if (dist < 150 * devicePixelRatio) {
          ctx.strokeStyle = "rgba(46,230,168," + (0.16 * (1 - dist / (150 * devicePixelRatio))) + ")";
          ctx.beginPath(); ctx.moveTo(points[i].x, points[i].y); ctx.lineTo(points[j].x, points[j].y); ctx.stroke();
        }
      }
    }
    points.forEach((p) => {
      ctx.fillStyle = "rgba(46,230,168,.75)";
      ctx.beginPath(); ctx.arc(p.x, p.y, 2 * devicePixelRatio, 0, Math.PI * 2); ctx.fill();
    });
    if (!reduced) requestAnimationFrame(tick);
  })();
  addEventListener("pointermove", (e) => {
    document.documentElement.style.setProperty("--mx", (e.clientX / innerWidth) * 100 + "%");
    document.documentElement.style.setProperty("--my", (e.clientY / innerHeight) * 100 + "%");
  });

  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => { if (entry.isIntersecting) entry.target.classList.add("visible"); });
  }, { threshold: 0.08 });
  document.querySelectorAll(".reveal").forEach((el) => observer.observe(el));

  run();
}
