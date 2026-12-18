# CounterSign

**A two-way ASL service counter with a confirmation gate** — IRIS 5 Hackathon prototype.

Translation is probabilistic. A payment, a prescription or a consent is not.
CounterSign translates ASL with Sign-Speak **IRIS 5** (`iris.5.view`), then stops:
money, medication, allergy and consent/refusal are extracted deterministically and
must be confirmed **one field at a time** by the signer before any receipt exists.
There is deliberately no "confirm all" button.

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

## The gate (`gate.js`, shared by app + tests)

1. **Deterministic extraction** — amounts (incl. "fifteen dollars"), medication,
   allergies, consent/refusal. Same transcript → same fields.
2. **Individual confirmation** — one rejection blocks everything.
3. **Confidence floor 0.85** — low confidence never passes, even fully tapped.
4. **Expected ≠ signed = stop** — staff expect $15, signer signed $50 → BLOCK.

Receipts carry a SHA-256 hash of exactly what was confirmed; blocked attempts
are audit-logged.

## Run

```bash
npm test          # 12 adversarial gate tests
npm run dev       # static sample mode at http://localhost:4173
```

Sample mode runs fully in the browser, replaying the measured transcripts above.
Live upload + ASL avatar use serverless routes (`api/translate.js`, `api/avatar.js`)
that read `SIGN_SPEAK_API_KEY` from the server environment — the key never
reaches the browser. Deploy on Vercel and set that one env var to go live.

## Honest limits

- Not yet tested with Deaf users — that feedback is a hard gate before submission.
- Translation is a background job (13–19s measured), not real-time; the UI shows
  an honest waiting state. WebRTC would be the live path.
- Webcam capture is upload-based in this prototype.
