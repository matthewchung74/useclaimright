// Prints the check-back list from the feedback collection. See followups.js.
//
//   node functions/followups.mjs
//
// Uses application-default credentials (`gcloud auth application-default login`).
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { followUpList } from "./followups.js";

initializeApp({ projectId: "useclaimright" });
const snap = await getFirestore().collection("feedback").where("category", "==", "outcome").get();
const rows = followUpList(snap.docs.map((d) => {
  const v = d.data();
  return { uid: v.uid, email: v.email, auditId: v.auditId, message: v.message, createdAt: v.createdAt?.toDate?.() ?? new Date(0) };
}));

const day = (d) => d.toISOString().slice(0, 10);
const yes = rows.filter((r) => r.checkBack);
console.log(`OK to check back (${yes.length}) — email only these, and only about that audit:`);
for (const r of yes) console.log(`  ${day(r.at)}  ${r.email ?? "(no email)"}  audit ${r.auditId}  answered: ${r.answer ?? "—"}`);
const rest = rows.filter((r) => !r.checkBack);
console.log(`\nAnswered, no check-back (${rest.length}):`);
for (const r of rest) console.log(`  ${day(r.at)}  audit ${r.auditId}  answered: ${r.answer}`);
