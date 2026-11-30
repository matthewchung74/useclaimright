// Where the plan screen was opened from, and where each way out of it leads.
// Pure: no DOM, no globals — unit-tested in Node (functions/test/planentry.test.js).
//
// There is no first-run gate any more. The plan is offered from the upload page,
// the report and the bills page, and every exit returns to the one you came
// from. Coming from upload with a bill staged and landing on the home page
// would lose your place.

const BACK = {
  upload: "Not now — back to your bill",
  report: "Not now — back to your audit",
  bills: "Not now — back to your audits",
};
const known = (origin) => (origin in BACK ? origin : "bills");

export function planBackLabel(origin) {
  return BACK[known(origin)];
}

// "added" from the report goes home, not back to the report: that audit ran
// without the plan and is not re-run, so the plan card is the place that shows
// what just changed.
export function planReturnSection(origin, outcome) {
  const o = known(origin);
  if (outcome === "added" && o === "report") return "bills";
  return o;
}

// The server's rule, not the browser's: applyPlanGate (functions/plan.js)
// applies a plan only when BOTH dates were extracted, and infers nothing.
// planYearEndFrom's inferred end is right for the plan card's display, but a
// status row built on it would promise checks the server never runs.
const hasPlanYear = (s) => !!(s?.planYearStart && s?.planYearEnd);

// Plain text only; the caller sets textContent. `checking` is true only when
// a bill dated today would be checked: dated plan, and today inside its year.
export function uploadPlanStatus(structured, today) {
  if (!structured) {
    return {
      onFile: false, checking: false,
      text: "Your plan isn't added, so copays and your deductible aren't checked.",
      linkText: "Add your plan →",
    };
  }
  const name = structured.planName || "";
  const which = `Your plan on file${name ? ` (${name})` : ""}`;
  if (!hasPlanYear(structured)) {
    return {
      onFile: true, checking: false,
      text: `${which} doesn't state its plan year, so bills aren't checked against it.`,
      linkText: "Replace",
    };
  }
  const { planYearStart: start, planYearEnd: end } = structured;
  if (today > end) {
    return {
      onFile: true, checking: false,
      text: `${which} ended ${end}, so bills after that aren't checked against it.`,
      linkText: "Replace",
    };
  }
  if (today < start) {
    return {
      onFile: true, checking: false,
      text: `${which} starts ${start}, so bills before then aren't checked against it.`,
      linkText: "Change",
    };
  }
  return {
    onFile: true, checking: true,
    text: name ? `Also checking against your plan: ${name}` : "Also checking against your plan on file",
    linkText: "Change",
  };
}

// Which "not checked" sentence the report shows for reason no_plan:
// "add" (no plan on file), "no_period" (the plan states no plan year, so the
// server cannot apply it), or "ran_before" (the plan on file is dated, so the
// audit ran before it was added — the report → add plan → reopen path).
export function noPlanFooter(structured) {
  if (!structured) return "add";
  return hasPlanYear(structured) ? "ran_before" : "no_period";
}
