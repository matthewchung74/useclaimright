import { test } from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv";
import { findingsSchema, computeAtStake, verifyEvidence, linesIn, statedDifference, reconcileStatedAmounts, applyEobTotalCheck, dropEobFindingsWithoutEob } from "../schema.js";

const ajv = new Ajv({ allErrors: true });
const validate = ajv.compile(findingsSchema);

const validResult = {
  serviceDates: ["2026-06-12"],
  provider: "St. Verification General Hospital",
  payerRemarks: [],
  accumulators: {
    deductibleToDate: null, deductibleLimit: null, oopToDate: null, oopLimit: null,
    deductibleAppliedThisClaim: null,
  },
  findings: [
    {
      type: "duplicate_charge",
      lineRef: "Bill lines 4 and 7",
      description: "CPT 80053 billed twice on the same date of service.",
      amountAtStake: 145.5,
      confidence: "high",
      evidence: { billQuote: "80053 COMPREHENSIVE METABOLIC PANEL 145.50", eobQuote: "80053 allowed 41.20", sbcQuote: "" },
    },
  ],
  totals: { billed: 2300, eobAllowed: 900, patientResponsibility: 250, totalAtStake: 145.5 },
  eobTotalCheck: { lineAmounts: [], statedTotal: null, statedTotalQuote: "" },
  occurrenceTable: [
    { code: "80053", description: "Comprehensive metabolic panel", count: 2, unitCharges: [145.5, 145.5], dates: ["2026-06-12"] },
  ],
};

test("valid findings object passes the schema", () => {
  assert.equal(validate(validResult), true, ajv.errorsText(validate.errors));
});

test("unknown finding type is rejected", () => {
  const bad = structuredClone(validResult);
  bad.findings[0].type = "made_up_type";
  assert.equal(validate(bad), false);
});

test("missing evidence is rejected", () => {
  const bad = structuredClone(validResult);
  delete bad.findings[0].evidence;
  assert.equal(validate(bad), false);
});

test("non-numeric amount is rejected", () => {
  const bad = structuredClone(validResult);
  bad.findings[0].amountAtStake = "$145.50";
  assert.equal(validate(bad), false);
});

test("extra top-level properties are rejected", () => {
  const bad = structuredClone(validResult);
  bad.extra = true;
  assert.equal(validate(bad), false);
});

test("empty findings with zeroed totals is valid (unreadable-document case)", () => {
  const empty = {
    serviceDates: [],
    provider: "",
    payerRemarks: [],
    accumulators: { deductibleToDate: null, deductibleLimit: null, oopToDate: null, oopLimit: null, deductibleAppliedThisClaim: null },
    findings: [],
    totals: { billed: 0, eobAllowed: 0, patientResponsibility: 0, totalAtStake: 0 },
    eobTotalCheck: { lineAmounts: [], statedTotal: null, statedTotalQuote: "" },
    occurrenceTable: [],
  };
  assert.equal(validate(empty), true, ajv.errorsText(validate.errors));
});

test("stated accumulators validate as numbers", () => {
  const withAcc = structuredClone(validResult);
  withAcc.accumulators = { deductibleToDate: 720, deductibleLimit: 1500, oopToDate: 900, oopLimit: 6000, deductibleAppliedThisClaim: 120 };
  withAcc.payerRemarks = ["BENEFIT MAXIMUM REACHED: your plan covers 6 outpatient mental health visits per calendar year."];
  assert.equal(validate(withAcc), true, ajv.errorsText(validate.errors));
});

// --- computeAtStake ---

test("E1: charity care is excluded from the at-stake total", () => {
  // The live regression: a run returned $990.50 — $804.15 plus the $186.35
  // charity figure, which IS the patient responsibility and so double-counts it.
  const findings = [
    { type: "duplicate_charge", amountAtStake: 145.5 },
    { type: "billed_vs_allowed_mismatch", amountAtStake: 658.65 },
    { type: "charity_care_eligible", amountAtStake: 186.35 },
  ];
  assert.equal(Number(computeAtStake(findings).toFixed(2)), 804.15);
});

test("computeAtStake sums plan findings and tolerates missing amounts", () => {
  assert.equal(computeAtStake([
    { type: "billed_vs_allowed_mismatch", amountAtStake: 115 },
    { type: "copay_mismatch", amountAtStake: 35 },
  ]), 150);
  assert.equal(computeAtStake([{ type: "wrong_code", amountAtStake: null }]), 0);
  assert.equal(computeAtStake([]), 0);
  assert.equal(computeAtStake(undefined), 0);
});

test("an all-advisory audit is worth $0 to dispute", () => {
  assert.equal(computeAtStake([{ type: "charity_care_eligible", amountAtStake: 186.35 }]), 0);
});

// --- de-overlap (live regression 2026-08-25) ---

test("E6: a finding inside another's line span is not added again", () => {
  // The live failure: $2,115.00 billed, $2,260.50 "worth disputing". not_in_eob
  // covered the whole bill and duplicate_charge covered one line inside it.
  const findings = [
    { type: "duplicate_charge", lineRef: "Line 2", amountAtStake: 145.5 },
    { type: "not_in_eob", lineRef: "Line 1 - Line 6", amountAtStake: 2115 },
    { type: "charity_care_eligible", lineRef: "Header", amountAtStake: 845 },
  ];
  assert.equal(computeAtStake(findings, 2115), 2115);
});

test("findings on separate lines still sum", () => {
  // The de-overlap must not eat real money: different lines, nothing contained.
  const findings = [
    { type: "duplicate_charge", lineRef: "Line 2", amountAtStake: 145.5 },
    { type: "billed_vs_allowed_mismatch", lineRef: "Line 4", amountAtStake: 658.65 },
  ];
  assert.equal(Number(computeAtStake(findings, 845).toFixed(2)), 804.15);
});

test("the total never exceeds what was billed", () => {
  const findings = [
    { type: "duplicate_charge", lineRef: "Line 1", amountAtStake: 400 },
    { type: "wrong_code", lineRef: "Line 2", amountAtStake: 400 },
  ];
  assert.equal(computeAtStake(findings, 500), 500);
  // ...and with no billed figure to cap against, it is left alone.
  assert.equal(computeAtStake(findings), 800);
});

test("an unreadable lineRef is never de-overlapped", () => {
  // "Header" parses to nothing, so it can neither contain nor be contained.
  const findings = [
    { type: "not_in_eob", lineRef: "Line 1 - Line 6", amountAtStake: 300 },
    { type: "wrong_code", lineRef: "Header", amountAtStake: 50 },
  ];
  assert.equal(computeAtStake(findings, 2000), 350);
});

test("linesIn parses the shapes the model actually emits", () => {
  assert.deepEqual([...linesIn("Line 2")], [2]);
  assert.deepEqual([...linesIn("Line 1 - Line 6")], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...linesIn("Lines 3-4")], [3, 4]);
  assert.deepEqual([...linesIn("Header")], []);
  assert.deepEqual([...linesIn(undefined)], []);
  // A runaway span is refused rather than expanded.
  assert.deepEqual([...linesIn("Line 1 - 99999")], []);
});

// --- verifyEvidence ---
// A quote that is not in the document is a fabrication. computeAtStake exists
// because the model's arithmetic was not trusted; these cover the same distrust
// applied to the quotes the arithmetic rests on.

const BILL = `ST. VERIFICATION GENERAL HOSPITAL
80053  COMPREHENSIVE METABOLIC PANEL      145.50
80053  COMPREHENSIVE METABOLIC PANEL      145.50`;
const EOB = `Claim 2026-06-12
80053 allowed 41.20   patient responsibility 0.00`;
const SBC = `Specialist visit: $60 copay per visit`;
const SRC = { bill: BILL, eob: EOB, sbc: SBC };

const finding = (evidence, over = {}) => ({
  type: "duplicate_charge", lineRef: "Bill lines 2 and 3",
  description: "billed twice", amountAtStake: 145.5, confidence: "high",
  evidence: { billQuote: "", eobQuote: "", sbcQuote: "", ...evidence },
  ...over,
});
const resultWith = (...findings) => ({
  ...structuredClone(validResult), findings,
  totals: { billed: 2300, eobAllowed: 900, patientResponsibility: 250, totalAtStake: computeAtStake(findings) },
});

test("a quote present verbatim is kept", () => {
  const r = verifyEvidence(resultWith(finding({ billQuote: "80053  COMPREHENSIVE METABOLIC PANEL      145.50" })), SRC);
  assert.equal(r.result.findings.length, 1);
  assert.equal(r.dropped.length, 0);
});

test("whitespace and line-break variance still matches", () => {
  const r = verifyEvidence(resultWith(finding({ billQuote: "80053 COMPREHENSIVE METABOLIC PANEL 145.50" })), SRC);
  assert.equal(r.result.findings.length, 1);
});

test("case variance still matches", () => {
  const r = verifyEvidence(resultWith(finding({ billQuote: "80053 comprehensive metabolic panel 145.50" })), SRC);
  assert.equal(r.result.findings.length, 1);
});

test("a fabricated quote drops the finding", () => {
  const r = verifyEvidence(resultWith(finding({ billQuote: "99285 EMERGENCY DEPARTMENT VISIT 2400.00" })), SRC);
  assert.equal(r.result.findings.length, 0);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].field, "billQuote");
});

test('an empty quote is not a claim, so it is skipped', () => {
  // sbcQuote is "" on every non-plan finding — that must not read as unverifiable.
  const r = verifyEvidence(resultWith(finding({ eobQuote: "80053 allowed 41.20" })), SRC);
  assert.equal(r.result.findings.length, 1);
});

test("all three quote fields are checked, not just the bill", () => {
  const eobLie = verifyEvidence(resultWith(finding({ eobQuote: "80053 allowed 999.99" })), SRC);
  assert.equal(eobLie.dropped[0].field, "eobQuote");
  const sbcLie = verifyEvidence(resultWith(finding({ sbcQuote: "Specialist visit: $10 copay per visit" })), SRC);
  assert.equal(sbcLie.dropped[0].field, "sbcQuote");
});

test("a finding quoting a document that was never uploaded is dropped", () => {
  const r = verifyEvidence(resultWith(finding({ eobQuote: "80053 allowed 41.20" })), { bill: BILL, eob: "", sbc: "" });
  assert.equal(r.result.findings.length, 0);
});

test("the at-stake total is re-derived from what survives", () => {
  const real = finding({ billQuote: "80053 COMPREHENSIVE METABOLIC PANEL 145.50" });
  const fake = finding({ billQuote: "99285 EMERGENCY DEPARTMENT VISIT 2400.00" }, { amountAtStake: 2400 });
  const r = verifyEvidence(resultWith(real, fake), SRC);
  assert.equal(r.result.findings.length, 1);
  assert.equal(r.result.totals.totalAtStake, 145.5); // not 2545.50
});

test("a clean result is returned untouched", () => {
  const input = resultWith(finding({ billQuote: "80053 COMPREHENSIVE METABOLIC PANEL 145.50" }));
  const r = verifyEvidence(input, SRC);
  assert.equal(r.result, input); // same reference — no needless copy
});

// --- verifyEvidence: the cases a scanned document actually produces ---
// Both of these were observed on the first live run against a rasterized
// fixture, and exact containment dropped both. They are TRUE findings.

test("a quote composed from two separate lines is supported", () => {
  // Observed: the model proved a duplicate by quoting both lines as one string.
  // Every token is in the bill; only the contiguity is the model's.
  const composed = "1 80053 Comprehensive metabolic panel 1 $145.50 / 2 80053 Comprehensive metabolic panel 1 $145.50";
  const r = verifyEvidence(resultWith(finding({ billQuote: composed })), SRC);
  assert.equal(r.result.findings.length, 1, "a composed quote is not a fabrication");
});

test("a quote that tidies OCR noise is supported", () => {
  // Observed: the model silently corrected a mangled character. Demanding the
  // mangling back is demanding the model reproduce a scanning artifact.
  const ocr = "What you may owe the provider: $186.35 (deductibie $50.00 + coinsurance)";
  const clean = "What you may owe the provider: $186.35 (deductible $50.00 + coinsurance)";
  const r = verifyEvidence(resultWith(finding({ eobQuote: clean })), { bill: BILL, eob: ocr, sbc: "" });
  assert.equal(r.result.findings.length, 1);
});

test("real numbers with an invented description are still dropped", () => {
  // The failure mode the looser match must NOT let through: the amounts are
  // lifted from the bill, the service is imagined.
  const r = verifyEvidence(resultWith(finding({ billQuote: "80053 emergency department visit 145.50" })), SRC);
  assert.equal(r.result.findings.length, 0);
  assert.equal(r.dropped[0].field, "billQuote");
});

test("a near-miss on the amount is dropped", () => {
  // One digit different is the whole finding: $41.20 allowed is not $999.99.
  const r = verifyEvidence(resultWith(finding({ eobQuote: "80053 allowed 999.99" })), SRC);
  assert.equal(r.result.findings.length, 0);
});

test("a quote with no numbers at all needs its wording to hold up", () => {
  const ok = verifyEvidence(resultWith(finding({ eobQuote: "patient responsibility" })), SRC);
  assert.equal(ok.result.findings.length, 1);
  const no = verifyEvidence(resultWith(finding({ eobQuote: "prior authorization was never obtained" })), SRC);
  assert.equal(no.result.findings.length, 0);
});

test("verifyEvidence: no source text keeps findings instead of zeroing the audit", () => {
  // The main path: a PDF is sent as pages, so the model's billText is the only
  // bill text there is — and the schema does not require it. When it is absent
  // the old code dropped every quoted finding and re-derived the total to $0,
  // which reads as a confident "no discrepancies found" on a real dispute.
  const result = {
    findings: [
      { type: "not_in_eob", lineRef: "1", amountAtStake: 175,
        evidence: { billQuote: "90837 Psychotherapy 60 minutes $175.00" } },
    ],
    totals: { billed: 175, totalAtStake: 175 },
  };
  const v = verifyEvidence(result, { bill: "", eob: "", sbc: "", supplied: { bill: true } });
  assert.equal(v.result.findings.length, 1, "the finding survives an unavailable source");
  assert.equal(v.result.totals.totalAtStake, 175, "the total is not re-derived to zero");
  assert.equal(v.dropped.length, 0);
  assert.equal(v.unverifiable.length, 1, "and the audit records that it went unchecked");
});

test("verifyEvidence: an invented quote is still dropped when there IS a source", () => {
  const result = {
    findings: [
      { type: "not_in_eob", lineRef: "1", amountAtStake: 999,
        evidence: { billQuote: "99999 Cranial reattachment $9,999.00" } },
    ],
    totals: { billed: 175, totalAtStake: 999 },
  };
  const v = verifyEvidence(result, { bill: "90837 Psychotherapy 60 minutes $175.00", eob: "", sbc: "", supplied: { bill: true } });
  assert.equal(v.result.findings.length, 0);
  assert.equal(v.dropped.length, 1);
});

test("verifyEvidence: a quote from a document that was never supplied is still dropped", () => {
  // The distinction that makes the fail-open safe: "we hold no text for a
  // document you gave us" is not the same as "you never gave us that document".
  const result = {
    findings: [
      { type: "billed_above_eob", lineRef: "1", amountAtStake: 40,
        evidence: { eobQuote: "80053 allowed $41.20" } },
    ],
    totals: { billed: 175, totalAtStake: 40 },
  };
  const v = verifyEvidence(result, { bill: "90837 $175.00", eob: "", sbc: "", supplied: { bill: true } });
  assert.equal(v.result.findings.length, 0, "no EOB was uploaded, so the quote is invented");
  assert.equal(v.dropped.length, 1);
});

// ---------------------------------------------------------------------------
// statedDifference / reconcileStatedAmounts
//
// The live case, 2026-09-08: the model wrote the subtraction correctly in its
// description and put a different number in amountAtStake, and the difference
// reached the headline. These are the three phrasings observed across four runs
// of the same two documents — the wording moves, the arithmetic does not.
// ---------------------------------------------------------------------------
test("statedDifference: derives the discrepancy the description states", () => {
  const cases = [
    // The failing run: description says 168.35 vs 186.35, field said 20.
    "The sum of the per-line patient responsibility amounts on the EOB ($8.24 + $4.55 + $124.00 + $27.70 + $3.86 = $168.35) does not equal the stated claim total patient responsibility of $186.35.",
    // Sum stated before the chain.
    "The EOB's per-line patient responsibility amounts sum to $168.35 ($8.24 + $4.55 + $124.00 + $27.70 + $3.86), but the EOB states the total patient responsibility as $186.35, an internal error of $18.00.",
    // Difference cited in the same sentence — must not be mistaken for the total.
    "The sum of the EOB's per-line patient responsibility amounts ($8.24 + $4.55 + $124.00 + $27.70 + $3.86 = $168.35) does not equal the stated total patient responsibility of $186.35, overstating the patient's obligation by $18.00.",
  ];
  for (const d of cases) assert.equal(statedDifference(d), 18, `wrong difference for: ${d.slice(0, 60)}…`);
});

test("statedDifference: silent when there is no arithmetic to check", () => {
  // No addition chain: nothing is being asserted that can be derived, and
  // guessing from loose figures would invent a correction.
  assert.equal(statedDifference("The provider billed $845.00, exceeding the allowed $186.35."), null);
  assert.equal(statedDifference("Code 80053 is billed twice at $145.50 each."), null);
  assert.equal(statedDifference(""), null);
  assert.equal(statedDifference(undefined), null);
});

test("reconcileStatedAmounts: corrects the amount and re-derives the headline", () => {
  const result = {
    totals: { billed: 2115, totalAtStake: 824.15 },
    findings: [
      { type: "duplicate_charge", amountAtStake: 145.5, lineRef: "1, 2", description: "Code 80053 is billed twice at $145.50 each." },
      { type: "billed_vs_allowed_mismatch", amountAtStake: 658.65, lineRef: "bill summary", description: "Balance due $845.00 exceeds $186.35." },
      { type: "cost_share_error", amountAtStake: 20, lineRef: "EOB totals",
        description: "The sum of the per-line patient responsibility amounts on the EOB ($8.24 + $4.55 + $124.00 + $27.70 + $3.86 = $168.35) does not equal the stated claim total patient responsibility of $186.35." },
    ],
  };
  const { result: out, corrected } = reconcileStatedAmounts(result);
  assert.deepEqual(corrected, [{ type: "cost_share_error", was: 20, now: 18 }]);
  assert.equal(out.findings[2].amountAtStake, 18);
  // The headline is re-derived, not patched: 145.50 + 658.65 + 18.00.
  assert.equal(out.totals.totalAtStake, 822.15);
  // The findings it had no business touching are untouched.
  assert.equal(out.findings[0].amountAtStake, 145.5);
  assert.equal(out.findings[1].amountAtStake, 658.65);
});

test("reconcileStatedAmounts: leaves a consistent finding exactly as it was", () => {
  const result = {
    totals: { billed: 2115, totalAtStake: 822.15 },
    findings: [{ type: "cost_share_error", amountAtStake: 18, lineRef: "EOB totals",
      description: "The sum ($8.24 + $4.55 + $124.00 + $27.70 + $3.86 = $168.35) does not equal the stated total of $186.35." }],
  };
  const { result: out, corrected } = reconcileStatedAmounts(result);
  assert.deepEqual(corrected, []);
  assert.equal(out, result, "an untouched result must be returned by identity, not rebuilt");
});

// ---------------------------------------------------------------------------
// applyEobTotalCheck
//
// The EOB's own addition, done by code. The model supplies the inputs — the
// per-line "your responsibility" amounts, the stated total, the line it read
// the total from — and code adds, subtracts, and writes the finding.
//
// fake-eob.pdf, the fixture: lines $8.24 + $4.55 + $124.00 + $27.70 + $3.86 =
// $168.35 against a stated $186.35. The right answer is $18.00. On 2026-11-29
// gemini-4-hydrogen reported $673.40 instead — the "Plan paid" total on the
// same row — and the arithmetic check could not see it, because the
// subtraction it wrote was correct. The mistake was which column it read.
// ---------------------------------------------------------------------------
const EOB_TEXT = `Code Service Billed Allowed Plan paid Your responsibility
80053 Comprehensive metabolic panel $145.50 $41.20 $32.96 $8.24
85025 CBC with differential $89.00 $22.75 $18.20 $4.55
99284 Emergency dept visit, level 4 $1,250.00 $620.00 $496.00 $124.00
71046 Chest X-ray, 2 views $410.00 $138.50 $110.80 $27.70
J1200 Diphenhydramine inj., 50 mg $75.00 $19.30 $15.44 $3.86
CLAIM TOTALS $1,969.50 $841.75 $673.40 $186.35
What you may owe the provider: $186.35 (deductible $50.00 + coinsurance).`;
const E1_LINES = [8.24, 4.55, 124, 27.7, 3.86];
const e1 = (overrides = {}) => ({
  totals: { billed: 2115, eobAllowed: 841.75, patientResponsibility: 186.35, totalAtStake: 0 },
  findings: [
    { type: "duplicate_charge", amountAtStake: 145.5, lineRef: "Line 1", confidence: "high", description: "80053 billed twice.",
      evidence: { billQuote: "80053 $145.50", eobQuote: "", sbcQuote: "" } },
    { type: "billed_vs_allowed_mismatch", amountAtStake: 658.65, lineRef: "bill summary", confidence: "high", description: "Balance due $845.00 exceeds $186.35.",
      evidence: { billQuote: "Balance due $845.00", eobQuote: "What you may owe the provider: $186.35", sbcQuote: "" } },
  ],
  eobTotalCheck: { lineAmounts: E1_LINES, statedTotal: 186.35, statedTotalQuote: "What you may owe the provider: $186.35" },
  ...overrides,
});
const costShare = (r) => r.findings.filter((f) => f.type === "cost_share_error");

test("applyEobTotalCheck: code computes the $18.00 and the headline follows", () => {
  const { result } = applyEobTotalCheck(e1(), { eob: EOB_TEXT, supplied: true });
  const [f] = costShare(result);
  assert.equal(f.amountAtStake, 18);
  assert.equal(f.confidence, "high");
  assert.equal(f.evidence.eobQuote, "What you may owe the provider: $186.35");
  assert.match(f.description, /\$8\.24 \+ \$4\.55 \+ \$124\.00 \+ \$27\.70 \+ \$3\.86/);
  assert.equal(result.totals.totalAtStake, 822.15);
});

test("applyEobTotalCheck: the model's own sum-vs-total finding is replaced, whatever it said", () => {
  // The hydrogen run: right subtraction, wrong column.
  const wrong = { type: "cost_share_error", amountAtStake: 673.4, lineRef: "EOB totals", confidence: "high",
    description: "Per-line responsibility sums to $168.35 but the claim total is $841.75.",
    evidence: { billQuote: "", eobQuote: "CLAIM TOTALS $1,969.50 $841.75 $673.40 $186.35", sbcQuote: "" } };
  const r = e1();
  r.findings.push(wrong);
  const { result, replaced } = applyEobTotalCheck(r, { eob: EOB_TEXT, supplied: true });
  assert.deepEqual(costShare(result).map((f) => f.amountAtStake), [18]);
  assert.equal(replaced.length, 1);
  assert.equal(result.totals.totalAtStake, 822.15);
});

test("applyEobTotalCheck: a stated total that is not the patient's total produces nothing", () => {
  // The model read the Allowed total as the amount owed. It is printed on the
  // EOB, so quote-checking alone would accept it; the separately extracted
  // patientResponsibility is what disagrees.
  const r = e1({ eobTotalCheck: { lineAmounts: E1_LINES, statedTotal: 841.75, statedTotalQuote: "CLAIM TOTALS $1,969.50 $841.75 $673.40 $186.35" } });
  const { result, skipped } = applyEobTotalCheck(r, { eob: EOB_TEXT, supplied: true });
  assert.equal(costShare(result).length, 0);
  assert.equal(skipped, "stated_total_not_patient_responsibility");
  assert.equal(result.findings.length, 2, "the other findings are untouched");
});

test("applyEobTotalCheck: an amount not printed on the EOB produces nothing", () => {
  const r = e1({ eobTotalCheck: { lineAmounts: [8.24, 4.55, 124, 27.7, 21.86], statedTotal: 186.35, statedTotalQuote: "What you may owe the provider: $186.35" } });
  const { result, skipped } = applyEobTotalCheck(r, { eob: EOB_TEXT, supplied: true });
  assert.equal(costShare(result).length, 0);
  assert.equal(skipped, "line_amount_not_on_eob");
});

test("applyEobTotalCheck: an amount is matched whole, never inside a larger one", () => {
  // 8.24 must not be found inside 18.24.
  const r = e1({ eobTotalCheck: { lineAmounts: [8.24], statedTotal: 186.35, statedTotalQuote: "What you may owe the provider: $186.35" } });
  const { skipped } = applyEobTotalCheck(r, { eob: "Your responsibility $18.24\nWhat you may owe the provider: $186.35", supplied: true });
  assert.equal(skipped, "line_amount_not_on_eob");
});

test("applyEobTotalCheck: the stated total has to be in the line it was quoted from", () => {
  const r = e1({ eobTotalCheck: { lineAmounts: E1_LINES, statedTotal: 186.35, statedTotalQuote: "CLAIM TOTALS $1,969.50" } });
  assert.equal(applyEobTotalCheck(r, { eob: EOB_TEXT, supplied: true }).skipped, "stated_total_not_in_quote");
});

test("applyEobTotalCheck: lines that add up produce no finding", () => {
  const r = e1({ eobTotalCheck: { lineAmounts: [8.24, 4.55, 124, 27.7, 21.86], statedTotal: 186.35, statedTotalQuote: "What you may owe the provider: $186.35" } });
  const { result, skipped } = applyEobTotalCheck(r, { eob: `${EOB_TEXT}\n$21.86`, supplied: true });
  assert.equal(costShare(result).length, 0);
  assert.equal(skipped, null);
});

test("applyEobTotalCheck: a stated total BELOW the lines is not money to dispute", () => {
  // The EOB says you owe less than its lines do. An error, but not one that
  // costs the member anything, so it does not go in the headline.
  const r = e1({
    totals: { billed: 2115, eobAllowed: 841.75, patientResponsibility: 150, totalAtStake: 0 },
    eobTotalCheck: { lineAmounts: E1_LINES, statedTotal: 150, statedTotalQuote: "You owe $150.00" },
  });
  const { result } = applyEobTotalCheck(r, { eob: `${EOB_TEXT}\nYou owe $150.00`, supplied: true });
  assert.equal(costShare(result).length, 0);
});

test("applyEobTotalCheck: other cost-share findings are left alone", () => {
  // A coinsurance percentage applied to the wrong base is still the model's to
  // report; only the sum-vs-total comparison moved to code.
  const r = e1();
  r.findings.push({ type: "cost_share_error", amountAtStake: 5, lineRef: "Line 3", confidence: "medium",
    description: "Coinsurance on 99284 was taken at 25% rather than the 20% the EOB shows for other lines.",
    evidence: { billQuote: "", eobQuote: "99284 Emergency dept visit, level 4 $1,250.00 $620.00 $496.00 $124.00", sbcQuote: "" } });
  const { result } = applyEobTotalCheck(r, { eob: EOB_TEXT, supplied: true });
  assert.deepEqual(costShare(result).map((f) => f.amountAtStake).sort((a, b) => a - b), [5, 18]);
});

test("applyEobTotalCheck: no EOB supplied means no check and no finding", () => {
  const r = e1({ eobTotalCheck: { lineAmounts: [], statedTotal: null, statedTotalQuote: "" } });
  const { result, skipped } = applyEobTotalCheck(r, { eob: "", supplied: false });
  assert.equal(costShare(result).length, 0);
  assert.equal(skipped, "no_eob");
});

test("applyEobTotalCheck: an EOB with no text to check against is still added up", () => {
  // Same rule as verifyEvidence: cannot check is not a failed check.
  const { result, skipped } = applyEobTotalCheck(e1(), { eob: "", supplied: true });
  assert.deepEqual(costShare(result).map((f) => f.amountAtStake), [18]);
  assert.equal(skipped, null);
});

test("applyEobTotalCheck: a result without the field passes through the other findings", () => {
  const r = e1();
  delete r.eobTotalCheck;
  const { result, skipped } = applyEobTotalCheck(r, { eob: EOB_TEXT, supplied: true });
  assert.equal(costShare(result).length, 0);
  assert.equal(result.findings.length, 2);
  assert.equal(skipped, "not_extracted");
});

// A bill-only audit must not carry findings that compare against an EOB. The
// prompt says so (BILL_ONLY_NOTE), but a prompt is a request: a schema-retry
// once put text into the EOB slot and the note was dropped, and nothing in code
// stopped not_in_eob on every line from becoming "worth disputing: the whole bill".
// not_in_eob is allowed an empty eobQuote, so verifyEvidence cannot catch it.
test("bill-only: EOB-comparison findings are removed in code, others stay", () => {
  const result = {
    totals: { billed: 500, eobAllowed: 0, patientResponsibility: 0, totalAtStake: 600 },
    findings: [
      { type: "not_in_eob", lineRef: "Line 1", amountAtStake: 300, evidence: { billQuote: "a", eobQuote: "", sbcQuote: "" } },
      { type: "billed_vs_allowed_mismatch", lineRef: "Line 2", amountAtStake: 100, evidence: { billQuote: "b", eobQuote: "", sbcQuote: "" } },
      { type: "cost_share_error", lineRef: "Line 2", amountAtStake: 50, evidence: { billQuote: "", eobQuote: "", sbcQuote: "" } },
      { type: "duplicate_charge", lineRef: "Line 3", amountAtStake: 150, evidence: { billQuote: "c", eobQuote: "", sbcQuote: "" } },
    ],
  };
  const out = dropEobFindingsWithoutEob(result, false);
  assert.deepEqual(out.result.findings.map((f) => f.type), ["duplicate_charge"]);
  assert.deepEqual(out.dropped.map((f) => f.type), ["not_in_eob", "billed_vs_allowed_mismatch", "cost_share_error"]);
  assert.equal(out.result.totals.totalAtStake, 150);
});

test("with an EOB supplied, nothing is removed and the object is returned as-is", () => {
  const result = { totals: { billed: 500 }, findings: [{ type: "not_in_eob", amountAtStake: 300, evidence: {} }] };
  const out = dropEobFindingsWithoutEob(result, true);
  assert.equal(out.result, result);
  assert.deepEqual(out.dropped, []);
});

// quoteIsSupported's fallback matched each token anywhere in the document, so a
// quoted amount the document never prints passed inside a longer one: "45.50"
// inside "$145.50", code "0053" inside "80053". Tokens must match whole.
test("evidence: an amount that only appears inside a longer number is not supported", () => {
  const bill = "Line 1 80053 Comprehensive metabolic panel 03/20/2026 $145.50\nLine 2 80053 Comprehensive metabolic panel 03/20/2026 $145.50";
  const fabricated = { totals: { billed: 291 }, findings: [{ type: "duplicate_charge", lineRef: "Line 9", amountAtStake: 45.5,
    evidence: { billQuote: "Line 9 0053 metabolic panel $45.50", eobQuote: "", sbcQuote: "" } }] };
  const out = verifyEvidence(fabricated, { bill, eob: "", sbc: null, supplied: { bill: true, eob: false, sbc: false } });
  assert.equal(out.result.findings.length, 0, "a quote of $45.50 / 0053 must not verify against $145.50 / 80053");
});

test("evidence: whole-token matching still accepts a tidied scan quote", () => {
  const bill = "Line 1  80053  Comprehensive metabolic panel  03/20/2026  $145.50\nLine 2  80053  Comprehensive metabolic panel  03/20/2026  $145.50";
  const tidied = { totals: { billed: 291 }, findings: [{ type: "duplicate_charge", lineRef: "Line 1-2", amountAtStake: 145.5,
    evidence: { billQuote: "80053 Comprehensive metabolic panel 03/20/2026 $145.50 (Line 2)", eobQuote: "", sbcQuote: "" } }] };
  const out = verifyEvidence(tidied, { bill, eob: "", sbc: null, supplied: { bill: true, eob: false, sbc: false } });
  assert.equal(out.result.findings.length, 1);
});
