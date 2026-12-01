# Check Back Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Was this right?" card under a report with findings, then an opt-in "check back" ask, both sent as `outcome` feedback notes.

**Architecture:** Pure rules (when to ask, message strings, the answered-audits list) live in a new DOM-free `web/js/outcome.js`, unit-tested from `functions/test/`. `app.js` wires the card to the existing `sendFeedback` → `submitFeedback` path, whose `FEEDBACK_RECEIVED` alert already emails each note with the sign-in address. The browser test drives the real card with `submitFeedback` intercepted.

**Tech Stack:** Vanilla ES modules, Firebase callable, node:test, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-check-back-design.md`

## Global Constraints

- Messages are fixed strings: `Was this right? yes`, `Was this right? not sure`, `Was this right? no`, `OK to check back: yes`.
- Screens: `report:outcome` and `report:checkback`. Category: `outcome`.
- Analytics: `outcome_answered` { answer: `yes` | `not_sure` | `no` } and `checkback_ok` (no params). Nothing derived from a document.
- Card shows only when the audit has ≥1 finding, has an audit id (the sample sets `lastAuditId = null`), is not `?sample=1`, and is not in the answered list.
- `no-print`; body font; `btn sm` / `btn ghost sm`; no highlighter (DESIGN.md: highlighter is for found money only).
- "No thanks" sends nothing.
- Do not commit `CLAUDE.md` (uncommitted, unrelated).

## Review Focus

1. A failed send (offline, rate limit at 20/day) must keep the buttons and show the error in the card, not advance to the check-back step. → Task 3 test "outcome: a failed send keeps the buttons and says why".
2. Opening a second report after answering the first must show a fresh step 1 for the second, not the first's "Thanks" state. → Task 3: renderReport resets the card. No browser test can call renderReport without signing in, so the reviewer checks the reset code directly.
3. Corrupt or foreign localStorage value must not break the report. → Task 2 test "answeredIds: bad JSON or non-array is empty".
4. Answered list must not grow forever. → Task 2 test "withAnswered keeps the last 200".
5. Print/PDF of a report must not include the card. → `no-print` class; asserted in Task 3's tap test (`classList.contains("no-print")`).

---

### Task 1: Feedback accepts `outcome`

**Files:**
- Modify: `functions/feedback.js:7,15`
- Test: `functions/test/feedback.test.js`

- [ ] **Step 1: Write the failing test**

```js
test("validateFeedback: accepts an outcome answer tied to its audit", () => {
  const r = validateFeedback({ message: "Was this right? yes", category: "outcome", screen: "report:outcome", auditId: "a1" });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.value.category, "outcome");
});
```

- [ ] **Step 2: Run** `node --test functions/test/feedback.test.js` — Expected: FAIL, "category must be …".
- [ ] **Step 3:** Add `"outcome"` to `FEEDBACK_CATEGORIES`; error text becomes `category must be question, bug, idea, other, or outcome`. Check `messages.test.js` / the HttpsError classification test still pass if they quote that string.
- [ ] **Step 4: Run** `npm --prefix functions test` — Expected: all pass.
- [ ] **Step 5: Commit** `functions/feedback.js functions/test/feedback.test.js` — "Feedback accepts an outcome note".

### Task 2: `web/js/outcome.js` pure rules

**Files:**
- Create: `web/js/outcome.js`
- Test: `functions/test/outcome.test.js`

**Interfaces — Produces:**
- `OUTCOME_ANSWERS: ["yes", "not_sure", "no"]`
- `outcomeMessage(answer: string): string` — `"Was this right? " + answer.replace("_", " ")`; throws on an answer not in the list.
- `CHECKBACK_MESSAGE = "OK to check back: yes"`
- `answeredIds(raw: string | null): string[]` — parse JSON; anything not an array of strings → `[]`.
- `withAnswered(raw: string | null, id: string): string` — JSON of the list with `id` appended once, last 200 kept.
- `shouldAskOutcome({ findingsCount: number, auditId: string|null, sample: boolean, answered: string[] }): boolean`
- `ANSWERED_KEY = "ucr-outcome-answered"`

- [ ] **Step 1: Write the failing tests**

```js
import { outcomeMessage, CHECKBACK_MESSAGE, answeredIds, withAnswered, shouldAskOutcome, OUTCOME_ANSWERS } from "../../web/js/outcome.js";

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
```

- [ ] **Step 2: Run** `node --test functions/test/outcome.test.js` — Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `web/js/outcome.js` with the Interfaces above. No DOM, no CDN imports (Node imports it).
- [ ] **Step 4: Run** `npm --prefix functions test` — Expected: all pass.
- [ ] **Step 5: Commit** `web/js/outcome.js functions/test/outcome.test.js` — "Outcome rules: when to ask, what is sent, which audits were answered".

### Task 3: The card on the report

**Files:**
- Modify: `web/app.html` — card `#outcome-card` (`class="card no-print"`) directly after the report card, before `#report-error`; CSS in the page `<style>`.
- Modify: `web/js/app.js` — import outcome.js; `sendFeedback` gains optional `auditId` (default unchanged); `renderReport` resets + shows/hides the card; handlers.
- Test: `test/browser/ui.test.js`

**Interfaces — Consumes:** Task 2's exports.

Markup (copy from the spec, exact):
- Step 1 `.outcome-ask`: heading "Was this right?", sub "Tell us if these findings matched what you found.", buttons `data-answer="yes|not_sure|no"` labelled "Yes", "Not sure", "No", a `.outcome-status` line.
- Step 2 `.outcome-thanks` (hidden): "✓ Thanks — that helps.", "Can we check back in a few weeks to see if your bill got fixed? We'll email <span class="ask-email"></span> once, about this bill.", button `#outcome-checkback` "Yes, check back", link `#outcome-nothanks` "No thanks", a `.outcome-status` line.
- Step 3 after check-back: replace step 2 text with "We'll check back with you." (no buttons).

Behaviour:
- `renderReport`: `card.dataset.auditId = lastAuditId ?? ""`; show step 1, hide step 2, clear status, enable buttons; `card.hidden = !shouldAskOutcome({ findingsCount: findings.length, auditId: lastAuditId, sample: sampleMode(), answered: answeredIds(localStorage.getItem(ANSWERED_KEY)) })`.
- Answer tap: disable the three buttons, `sendFeedback({ message: outcomeMessage(a), category: "outcome", screen: "report:outcome", auditId: card.dataset.auditId })`. On error: status shows it, buttons re-enabled, stay on step 1. On success: write `withAnswered(...)` to localStorage, `track("outcome_answered", { answer: a })`, show step 2.
- "Yes, check back": send `CHECKBACK_MESSAGE`, screen `report:checkback`, same auditId; on success `track("checkback_ok")` and show step 3; on error status + re-enable.
- "No thanks": `card.hidden = true`, sends nothing.

- [ ] **Step 1: Write the failing tests** in `ui.test.js`. Intercept the callable with `page.route("**/submitFeedback", …)`, recording `JSON.parse(route.request().postData()).data` and fulfilling `{"result":{"ok":true}}` (or status 500 + `{"error":{"status":"INTERNAL","message":"x"}}` for the failure test). Make the card visible the way the tests reach other sections: `showSection("report")`, then in-page set `#outcome-card` `hidden=false`, `dataset.auditId="a1"`, clear `ucr-outcome-answered`.
  - "outcome: Yes sends an outcome note for this audit, then offers the check-back" — after clicking Yes: one request `{ category: "outcome", message: "Was this right? yes", screen: "report:outcome", auditId: "a1" }`; `.outcome-thanks` visible; localStorage `ucr-outcome-answered` includes `"a1"`; card has class `no-print`.
  - "outcome: Yes, check back sends the second note; No thanks sends nothing" — check-back click adds `{ category: "outcome", message: "OK to check back: yes", screen: "report:checkback", auditId: "a1" }`; on a fresh card, Not sure → No thanks: exactly one request total for that card and the card is hidden.
  - "outcome: a failed send keeps the buttons and says why" — 500 route: `.outcome-ask` still visible, buttons enabled, `.outcome-status` non-empty, localStorage unchanged.
  - The sample: extend the existing `sample:` test to assert `#outcome-card` is hidden on `/app?sample=1` (findings present, auditId null).
- [ ] **Step 2: Run** `npm --prefix test/browser run test:ui` — Expected: the new tests FAIL (no `#outcome-card`).
- [ ] **Step 3:** Implement markup, CSS and wiring as above. Read DESIGN.md first.
- [ ] **Step 4: Run** `npm --prefix test/browser run test:ui` — Expected: all pass. Then `npm --prefix test/browser run test:drift` — Expected: FAIL only on ANALYTICS.md missing `outcome_answered` / `checkback_ok` (fixed in Task 4).
- [ ] **Step 5: Commit** `web/app.html web/js/app.js test/browser/ui.test.js` — "Report asks whether its findings were right, and whether we can check back".

### Task 4: Privacy page and docs

**Files:** `web/privacy.html`, `docs/ANALYTICS.md`, `docs/TESTING.md`

- [ ] **Step 1:** Privacy: after the "We never sell…" paragraph add: `We email you about a bill only if you tap “Yes, check back” under that bill's report, and only about that bill. Your answer and your email address are kept with your other feedback.` Bump "Last updated" to December 1, 2026.
- [ ] **Step 2:** ANALYTICS.md funnel table: rows for `outcome_answered` (fires on a successful answer; `answer`: yes | not_sure | no) and `checkback_ok` (fires when the check-back note is sent; —).
- [ ] **Step 3:** TESTING.md F1: add a step — on a report with findings, tap **Yes** → an alert email with category `outcome`, "Was this right? yes", the audit id and your address; tap **Yes, check back** → a second email "OK to check back: yes". Note the browser-test names that cover the rest. Add `outcome` to the category list wherever F1 names categories.
- [ ] **Step 4: Run** `npm --prefix functions test && npm --prefix test/browser test` — Expected: all pass.
- [ ] **Step 5: Commit** the three files — "Privacy page and docs: the check-back opt-in".
- [ ] **Step 6:** `graphify update .`
