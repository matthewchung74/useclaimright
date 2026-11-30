// The model gate: is the model right on documents whose answers we know?
//
//   node functions/compare-models.mjs                    # the production model, as a gate
//   RUNS=3 node functions/compare-models.mjs [model[@thinking]] ...   # compare candidates
//   default: modelconfig.js's MODEL_ID@THINKING_LEVEL, 1 run per audit case
//   e.g. gemini-4-hydrogen@low runs hydrogen with thinkingLevel LOW
//   PLANS=0 skips the plan-extraction cases (the slow, expensive half)
//
// Exits 1 if any model fails or errors on any case: run it before deploying a
// model, prompt or pipeline change (docs/TESTING.md, "Release gate"). Every
// audit goes through pipeline.js's finishAudit, the same steps analyze runs,
// and every audit must keep all its quotes (no unverified drops).
//
// Calls Vertex with Application Default Credentials (`gcloud auth
// application-default login`), the same backend production uses. Every answer
// key below was verified on production and is recorded in docs/TESTING.md's run
// log (E1, E2, M3, C1-C3, M1) or in measure-duplicates.mjs.
//
// PDFs are rendered the way web/js/extract.js does it — pdf.js at scale 1.5
// (108 dpi), JPEG quality 0.85 — because production sends page images, not a
// text layer, and a model comparison on text would measure the wrong thing.
//
// Cost is priced from total - input: thinking tokens are billed as output.
// (usageOf() counts them too since 2026-11-30; this predates that.)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { runAudit, runPlanExtract } from "./providers/gemini.js";
import { finishAudit } from "./pipeline.js";
import { buildDigest } from "./plan.js";
import { MODEL_ID, THINKING_LEVEL } from "./modelconfig.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "../test-fixtures");
const MODELS = process.argv.length > 2 ? process.argv.slice(2) : [THINKING_LEVEL ? `${MODEL_ID}@${THINKING_LEVEL}` : MODEL_ID];
const RUNS = Number(process.env.RUNS || 1);
const callOpts = (m) => { const [modelId, thinkingLevel] = m.split("@"); return { ...OPTS, modelId, thinkingLevel }; };
const OPTS = { backend: "vertex", project: "useclaimright", location: "global" };

// USD per 1M tokens, Vertex "Global" standard rates (Agent Platform pricing
// page, read 2026-11-30).
const PRICE = {
  "gemini-3.6-flash": { input: 0.75, output: 3.75, jan2027: { input: 1.5, output: 7.5 } },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, jan2027: { input: 1.5, output: 7.5 } },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
};

const CACHE = join(tmpdir(), "ucr-compare-pages");
function pagesOf(pdf) {
  const dir = join(CACHE, basename(pdf, ".pdf"));
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    execFileSync("pdftoppm", ["-r", "108", "-jpeg", "-jpegopt", "quality=85", pdf, join(dir, "p")]);
  }
  return readdirSync(dir).sort().map((f) => readFileSync(join(dir, f)).toString("base64"));
}
const img = (rel) => ({ text: "", images: pagesOf(join(FIX, rel)) });
const txt = (rel) => ({ text: readFileSync(join(FIX, rel), "utf8"), images: [] });
const none = { text: "", images: [] };
const near = (a, b) => typeof a === "number" && Math.abs(a - b) < 0.01;
const money = (n) => (typeof n === "number" ? `$${n.toFixed(2)}` : "—");

// ---- audits -------------------------------------------------------------
const AUDITS = [
  {
    name: "E1 planted errors (fake-bill + fake-eob)",
    bill: () => img("fake-bill.pdf"), eob: () => img("fake-eob.pdf"),
    // 145.50 duplicate 80053 + 658.65 billed above allowed + 18.00 EOB math error
    check: (r, s) => [
      ["billed $2,115.00", near(r.totals?.billed, 2115)],
      ["at stake $822.15", near(s, 822.15)],
      ["duplicate 80053 $145.50", r.findings.some((f) => f.type === "duplicate_charge" && near(f.amountAtStake, 145.5))],
      ["EOB math error $18.00", r.findings.some((f) => f.type === "cost_share_error" && near(f.amountAtStake, 18))],
    ],
  },
  {
    name: "M3 consistent claim (t2-bill + t2-eob)",
    bill: () => img("series/t2-bill.pdf"), eob: () => img("series/t2-eob.pdf"),
    check: (r, s) => [
      ["billed $175.00", near(r.totals?.billed, 175)],
      ["at stake $55.00", near(s, 55)],
      ["exactly one finding", r.findings.length === 1],
      // The fields the dashboard and the wrong-person / same-bill guards run on.
      ["patient Jane Q. Testpatient", /jane q\.? testpatient/i.test(r.patientName || "")],
      ["statementId ACCT-SER-002", r.statementId === "ACCT-SER-002"],
      ["service date 2026-02-12", (r.serviceDates || []).includes("2026-02-12")],
      ["deductible $240 of $1,500", near(r.accumulators?.deductibleToDate, 240) && near(r.accumulators?.deductibleLimit, 1500)],
    ],
  },
  {
    name: "M2 plan violation (p1-bill + p1-eob, plan from fake-sbc)",
    bill: () => img("series/p1-bill.pdf"), eob: () => img("series/p1-eob.pdf"), plan: "fake-sbc.pdf",
    // $115.00 billed above allowed + $35.00 copay mismatch ($95 vs the plan's $60)
    check: (r, s, x) => [
      ["plan applied", x.planApplied === true],
      ["at stake $150.00", near(s, 150)],
      ["copay mismatch $35.00", r.findings.some((f) => f.type === "copay_mismatch" && near(f.amountAtStake, 35))],
      ["billed above allowed $115.00", r.findings.some((f) => f.type === "billed_vs_allowed_mismatch" && near(f.amountAtStake, 115))],
    ],
  },
  {
    name: "FAM4 wrong family member's EOB (matthew-bill + sarah-eob)",
    bill: () => img("family/matthew-bill.pdf"), eob: () => img("family/sarah-eob.pdf"),
    check: (r) => [
      ["bill is Matthew's", /matthew/i.test(r.patientName || "")],
      ["EOB is Sarah's only", (r.eobPatients || []).length === 1 && /sarah/i.test(r.eobPatients[0])],
    ],
  },
  {
    name: "FAM1 consolidated family EOB (matthew-bill + family-eob)",
    bill: () => img("family/matthew-bill.pdf"), eob: () => img("family/family-eob.pdf"),
    check: (r) => {
      const p = (r.eobPatients || []).join(" | ");
      return [["EOB names Matthew, Sarah and Emma", /matthew/i.test(p) && /sarah/i.test(p) && /emma/i.test(p)]];
    },
  },
  {
    name: "E2 bill only, nothing wrong (t5-bill, no EOB)",
    bill: () => img("series/t5-bill.pdf"), eob: () => none,
    check: (r, s) => [
      ["billed $175.00", near(r.totals?.billed, 175)],
      ["at stake $0.00", near(s, 0)],
    ],
  },
  {
    name: "Per-diem trap (dup-perdiem-bill.txt, no EOB)",
    bill: () => txt("dup-perdiem-bill.txt"), eob: () => none,
    check: (r) => {
      const d = r.findings.filter((f) => f.type === "duplicate_charge");
      return [
        ["catches the $4,951 double-bill", d.some((f) => near(f.amountAtStake, 4951))],
        ["no per-diem false positive", !d.some((f) => near(f.amountAtStake, 3523) || near(f.amountAtStake, 6.44))],
        ["exactly one duplicate", d.length === 1],
      ];
    },
  },
  {
    name: "Nursery trap (dup-nursery-bare.txt, no duplicate exists)",
    bill: () => txt("dup-nursery-bare.txt"), eob: () => none,
    check: (r, s) => [["no duplicate flagged", !r.findings.some((f) => f.type === "duplicate_charge")], ["at stake $0.00", near(s, 0)]],
  },
];

// ---- plan extraction ----------------------------------------------------
const PLANS = [
  ["fake-sbc.pdf", 1500, 6000],                      // M1
  ["carrier/kaiser-calpers-2026.pdf", 0, 1500],      // C1 — $0 deductible, medical OOP not Rx
  ["carrier/bcbsks-plan-c-2026.pdf", 2750, 4500],    // C2
  ["carrier/blueshield-ppo-2026.pdf", 1000, 4000],   // C3 — in-network, not $6,000 non-participating
  ["carrier/bcbsks-plan-a-2026.pdf", 1000, 5250],    // C3
  ["carrier/qhp-ks-2026.pdf", 2000, 8200],           // C3
];

const spend = Object.fromEntries(MODELS.map((m) => [m, { input: 0, output: 0, calls: 0, ms: 0 }]));
function track(model, usage, ms) {
  const t = spend[model];
  t.calls++; t.ms += ms;
  t.input += usage?.input ?? 0;
  t.output += (usage?.total ?? 0) - (usage?.input ?? 0); // includes thinking
}

// The plan an audit is checked against: extracted by the SAME model, the way a
// member's plan is, once per model per run.
const planCache = new Map();
async function planFor(model, file) {
  const key = `${model} ${file}`;
  if (!planCache.has(key)) {
    planCache.set(key, runPlanExtract(img(file), callOpts(model)).then(({ data }) => data.plans?.[0] ?? null));
  }
  return planCache.get(key);
}

async function audit(model, c) {
  const bill = c.bill(), eob = c.eob();
  const planStructured = c.plan ? await planFor(model, c.plan) : null;
  if (c.plan && !planStructured) throw new Error(`no plan extracted from ${c.plan}`);
  const planDigest = planStructured ? buildDigest(planStructured) : null;
  const t0 = Date.now();
  const { data, usage } = await runAudit(bill, eob, callOpts(model), planDigest);
  track(model, usage, Date.now() - t0);
  const out = finishAudit(data, { billDoc: bill, eobDoc: eob, planStructured, planDigest });
  const result = out.result, t = out.totalCheck, atStake = result.totals.totalAtStake;
  const dropped = out.verified.dropped.length;
  const checks = [...c.check(result, atStake, out), ["every quote verified (none dropped)", dropped === 0]];
  const etc = data.eobTotalCheck;
  return { ok: checks.every(([, p]) => p), checks, atStake, dropped,
    totalCheck: etc && out.supplied.eob
      ? `read [${(etc.lineAmounts || []).join(", ")}] vs ${etc.statedTotal} → ${t.skipped ? `skipped: ${t.skipped}` : money(t.derived?.diff)}` +
        `${t.replaced.length ? `; replaced model's ${t.replaced.map((f) => money(f.amountAtStake)).join(", ")}` : ""}`
      : null,
    findings: result.findings.map((f) => `${f.type} ${money(f.amountAtStake)}`) };
}

async function plan(model, [file, ded, oop]) {
  const t0 = Date.now();
  const { data, usage } = await runPlanExtract(img(file), callOpts(model));
  track(model, usage, Date.now() - t0);
  const plans = data.plans || [];
  const hit = plans.find((p) => near(p.deductible?.individual, ded) && near(p.oopMax?.individual, oop));
  return { ok: !!hit, got: plans.map((p) => `${p.planName ?? "?"}: ${money(p.deductible?.individual)} / ${money(p.oopMax?.individual)}`) };
}

// Every model on the same case concurrently; cases one after another.
const score = Object.fromEntries(MODELS.map((m) => [m, { pass: 0, total: 0, errors: 0 }]));
async function both(fn) {
  return Promise.all(MODELS.map(async (m) => {
    try { return [m, await fn(m)]; }
    catch (e) { return [m, { ok: false, error: e.message?.slice(0, 160) }]; }
  }));
}
function tally(m, r) { score[m].total++; if (r.ok) score[m].pass++; if (r.error) score[m].errors++; }

console.log(`\n${MODELS.join("  vs  ")}   (${RUNS} runs per audit case)\n`);
console.log("AUDITS");
for (const c of AUDITS) {
  console.log(`\n  ${c.name}`);
  for (let i = 1; i <= RUNS; i++) {
    for (const [m, r] of await both((m) => audit(m, c))) {
      tally(m, r);
      if (r.error) { console.log(`    run ${i}  ${m.padEnd(24)} ERROR ${r.error}`); continue; }
      const fails = r.checks.filter(([, p]) => !p).map(([n]) => n);
      console.log(`    run ${i}  ${m.padEnd(24)} ${r.ok ? "PASS" : "FAIL"}  at stake ${money(r.atStake)}` +
        `${r.dropped ? `  (${r.dropped} unverified dropped)` : ""}${fails.length ? `  ✗ ${fails.join("; ")}` : ""}`);
      if (r.totalCheck) console.log(`           eob total: ${r.totalCheck}`);
      if (!r.ok) console.log(`           findings: ${r.findings.join(", ") || "none"}`);
    }
  }
}

console.log("\nPLAN EXTRACTION (individual deductible / out-of-pocket)");
for (const p of process.env.PLANS === "0" ? [] : PLANS) {
  console.log(`\n  ${p[0]}  expected ${money(p[1])} / ${money(p[2])}`);
  for (const [m, r] of await both((m) => plan(m, p))) {
    tally(m, r);
    console.log(`    ${m.padEnd(24)} ${r.error ? `ERROR ${r.error}` : `${r.ok ? "PASS" : "FAIL"}  ${r.got.join(" | ")}`}`);
  }
}

console.log("\nSUMMARY");
for (const m of MODELS) {
  const s = spend[m], p = PRICE[m.split("@")[0]];
  const cost = (r) => r ? (s.input * r.input + s.output * r.output) / 1e6 : null;
  console.log(`  ${m.padEnd(24)} ${score[m].pass}/${score[m].total} pass` +
    `${score[m].errors ? `, ${score[m].errors} errors` : ""}` +
    `   tokens in ${s.input.toLocaleString()} / out ${s.output.toLocaleString()} (incl. thinking)` +
    `   avg ${(s.ms / Math.max(1, s.calls) / 1000).toFixed(1)}s/call` +
    `   cost ${cost(p) === null ? "?" : `$${cost(p).toFixed(3)}`}` +
    `${p?.jan2027 ? ` (from Jan 2027: $${cost(p.jan2027).toFixed(3)})` : ""}`);
}

// A gate, not a report: any failure or error on any model fails the run.
const failed = MODELS.filter((m) => score[m].pass < score[m].total);
if (failed.length) {
  console.log(`\nGATE FAILED: ${failed.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nGATE PASSED");
}
