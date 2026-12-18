// CounterSign confirmation gate v2 — deterministic, fail-closed extraction of
// high-risk fields. Shared by the browser app and the Node test suite.
// No network, no AI here: same transcript -> same fields, every time.
//
// Fail-closed rules (added after independent review, 18 Dec 2026):
//  - Missing / null / NaN / out-of-range confidence BLOCKS. Never skipped.
//  - Every field must be confirmed individually; one pending or rejected
//    field means no receipt. A message with no high-risk fields still needs
//    an explicit whole-message confirmation.
//  - Negation is a value, not a detail: "not allergic to penicillin",
//    "do not charge $50", "$50, not $500" each produce separately
//    confirmable negated fields.
//  - High-risk words we cannot parse ("dollars" with no amount, "allergic"
//    with no substance) BLOCK as unparsed instead of passing silently.
//  - Conflicting consent (agree AND disagree in one message) BLOCKS.

export const CONFIDENCE_FLOOR = 0.85; // uncalibrated safety floor, see README
export const GATE_VERSION = "gate-2.0.0";

const MEDICATIONS = [
  "penicillin", "insulin", "metformin", "aspirin", "ibuprofen",
  "acetaminophen", "paracetamol", "amoxicillin", "warfarin", "morphine",
  "epinephrine", "albuterol", "lisinopril", "atorvastatin", "omeprazole",
];

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
};
const NUMWORD = Object.keys(NUMBER_WORDS).join("|");

function parseWordNumber(phrase) {
  let total = 0, current = 0, seen = false;
  for (const w of phrase.toLowerCase().split(/[\s-]+/)) {
    if (w === "and" || w === "") continue;
    const v = NUMBER_WORDS[w];
    if (v === undefined) return null;
    seen = true;
    if (v === 100) current = (current || 1) * 100;
    else if (v === 1000) { total += (current || 1) * 1000; current = 0; }
    else current += v;
  }
  return seen ? total + current : null;
}

// Is the match at `index` negated by words just before it in the same clause?
function negatedBefore(lower, index, windowChars = 40) {
  const clauseStart = Math.max(
    lower.lastIndexOf(".", index - 1),
    lower.lastIndexOf(";", index - 1),
    lower.lastIndexOf(",", index - 1),
  );
  const before = lower.slice(Math.max(clauseStart + 1, index - windowChars), index);
  return /\b(not|no|never|don't|do not|doesn't|does not|didn't|did not|refuse|refuses|decline|declines|without|isn't|aren't|wasn't|weren't)\b[^,;]*$/.test(before.trimEnd() + " ")
    || /\b(not|no|never)\s+$/.test(before);
}

export function validConfidence(c) {
  return typeof c === "number" && Number.isFinite(c) && c >= 0 && c <= 1;
}

export function extractFields(transcript, confidence, fieldConfidences = null) {
  const text = String(transcript || "");
  const lower = text.toLowerCase();
  const fields = [];
  const unparsed = [];
  const seen = new Set();
  const push = (f) => { if (!seen.has(f.id)) { seen.add(f.id); fields.push(f); } };

  // ---- Money: every occurrence, with polarity ------------------------------
  const moneyOccurrences = [];
  for (const m of text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/g)) {
    moneyOccurrences.push({ amount: parseFloat(m[1].replace(/,/g, "")), index: m.index });
  }
  for (const m of lower.matchAll(/\b(\d+(?:\.\d{1,2})?)\s+dollars?(?:\s+and\s+(\d{1,2})\s+cents?)?/g)) {
    moneyOccurrences.push({
      amount: parseFloat(m[1]) + (m[2] ? parseInt(m[2], 10) / 100 : 0),
      index: m.index,
    });
  }
  // Word amounts: "fifty dollars", "one hundred twenty dollars and five cents",
  // "fifty point two five dollars"
  const wordRe = new RegExp(
    `\\b((?:${NUMWORD})(?:[\\s-]+(?:${NUMWORD}|and))*)\\s+dollars?` +
    `(?:\\s+and\\s+((?:${NUMWORD})(?:[\\s-]+(?:${NUMWORD}))*)\\s+cents?)?`, "gi");
  for (const m of lower.matchAll(wordRe)) {
    const dollars = parseWordNumber(m[1]);
    if (dollars === null) continue;
    let cents = 0;
    if (m[2]) { const c = parseWordNumber(m[2]); if (c !== null && c < 100) cents = c / 100; }
    moneyOccurrences.push({ amount: dollars + cents, index: m.index });
  }
  // "not fifty" / "not five hundred" with no dollar word, after a money context
  if (moneyOccurrences.length || /\bdollars?\b|\$/.test(lower)) {
    const bareRe = new RegExp(`\\bnot\\s+((?:${NUMWORD})(?:[\\s-]+(?:${NUMWORD}|and))*)\\b(?!\\s+dollars?)`, "gi");
    for (const m of lower.matchAll(bareRe)) {
      const v = parseWordNumber(m[1]);
      if (v !== null && v > 0) moneyOccurrences.push({ amount: v, index: m.index + m[0].indexOf(m[1]) });
    }
  }
  for (const occ of moneyOccurrences) {
    const neg = negatedBefore(lower, occ.index);
    const a = Math.round(occ.amount * 100) / 100;
    push({
      id: `money-${neg ? "not-" : ""}${a}`, type: "money", label: "Amount",
      value: neg ? `NOT $${a.toFixed(2)}` : `$${a.toFixed(2)}`,
      numeric: a, negated: neg, risk: "high",
      prompt: neg
        ? `This was understood as: do NOT charge ${a} dollars. Is that exactly right?`
        : `The amount is ${a} dollars. Is that exactly right?`,
    });
  }
  if (/\bdollars?\b|\bcents?\b/.test(lower) && !fields.some((f) => f.type === "money")) {
    unparsed.push("money-mentioned-but-unparsed");
  }

  // ---- Allergy, with polarity ----------------------------------------------
  let allergySubstances = [];
  for (const m of lower.matchAll(/allerg(?:ic|y|ies)\s+to\s+([a-z][a-z\s-]{1,30}?)(?=[.,;]|$|\band\b|\bbut\b)/g)) {
    const what = m[1].trim().replace(/\s+/g, " ");
    const neg = negatedBefore(lower, m.index, 30);
    allergySubstances.push(what);
    push({
      id: `allergy-${neg ? "not-" : ""}${what}`, type: "allergy", label: "Allergy",
      value: neg ? `NOT allergic to ${what}` : `Allergic to ${what}`,
      substance: what, negated: neg, risk: "high",
      prompt: neg
        ? `This was understood as: NOT allergic to ${what}. Is that exactly right?`
        : `Allergy recorded as: ${what}. Is that exactly right?`,
    });
  }
  if (/\ballerg/.test(lower) && !fields.some((f) => f.type === "allergy")
      && !/\bno (known )?allergies\b/.test(lower)) {
    unparsed.push("allergy-mentioned-but-unparsed");
  }
  if (/\bno known allergies\b|\bno allergies\b/.test(lower)) {
    push({
      id: "allergy-none", type: "allergy", label: "Allergy",
      value: "No known allergies", negated: true, risk: "high",
      prompt: "This was understood as: no known allergies. Is that exactly right?",
    });
  }

  // ---- Medication mentions, with polarity -----------------------------------
  for (const med of MEDICATIONS) {
    for (const m of lower.matchAll(new RegExp(`\\b${med}\\b`, "g"))) {
      if (allergySubstances.some((s) => s.includes(med))) continue;
      const neg = negatedBefore(lower, m.index, 40);
      push({
        id: `med-${neg ? "not-" : ""}${med}`, type: "medication", label: "Medication",
        value: neg ? `NOT ${med}` : med, negated: neg, risk: "high",
        prompt: neg
          ? `This was understood as: do NOT give/take ${med}. Is that exactly right?`
          : `Medication mentioned: ${med}. Is that exactly right?`,
      });
    }
  }

  // ---- Consent / refusal -----------------------------------------------------
  const refuses = /\b(do not|don't|does not|did not|not|no|never|refuse|refuses|decline|declines)\b[^.]*\b(agree|consent|accept)\b/.test(lower)
    || /\bi (do not|don't) (agree|consent|accept)\b/.test(lower)
    || /\bno,? i (do not|don't)\b/.test(lower)
    || /\bi (refuse|decline)\b/.test(lower);
  const agreesRaw = /\b(i agree|i consent|i accept|agreed|yes,? i (do|will|agree))\b/.test(lower)
    || /^\s*yes\b/.test(lower);
  // "yes" alone in a sentence that also refuses is conflict, handled below.
  const agreeOccurrences = [...lower.matchAll(/\b(agree|consent|accept)\b/g)];
  const hasAffirmedAgree = agreeOccurrences.some((m) => !negatedBefore(lower, m.index, 25))
    || /^\s*yes\b/.test(lower);
  const agrees = agreesRaw && hasAffirmedAgree;
  if (refuses) {
    push({
      id: "consent-no", type: "consent", label: "Consent",
      value: "DOES NOT AGREE", negated: true, risk: "high",
      prompt: "This was understood as: you do NOT agree. Is that exactly right?",
    });
  }
  if (agrees) {
    push({
      id: "consent-yes", type: "consent", label: "Consent",
      value: "AGREES", negated: false, risk: "high",
      prompt: "This was understood as: you AGREE. Is that exactly right?",
    });
  }
  const consentConflict = refuses && agrees;
  if (/\b(agree|consent)\b/.test(lower) && !refuses && !agrees) {
    unparsed.push("consent-mentioned-but-unparsed");
  }

  // Per-field confidence when the provider supplies it; global otherwise.
  for (const f of fields) {
    f.confidence = fieldConfidences && f.id in fieldConfidences
      ? fieldConfidences[f.id]
      : (validConfidence(confidence) ? confidence : null);
  }

  const missingConfidence = !validConfidence(confidence);
  const lowConfidence = !missingConfidence && confidence < CONFIDENCE_FLOOR;
  return {
    fields, unparsed, consentConflict,
    missingConfidence, lowConfidence,
    confidence: validConfidence(confidence) ? confidence : null,
  };
}

// The gate decision. A receipt may only be created when ALL hold:
//  - transcript non-empty, confidence present, valid and >= floor
//    (per-field confidence too, when supplied),
//  - no unparsed high-risk mention, no conflicting consent,
//  - every field confirmed individually, none pending, none rejected
//    (a field-free message needs explicit whole-message confirmation),
//  - staff-expected amount, if given, equals the affirmed amount total and
//    does not equal any negated amount.
export function gateDecision({ transcript, confidence, confirmations = {}, expectedAmount = null, fieldConfidences = null }) {
  const ex = extractFields(transcript, confidence, fieldConfidences);
  const { fields } = ex;
  const reasons = [];

  if (!transcript || !String(transcript).trim()) reasons.push("empty-transcript");
  if (ex.missingConfidence) reasons.push("missing-confidence");
  else if (ex.lowConfidence) reasons.push("low-confidence");
  for (const f of fields) {
    if (!validConfidence(f.confidence)) reasons.push("missing-field-confidence");
    else if (f.confidence < CONFIDENCE_FLOOR) reasons.push("low-field-confidence");
  }
  if (ex.unparsed.length) reasons.push("unparsed-high-risk");
  if (ex.consentConflict) reasons.push("conflicting-consent");

  const rejected = fields.filter((f) => confirmations[f.id] === "rejected");
  const pending = fields.filter((f) => confirmations[f.id] !== "confirmed" && confirmations[f.id] !== "rejected");
  if (rejected.length) reasons.push("field-rejected");
  if (pending.length) reasons.push("awaiting-confirmation");
  if (!fields.length && transcript && String(transcript).trim()) {
    if (confirmations["message"] === "rejected") reasons.push("field-rejected");
    else if (confirmations["message"] !== "confirmed") reasons.push("awaiting-confirmation");
  }

  if (expectedAmount !== null && expectedAmount !== undefined && expectedAmount !== "") {
    const expected = Number(expectedAmount);
    if (!Number.isFinite(expected)) {
      reasons.push("amount-mismatch");
    } else {
      const affirmed = fields.filter((f) => f.type === "money" && !f.negated);
      const negatedAmts = fields.filter((f) => f.type === "money" && f.negated);
      const total = affirmed.reduce((s, f) => s + f.numeric, 0);
      if (!affirmed.length) reasons.push("amount-mismatch");
      else if (Math.abs(total - expected) >= 0.005) reasons.push("amount-mismatch");
      if (negatedAmts.some((f) => Math.abs(f.numeric - expected) < 0.005)) {
        reasons.push("amount-mismatch");
      }
    }
  }

  const uniqReasons = [...new Set(reasons)];
  const allowed = uniqReasons.length === 0;
  return {
    allowed,
    status: allowed ? "ALLOW"
      : (uniqReasons.length === 1 && uniqReasons[0] === "awaiting-confirmation" ? "REVIEW" : "BLOCK"),
    reasons: uniqReasons, fields,
    unparsed: ex.unparsed, consentConflict: ex.consentConflict,
    missingConfidence: ex.missingConfidence, lowConfidence: ex.lowConfidence,
  };
}

// Tamper-evident receipt payload: binds transcript, case, job, model,
// confidence, every confirmed field and timestamp into one hash.
// This is tamper-evidence, NOT a signature — anyone can recompute a hash.
export function buildReceiptPayload({
  transcript, confidence, fields, expectedAmount = null,
  caseId, jobId = null, model = "iris.5.view", createdAt,
}) {
  return {
    kind: "countersign-tamper-evident-receipt",
    gateVersion: GATE_VERSION,
    caseId: caseId || null,
    jobId: jobId || null,
    model,
    transcript: String(transcript || ""),
    confidence: validConfidence(confidence) ? confidence : null,
    fields: (fields || []).map((f) => ({
      id: f.id, type: f.type, value: f.value,
      negated: !!f.negated, confirmed: true,
    })),
    expectedAmount: expectedAmount === "" || expectedAmount == null ? null : Number(expectedAmount),
    createdAt: createdAt || new Date().toISOString(),
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}

export async function receiptHash(payload) {
  const text = JSON.stringify(canonical(payload));
  if (globalThis.crypto?.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(text).digest("hex");
}
