// Who answered "Was this right?", and who said we may check back.
//
// The FEEDBACK_RECEIVED alert is capped at one email per five minutes
// (docs/ALERTS.md), and "Yes, check back" is usually tapped seconds after the
// answer — so the consent is the email most likely never to arrive. This list,
// built from the stored notes, is the record of who may be emailed. Read it with
//   node functions/followups.mjs
// Only rows with checkBack: true may be emailed, and only about that audit.

const ANSWER = /^Was this right\? (yes|not sure|no)$/;
const CHECKBACK = "OK to check back: yes";

export function followUpList(notes) {
  const rows = new Map();
  for (const n of notes) {
    const answer = ANSWER.exec(n.message)?.[1];
    if (!answer && n.message !== CHECKBACK) continue;
    const key = `${n.uid}|${n.auditId}`;
    const row = rows.get(key) ?? { uid: n.uid, email: n.email, auditId: n.auditId, answer: null, checkBack: false, at: n.createdAt };
    if (answer) row.answer = answer;
    if (n.message === CHECKBACK) row.checkBack = true;
    if (n.createdAt > row.at) row.at = n.createdAt;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}
