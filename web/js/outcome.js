// The "Was this right?" card under a report, and its opt-in "check back".
//
// The bar for this being worth more time is three people who benefited. Someone
// reached by hand can be followed up where they were found; a stranger who found
// the app alone cannot — their sign-in email is for sign-in, and nobody who just
// uploaded a medical bill should get an email they did not ask for. So the
// report asks. Answers go out as feedback notes (category "outcome"). The alert
// email says one arrived; the list of who may be emailed is
// `node functions/followups.mjs`, because the alert sends at most one email per
// five minutes and the check-back is usually tapped seconds after the answer.
// No DOM here: functions/test imports it.

export const OUTCOME_ANSWERS = ["yes", "not_sure", "no"];
export const CHECKBACK_MESSAGE = "OK to check back: yes";
export const ANSWERED_KEY = "ucr-outcome-answered";
const KEEP = 200;

export function outcomeMessage(answer) {
  if (!OUTCOME_ANSWERS.includes(answer)) throw new Error(`unknown outcome answer: ${answer}`);
  return `Was this right? ${answer.replace("_", " ")}`;
}

// Read from localStorage, so anything at all may be there.
export function answeredIds(raw) {
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.every((x) => typeof x === "string") ? list : [];
  } catch {
    return [];
  }
}

export function withAnswered(raw, id) {
  const list = answeredIds(raw).filter((x) => x !== id);
  list.push(id);
  return JSON.stringify(list.slice(-KEEP));
}

// No audit id means the sample, or nothing to tie an answer to. No findings
// means "Was this right?" has nothing to point at.
export function shouldAskOutcome({ findingsCount, auditId, sample, answered }) {
  return findingsCount > 0 && !!auditId && !sample && !answered.includes(auditId);
}
