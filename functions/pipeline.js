// Everything between the model's answer and what a member sees, in order.
//
// Pure: no Firestore, no logging, no model. analyze (index.js) calls it and logs
// from what it returns; compare-models.mjs calls it too, so a model comparison
// measures the audit members get rather than a copy of it that can drift.
//
// Order matters, and each step says why it sits where it does:
//   1. plan gate         — plan findings only when a dated plan covers the bill
//   2. bill-only         — no EOB uploaded, so no EOB-comparison findings
//   3. reconcile         — an amount can be repaired before the evidence check
//   4. EOB total         — the lines-vs-total addition, done here from what the
//                          model read; its quote is verified in step 5
//   5. evidence          — every quote must be in the document it cites
//   6. headline total    — computed from the findings that survived, never asserted
import { applyPlanGate } from "./plan.js";
import { computeAtStake, verifyEvidence, reconcileStatedAmounts, applyEobTotalCheck, dropEobFindingsWithoutEob } from "./schema.js";

export function finishAudit(raw, { billDoc, eobDoc, planStructured = null, planDigest = null }) {
  const gated = applyPlanGate(raw, planStructured);
  let result = gated.result;

  // What the member actually uploaded, which is NOT the same as what we hold
  // text for. billText/eobText are optional in the schema, so a PDF the model
  // declines to echo back leaves us with no text for a document that very much
  // exists — and dropping its findings would zero out a real audit.
  const supplied = {
    bill: !!(billDoc.text.trim() || billDoc.images.length),
    eob: !!(eobDoc.text.trim() || eobDoc.images.length),
    sbc: !!planDigest,
  };
  // Verify against whatever text we actually have. For a scanned document that
  // is the model's own transcription: weaker than independent ground truth, but
  // it still catches a quote the model did not read anywhere. With no EOB
  // uploaded there is no EOB text, whatever the model returned as eobText.
  const billSource = billDoc.text.trim() || result.billText || "";
  const eobSource = supplied.eob ? (eobDoc.text.trim() || result.eobText || "") : "";

  const billOnly = dropEobFindingsWithoutEob(result, supplied.eob);
  result = billOnly.result;

  const reconciled = reconcileStatedAmounts(result);
  result = reconciled.result;

  const totalCheck = applyEobTotalCheck(result, { eob: eobSource, supplied: supplied.eob });
  result = totalCheck.result;

  const verified = verifyEvidence(result, { bill: billSource, eob: eobSource, sbc: planDigest, supplied });
  result = verified.result;

  result = { ...result, totals: { ...result.totals, totalAtStake: computeAtStake(result.findings, result.totals?.billed) } };

  return {
    result, planApplied: gated.planApplied, planReason: gated.planReason,
    supplied, billSource, eobSource,
    billOnlyDropped: billOnly.dropped, corrected: reconciled.corrected, totalCheck, verified,
  };
}
