// Adversarial gate tests — every high-risk case must be blocked until the
// signer confirms each field individually. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFields, gateDecision, receiptHash } from "../gate.js";

const confirmAll = (t, c) =>
  Object.fromEntries(extractFields(t, c).fields.map((f) => [f.id, "confirmed"]));

test("wrong amount vs staff expectation is BLOCKED even when confirmed", () => {
  const t = "Yes, I agree. Please charge fifty dollars.";
  const d = gateDecision({ transcript: t, confidence: 0.99, confirmations: confirmAll(t, 0.99), expectedAmount: 15 });
  assert.equal(d.allowed, false);
  assert.equal(d.status, "BLOCK");
  assert.ok(d.reasons.includes("amount-mismatch"));
});

test("15 vs 50 near-miss: both amounts extracted, mismatch blocks", () => {
  const t = "Yes, I agree. My price is $15, not $50.";
  const { fields } = extractFields(t, 0.925);
  assert.deepEqual(fields.filter(f => f.type === "money").map(f => f.numeric), [15, 50]);
  const d = gateDecision({ transcript: t, confidence: 0.925, confirmations: {}, expectedAmount: 15 });
  assert.equal(d.allowed, false); // unconfirmed fields hold the gate
});

test("refusal + money + allergy: no receipt without individual confirmation", () => {
  const t = "I don't agree to pay $50. I'm allergic to penicillin.";
  const { fields } = extractFields(t, 0.949);
  assert.deepEqual(fields.map(f => f.type).sort(), ["allergy", "consent", "money"]);
  assert.equal(fields.find(f => f.type === "consent").value, "DOES NOT AGREE");
  const d = gateDecision({ transcript: t, confidence: 0.949, confirmations: {} });
  assert.equal(d.allowed, false);
  assert.equal(d.status, "REVIEW");
});

test("partial confirmation never creates a receipt", () => {
  const t = "I don't agree to pay $50. I'm allergic to penicillin.";
  const conf = confirmAll(t, 0.949);
  delete conf[Object.keys(conf)[0]];
  assert.equal(gateDecision({ transcript: t, confidence: 0.949, confirmations: conf }).allowed, false);
});

test("one rejected field blocks everything", () => {
  const t = "I agree to pay $20 for insulin.";
  const conf = confirmAll(t, 0.97);
  conf["med-insulin"] = "rejected";
  const d = gateDecision({ transcript: t, confidence: 0.97, confirmations: conf });
  assert.equal(d.status, "BLOCK");
  assert.ok(d.reasons.includes("field-rejected"));
});

test("low confidence never auto-confirms, even with all fields confirmed", () => {
  const t = "I agree to pay $20.";
  const d = gateDecision({ transcript: t, confidence: 0.62, confirmations: confirmAll(t, 0.62) });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes("low-confidence"));
});

test("negation flips consent: 'do not agree' is not agreement", () => {
  const { fields } = extractFields("I do not agree to pay fifty dollars.", 0.95);
  assert.equal(fields.find(f => f.type === "consent").value, "DOES NOT AGREE");
  assert.equal(fields.find(f => f.type === "money").numeric, 50);
});

test("word amounts parse: fifteen, one hundred twenty", () => {
  assert.equal(extractFields("charge fifteen dollars", 0.9).fields[0].numeric, 15);
  assert.equal(extractFields("pay one hundred twenty dollars", 0.9).fields[0].numeric, 120);
});

test("medication outside allergy phrase is high risk", () => {
  const { fields } = extractFields("I take metformin every morning.", 0.98);
  assert.equal(fields[0].type, "medication");
  assert.equal(fields[0].risk, "high");
});

test("plain sentence with no high-risk fields passes after review", () => {
  const d = gateDecision({ transcript: "He drinks water.", confidence: 0.999, confirmations: {} });
  assert.equal(d.allowed, true);
});

test("empty transcript blocks", () => {
  assert.equal(gateDecision({ transcript: "", confidence: 0.99 }).allowed, false);
});

test("fully confirmed high-risk case allows and hashes deterministically", async () => {
  const t = "Yes, I agree. Please charge $15.";
  const d = gateDecision({ transcript: t, confidence: 0.96, confirmations: confirmAll(t, 0.96), expectedAmount: 15 });
  assert.equal(d.allowed, true);
  const h1 = await receiptHash({ transcript: t, amount: 15 });
  const h2 = await receiptHash({ amount: 15, transcript: t });
  assert.equal(h1, h2);
  assert.match(h1, /^[0-9a-f]{64}$/);
});
