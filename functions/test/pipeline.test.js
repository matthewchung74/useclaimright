import { test } from "node:test";
import assert from "node:assert/strict";
import { finishAudit } from "../pipeline.js";

// The steps between the model's answer and what a member sees, in the order
// production runs them. analyze (index.js) and compare-models.mjs both call
// finishAudit, so the model gate measures what members actually get.

const BILL = [
  "Line 1 03/20/2026 80053 Comprehensive metabolic panel $145.50",
  "Line 2 03/20/2026 80053 Comprehensive metabolic panel $145.50",
  "Line 3 03/20/2026 99213 Office visit $120.00",
].join("\n");
const EOB = [
  "Claim 1 03/20/2026 80053 Your responsibility 10.00",
  "Claim 2 03/20/2026 99213 Your responsibility 20.00",
  "Total you owe 48.00",
].join("\n");
const f = (type, amountAtStake, billQuote = "", eobQuote = "", sbcQuote = "") =>
  ({ type, lineRef: "x", description: type, amountAtStake, confidence: "high", evidence: { billQuote, eobQuote, sbcQuote } });

test("full pipeline: plan findings without a plan go, fabrications go, the EOB total is added in code", () => {
  const raw = {
    serviceDates: ["2026-03-20"],
    totals: { billed: 411, eobAllowed: 48, patientResponsibility: 48, totalAtStake: 999 },
    eobTotalCheck: { lineAmounts: [10, 20], statedTotal: 48, statedTotalQuote: "Total you owe 48.00" },
    findings: [
      f("duplicate_charge", 145.5, "Line 2 03/20/2026 80053 Comprehensive metabolic panel $145.50"),
      f("copay_mismatch", 35, "Line 3 03/20/2026 99213 Office visit $120.00", "", "Specialist $60 copay"),
      f("wrong_code", 300, "Line 7 99285 Emergency department visit $300.00"),
    ],
  };
  const out = finishAudit(raw, { billDoc: { text: BILL, images: [] }, eobDoc: { text: EOB, images: [] }, planStructured: null, planDigest: null });
  assert.deepEqual(out.result.findings.map((x) => x.type), ["duplicate_charge", "cost_share_error"]);
  assert.equal(out.result.totals.totalAtStake, 163.5); // 145.50 + 18.00, never the model's 999
  assert.equal(out.planReason, "no_plan");
  assert.equal(out.verified.dropped.length, 1);
  assert.equal(out.totalCheck.derived.diff, 18);
});

test("bill-only: EOB findings go, and the model's invented eobText is not evidence", () => {
  const raw = {
    serviceDates: ["2026-03-20"],
    eobText: "Claim 9 Your responsibility 0.00",
    totals: { billed: 411, eobAllowed: 0, patientResponsibility: 0, totalAtStake: 411 },
    findings: [
      f("not_in_eob", 411, "Line 1 03/20/2026 80053 Comprehensive metabolic panel $145.50"),
      f("billed_vs_allowed_mismatch", 100, "", "Claim 9 Your responsibility 0.00"),
      f("duplicate_charge", 145.5, "Line 2 03/20/2026 80053 Comprehensive metabolic panel $145.50"),
    ],
  };
  const out = finishAudit(raw, { billDoc: { text: BILL, images: [] }, eobDoc: { text: "", images: [] }, planStructured: null, planDigest: null });
  assert.deepEqual(out.result.findings.map((x) => x.type), ["duplicate_charge"]);
  assert.equal(out.result.totals.totalAtStake, 145.5);
  assert.equal(out.eobSource, "");
  assert.equal(out.billOnlyDropped.length, 2);
});

test("a dated plan covering the service date keeps plan findings", () => {
  const raw = {
    serviceDates: ["2026-03-20"],
    totals: { billed: 120, eobAllowed: 0, patientResponsibility: 0, totalAtStake: 0 },
    findings: [f("copay_mismatch", 60, "Line 3 03/20/2026 99213 Office visit $120.00", "", "office visit $60 copay")],
  };
  const out = finishAudit(raw, {
    billDoc: { text: BILL, images: [] }, eobDoc: { text: "", images: [] },
    planStructured: { planYearStart: "2026-01-01", planYearEnd: "2026-12-31" }, planDigest: "Row: Office visit — $60 copay",
  });
  assert.equal(out.planApplied, true);
  assert.deepEqual(out.result.findings.map((x) => x.type), ["copay_mismatch"]);
});
