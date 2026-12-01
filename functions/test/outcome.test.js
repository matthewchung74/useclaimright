import { test } from "node:test";
import assert from "node:assert/strict";
import { outcomeMessage, CHECKBACK_MESSAGE, answeredIds, withAnswered, shouldAskOutcome, OUTCOME_ANSWERS } from "../../web/js/outcome.js";

// The "Was this right?" card under a report. Its answers are how a stranger who
// found the app alone can tell us a finding was real — and the only way we may
// email them later. See docs/superpowers/specs/2026-12-01-check-back-design.md.

test("outcomeMessage: fixed strings for each answer", () => {
  assert.deepEqual(OUTCOME_ANSWERS.map(outcomeMessage),
    ["Was this right? yes", "Was this right? not sure", "Was this right? no"]);
  assert.equal(CHECKBACK_MESSAGE, "OK to check back: yes");
  assert.throws(() => outcomeMessage("maybe"));
});

test("shouldAskOutcome: only a real audit with findings, not yet answered", () => {
  const base = { findingsCount: 2, auditId: "a1", sample: false, answered: [] };
  assert.equal(shouldAskOutcome(base), true);
  assert.equal(shouldAskOutcome({ ...base, findingsCount: 0 }), false);
  assert.equal(shouldAskOutcome({ ...base, auditId: null }), false);
  assert.equal(shouldAskOutcome({ ...base, sample: true }), false);
  assert.equal(shouldAskOutcome({ ...base, answered: ["a1"] }), false);
});

test("answeredIds: bad JSON or non-array is empty", () => {
  for (const raw of [null, "", "{", "{}", "[1,2]", '"a1"']) assert.deepEqual(answeredIds(raw), []);
  assert.deepEqual(answeredIds('["a1"]'), ["a1"]);
});

test("withAnswered: appends once, keeps the last 200", () => {
  assert.deepEqual(JSON.parse(withAnswered(withAnswered(null, "a1"), "a1")), ["a1"]);
  let raw = null;
  for (let i = 0; i < 205; i++) raw = withAnswered(raw, `a${i}`);
  const list = JSON.parse(raw);
  assert.equal(list.length, 200);
  assert.equal(list[0], "a5");
  assert.equal(list.at(-1), "a204");
});
