# CounterSign

**A two-way ASL service counter with a fail-closed confirmation gate** — IRIS 5 Hackathon prototype.

Translation is probabilistic. A payment, a prescription or a consent is not.
CounterSign translates ASL with Sign-Speak **IRIS 5** (`iris.5.view`), then stops:
money, medication, allergy and consent/refusal are extracted deterministically and
must be confirmed **one field at a time** by the signer before any receipt exists.
There is deliberately no "confirm all" button.

Live (real IRIS 5 translation + avatar, server-side key): https://countersign-pink.vercel.app
Sample-mode mirror: https://bearbaba.github.io/countersign/

## Measured, not claimed

Spike on official Sign-Speak sample videos ("SDK sentences", Simple set), 18 Dec 2026:

| Signed | IRIS 5 transcript | Confidence | Server latency |
|---|---|---|---|
| He drinks water | He drinks water. | 0.999 | 14s |
| How are you | How are you? | 0.916 | 13s |
| I ate an apple | I'm eating an apple. | 0.979 | 15s |

Correct meaning 3/3; one tense shift — exactly the class of small error the gate
catches when it touches money, medicine or consent. Avatar round-trip adversarial
cases: refusal + $50 + penicillin allergy preserved (0.949); $15 vs $50
distinguished (0.925). Total spike cost: 0.452 of 400 credits.

## The gate (`gate.js`, shared by app + tests) — fail-closed

Independent review (18 Dec 2026) found real holes; gate v2 closes them and the
test suite proves it:

1. **No partial receipts.** Every field needs its own confirmation; one pending
   or rejected field blocks everything. A field-free message still needs an
   explicit whole-message confirmation.
2. **Negation is a value.** "Not allergic to penicillin", "do not charge $50",
   "$50, not $500", "fifteen dollars, not fifty" each produce separately
   confirmable negated fields. Decimals and word amounts parse
   ("fifty dollars and twenty-five cents" = $50.25).
3. **Missing confidence blocks.** Null/NaN/out-of-range confidence never
   passes, globally or per-field. The 0.85 floor is an **uncalibrated safety
   floor**, not a measured threshold — calibration needs labelled signer data.
4. **Unparsed high-risk mentions block** ("pay some dollars", bare "allergies")
   instead of passing silently. Conflicting consent (agree + disagree) blocks.
5. **Expected ≠ signed = stop**, including when the expected amount equals a
   *negated* amount.
6. **Tamper-evident receipts.** SHA-256 binds transcript, case ID, job ID,
   model, confidence, every confirmed field and timestamp. This is
   tamper-evidence, **not a signature** — anyone can recompute a hash.

```bash
npm test   # 117 adversarial gate tests, all must pass
```

## Architecture

- `index.html` — counter UI (sidebar, large type, keyboard-first, skip link,
  aria-live gate/caption regions, status in words + symbols, never colour alone).
- `gate.js` — deterministic extraction + decision + receipt payload. No network.
- `api/translate.js`, `api/avatar.js` — serverless routes; the Sign-Speak key
  lives only in the server environment (`SIGN_SPEAK_API_KEY`), never in the
  browser or this repo.
- Sample mode replays the measured transcripts above, fully client-side.
  Live upload + avatar run on Vercel with that one env var (verified
  18 Dec 2026: avatar generation 5.0s; translation job 14s server-side).
  Uploads cap at 4 MB on this deployment (serverless body limit).

## Privacy, consent, retention

Sample mode never leaves the browser. Live mode sends the signed video to
Sign-Speak only after the signer chooses to upload it, for that one translation;
CounterSign stores no video. Receipts keep transcript, confirmed fields and
hash only. Nothing is recorded without the signer pressing upload; a blocked or
rejected message creates no receipt. No account, no tracking in this prototype.
Before any real deployment: consent copy in ASL + plain language, a retention
schedule, and a deletion path must be reviewed with Deaf users.

## Honest limits

- **Not yet tested with Deaf users.** Community feedback is a hard gate before
  submission; outreach to ALDA, HLAA and NAD was sent 18 Dec 2026.
- Translation is a background job (13–19s measured), not real-time; the UI shows
  an honest waiting state. WebRTC would be the live path.
- Confidence is global from the provider today; per-field confidence is
  supported by the gate but not yet supplied by the API response we measured.
- Medication/allergy extraction covers a fixed list plus allergy phrases;
  unknown substances rely on the unparsed-mention block, not understanding.
- Webcam capture is upload-based in this prototype.
