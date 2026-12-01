# Check back: "Was this right?" on the report

Status: draft, awaiting approval. Small change.

## Why

There has been no real traffic. The plan is to find people with a bill in hand on X,
Craigslist and Nextdoor, and the bar for "this is worth more time" is **three people who
benefited**: either the app found something they confirm was real, or their bill was
actually reduced. People reached by hand can be followed up in the thread they came
from. A stranger who finds the app alone cannot: their sign-in email exists, but the
privacy page says it is for sign-in, and an unasked email after someone uploaded a
medical bill would feel like a breach. So the report has to ask.

## Goals / non-goals / anti-goals

- Goal: hear, the day it happens, that a finding was right or wrong, and get permission
  to ask later whether the bill was fixed.
- Non-goal: an outcomes dashboard, automated follow-up emails, a store of results per
  audit. The alert email says a note arrived; the list is `node functions/followups.mjs`,
  read from the `feedback` collection. (Amended after review: the alert sends at most one
  email per five minutes, so the check-back, tapped seconds after the answer, is the email
  most likely to be swallowed.)
- Anti-goal: anything that reads as tracking. No email is used unless the person tapped
  the button that says it will be. No document content leaves in analytics.

## Approaches (picked: A)

- **A. Through the existing feedback path.** New feedback category `outcome`; the
  existing `FEEDBACK_RECEIVED` alert emails each answer, with the sign-in email
  `submitFeedback` already records. Picked: it reaches you the same day for about a
  day's work.
- B. On the audit document. Erase-everything deletes it, but nothing notifies you and
  finding opt-ins means a script across accounts.
- C. A dedicated callable + collection + alert. A copy of A.

## Design

Placement: a card directly under the report card, `no-print`, like `#sample-cta`.
Shown only when the audit has at least one finding, the viewer is signed in, and it is
not the sample audit. Not shown again for an audit already answered on this browser
(localStorage list of audit ids).

```
┌──────────────────────────────────────────────────────────────┐
│ Was this right?                                              │
│ Tell us if these findings matched what you found.            │
│   [ Yes ]  [ Not sure ]  [ No ]                              │
└──────────────────────────────────────────────────────────────┘
            ↓ after a tap, the same card becomes
┌──────────────────────────────────────────────────────────────┐
│ ✓ Thanks — that helps.                                       │
│ Can we check back in a few weeks to see if your bill got     │
│ fixed? We'll email you@example.com once, about this bill.    │
│   [ Yes, check back ]   No thanks                            │
└──────────────────────────────────────────────────────────────┘
```

- Each tap sends one `submitFeedback` call: category `outcome`, auditId attached as
  today. Messages are fixed strings: `Was this right? yes|not sure|no` and
  `OK to check back: yes`. Screens `report:outcome` and `report:checkback`.
- Analytics: `outcome_answered` { answer: yes | not_sure | no } and `checkback_ok`.
  Fixed enums, nothing from the document, per ANALYTICS.md's rule.
- "No thanks" sends nothing and closes the card.
- A failed send shows the usual `serverMessage` error in the card and keeps the buttons.
- Privacy page gains one sentence: we email you about a bill only if you tapped "Yes,
  check back", and only about that bill; your answer and email are kept with your
  other feedback.

Style: body font, teal buttons (`btn sm` / `btn ghost sm`), no highlighter — nothing
here is found money.

## Tests

- `feedback.test.js`: `outcome` is accepted.
- `ui.test.js`: card hidden with zero findings and on the sample; one tap sends
  category `outcome` with the right message and audit id; the check-back tap sends the
  second note; an answered audit does not ask again.
- Docs: ANALYTICS.md event rows, TESTING.md F1 gains the two taps.

## Left to the builder

Exact CSS within DESIGN.md; the localStorage key name.
