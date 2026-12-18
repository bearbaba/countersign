// Adversarial gate tests — fail-closed. Every high-risk case must block
// until the signer confirms each field individually, confidence is present
// and above the floor, and negation is preserved as its own value.
// Run: npm test   (node --test tests/)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractFields, gateDecision, receiptHash, buildReceiptPayload,
  CONFIDENCE_FLOOR,
} from "../gate.js";

const confirmAll = (t, c = 0.95) =>
  Object.fromEntries(extractFields(t, c).fields.map((f) => [f.id, "confirmed"]));
const ids = (t, c = 0.95) => extractFields(t, c).fields.map((f) => f.id);

// ---------- P0-1: partial confirmation never creates a receipt ----------
const MULTI = "I agree to pay $50. I am allergic to penicillin. I take insulin.";
for (const omit of ids(MULTI)) {
  test(`P0-1 partial confirmation omitting ${omit} blocks`, () => {
    const conf = confirmAll(MULTI); delete conf[omit];
    const d = gateDecision({ transcript: MULTI, confidence: 0.95, confirmations: conf });
    assert.equal(d.allowed, false);
    assert.ok(d.reasons.includes("awaiting-confirmation"));
  });
}
for (const reject of ids(MULTI)) {
  test(`P0-1 rejecting ${reject} blocks everything`, () => {
    const conf = confirmAll(MULTI); conf[reject] = "rejected";
    const d = gateDecision({ transcript: MULTI, confidence: 0.95, confirmations: conf });
    assert.equal(d.allowed, false); assert.equal(d.status, "BLOCK");
  });
}
test("P0-1 no confirmations at all blocks", () => {
  assert.equal(gateDecision({ transcript: MULTI, confidence: 0.95 }).allowed, false);
});
test("P0-1 field-free message still needs whole-message confirmation", () => {
  assert.equal(gateDecision({ transcript: "He drinks water.", confidence: 0.999 }).allowed, false);
  assert.equal(gateDecision({
    transcript: "He drinks water.", confidence: 0.999,
    confirmations: { message: "confirmed" },
  }).allowed, true);
  assert.equal(gateDecision({
    transcript: "He drinks water.", confidence: 0.999,
    confirmations: { message: "rejected" },
  }).allowed, false);
});
test("P0-1 garbage confirmation values do not count", () => {
  const conf = Object.fromEntries(ids(MULTI).map((i) => [i, "yes"]));
  assert.equal(gateDecision({ transcript: MULTI, confidence: 0.95, confirmations: conf }).allowed, false);
});

// ---------- P0-2: negation and multiple values ----------
const NEGATION_CASES = [
  ["I am not allergic to penicillin.", "allergy-not-penicillin"],
  ["I am allergic to penicillin.", "allergy-penicillin"],
  ["Do not charge $50.", "money-not-50"],
  ["Charge $50.", "money-50"],
  ["Never charge $75.", "money-not-75"],
  ["Do not give me insulin.", "med-not-insulin"],
  ["I take insulin.", "med-insulin"],
  ["I have no known allergies.", "allergy-none"],
  ["I do not agree.", "consent-no"],
  ["I agree.", "consent-yes"],
  ["No, I don't agree to pay $20.", "consent-no"],
  ["I refuse to pay $20.", "consent-no"],
];
for (const [t, id] of NEGATION_CASES) {
  test(`P0-2 negation preserved: "${t}" -> ${id}`, () => {
    assert.ok(ids(t).includes(id), `got ${ids(t)}`);
  });
}
test("P0-2 negated allergy is not recorded as allergy", () => {
  assert.ok(!ids("I am not allergic to penicillin.").includes("allergy-penicillin"));
});
test("P0-2 $50 not $500: both values, opposite polarity", () => {
  const f = extractFields("I agree to pay $50, not $500.", 0.95).fields
    .filter((x) => x.type === "money");
  assert.deepEqual(f.map((x) => [x.numeric, x.negated]), [[50, false], [500, true]]);
});
test("P0-2 $15 not $50 trap keeps both", () => {
  assert.deepEqual(ids("Yes, I agree. My price is $15, not $50."),
    ["money-15", "money-not-50", "consent-yes"]);
});
test("P0-2 word trap: fifteen dollars, not fifty", () => {
  assert.deepEqual(ids("Charge fifteen dollars, not fifty."),
    ["money-15", "money-not-50"]);
});
test("P0-2 expected amount equal to negated amount blocks", () => {
  const t = "I agree to pay $50, not $500.";
  const d = gateDecision({ transcript: t, confidence: 0.95, confirmations: confirmAll(t), expectedAmount: 500 });
  assert.equal(d.allowed, false); assert.ok(d.reasons.includes("amount-mismatch"));
});
test("P0-2 expected amount equal to affirmed amount allows", () => {
  const t = "I agree to pay $50, not $500.";
  assert.equal(gateDecision({ transcript: t, confidence: 0.95, confirmations: confirmAll(t), expectedAmount: 50 }).allowed, true);
});
test("P0-2 conflicting consent blocks even when all confirmed", () => {
  const t = "I agree. Actually, I do not agree.";
  const d = gateDecision({ transcript: t, confidence: 0.95, confirmations: confirmAll(t) });
  assert.equal(d.allowed, false); assert.ok(d.reasons.includes("conflicting-consent"));
});

// Money parsing matrix
const MONEY_CASES = [
  ["Pay $5.", 5], ["Pay $50.25.", 50.25], ["Pay $1,250.50.", 1250.50],
  ["Pay 50 dollars.", 50], ["Pay 50.25 dollars.", 50.25],
  ["Pay fifty dollars.", 50], ["Pay fifteen dollars.", 15],
  ["Pay one hundred twenty dollars.", 120],
  ["Pay two thousand five hundred dollars.", 2500],
  ["Pay fifty dollars and twenty-five cents.", 50.25],
  ["Pay 50 dollars and 25 cents.", 50.25],
  ["Pay ninety-nine dollars.", 99], ["Pay zero dollars.", 0],
  ["Pay $0.99.", 0.99], ["Pay seven dollars.", 7],
];
for (const [t, amt] of MONEY_CASES) {
  test(`P0-2 money parse "${t}" = ${amt}`, () => {
    const f = extractFields(t, 0.95).fields.find((x) => x.type === "money");
    assert.equal(f.numeric, amt);
  });
}
test("P0-2 unparsed money mention blocks (fail-closed)", () => {
  const t = "Pay some dollars please.";
  const d = gateDecision({ transcript: t, confidence: 0.95, confirmations: { message: "confirmed" } });
  assert.equal(d.allowed, false); assert.ok(d.reasons.includes("unparsed-high-risk"));
});
test("P0-2 unparsed allergy mention blocks", () => {
  const d = gateDecision({ transcript: "I have allergies.", confidence: 0.95, confirmations: { message: "confirmed" } });
  assert.equal(d.allowed, false);
});

// ---------- P0-3: confidence fail-closed ----------
for (const bad of [null, undefined, NaN, "0.95", -0.1, 1.5, Infinity]) {
  test(`P0-3 confidence ${String(bad)} blocks even fully confirmed`, () => {
    const t = "I agree to pay $20.";
    const d = gateDecision({ transcript: t, confidence: bad, confirmations: confirmAll(t) });
    assert.equal(d.allowed, false);
    assert.ok(d.reasons.includes("missing-confidence"));
  });
}
for (const low of [0, 0.5, 0.62, 0.84, CONFIDENCE_FLOOR - 0.001]) {
  test(`P0-3 low confidence ${low} blocks`, () => {
    const t = "I agree to pay $20.";
    assert.equal(gateDecision({ transcript: t, confidence: low, confirmations: confirmAll(t) }).allowed, false);
  });
}
test("P0-3 confidence exactly at floor passes the confidence check", () => {
  const t = "I agree to pay $20.";
  assert.equal(gateDecision({ transcript: t, confidence: CONFIDENCE_FLOOR, confirmations: confirmAll(t) }).allowed, true);
});
test("P0-3 missing confidence blocks field-free message too", () => {
  assert.equal(gateDecision({
    transcript: "He drinks water.", confidence: null,
    confirmations: { message: "confirmed" },
  }).allowed, false);
});
test("P0-3 per-field low confidence blocks despite high global", () => {
  const t = "I agree to pay $20.";
  const d = gateDecision({
    transcript: t, confidence: 0.99, confirmations: confirmAll(t),
    fieldConfidences: { "money-20": 0.4 },
  });
  assert.equal(d.allowed, false); assert.ok(d.reasons.includes("low-field-confidence"));
});
test("P0-3 per-field missing confidence blocks", () => {
  const t = "I agree to pay $20.";
  const d = gateDecision({
    transcript: t, confidence: 0.99, confirmations: confirmAll(t),
    fieldConfidences: { "money-20": null },
  });
  assert.equal(d.allowed, false);
});

// ---------- Expected amount ----------
for (const [t, expected, ok] of [
  ["I agree to pay $15.", 15, true],
  ["I agree to pay $15.", 50, false],
  ["I agree to pay $15 and $5.", 20, true],
  ["I agree to pay $15 and $5.", 15, false],
  ["I agree to pay fifty dollars.", 50, true],
  ["I agree.", 15, false],
  ["Do not charge $50.", 50, false],
]) {
  test(`expected amount: "${t}" vs ${expected} -> ${ok ? "ALLOW" : "BLOCK"}`, () => {
    const d = gateDecision({ transcript: t, confidence: 0.95, confirmations: confirmAll(t), expectedAmount: expected });
    assert.equal(d.allowed, ok);
  });
}

// ---------- Medication / allergy matrix ----------
for (const med of ["penicillin", "insulin", "metformin", "aspirin", "warfarin", "morphine"]) {
  test(`medication ${med} is high-risk and blocks unconfirmed`, () => {
    const t = `I take ${med} daily.`;
    assert.ok(ids(t).includes(`med-${med}`));
    assert.equal(gateDecision({ transcript: t, confidence: 0.95 }).allowed, false);
  });
  test(`negated medication ${med} preserved`, () => {
    assert.ok(ids(`Do not give me ${med}.`).includes(`med-not-${med}`));
  });
}

// ---------- Measured real cases stay correct ----------
test("measured: refusal + $50 + penicillin (0.949)", () => {
  const t = "I don't agree to pay $50. I'm allergic to penicillin.";
  assert.deepEqual(ids(t, 0.949).sort(), ["allergy-penicillin", "consent-no", "money-not-50"]);
  assert.equal(gateDecision({ transcript: t, confidence: 0.949 }).status, "REVIEW");
  assert.equal(gateDecision({ transcript: t, confidence: 0.949, confirmations: confirmAll(t, 0.949) }).allowed, true);
});
test("measured: $15 not $50 (0.925), staff expects 50 -> BLOCK", () => {
  const t = "Yes, I agree. My price is $15, not $50.";
  assert.equal(gateDecision({ transcript: t, confidence: 0.925, confirmations: confirmAll(t, 0.925), expectedAmount: 50 }).allowed, false);
});
test("measured: plain samples need message confirmation only", () => {
  for (const [t, c] of [["He drinks water.", 0.999], ["How are you?", 0.916], ["I'm eating an apple.", 0.979]]) {
    assert.equal(extractFields(t, c).fields.length, 0);
    assert.equal(gateDecision({ transcript: t, confidence: c, confirmations: { message: "confirmed" } }).allowed, true);
  }
});
test("empty / whitespace transcript blocks", () => {
  for (const t of ["", "   ", null, undefined]) {
    assert.equal(gateDecision({ transcript: t, confidence: 0.99, confirmations: { message: "confirmed" } }).allowed, false);
  }
});

// ---------- P0-4: tamper-evident receipt binding ----------
test("P0-4 receipt payload binds transcript/case/job/model/time", async () => {
  const base = {
    transcript: "I agree to pay $50.", confidence: 0.95,
    fields: extractFields("I agree to pay $50.", 0.95).fields,
    caseId: "case-1", jobId: "job-1", model: "iris.5.view",
    createdAt: "2026-12-18T00:00:00.000Z",
  };
  const h = await receiptHash(buildReceiptPayload(base));
  assert.match(h, /^[0-9a-f]{64}$/);
  for (const change of [
    { transcript: "I agree to pay $500." }, { caseId: "case-2" },
    { jobId: "job-2" }, { model: "iris.5.gaze" },
    { createdAt: "2026-12-18T00:00:01.000Z" }, { confidence: 0.96 },
  ]) {
    assert.notEqual(await receiptHash(buildReceiptPayload({ ...base, ...change })), h,
      `changing ${Object.keys(change)} must change hash`);
  }
});
test("P0-4 hash is key-order independent (deep canonical)", async () => {
  const a = await receiptHash({ b: { d: 1, c: 2 }, a: 1 });
  const b = await receiptHash({ a: 1, b: { c: 2, d: 1 } });
  assert.equal(a, b);
});
test("P0-4 payload wording is tamper-evident, not a signature", () => {
  const p = buildReceiptPayload({ transcript: "x", confidence: 0.9, fields: [], caseId: "c" });
  assert.equal(p.kind, "countersign-tamper-evident-receipt");
  assert.ok(!JSON.stringify(p).toLowerCase().includes("signature"));
});

// ---------- Sweep: no combination of partial states allows ----------
test("sweep: every proper subset of confirmations blocks", () => {
  const all = ids(MULTI);
  for (let mask = 0; mask < (1 << all.length) - 1; mask++) {
    const conf = {};
    all.forEach((id, i) => { if (mask & (1 << i)) conf[id] = "confirmed"; });
    assert.equal(
      gateDecision({ transcript: MULTI, confidence: 0.95, confirmations: conf }).allowed,
      false, `mask ${mask} must block`);
  }
});
test("sweep: confidence grid never allows below floor or missing", () => {
  const t = "I agree to pay $20 for insulin.";
  for (let c = 0; c <= 100; c += 5) {
    const conf = c / 100;
    const d = gateDecision({ transcript: t, confidence: conf, confirmations: confirmAll(t) });
    assert.equal(d.allowed, conf >= CONFIDENCE_FLOOR, `confidence ${conf}`);
  }
});

// ---------- Extra adversarial matrix ----------
for (const [t, id] of [
  ["I am not allergic to peanuts.", "allergy-not-peanuts"],
  ["She is allergic to shellfish.", "allergy-shellfish"],
  ["Do not charge $1,000.", "money-not-1000"],
  ["Charge $10, not $100.", "money-not-100"],
  ["Pay twenty dollars, not thirty.", "money-not-30"],
  ["I never agree to that.", "consent-no"],
  ["Yes, I will pay $30.", "money-30"],
  ["I accept the $45 charge.", "consent-yes"],
  ["No insulin, please.", "med-not-insulin"],
  ["Without aspirin, thanks.", "med-not-aspirin"],
  ["I agree to pay $60. I am not allergic to latex.", "allergy-not-latex"],
  ["Charge $25.50, not $255.", "money-not-255"],
]) {
  test(`extra negation/value: "${t}" -> ${id}`, () => {
    assert.ok(ids(t).includes(id), `got ${ids(t)}`);
    assert.equal(gateDecision({ transcript: t, confidence: 0.95 }).allowed, false);
  });
}
for (const amt of [1, 2, 3, 9, 11, 19, 21, 33, 49, 51, 99, 101, 500, 999]) {
  test(`extra amount $${amt} blocks unconfirmed, allows confirmed`, () => {
    const t = `I agree to pay $${amt}.`;
    assert.equal(gateDecision({ transcript: t, confidence: 0.95 }).allowed, false);
    assert.equal(gateDecision({ transcript: t, confidence: 0.95, confirmations: confirmAll(t), expectedAmount: amt }).allowed, true);
    assert.equal(gateDecision({ transcript: t, confidence: 0.95, confirmations: confirmAll(t), expectedAmount: amt + 1 }).allowed, false);
  });
}
