// Findings schema — the discrepancy taxonomy, machine-enforced.
// Used two ways: as Gemini's responseSchema (structured output) and as the
// Ajv validation schema for whatever the model returns.

export const FINDING_TYPES = [
  "duplicate_charge",
  "unbundling",
  "wrong_code",
  "billed_vs_allowed_mismatch",
  "not_in_eob",
  "cost_share_error",
  "charity_care_eligible",
  // v3 — plan (SBC) cross-check findings
  "copay_mismatch",
  "coinsurance_mismatch",
  "deductible_misapplied",
  "not_covered_per_plan",
];

// Advisory findings: real and worth surfacing, but NOT money you may not owe.
// charity_care_eligible flags that a nonprofit hospital's financial-assistance
// program may apply — its amount IS the patient responsibility, so adding it to
// "worth disputing" double-counts the very figure it refers to.
export const ADVISORY_FINDING_TYPES = new Set(["charity_care_eligible"]);

// The lines a finding refers to, parsed out of the model's free-text lineRef.
// Seen in production: "Line 2", "Line 1 - Line 6", "Header". Anything we cannot
// read returns an empty set, which means "cannot judge" — such a finding is
// never de-overlapped, so an unparseable ref can only ever cost us a deduction
// we were not sure about.
export function linesIn(lineRef) {
  const s = String(lineRef || "").toLowerCase();
  const nums = [];
  let sawRange = false;
  for (const m of s.matchAll(/(\d+)\s*(?:-|–|—|to|through)\s*(?:lines?\s*)?(\d+)/g)) {
    sawRange = true;
    const a = Number(m[1]), b = Number(m[2]);
    // A nonsensical span ("line 1 - 99999") is refused outright rather than
    // degraded to its first line: a wrong line set drives a wrong containment
    // decision, whereas an empty one only declines to judge.
    if (b >= a && b - a < 200) for (let i = a; i <= b; i++) nums.push(i);
  }
  if (sawRange) return new Set(nums);
  for (const m of s.matchAll(/lines?\s*(\d+)/g)) nums.push(Number(m[1]));
  return new Set(nums);
}

const strictlyContains = (outer, inner) =>
  outer.size > inner.size && inner.size > 0 && [...inner].every((n) => outer.has(n));

// The at-stake total, computed from the findings rather than trusted from the
// model. The prompt never specified how to sum it, so the exclusion above held
// only by luck: one E1 run returned $990.50 (= $804.15 + the $186.35 charity
// figure) instead of $804.15.
//
// Findings also overlap. Live on 2026-08-25 a mismatched pair produced
// not_in_eob over "Line 1 - Line 6" ($2,115.00 — the whole bill) alongside
// duplicate_charge over "Line 2" ($145.50), and the sum came to $2,260.50 on a
// $2,115.00 bill. A headline larger than the bill is indefensible: it is the
// figure a member acts on when deciding what to withhold. The $145.50 is not
// additional money, it is a reason inside the larger claim.
//
// Only strict containment is deducted. Partial overlaps are ambiguous and are
// left summed, with the billed cap as the backstop — overstating is the failure
// that costs the product its credibility, so both rules round that way.
export function computeAtStake(findings, billed) {
  const items = (findings || [])
    .filter((f) => !ADVISORY_FINDING_TYPES.has(f.type))
    .map((f) => ({ lines: linesIn(f.lineRef), amt: typeof f.amountAtStake === "number" ? f.amountAtStake : 0 }));

  const total = items
    .filter((a) => !items.some((b) => b !== a && strictlyContains(b.lines, a.lines)))
    .reduce((sum, x) => sum + x.amt, 0);

  return typeof billed === "number" && billed > 0 ? Math.min(total, billed) : total;
}

// A finding that spells out its own arithmetic can be held to it.
//
// `cost_share_error` always does: the model writes the addition — "$8.24 +
// $4.55 + $124.00 + $27.70 + $3.86 = $168.35 … does not equal the stated total
// patient responsibility of $186.35" — and then reports `amountAtStake` as a
// separate field. On 2026-09-08 it wrote that sentence correctly and put
// **$20.00** in the field, two dollars more than its own subtraction, and the
// $2 went straight into the headline "worth disputing" figure ($824.15 for a
// bill whose real answer was $822.15). Three earlier runs on the identical
// documents said $18.00, so it is variance rather than a regression — which is
// precisely why it needs a check and not a re-run.
//
// Inflating the headline is the worst direction for this error to go: it is the
// number a member acts on, and too high means telling someone to dispute money
// they actually owe.
//
// Same principle as computeAtStake and verifyEvidence, one level further in:
// where the model asserts something we can derive, derive it.
const round2 = (n) => Math.round(n * 100) / 100;
const MONEY = /\$\s?([\d,]+\.\d{2})/g;
const asMoney = (s) => Number(String(s).replace(/[$,\s]/g, ""));

export function statedDifference(description) {
  const text = String(description || "");
  // An addition of two or more amounts. Without one there is no arithmetic
  // claim here and nothing for this function to check.
  const chain = text.match(/\$\s?[\d,]+\.\d{2}(?:\s*\+\s*\$\s?[\d,]+\.\d{2})+/);
  if (!chain) return null;
  const terms = chain[0].match(/[\d,]+\.\d{2}/g).map(asMoney);
  const sum = round2(terms.reduce((a, b) => a + b, 0));
  // Everything else quoted in the sentence: the sum restated, the claim total,
  // and sometimes the difference itself. Drop the terms and the sum; of what
  // remains the LARGEST is the total, because a difference cited beside it is
  // smaller than it by construction.
  const others = [...text.matchAll(MONEY)]
    .map((m) => asMoney(m[1]))
    .filter((n) => !terms.includes(n) && Math.abs(n - sum) > 0.005);
  if (!others.length) return null;
  return round2(Math.abs(Math.max(...others) - sum));
}

// Correct rather than drop. The finding is real — the EOB genuinely does not add
// up — and deleting it would lose a true discrepancy over a arithmetic slip in
// one field. The quoted evidence still has to survive verifyEvidence, so a
// finding cannot be corrected into existence out of nothing.
export function reconcileStatedAmounts(result) {
  const corrected = [];
  const findings = (result?.findings || []).map((f) => {
    if (typeof f?.amountAtStake !== "number") return f;
    const derived = statedDifference(f?.description);
    if (derived === null || Math.abs(f.amountAtStake - derived) <= 0.005) return f;
    corrected.push({ type: f.type, was: f.amountAtStake, now: derived });
    return { ...f, amountAtStake: derived };
  });
  if (!corrected.length) return { result, corrected };
  return {
    result: {
      ...result,
      findings,
      totals: { ...result.totals, totalAtStake: computeAtStake(findings, result.totals?.billed) },
    },
    corrected,
  };
}

// Evidence, verified. The schema proves a quote is a STRING; it cannot prove the
// string is in the document. That gap matters more than it looks: every finding
// is rendered under its quote, and buildDisputeEmail puts those quotes in a
// letter the member sends to a provider. A fabricated quote is therefore not a
// display bug, it is a false accusation with the member's name on it.
//
// computeAtStake already exists because the model's arithmetic was not worth
// trusting. This is the same distrust applied one level down, to the quotes the
// arithmetic rests on.
//
//   model result ──▶ ajv (shape) ──▶ applyPlanGate ──▶ verifyEvidence ──▶ total
//                                                            │
//                                          quote not in source ──▶ drop finding
//
// Normalization is deliberately light. Whitespace and case vary constantly
// between a PDF's text layer and a model's rendering of it; the punctuation
// swaps below are the ones models make silently. Anything more aggressive
// (stripping digits, punctuation, or short words) would start matching text
// that is not really there, which defeats the point.
const normalizeForMatch = (s) =>
  String(s || "")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010-\u2015]/g, "-")
    // Currency notation is the model's choice, not the document's evidence:
    // a bill printing "145.50" and a quote writing "$145.50" are the same fact,
    // and so are "2,400.00" and "2400.00".
    .replace(/\$/g, "")
    .replace(/(\d),(?=\d{3}(\D|$))/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

// Distinctive tokens: the ones a fabrication cannot get right. Amounts, codes
// and dates carry nearly all the evidentiary weight; "the" appearing in a bill
// proves nothing. Single characters are dropped as noise.
const tokensOf = (s) =>
  s.split(" ")
    .map((t) => t.replace(/^[^a-z0-9]+/, "").replace(/[^a-z0-9%]+$/, ""))
    .filter((t) => t.length >= 2);

// Does this quote actually come from this document?
//
// Exact containment is the common case and the fast path. It is not sufficient
// on its own, because a model reading a scan does two reasonable things that
// break a literal match: it cleans up OCR noise, and it joins two lines into
// one quote. Both were observed on the first real run against a scanned
// fixture, and both would have dropped a TRUE finding — including a $145.50
// duplicate charge, the headline number on that audit.
//
// So the fallback asks the question that actually matters: are the quote's
// distinctive tokens in the document? A model that tidies "$l86.35" to
// "$186.35" still matches. A model that invents "99285 EMERGENCY DEPARTMENT
// VISIT $2,400.00" for a lab-panel bill does not — its numbers are absent, and
// numbers are what a fabrication has to invent.
const NUMERIC_HIT = 0.8; // amounts and codes must be real
const WORD_HIT = 0.6;    // wording may drift; substance may not
function quoteIsSupported(quote, doc) {
  if (!doc) return false;
  if (doc.includes(quote)) return true;
  const tokens = [...new Set(tokensOf(quote))];
  if (!tokens.length) return false;
  const numeric = tokens.filter((t) => /\d/.test(t));
  const words = tokens.filter((t) => !/\d/.test(t));
  const hit = (list, has) => (list.length ? list.filter((t) => has(t, doc)).length / list.length : 1);
  // With no numbers at all there is nothing hard to check against, so the
  // wording itself has to carry the burden.
  if (!numeric.length) return hit(words, wordIn) >= 0.8;
  return hit(numeric, numberIn) >= NUMERIC_HIT && hit(words, wordIn) >= WORD_HIT;
}

const wordIn = (t, doc) => doc.includes(t);
// A number must appear as itself, not inside a longer number: "45.50" is not
// in "145.50", and "0053" is not in "80053". A code followed by a modifier
// ("80053-26") still counts. Same boundary rule as amountRe below.
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const numberIn = (t, doc) => new RegExp(`(^|[^0-9.])${escapeRe(t)}(?![0-9])`).test(doc);

// Each quote field is checked against the document it claims to come from. An
// empty quote is not a claim — sbcQuote is "" on every non-plan finding — so it
// is skipped rather than treated as unverifiable. A quote naming a document that
// was never uploaded fails, because the model cannot have read it.
//
// Returns the input object unchanged when nothing is dropped, so the common case
// allocates nothing. Drops carry the offending quote for the log.
const DOC_OF = { billQuote: "bill", eobQuote: "eob", sbcQuote: "sbc" };

// sources: { bill, eob, sbc, supplied? }. `supplied` names the documents the
// user actually gave us, which is what separates "cannot check" from "cited a
// document that does not exist". Omit it and every empty source is treated as
// never-uploaded, which is the safe reading for callers that cannot tell.
export function verifyEvidence(result, sources) {
  const docs = {
    billQuote: normalizeForMatch(sources?.bill),
    eobQuote: normalizeForMatch(sources?.eob),
    sbcQuote: normalizeForMatch(sources?.sbc),
  };
  const dropped = [];
  const unverifiable = [];
  const kept = (result?.findings || []).filter((f) => {
    for (const field of ["billQuote", "eobQuote", "sbcQuote"]) {
      const quote = normalizeForMatch(f?.evidence?.[field]);
      if (!quote) continue;
      // Two different situations produce no source text, and they need
      // opposite answers:
      //
      //   never uploaded  → a quote from it is fabricated → DROP. A bill-only
      //                     audit citing an EOB is the case this catches.
      //   uploaded, but we hold no text for it → we cannot check, and absence
      //                     of a check is not a failed check → KEEP, and say
      //                     so. Reachable on the main path: pages are sent for
      //                     every PDF, so the model's billText is the only bill
      //                     text there is, and the schema does not require it.
      //                     Dropping there deleted every quoted finding and
      //                     re-derived the total to $0 — a confident "no
      //                     discrepancies found" on a real dispute.
      if (!docs[field]) {
        if (!sources?.supplied?.[DOC_OF[field]]) {
          dropped.push({ type: f.type, field, quote: f.evidence[field] });
          return false;
        }
        unverifiable.push(field);
        continue;
      }
      if (!quoteIsSupported(quote, docs[field])) {
        dropped.push({ type: f.type, field, quote: f.evidence[field] });
        return false;
      }
    }
    return true;
  });
  if (!dropped.length) return { result, dropped, unverifiable };
  // Re-derive rather than subtract, for the reason applyPlanGate re-derives: one
  // formula, one place. Subtracting would inherit whatever the model asserted.
  return {
    result: { ...result, findings: kept, totals: { ...result.totals, totalAtStake: computeAtStake(kept, result.totals?.billed) } },
    dropped,
    unverifiable,
  };
}

// The EOB's own addition, done here rather than by the model.
//
// The check itself is simple: add the per-line "your responsibility" amounts and
// compare the sum with the total the EOB says the patient owes. The model used
// to do it and report the result as a cost_share_error, and it went wrong in two
// different ways. On 2026-09-08 it wrote the subtraction correctly and put a
// different number in amountAtStake (statedDifference catches that one). On
// 2026-11-29 gemini-4-hydrogen reported $673.40 on fake-eob.pdf instead of
// $18.00 — the "Plan paid" total on the same row. Its arithmetic was fine; it
// had read the wrong column, which no arithmetic check can see.
//
// So the model now returns only what it read (eobTotalCheck), and this function
// decides. Each input has to hold up before any finding is written:
//   - every line amount is printed on the EOB, matched as a whole amount
//   - the stated total is in the line the model quoted, and that line is on the EOB
//   - the stated total equals totals.patientResponsibility, which the model
//     extracted separately. A total read from the Allowed or Plan-paid column
//     is printed on the EOB too, so only this cross-check catches it.
// Anything that fails produces no finding, and the model's own sum-vs-total
// findings are removed either way, so a wrong one cannot survive by default.
//
// Only a stated total ABOVE the lines is reported: that is money the member is
// being asked for that the EOB's own lines do not support. A total below them
// is an error too, but not one that costs the member anything.
const amountRe = (n) => {
  const fixed = n.toFixed(2).replace(".", "\\.");
  // Whole amounts only — 8.24 must not match inside 18.24 — and an integer
  // amount may be printed without cents.
  const body = Number.isInteger(n) ? `${n}(?:\\.00)?` : fixed;
  return new RegExp(`(^|[^\\d.])${body}(?![\\d]|\\.\\d)`);
};
const printed = (n, normalizedDoc) => amountRe(n).test(normalizedDoc);
const usd = (n) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function deriveEobTotal(result, sources) {
  if (!sources?.supplied) return { skipped: "no_eob" };
  const check = result?.eobTotalCheck;
  if (!check) return { skipped: "not_extracted" };
  const lines = (check.lineAmounts || []).filter((n) => typeof n === "number" && Number.isFinite(n));
  const stated = check.statedTotal;
  if (!lines.length || typeof stated !== "number") return { skipped: "not_printed" };

  const doc = normalizeForMatch(sources.eob);
  // An EOB we hold no text for is added up unchecked: cannot check is not a
  // failed check (same rule as verifyEvidence).
  if (doc) {
    if (!lines.every((n) => printed(n, doc))) return { skipped: "line_amount_not_on_eob" };
    const quote = normalizeForMatch(check.statedTotalQuote);
    if (!quote || !printed(stated, quote)) return { skipped: "stated_total_not_in_quote" };
    if (!quoteIsSupported(quote, doc)) return { skipped: "quote_not_on_eob" };
  }
  const owed = result?.totals?.patientResponsibility;
  if (typeof owed === "number" && owed > 0 && Math.abs(owed - stated) > 0.005) {
    return { skipped: "stated_total_not_patient_responsibility" };
  }

  const sum = round2(lines.reduce((a, b) => a + b, 0));
  const diff = round2(stated - sum);
  if (diff < 0.01) return { skipped: null, sum, stated, diff, finding: null };
  return {
    skipped: null, sum, stated, diff,
    finding: {
      type: "cost_share_error",
      lineRef: "EOB total",
      description: `The EOB's per-line patient responsibility amounts add up to ${usd(sum)} ` +
        `(${lines.map(usd).join(" + ")}), but the EOB states a total of ${usd(stated)}, ` +
        `${usd(diff)} more than its own lines.`,
      amountAtStake: diff,
      confidence: "high",
      evidence: { billQuote: "", eobQuote: check.statedTotalQuote, sbcQuote: "" },
    },
  };
}

// Which of the model's own findings are the sum-vs-total comparison? Ones that
// spell out an addition, or that cite the stated total. Any other cost_share_error
// — a coinsurance percentage applied to the wrong base on one line — stays.
function isSumVsTotal(f, stated) {
  if (f?.type !== "cost_share_error") return false;
  if (statedDifference(f.description) !== null) return true;
  if (typeof stated !== "number") return false;
  return printed(stated, normalizeForMatch(`${f.description} ${f.evidence?.eobQuote ?? ""}`));
}

// sources: { eob, supplied } — the EOB text we hold, and whether one was uploaded.
// Returns { result, replaced, skipped, derived }: `replaced` is the model's own
// findings that were removed, `skipped` why no finding was written (null when
// the check ran), `derived` the arithmetic, for the log.
// Finding types that only exist as a comparison against an EOB.
const EOB_COMPARISON_TYPES = new Set(["billed_vs_allowed_mismatch", "not_in_eob", "cost_share_error"]);

// A bill-only audit cannot have EOB-comparison findings, whatever the model
// returns. BILL_ONLY_NOTE asks for that, but a prompt is a request, and a
// not_in_eob finding carries an empty eobQuote by design, so verifyEvidence has
// nothing to reject: every line "missing from the EOB" became "worth
// disputing: the whole bill". Enforced here, in code, like the plan gate.
export function dropEobFindingsWithoutEob(result, eobSupplied) {
  if (eobSupplied) return { result, dropped: [] };
  const findings = result?.findings || [];
  const dropped = findings.filter((f) => EOB_COMPARISON_TYPES.has(f.type));
  if (!dropped.length) return { result, dropped };
  const kept = findings.filter((f) => !EOB_COMPARISON_TYPES.has(f.type));
  return {
    result: { ...result, findings: kept, totals: { ...result.totals, totalAtStake: computeAtStake(kept, result.totals?.billed) } },
    dropped,
  };
}

export function applyEobTotalCheck(result, sources) {
  const d = deriveEobTotal(result, sources);
  const findings = result?.findings || [];
  const replaced = findings.filter((f) => isSumVsTotal(f, result?.eobTotalCheck?.statedTotal));
  const kept = findings.filter((f) => !replaced.includes(f));
  const next = d.finding ? [...kept, d.finding] : kept;
  const derived = d.sum === undefined ? null : { sum: d.sum, stated: d.stated, diff: d.diff };
  if (!replaced.length && !d.finding) return { result, replaced, skipped: d.skipped, derived };
  return {
    result: { ...result, findings: next, totals: { ...result.totals, totalAtStake: computeAtStake(next, result.totals?.billed) } },
    replaced,
    skipped: d.skipped,
    derived,
  };
}

const nullableNumber = { type: ["number", "null"] };

export const findingsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["findings", "totals", "occurrenceTable", "serviceDates", "provider", "payerRemarks", "accumulators", "eobTotalCheck"],
  properties: {
    // Present only when the documents arrived as images: the model's own
    // transcription. Evidence quotes are verified against it, and it stands in
    // for the extracted text everywhere the client used to need one — the bill
    // fingerprint, saved-EOB matching, the mismatched-pair backstop. Self-
    // consistency rather than independent ground truth, so it catches a quote
    // the model invented but not a page it misread wholesale.
    billText: { type: "string" },
    eobText: { type: "string" },

    // Who the bill is FOR. A household shares a plan and a provider, so
    // without this two family members seen the same day for the same code are
    // indistinguishable from one person billed twice — and the cross-bill
    // duplicate check reports the second as a double-bill.
    patientName: { type: "string" },

    // Every patient the EOB's CLAIMS are for. A household statement lists three;
    // one member's own statement lists one. This exists because the document
    // text cannot answer "is this EOB for the person on the bill?" — a payer
    // names the SUBSCRIBER on every family member's statement, so Sarah's EOB
    // contains "Matthew" in the subscriber block. Verified 2026-08-31: pairing
    // Matthew's bill with Sarah's EOB produced a false $85.00 "worth disputing"
    // and no warning, because the pair shares a service date. Claim-level names
    // are the only reliable signal, and only the model can tell the difference
    // between a claim line and a subscriber block.
    eobPatients: { type: "array", items: { type: "string" } },

    // The identifier printed on the STATEMENT — account number, statement
    // number, invoice number, whichever the bill shows. This is the only thing
    // that differs between two different statements for the same visit, so it
    // is what tells "the user re-audited one bill" apart from "the provider
    // billed this visit twice". Everything else a duplicate would be judged on
    // (provider, patient, date, codes) is identical in both cases by
    // definition. Empty when the bill prints no such number.
    statementId: { type: "string" },

    // v2 fields — extracted verbatim from the documents, never inferred.
    serviceDates: { type: "array", items: { type: "string" } }, // ISO YYYY-MM-DD
    provider: { type: "string" },
    payerRemarks: { type: "array", items: { type: "string" } },
    accumulators: {
      type: "object",
      additionalProperties: false,
      required: ["deductibleToDate", "deductibleLimit", "oopToDate", "oopLimit", "deductibleAppliedThisClaim"],
      properties: {
        deductibleToDate: nullableNumber,
        deductibleLimit: nullableNumber,
        oopToDate: nullableNumber,
        oopLimit: nullableNumber,
        deductibleAppliedThisClaim: nullableNumber,
      },
    },
    // The inputs to the EOB's own addition — never the verdict. Code adds the
    // lines and writes the cost_share_error (applyEobTotalCheck). [] / null / ""
    // when the EOB does not print them, or when there is no EOB.
    eobTotalCheck: {
      type: "object",
      additionalProperties: false,
      required: ["lineAmounts", "statedTotal", "statedTotalQuote"],
      properties: {
        lineAmounts: { type: "array", items: { type: "number" } },
        statedTotal: nullableNumber,
        statedTotalQuote: { type: "string" },
      },
    },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "lineRef", "description", "amountAtStake", "confidence", "evidence"],
        properties: {
          type: { type: "string", enum: FINDING_TYPES },
          lineRef: { type: "string" },
          description: { type: "string" },
          amountAtStake: { type: "number" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
          evidence: {
            type: "object",
            additionalProperties: false,
            required: ["billQuote", "eobQuote", "sbcQuote"],
            properties: {
              billQuote: { type: "string" },
              eobQuote: { type: "string" },
              sbcQuote: { type: "string" }, // "" unless the finding cites the plan
            },
          },
        },
      },
    },
    totals: {
      type: "object",
      additionalProperties: false,
      required: ["billed", "eobAllowed", "patientResponsibility", "totalAtStake"],
      properties: {
        billed: { type: "number" },
        eobAllowed: { type: "number" },
        patientResponsibility: { type: "number" },
        totalAtStake: { type: "number" },
      },
    },
    occurrenceTable: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["code", "description", "count", "unitCharges", "dates"],
        properties: {
          code: { type: "string" },
          description: { type: "string" },
          count: { type: "integer" },
          unitCharges: { type: "array", items: { type: "number" } },
          dates: { type: "array", items: { type: "string" } }, // dates of service for this code, when determinable
        },
      },
    },
  },
};
