import { test } from "node:test";
import assert from "node:assert/strict";
import { planBackLabel, planReturnSection, uploadPlanStatus, noPlanFooter } from "../../web/js/planentry.js";

// The plan screen is reached from three places, and every way out of it has to
// go back to the one you came from. Coming from the upload page with a bill
// staged and being dropped on the home page loses the bill's place.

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
  const s = { planName: "Acme Silver PPO", planYearStart: "2026-01-01", planYearEnd: "2026-12-31" };
  assert.deepEqual(uploadPlanStatus(s, "2026-11-29"),
    { onFile: true, checking: true, text: "Also checking against your plan: Acme Silver PPO", linkText: "Change" });
});

test("status line: plan without a name", () => {
  const s = { planYearStart: "2026-01-01", planYearEnd: "2026-12-31" };
  assert.equal(uploadPlanStatus(s, "2026-11-29").text, "Also checking against your plan on file");
});

// A plan whose year has ended checks nothing a new bill is likely to be for, so
// the line must not say it does.
// The server applies a plan only when BOTH plan-year dates were extracted
// (functions/plan.js applyPlanGate) and infers nothing. Booklets rarely print
// a plan year, so "Also checking" for one would be a promise every audit breaks.
test("status line: a plan with no plan year does not claim to check", () => {
  for (const s of [{ planName: "UMR Booklet" }, { planName: "UMR Booklet", planYearStart: "2026-01-01", planYearEnd: null }]) {
    assert.deepEqual(uploadPlanStatus(s, "2026-11-29"), {
      onFile: true, checking: false,
      text: "Your plan on file (UMR Booklet) doesn't state its plan year, so bills aren't checked against it.",
      linkText: "Replace",
    });
  }
});

test("status line: a plan whose year has not started does not claim to check", () => {
  const s = { planName: "Acme Silver PPO", planYearStart: "2027-01-01", planYearEnd: "2027-12-31" };
  assert.deepEqual(uploadPlanStatus(s, "2026-11-29"), {
    onFile: true, checking: false,
    text: "Your plan on file (Acme Silver PPO) starts 2027-01-01, so bills before then aren't checked against it.",
    linkText: "Change",
  });
});

// The report's "not checked" footer for reason no_plan. An audit run before a
// dated plan was added must not blame the plan: "does not state a coverage
// period" was what it said, about a plan that states one.
test("no-plan footer: which sentence", () => {
  assert.equal(noPlanFooter(null), "add");
  assert.equal(noPlanFooter({ planName: "UMR Booklet", planYearStart: "2026-01-01" }), "no_period");
  assert.equal(noPlanFooter({ planName: "Acme", planYearStart: "2026-01-01", planYearEnd: "2026-12-31" }), "ran_before");
});

test("status line: expired plan does not claim to check", () => {
  const s = { planName: "Acme Silver PPO", planYearStart: "2025-01-01", planYearEnd: "2025-12-31" };
  assert.deepEqual(uploadPlanStatus(s, "2026-11-29"), {
    onFile: true, checking: false,
    text: "Your plan on file (Acme Silver PPO) ended 2025-12-31, so bills after that aren't checked against it.",
    linkText: "Replace",
  });
});
