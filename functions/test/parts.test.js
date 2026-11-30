import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAuditParts, usageOf, thinkingConfig, auditInstructions } from "../providers/gemini.js";

const INS = "INSTRUCTIONS";
const texts = (parts) => parts.filter((p) => p.text).map((p) => p.text).join("\n");
const imageCount = (parts) => parts.filter((p) => p.inlineData).length;

test("both documents as text: each appears once, under its own heading", () => {
  const p = buildAuditParts({ text: "BILL LINES", images: [] }, { text: "EOB LINES", images: [] }, INS);
  assert.match(texts(p), /ITEMIZED BILL[\s\S]*BILL LINES/);
  assert.match(texts(p), /===== EOB =====[\s\S]*EOB LINES/);
  assert.equal(imageCount(p), 0);
});

test("REGRESSION: a scanned bill must not silently drop a text EOB", () => {
  // The whole request used to branch on "is anything an image", so one image
  // discarded every text document. A photographed bill reached the model with
  // no EOB at all, which it reported as "missing from the EOB" — inflating
  // worth-disputing by the entire bill, with no error shown anywhere.
  const p = buildAuditParts({ text: "", images: ["AAAA"] }, { text: "EOB LINES", images: [] }, INS);
  assert.equal(imageCount(p), 1, "the bill image must be sent");
  assert.match(texts(p), /EOB LINES/, "the EOB text must NOT be dropped");
});

test("the mirror case: a text bill with a scanned EOB", () => {
  const p = buildAuditParts({ text: "BILL LINES", images: [] }, { text: "", images: ["BBBB", "CCCC"] }, INS);
  assert.match(texts(p), /BILL LINES/);
  assert.equal(imageCount(p), 2);
});

test("both scanned: images are ordered bill first, then EOB", () => {
  const p = buildAuditParts({ text: "", images: ["BILL1"] }, { text: "", images: ["EOB1", "EOB2"] }, INS);
  const order = p.filter((x) => x.inlineData).map((x) => x.inlineData.data);
  assert.deepEqual(order, ["BILL1", "EOB1", "EOB2"], "order is how the model tells them apart");
});

test("bill-only: no EOB heading is emitted at all", () => {
  const p = buildAuditParts({ text: "BILL LINES", images: [] }, { text: "", images: [] }, INS);
  assert.match(texts(p), /BILL LINES/);
  assert.doesNotMatch(texts(p), /===== EOB/, "an empty EOB must not appear as a heading with nothing under it");
});

test("a document with BOTH text and images sends the images", () => {
  // extract.js never produces this, but the contract should be unambiguous
  // rather than silently sending both and confusing the model.
  const p = buildAuditParts({ text: "SOME TEXT", images: ["IMG"] }, { text: "", images: [] }, INS);
  assert.equal(imageCount(p), 1);
  assert.doesNotMatch(texts(p), /SOME TEXT/);
});

test("instructions lead, so the model reads them before any document", () => {
  const p = buildAuditParts({ text: "B", images: [] }, { text: "E", images: [] }, INS);
  assert.equal(p[0].text, INS);
});

// Thinking is billed as output. usageOf used to report candidatesTokenCount
// alone, so every recorded cost left out the thinking the call was charged for.
test("usageOf: output counts thinking tokens, because Google bills them as output", () => {
  const u = usageOf({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 200, totalTokenCount: 350 } });
  assert.deepEqual(u, { input: 100, output: 250, total: 350 });
});

test("usageOf: no thinking reported is no thinking, and nothing reported stays null", () => {
  assert.deepEqual(usageOf({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 } }),
    { input: 100, output: 50, total: 150 });
  assert.deepEqual(usageOf({}), { input: null, output: null, total: null });
});

// gemini-4-hydrogen defaults to high thinking; at "low" it passed every
// compare-models case and wrote ~40% less output (2026-11-30).
test("thinkingConfig: a level is sent upper-cased; unset or empty sends nothing", () => {
  assert.deepEqual(thinkingConfig("low"), { thinkingConfig: { thinkingLevel: "LOW" } });
  assert.deepEqual(thinkingConfig(""), {});
  assert.deepEqual(thinkingConfig(undefined), {});
});

// The schema-retry note used to be appended to the EOB's TEXT. On a bill-only
// audit that made the EOB non-empty: the bill-only instruction was dropped and
// an "===== EOB =====" section holding only the note was sent, so the model
// audited against an EOB that did not exist. The note belongs in the
// instructions, and the documents stay exactly as uploaded.
test("retry note: a bill-only audit stays bill-only, and no EOB section appears", () => {
  const bill = { text: "Line 1 99213 Office visit $120.00", images: [] };
  const noEob = { text: "", images: [] };
  const ins = auditInstructions(bill, noEob, null, "your previous response failed schema validation: X");
  assert.match(ins, /No EOB was provided for this audit/);
  assert.match(ins, /previous response failed schema validation: X/);
  const parts = buildAuditParts(bill, noEob, ins);
  assert.ok(!parts.some((p) => /===== EOB/.test(p.text || "")), "no EOB section");
});

test("retry note: an image EOB keeps its images and the note still reaches the model", () => {
  const bill = { text: "", images: ["b1"] };
  const eob = { text: "", images: ["e1"] };
  const ins = auditInstructions(bill, eob, null, "failed: Y");
  assert.doesNotMatch(ins, /No EOB was provided/);
  assert.match(ins, /failed: Y/);
});
