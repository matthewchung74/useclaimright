// Where the plan screen was opened from, and where each way out of it leads.
// Pure: no DOM, no globals — unit-tested in Node (functions/test/planentry.test.js).
//
// There is no first-run gate any more. The plan is offered from the upload page,
// the report and the bills page, and every exit returns to the one you came
// from. Coming from upload with a bill staged and landing on the home page
// would lose your place.
import { planYearEndFrom } from "./plan.js";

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

// Plain text only; the caller sets textContent. `checking` is false for an
// expired plan, because a new bill is almost certainly outside its year.
export function uploadPlanStatus(structured, today) {
  if (!structured) {
    return {
      onFile: false, checking: false,
      text: "Your plan isn't added, so copays and your deductible aren't checked.",
      linkText: "Add your plan →",
    };
  }
  const name = structured.planName || "";
  const { end } = planYearEndFrom(structured);
  if (end && today > end) {
    return {
      onFile: true, checking: false,
      text: `Your plan on file${name ? ` (${name})` : ""} ended ${end}, so bills after that aren't checked against it.`,
      linkText: "Replace",
    };
  }
  return {
    onFile: true, checking: true,
    text: name ? `Also checking against your plan: ${name}` : "Also checking against your plan on file",
    linkText: "Change",
  };
}
