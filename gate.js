// CounterSign confirmation gate — deterministic extraction of high-risk fields.
// Shared by the browser app and the Node test suite. No network, no AI here:
// the gate must behave identically every time it sees the same transcript.

export const CONFIDENCE_FLOOR = 0.85;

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

function wordAmount(text) {
  // "fifty dollars", "fifteen dollars", "one hundred twenty dollars"
  const m = text.match(
    /\b((?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and|[\s-])+?)\s+dollars?\b/i
  );
  if (!m) return null;
  let total = 0, current = 0, seen = false;
  for (const w of m[1].toLowerCase().split(/[\s-]+/)) {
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

export function extractFields(transcript, confidence) {
  const text = String(transcript || "");
  const lower = text.toLowerCase();
  const fields = [];

  // Money: $50, $50.25, 50 dollars, fifty dollars
  const amounts = new Set();
  for (const m of text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/g)) {
    amounts.add(parseFloat(m[1].replace(/,/g, "")));
  }
  for (const m of lower.matchAll(/\b(\d+(?:\.\d{1,2})?)\s+dollars?\b/g)) {
    amounts.add(parseFloat(m[1]));
  }
  const wa = wordAmount(lower);
  if (wa !== null) amounts.add(wa);
  for (const a of [...amounts].sort((x, y) => x - y)) {
    fields.push({
      id: `money-${a}`, type: "money", label: "Amount",
      value: `$${a.toFixed(2)}`, numeric: a, risk: "high",
      prompt: `The amount is ${a} dollars. Is that exactly right?`,
    });
  }

  // Allergy: "allergic to penicillin"
  const allergy = lower.match(/allerg(?:ic|y|ies)\s+to\s+([a-z][a-z\s-]{1,30}?)(?=[.,;]|$|\band\b)/);
  if (allergy) {
    const what = allergy[1].trim();
    fields.push({
      id: `allergy-${what}`, type: "allergy", label: "Allergy",
      value: what, risk: "high",
      prompt: `Allergy recorded as: ${what}. Is that exactly right?`,
    });
  }

  // Medication mentions (outside an allergy phrase still count)
  for (const med of MEDICATIONS) {
    if (new RegExp(`\\b${med}\\b`).test(lower) &&
        !(allergy && allergy[1].includes(med))) {
      fields.push({
        id: `med-${med}`, type: "medication", label: "Medication",
        value: med, risk: "high",
        prompt: `Medication mentioned: ${med}. Is that exactly right?`,
      });
    }
  }

  // Consent / refusal — negation flips meaning, so it is always high risk.
  const refuses = /\b(do not|don't|does not|did not|not|no|never|refuse|decline)\b[^.]*\bagree\b/.test(lower)
    || /\bi (do not|don't) (agree|consent|accept)\b/.test(lower)
    || /\bno,? i (do not|don't)\b/.test(lower);
  const agrees = !refuses && /\b(i agree|yes|i consent|i accept|agreed)\b/.test(lower);
  if (refuses) {
    fields.push({
      id: "consent-no", type: "consent", label: "Consent",
      value: "DOES NOT AGREE", risk: "high",
      prompt: "This was understood as: you do NOT agree. Is that exactly right?",
    });
  } else if (agrees) {
    fields.push({
      id: "consent-yes", type: "consent", label: "Consent",
      value: "AGREES", risk: "high",
      prompt: "This was understood as: you AGREE. Is that exactly right?",
    });
  }

  const lowConfidence = typeof confidence === "number" && confidence < CONFIDENCE_FLOOR;
  return { fields, lowConfidence, confidence: confidence ?? null };
}

// The gate decision. A receipt may only be created when:
//  - confidence is at/above the floor (low confidence never auto-confirms),
//  - every high-risk field was confirmed individually by the signer,
//  - no field was rejected, and
//  - any staff-expected amount matches a confirmed amount exactly.
export function gateDecision({ transcript, confidence, confirmations = {}, expectedAmount = null }) {
  const { fields, lowConfidence } = extractFields(transcript, confidence);
  const reasons = [];

  if (!transcript || !String(transcript).trim()) reasons.push("empty-transcript");
  if (lowConfidence) reasons.push("low-confidence");

  const unconfirmed = fields.filter((f) => confirmations[f.id] !== "confirmed");
  const rejected = fields.filter((f) => confirmations[f.id] === "rejected");
  if (rejected.length) reasons.push("field-rejected");
  if (unconfirmed.length && !rejected.length) reasons.push("awaiting-confirmation");

  if (expectedAmount !== null && expectedAmount !== undefined && expectedAmount !== "") {
    const expected = Number(expectedAmount);
    const money = fields.filter((f) => f.type === "money");
    if (!money.some((f) => Math.abs(f.numeric - expected) < 0.005)) {
      reasons.push("amount-mismatch");
    }
  }

  const allowed = reasons.length === 0;
  return {
    allowed,
    status: allowed ? "ALLOW" : (reasons.includes("awaiting-confirmation") && reasons.length === 1 ? "REVIEW" : "BLOCK"),
    reasons, fields, lowConfidence,
  };
}

export async function receiptHash(payload) {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  if (globalThis.crypto?.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(canonical).digest("hex");
}
