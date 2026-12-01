import { test } from "node:test";
import assert from "node:assert/strict";
import { followUpList } from "../followups.js";

// The alert email is capped at one per five minutes, and "Yes, check back" is
// usually tapped seconds after the answer — so the consent is the email most
// likely to be swallowed. The list of who may be emailed comes from the
// feedback notes themselves.

const note = (o) => ({ uid: "u1", email: "a@example.com", auditId: "a1", createdAt: new Date("2026-12-01T10:00:00Z"), ...o });

test("followUpList: an answer and its check-back are one row with consent", () => {
  const rows = followUpList([
    note({ message: "Was this right? yes" }),
    note({ message: "OK to check back: yes", createdAt: new Date("2026-12-01T10:00:09Z") }),
  ]);
  assert.deepEqual(rows, [{ uid: "u1", email: "a@example.com", auditId: "a1", answer: "yes", checkBack: true,
    at: new Date("2026-12-01T10:00:09Z") }]);
});

test("followUpList: an answer without a check-back is listed without consent", () => {
  const [row] = followUpList([note({ message: "Was this right? not sure" })]);
  assert.equal(row.answer, "not sure");
  assert.equal(row.checkBack, false);
});

test("followUpList: audits are kept apart, newest first, and other notes ignored", () => {
  const rows = followUpList([
    note({ auditId: "a1", message: "Was this right? no" }),
    note({ auditId: "a2", message: "Was this right? yes", createdAt: new Date("2026-12-02T10:00:00Z") }),
    note({ auditId: "a2", message: "OK to check back: yes", createdAt: new Date("2026-12-02T10:00:05Z") }),
    note({ auditId: "a3", message: "the button broke" }),
  ]);
  assert.deepEqual(rows.map((r) => [r.auditId, r.answer, r.checkBack]), [["a2", "yes", true], ["a1", "no", false]]);
});
