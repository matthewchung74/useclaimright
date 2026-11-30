import { GoogleGenAI } from "@google/genai";

import { findingsSchema } from "../schema.js";
import { plansSchema, PLANS_EXTRACT_INSTRUCTIONS, planTermsBlock } from "../plan.js";
import { withRetry } from "../retry.js";

const AUDIT_INSTRUCTIONS = `You are a medical billing auditor. You receive the text of a patient's
itemized medical bill and the matching insurance Explanation of Benefits (EOB), as printed —
including patient names, member and account numbers, and dates of birth. Never repeat a personal
identifier in a finding: quote the charge line, not the patient header. A person named identically
in the bill and the EOB is the same person, which is how a consolidated statement is attributed.

The EOB may be a CONSOLIDATED statement covering several claims, dates, providers, or family
members. Compare the bill only against the EOB claim lines that match its provider, service dates,
and codes; ignore unrelated claims. A bill service is not_in_eob only when no claim line anywhere
in the EOB corresponds to it. Accumulators still come from the EOB's stated totals.

Your job, in order:
1. Extract every charge line from the bill: code (CPT/HCPCS/revenue code if present), description,
   quantity, and amount. Build the occurrenceTable: one row per distinct code with its count and
   each unit charge observed.
2. Cross-check the bill against the EOB: billed vs allowed amounts, patient responsibility,
   services on the bill missing from the EOB, cost-sharing arithmetic.
   As part of this, fill eobTotalCheck with what the EOB prints — copy the figures, do not
   add them up; the sum is computed from these fields, not by you:
   - lineAmounts: the per-line PATIENT RESPONSIBILITY amounts ("your responsibility", "you
     owe", "member responsibility" — what the patient owes on each claim line). NOT the
     billed, allowed, or plan-paid columns.
   - statedTotal: the single total the EOB says the PATIENT owes for those same lines. NOT
     the total billed, allowed, or paid by the plan.
   - statedTotalQuote: the printed line that statedTotal appears on, verbatim.
   On a consolidated EOB, use the claim that matches this bill. Use [] / null / "" for
   anything not actually printed — never infer or reconstruct a figure.
   Do NOT report a finding for whether those lines add up to the stated total; that finding
   is written from eobTotalCheck.
3. Report findings using ONLY these types:
   - duplicate_charge: the same service billed more times than plausibly performed.
     A missing date of service is NOT evidence of duplication — many statements print
     none. Accommodation lines (room & board, nursery, ICU/NICU, observation, recovery)
     are billed once per day and legitimately repeat for as many days as the stay
     lasted; never flag them on repetition alone.
   - unbundling: services billed separately that standard coding bundles together
   - wrong_code: code and description clearly inconsistent
   - billed_vs_allowed_mismatch: patient billed above the EOB allowed/member-responsibility amount
   - not_in_eob: a billed service absent from the EOB
   - cost_share_error: deductible/copay/coinsurance math on an EOB line does not add up
     (e.g. a coinsurance percentage applied to the wrong amount) — not the lines-vs-total sum
   - charity_care_eligible: signals the provider is a nonprofit hospital (501r financial assistance may apply)

Also extract, verbatim from the documents (NEVER inferred or guessed):
- serviceDates: every distinct date of service ON THE BILL BEING AUDITED, ISO format YYYY-MM-DD.
  Statement/processing dates are NOT dates of service. When the EOB is a consolidated statement
  covering other claims, do NOT include dates that appear only on the EOB — this bill's dates only.
- provider: the billing provider or facility name.
- statementId: the identifier printed on the BILL that names this statement — "Account #",
  "Statement #", "Invoice #", "Bill #" or equivalent, copied exactly as printed including any
  prefix. This identifies the piece of paper, not the visit. Do NOT substitute the member ID,
  the MRN, the claim number, or a date. Empty string if the bill prints no such number.
- patientName: the person the BILL is for, exactly as printed. Take it from the patient
  field, never the guarantor, subscriber or responsible party — on a child's bill those
  name a parent. Empty string if the bill does not say.
- payerRemarks: remark or note lines mentioning benefit maximums, visit limits, coverage denials,
  or accumulator status — copied word-for-word. Empty array when none.
- accumulators (from the EOB): deductibleToDate, deductibleLimit, oopToDate, oopLimit,
  deductibleAppliedThisClaim. Each null unless the document states it as a number.
- occurrenceTable rows include dates: the dates of service for that specific code when determinable, else [].

Hard rules:
- Every finding MUST include verbatim evidence quotes from the bill and the EOB (use "" for the EOB
  quote only when the finding type is not_in_eob and nothing corresponds).
- amountAtStake is the dollar amount supported by the quoted lines. Never estimate beyond the documents.
- If you are not sure, use confidence "low" rather than omitting a real concern — but NEVER invent
  a line item, amount, or code that does not appear in the text.
- If the documents are unreadable or clearly not a bill/EOB, return an empty findings array and
  zeroed totals rather than guessing.`;

const BILL_ONLY_NOTE = `NOTE: No EOB was provided for this audit. Audit the BILL ALONE:
duplicate charges, unbundling, and code/description mismatches only. Do NOT invent
any EOB comparison — every eobQuote must be an empty string, finding types
billed_vs_allowed_mismatch / not_in_eob / cost_share_error must not appear, set
totals.eobAllowed and totals.patientResponsibility to 0, and set eobTotalCheck to
{ "lineAmounts": [], "statedTotal": null, "statedTotalQuote": "" }.`;

// Output is billed at five times input, and nothing bounded it. A transcription
// plus findings runs ~2k tokens; this is generous room above that, and a hard
// stop under a model that decides to think at length.
// Output is billed at five times input, so it needs a ceiling — but a flat one is
// the wrong shape, because what the model must WRITE scales with how many pages
// it had to READ. A document sent as images must be transcribed back; one sent as
// text need not be.
//
// A five-page scanned SBC overran a flat 8192 and failed with "produced more
// output than we can handle", so a photographed plan — every plan anyone scans —
// could not be extracted at all. The audit path has the same shape and allows up
// to MAX_PAGES (20) images under that same flat ceiling, so it was one long
// document away from the identical failure.
//
// A ceiling, not a budget: only a document that genuinely has that much printed
// on it ever reaches it. Verified 2026-08-31 against a 110dpi render of
// cms-2025.pdf, whose five pages yielded 15 verbatim cost-share rows.
const outputCeiling = (pageCount) => Math.min(65536, 8192 + 3072 * (pageCount || 0));

// A response cut off mid-JSON is not retryable. It fails schema validation, the
// retry sends the SAME oversized request, and a ceiling meant to cap cost
// doubles it instead. Detect the truncation and stop.
function assertComplete(response) {
  const reason = response?.candidates?.[0]?.finishReason;
  if (reason === "MAX_TOKENS") {
    const err = new Error("Model response hit the output ceiling and was truncated.");
    err.terminal = true;
    throw err;
  }
}

// Token counts as the API reports them. Null rather than 0 when absent, so a
// provider that reports nothing is distinguishable from a genuinely free call.
// Output includes thinking (thoughtsTokenCount): Google bills it at the output
// rate, and leaving it out made every recorded cost an undercount.
export const usageOf = (response) => {
  const m = response?.usageMetadata;
  const output = m?.candidatesTokenCount == null && m?.thoughtsTokenCount == null
    ? null : (m?.candidatesTokenCount ?? 0) + (m?.thoughtsTokenCount ?? 0);
  return { input: m?.promptTokenCount ?? null, output, total: m?.totalTokenCount ?? null };
};

const IMAGE_NOTE = `Some documents below are attached as page images instead of text. Read them.
For each one supplied as images, also return what you read: the bill's full text in billText
and the EOB's in eobText, verbatim, including headers and line items. Every evidence quote you
give must appear either in the text supplied to you or in the text you return.`;

const PATIENT_NOTE = `Return patientName as the person the BILL is for, and eobPatients as the
list of people the EOB's CLAIMS are for — one name per claim, however many there are. Read
eobPatients from the claim lines only, NOT from the subscriber or policyholder block: a family
statement names the subscriber once at the top and a different patient on each claim, and those
are not the same question. If the EOB is for one person, eobPatients has one entry. If no EOB was
supplied, return an empty array.`;

// Each document arrives as text or as page images, and the two combine freely —
// a photographed bill against a downloaded EOB is an ordinary upload.
//
// This used to branch once for the whole request: if ANYTHING was an image, the
// text branch was skipped and every text document was silently dropped. A
// photographed bill with a text EOB therefore reached the model with no EOB at
// all, which it correctly reported as "missing from the EOB" — inflating
// "worth disputing" by the whole bill, with no error anywhere. Found by running
// S1 on production 2026-08-25.
//
// Exported for tests: the assembly is the part worth checking, not the API call.
export function buildAuditParts(bill, eob, instructions) {
  const parts = [{ text: instructions }];
  const addDoc = (label, doc) => {
    const images = doc?.images || [];
    if (images.length) {
      parts.push({ text: `\n===== ${label} — ${images.length} page image(s) follow =====` });
      for (const data of images) parts.push({ inlineData: { mimeType: "image/jpeg", data } });
    } else if (doc?.text?.trim()) {
      parts.push({ text: `\n===== ${label} =====\n${doc.text}` });
    }
  };
  addDoc("ITEMIZED BILL", bill);
  addDoc("EOB", eob);
  return parts;
}

// Which Google endpoint the same model is reached through.
//
// The Gemini DEVELOPER API (an AI Studio key) and VERTEX AI serve the same
// models but sit under different terms. The developer API's data handling turns
// on whether billing is enabled on the key's project — and that project is not
// this one, so a promise the app makes to members ("not used for training")
// rests on a billing toggle in a project nobody looks at. Vertex authenticates
// as this function's own service account, is covered by Google Cloud's HIPAA
// BAA, and makes the data terms contractual rather than incidental.
//
// Defaults to vertex; "developer" rolls back to the AI Studio key.
function makeClient({ apiKey, backend, project, location }) {
  if (backend === "vertex") {
    // No API key: Application Default Credentials, i.e. the runtime service
    // account. GOOGLE_CLOUD_PROJECT is set for us in the Functions runtime.
    return new GoogleGenAI({
      vertexai: true,
      project: project || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT,
      location: location || "global",
    });
  }
  return new GoogleGenAI({ apiKey });
}

// How hard the model thinks before answering ("minimal" | "low" | "medium" |
// "high"). Unset leaves the model's own default, which differs by model:
// gemini-4-hydrogen is reported to default to high. Thinking is billed as output.
export const thinkingConfig = (level) => (level ? { thinkingConfig: { thinkingLevel: level.toUpperCase() } } : {});

// Provider adapter contract: runAudit(bill, eob, opts)
//   -> { data: validated-shape object, usage: {input, output, total} }.
// Swapping providers means adding a sibling file with the same signature.
// The whole instruction text for one audit call. `retryNote` is the schema
// validator's complaint on a second attempt. It goes HERE, never into a
// document: appended to the EOB's text it turned a bill-only audit into one
// with an "EOB" holding only that note, and dropped BILL_ONLY_NOTE with it.
export function auditInstructions(bill, eob, planDigest = null, retryNote = "") {
  const billImages = bill.images || [];
  const eobImages = eob.images || [];
  let instructions = AUDIT_INSTRUCTIONS + (planDigest ? planTermsBlock(planDigest) : "");
  if (!eob.text?.trim() && !eobImages.length) instructions += `\n\n${BILL_ONLY_NOTE}`;
  if (billImages.length || eobImages.length) instructions += `\n\n${IMAGE_NOTE}`;
  instructions += `\n\n${PATIENT_NOTE}`;
  if (retryNote) instructions += `\n\nSYSTEM NOTE: ${retryNote}. Return valid JSON matching the schema exactly.`;
  return instructions;
}

export async function runAudit(bill, eob, opts, planDigest = null) {
  const { modelId } = opts;
  const ai = makeClient(opts);
  const billImages = bill.images || [];
  const eobImages = eob.images || [];

  const instructions = auditInstructions(bill, eob, planDigest, opts.retryNote);
  const parts = buildAuditParts(bill, eob, instructions);

  const response = await withRetry("audit", () => ai.models.generateContent({
    model: modelId,
    contents: [{ role: "user", parts }],
    config: {
      temperature: 0,
      maxOutputTokens: outputCeiling(billImages.length + eobImages.length),
      responseMimeType: "application/json",
      responseJsonSchema: findingsSchema,
      ...thinkingConfig(opts.thinkingLevel),
    },
  }));
  assertComplete(response);
  return { data: JSON.parse(response.text), usage: usageOf(response) };
}

export async function runPlanExtract(sbc, opts) {
  const { modelId } = opts;
  const ai = makeClient(opts);
  const images = sbc.images || [];
  const parts = images.length
    ? [
        { text: `${PLANS_EXTRACT_INSTRUCTIONS}\n\nThe plan document is attached as ${images.length} page image(s). Read them, and return the text you read in sourceText.` },
        ...images.map((data) => ({ inlineData: { mimeType: "image/jpeg", data } })),
      ]
    : [{ text: `${PLANS_EXTRACT_INSTRUCTIONS}\n\n===== PLAN DOCUMENT =====\n${sbc.text}` }];

  const response = await withRetry("plan", () => ai.models.generateContent({
    model: modelId,
    contents: [{ role: "user", parts }],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: plansSchema,
      temperature: 0,
      maxOutputTokens: outputCeiling(images.length),
      ...thinkingConfig(opts.thinkingLevel),
    },
  }));
  assertComplete(response);
  return { data: JSON.parse(response.text), usage: usageOf(response) };
}
