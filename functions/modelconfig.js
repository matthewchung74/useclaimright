// The production model, in one place: analyze/extractPlan (index.js) and the
// model gate (compare-models.mjs) must test and run the same thing.
//
// gemini-3.6-flash passed its Vertex retirement date (2026-11-19) and doubles in
// price on 2027-01-01. gemini-4-hydrogen at low thinking passed every
// compare-models.mjs case on 2026-11-30; gemini-3.8-flash, Google's named
// replacement, truncated 3 of 16. Roll back with MODEL_ID=gemini-3.6-flash and
// THINKING_LEVEL= (empty: send no thinking setting).
export const MODEL_ID = process.env.MODEL_ID || "gemini-4-hydrogen";
// Hydrogen defaults to high thinking, which is billed as output and was ~45%
// slower with no accuracy gain on the test documents.
export const THINKING_LEVEL = process.env.THINKING_LEVEL ?? "low";
