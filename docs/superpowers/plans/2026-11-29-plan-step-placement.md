# Plan step placement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the "Set up your plan" first-run gate, offer the plan from the upload page, the report and the bills page, and reword the plan screen so it describes the document instead of naming an acronym.

**Architecture:** The routing decisions that can be tested without a browser (back-link label, where to return, the upload-page status line) go into a new pure module, `web/js/planentry.js`. It is tested from `functions/test/` like `plan.js`. `app.js` keeps one module-level `planReturnTo` origin, set by `openOnboarding(origin)` and read by every exit from the plan flow. Copy and markup change in `web/app.html`, and the three in-app prompts change in `app.js`.

**Tech Stack:** Vanilla ES modules (no build), Firebase Web SDK from CDN, `node:test`, Playwright (`test/browser`).

**Spec:** `docs/superpowers/specs/2026-11-29-plan-step-placement-design.md` · mockup https://claude.ai/artifact/9Esq1rzRwbu5srv56qiMtj

## Global Constraints

- Sign-in always routes to `#bills`. Nothing reads or writes `localStorage["ucr-skip-onboarding"]` any more.
- Section id `onboarding` and element ids `skip-onboarding`, `dz-sbc`, `sbc-file`, `onboarding-error` keep their names. Many tests and docs use them, and renaming them is churn.
- Origins are exactly `"upload" | "report" | "bills"`. An unknown origin behaves as `"bills"`.
- The copy is fixed by the spec and the mockup. Use it verbatim (see each task).
- Out of scope, leave as they are:
  - the evidence label `SBC` on findings (`EVIDENCE_SOURCES`, `.xq .src`)
  - the tracker sourcing lines "… from your plan (SBC)" (asserted by `ui.test.js`)
  - the server error text in `functions/index.js`
  - the `not_an_sbc` classifier regex at `app.js:100`
- The working tree has unrelated uncommitted changes. Don't stage them:
  - `functions/**` (EOB total check)
  - `CLAUDE.md`
  - `functions/compare-models.mjs`
  - `test/browser/messages.test.js`

  Stage only the paths each task names. `web/app.html` and `web/js/app.js` already carry earlier, related plan-wording edits from this session; this work supersedes them, so committing them with it is fine.
- Commit only once the user has OK'd committing.

## Review Focus

1. **A bill is staged on the upload page, then the user opens the plan screen and presses "Start over" on the plan's review screen.** Today `back-to-upload` calls `resetState()`, which wipes the staged bill. In the plan flow it should go back to the plan screen with the bill intact. Pinned in Task 3.
2. **The plan on file has expired (plan year ended before today).** The upload status line must not claim "Also checking against your plan". Pinned in Task 1 (`uploadPlanStatus` expired case).
3. **The plan has no `planName`.** The status line must still read as a sentence and not show "undefined". Pinned in Task 1.
4. **Plan upload fails, or the plan is "already on file", when opened from upload.** The error shows on the plan screen (current behaviour, `sbcOrigin === "onboarding"`), and its back link still returns to the upload page with the bill staged. Pinned in Task 3's emulator walkthrough step.
5. **The "older plan year" confirm is cancelled.** It returns to the origin, not always `#bills`. Pinned in Task 1 (`planReturnSection(origin, "cancelled")`), wired in Task 3.

---

### Task 1: `planentry.js` — routing and status decisions

**Files:**
- Create: `web/js/planentry.js` (pure: no DOM, no CDN imports)
- Test: `functions/test/planentry.test.js`

**Interfaces:**
- Consumes: `planYearEndFrom(structured)` from `web/js/plan.js` (returns `{ end: "YYYY-MM-DD" | null, inferred: boolean }`)
- Produces:
  - `planBackLabel(origin: string) -> string`
  - `planReturnSection(origin: string, outcome: "added" | "cancelled") -> "upload" | "report" | "bills"`
  - `uploadPlanStatus(structured: object | null | undefined, today: "YYYY-MM-DD") -> { onFile: boolean, checking: boolean, text: string, linkText: string }` (`checking` = on file AND not expired)

- [ ] **Step 1: Write the failing tests** in `functions/test/planentry.test.js`, importing from `../../web/js/planentry.js`:

```js
test("back label names where you came from", () => {
  assert.equal(planBackLabel("upload"), "Not now — back to your bill");
  assert.equal(planBackLabel("report"), "Not now — back to your audit");
  assert.equal(planBackLabel("bills"), "Not now — back to your audits");
  assert.equal(planBackLabel("signin"), "Not now — back to your audits"); // unknown → bills
});

test("added: upload returns to upload, everything else to bills", () => {
  assert.equal(planReturnSection("upload", "added"), "upload");
  assert.equal(planReturnSection("report", "added"), "bills");
  assert.equal(planReturnSection("bills", "added"), "bills");
});

test("cancelled: every origin returns to itself", () => {
  assert.equal(planReturnSection("upload", "cancelled"), "upload");
  assert.equal(planReturnSection("report", "cancelled"), "report");
  assert.equal(planReturnSection("bills", "cancelled"), "bills");
  assert.equal(planReturnSection(undefined, "cancelled"), "bills");
});

test("status line: no plan", () => {
  assert.deepEqual(uploadPlanStatus(null, "2026-11-29"), {
    onFile: false, checking: false,
    text: "Your plan isn't added, so copays and your deductible aren't checked.",
    linkText: "Add your plan →",
  });
});

test("status line: plan on file and current", () => {
  const s = { planName: "Acme Silver PPO", planYear: { start: "2026-01-01", end: "2026-12-31" } };
  assert.deepEqual(uploadPlanStatus(s, "2026-11-29"),
    { onFile: true, checking: true, text: "Also checking against your plan: Acme Silver PPO", linkText: "Change" });
});

test("status line: plan without a name", () => {
  const s = { planYear: { start: "2026-01-01", end: "2026-12-31" } };
  assert.equal(uploadPlanStatus(s, "2026-11-29").text, "Also checking against your plan on file");
});

test("status line: expired plan does not claim to check", () => {
  const s = { planName: "Acme Silver PPO", planYear: { start: "2025-01-01", end: "2025-12-31" } };
  assert.deepEqual(uploadPlanStatus(s, "2026-11-29"), {
    onFile: true, checking: false,
    text: "Your plan on file (Acme Silver PPO) ended 2025-12-31, so bills after that aren't checked against it.",
    linkText: "Replace",
  });
});
```

Before writing the fixtures, check how `planYearEndFrom` reads the plan year in `web/js/plan.js:16`, and shape `s` to match. The field name above is illustrative; the asserted strings are not.

- [ ] **Step 2: Run and see it fail**

Run: `node --test functions/test/planentry.test.js`
Expected: FAIL, "Cannot find module …/web/js/planentry.js"

- [ ] **Step 3: Implement the three exports** in `web/js/planentry.js`.
  - Import `planYearEndFrom` from `./plan.js`.
  - "Expired" means `end && today > end`, the same rule `renderPlanCard` uses at `app.js:~2122`.
  - Return plain text only; the caller sets `textContent`.

- [ ] **Step 4: Run and see it pass**

Run: `node --test functions/test/planentry.test.js && npm --prefix functions test`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add web/js/planentry.js functions/test/planentry.test.js
git commit -m "Plan entry: one place decides the back label, the return screen and the upload status line"
```

---

### Task 2: Copy and markup

**Files:**
- Modify: `web/app.html:494-515` (`#onboarding`), `web/app.html:~655-667` (`#upload`: new status row, `no-eob-note`)
- Modify: `web/js/app.js` copy only, at:
  - `~590` (limit dialog)
  - `~1433` (report plan-note)
  - `~2108` (empty plan slot)
  - `~2144` (remove-plan confirm)
  - `~2203`, `~2206`, `~2250` (plan-flow labels)
  - `~2389` (tracker empty state)
- Modify: `DESIGN.md:55` (Plan card pattern wording)
- Test: `test/browser/ui.test.js`

**Interfaces:**
- Produces markup ids used by Task 3, inside `#upload`, placed after the `no-eob` checkbox label and before `#no-eob-note`:
  - `<div id="plan-status">` (boxed row, muted 13.5px, as in the mockup)
  - `<span id="plan-status-text">`
  - `<a id="plan-status-link" href="#">` (min-height 44px)
- Produces `<a id="plan-note-add" href="#">` inside `#plan-note` when the footer is the no-plan case.

- [ ] **Step 1: Write the failing test** in `ui.test.js`: `test("plan copy: the plan screen describes the document, and upload carries a status row", …)`. Use `showSection` and `page.evaluate`, then assert:
  - `#onboarding h1` text is `"Add your plan"`.
  - `#dz-sbc b` text is `"Your plan's benefits document"`.
  - `#dz-sbc .hint` contains `"lists your copays, deductible and out-of-pocket max"`.
  - `#onboarding details.explain` text contains each of: `"Summary of Benefits and Coverage (SBC)"`, `"Plan Document"`, `"Summary Plan Description"`, `"Evidence of Coverage"`, `"Benefits Booklet"`.
  - `#onboarding .lead` contains `"$60"` and `"$1,500"`.
  - `#upload #plan-status #plan-status-link` exists. `#plan-status` comes after `#no-eob` in document order (`compareDocumentPosition`).
  - `#no-eob-note` text does not match `/Your coverage/`.

  Also add `"plan-status-link"` to the `wired` list in `"app.js loads clean and binds every control it wires"`. That assertion goes green only after Task 3; expect it red until then.

- [ ] **Step 2: Run and see it fail**

Run: `npm --prefix test/browser run test:ui`
Expected: FAIL on the new test (old heading "Set up your plan")

- [ ] **Step 3: Rewrite `#onboarding`** with the spec's copy, verbatim:
  - **h1:** "Add your plan"
  - **lead:** "Your plan sets what you should pay — a `<span class="mono-money">$60</span>` specialist copay, a `<span class="mono-money">$1,500</span>` deductible. Add it once and every audit also checks the bill against those numbers."
  - **dropzone `<b>`:** "Your plan's benefits document"
  - **hint:** "The PDF that lists your copays, deductible and out-of-pocket max`<br>`Drop it here or click to choose · PDF or photo`<br>`Not a bill or an insurance letter (EOB)"
  - **summary:** "Which document is this, and where do I find it?"
  - **explainer body:** the spec's two paragraphs.
  - **video line:** keep it, retitled "Watch: what it is and where to find it".
  - **`#skip-onboarding`:** text "Not now — back to your audits". This is a default; Task 3 sets it per origin.

- [ ] **Step 4: Add the `#plan-status` row in `#upload`, and trim `#no-eob-note`**
  - Delete the clause "— and if your Summary of Benefits is on file (under “Your coverage” on the bills page), we'll also check the bill against your plan's promised copays and limits". The status row says this now.
  - Leave the row's text empty; Task 3 fills it.

- [ ] **Step 5: Change the app.js copy**
  - **`~1433` (no plan on file):** `Not checked against your plan's copays and deductible. <a href="#" id="plan-note-add">Add your plan →</a> future audits will be.` The other three reasons stay unchanged.
  - **`~2108` empty slot:** "No plan added — audits don't check copays or deductibles". The link text becomes "Add plan" (id `plan-add-now` unchanged).
  - **`~2389`:** "Nothing tracked yet. Add your plan above and any visit limits it lists — therapy visits, home health, and so on — get tracked here automatically."
  - **`~590`:** "Reading a Summary of Benefits" → "Reading a plan document".
  - **`~2144`:** `"Your SBC"` → `"Your plan"`.
  - **`~2203`:** tab label `"Plan (SBC)"` → `"Plan"`.
  - **`~2206`:** "Reading your plan document…"
  - **`~2250`:** "Reviewing your plan document — plan documents contain little personal info, but check anyway."

- [ ] **Step 6: Update `DESIGN.md:55`:** "Your SBC says $60 copay" → "Your plan says $60 copay".

- [ ] **Step 7: Run and see it pass**

Run: `npm --prefix test/browser run test:ui`
Expected:
- The new test passes.
- The phone tests (sideways scroll, 44px taps, boxed elements) pass with the new row.
- Only `"app.js loads clean…"` fails, on `plan-status-link` unbound.

- [ ] **Step 8: Commit**

```bash
git add web/app.html web/js/app.js DESIGN.md test/browser/ui.test.js
git commit -m "Describe the plan document by what is in it, and give the upload page a plan status row"
```

---

### Task 3: Routing — no gate, three ways in, return to origin

**Files:**
- Modify: `web/js/app.js`:
  - `show()` at `~29`
  - Reset account at `~369-371`
  - `enterApp` at `~484-489`
  - `openOnboarding` / skip handler at `~558-570`
  - `back-to-upload` at `~1158`
  - report footer wiring after `~1433`
  - `renderPlanCard` handlers at `~2111` and `~2168`
  - `runSbcExtraction` exits at `~2279-2286`
  - a new `renderUploadPlanStatus()`
- Modify: `docs/ANALYTICS.md:25,37` and `docs/TESTING.md` (`~259`, `~381`, `~747`, E7 `~964-1000`)
- Test: `test/browser/ui.test.js` (the `wired` assertion from Task 2), then a manual emulator walkthrough

**Interfaces:**
- Consumes: Task 1's `planBackLabel`, `planReturnSection` and `uploadPlanStatus`; Task 2's ids `plan-status`, `plan-status-text`, `plan-status-link` and `plan-note-add`.
- Produces:
  - a module-level `let planReturnTo = "bills"`
  - `openOnboarding(origin: "upload" | "report" | "bills")`
  - `show(id, params = {})`, which merges `params` into `stage_viewed`

- [ ] **Step 1: `show(id, params = {})`.** Change the call to `track("stage_viewed", { stage: id, ...params })`. Every existing caller is unchanged.

- [ ] **Step 2: `openOnboarding(origin)`.**
  - Set `planReturnTo = origin`.
  - Set `$("skip-onboarding").textContent = planBackLabel(origin)`.
  - Clear the error.
  - Call `show("onboarding", { origin })`.

- [ ] **Step 3: The skip handler.**
  - Delete the `localStorage.setItem` line.
  - Call `show(planReturnSection(planReturnTo, "cancelled"))`.

- [ ] **Step 4: `enterApp`.**
  - Replace the whole if/else gate (and its comment) with `show("bills")`.
  - Delete `localStorage.removeItem("ucr-skip-onboarding")` and its comment in Reset account.

- [ ] **Step 5: Entry points.**
  - `plan-add-now` and `plan-replace` already call `openOnboarding("bills")`; keep them.
  - After the plan-note `innerHTML` is set, wire `$("plan-note-add")` (when present) to `openOnboarding("report")`.
  - Wire `$("plan-status-link").onclick` once at module level to `openOnboarding("upload")`, with `preventDefault`.

- [ ] **Step 6: `renderUploadPlanStatus()`.**
  - Read `uploadPlanStatus(activePlan?.structured, todayISO())`.
  - Set `#plan-status-text` textContent, `#plan-status-link` textContent, and `#plan-status.classList.toggle("checking", checking)`. The ✓ is CSS only: `#plan-status.checking #plan-status-text::before{content:"✓ ";color:var(--good)}` in app.html's style block.
  - Call it from `show()` when `id === "upload"`, so it is always current, including after returning from the plan flow.

- [ ] **Step 7: Plan-flow exits in `runSbcExtraction`.**
  - On success, replace `show("bills")` + the `scrollIntoView` with:
    ```js
    const to = planReturnSection(planReturnTo, "added");
    show(to);
    if (to === "bills") $("plan-card").scrollIntoView({ behavior: "smooth" });
    ```
    Then `track("plan_added", { origin: planReturnTo })`.
  - On the `confirm_older` cancel, use `show(planReturnSection(planReturnTo, "cancelled"))` instead of `show("bills")`.

- [ ] **Step 8: "Start over" during the plan flow (Review Focus 1).**
  - In the `back-to-upload` handler: if `state.sbcFlow`, call `openOnboarding(planReturnTo)` and do not call `resetState()`. Otherwise keep the current behaviour.
  - The staged bill lives in `batchFiles`, which only `resetState()` clears.

- [ ] **Step 9: Run the automated suites**

Run: `npm --prefix test/browser run test:ui && npm --prefix functions test`
Expected: all pass, including `"app.js loads clean…"` with `plan-status-link` bound.

Run: `grep -n "ucr-skip-onboarding" web/js/app.js`
Expected: no output.

- [ ] **Step 10: Emulator walkthrough.** The emulators are already running at `http://localhost:5050/app`. Use a test account created in the Auth emulator, and record it in `docs/TESTING.md`'s test-account note rather than in chat.
  1. A new account lands on **Bills & coverage**, not the plan screen.
  2. **Start an audit.** The status row reads "Your plan isn't added, so copays and your deductible aren't checked. Add your plan →".
  3. Stage `test-fixtures/series/t2-bill.pdf`, then click **Add your plan →**. The back link reads "Not now — back to your bill". Click it: the upload page still lists `t2-bill.pdf`.
  4. **Add your plan →** again, drop `test-fixtures/fake-sbc.pdf`. On review, click **Start over**. You're back on the plan screen, and the bill is still staged when you go back.
  5. Drop `fake-sbc.pdf` again and confirm. You land on the upload page with `t2-bill.pdf` staged, and the row reads "✓ Also checking against your plan: Acme Silver PPO · Change".
  6. Drop `fake-sbc.pdf` from **Change**. You get "This plan is already on file." on the plan screen, and the back link returns to the bill.
  7. Run the audit. The report has no "Not checked against your plan" footer.
  8. ☰ → **Reset account**, then run one bill-only audit. The footer reads "Not checked against your plan's copays and deductible. Add your plan → future audits will be."
     - The link opens the plan screen with "Not now — back to your audit".
     - Back returns to the same report.

  Expected: every numbered check holds. Note any failure with the step number.

- [ ] **Step 11: Docs.**
  - **`docs/ANALYTICS.md`:**
    - `stage_viewed` params: add "`origin` (onboarding only): upload | report | bills".
    - `plan_added`: add `origin`.
  - **`docs/TESTING.md`:** rewrite the gate steps at `~259`, `~381` and `~747` to the new routing and copy.
  - **E7** ("Reset account returns you to onboarding"): it now returns you to **Bills & coverage**, and the `ucr-skip-onboarding` sentences go.
  - **Run log:** add a row for the walkthrough in Step 10.

- [ ] **Step 12: Commit**

```bash
git add web/js/app.js docs/ANALYTICS.md docs/TESTING.md
git commit -m "No plan gate after sign-in; add the plan from upload, report or bills and come back to where you were"
```

- [ ] **Step 13: Refresh the graph**

Run: `graphify update .`
Expected: completes without error.
