# Plan step: out of the way, offered where it matters

Status: approved 2026-11-29 · mockup: https://claude.ai/artifact/9Esq1rzRwbu5srv56qiMtj

## Why

The owner noticed this while using the app. Right after sign-in, the first thing on screen is
"Set up your plan". It asks for a document most people don't have to hand, and gives it a name
(SBC) most people have never heard. Meanwhile the thing they came to do, checking a bill, sits
behind a skip link. An audit works fine without the plan. The plan only adds three things:
- copay, coinsurance and deductible checks
- the deductible and out-of-pocket cards
- automatic visit-limit trackers

Those are worth asking for once someone can see what they get.

## Goals

- Sign-in leads straight to the home page (`#bills`). Nothing stands between a new user and
  their first audit.
- The plan is offered at the two points where its value can be seen:
  1. on the upload page, before an audit runs
  2. on the report, when an audit ran without a plan
- The document is described by what is in it ("lists your copays and deductible"), not by its
  acronym. The other names insurers use for it appear once, in the explainer.

## Non-goals

- Re-checking a past audit against a plan added later. Plan checks happen inside the audit call,
  so a re-check would cost another model call and another of the day's audits. The copy says
  plainly that a plan added now applies to future audits.
- Uploading the plan inside the upload page itself. The plan flow has its own branches: a
  document holding several plans, a confirmation for an older plan year, and errors. Those stay
  on their own screen.
- Asking which insurer someone has.

## Anti-goals

- A plan prompt that nags. It appears at most once per screen, as one muted line, and it never
  blocks anything.
- Copy that implies the audit is weak without a plan. The bill-vs-EOB comparison is the main
  check; the plan is an extra.

## Approaches considered

1. **Keep the first-run screen, reword it.** This is the cheapest option, but it leaves the
   friction the owner noticed in place. Rejected.
2. **Remove the screen. Offer the plan on the upload page and on the report (chosen).** This
   puts the offer where the payoff is visible, keeps the existing plan screen and all its edge
   cases, and only changes routing and copy.
3. **Move the plan dropzone onto the upload page as step 3.** The first audit would get plan
   checks with no detour. But it makes a page we have been working to shorten longer again, and
   it pulls the multi-plan and older-year dialogs into the audit flow. Rejected for now. The
   step-2 line in option 2 gets most of the benefit.

## Design

### Routing

- Sign-in → `#bills`, always. Delete the `ucr-skip-onboarding` gate: the check in
  `enterApp`, the write in the skip handler, and the clear in Reset account.
- The plan screen (`#onboarding`, id unchanged) opens from three places:
  - "Add plan" on the coverage line on `#bills`
  - "Add your plan" on the upload page
  - "Add your plan" on the report

  `openOnboarding(origin)` gets the origins `bills | upload | report`.
- After a successful upload, return to where the user came from:
  - from **upload**: go back to `#upload` with the staged files untouched (`show()` only toggles
    `hidden`, so they survive). The status line now shows the plan.
  - from **bills** or **report**: same as today, go to `#bills` and scroll to the plan card.

  The confirm-older "cancel" branch also returns to the origin.
- The back link reads "Not now — back to your bill" (from upload), "Not now — back to your
  audit" (from report), or "Not now — back to your audits" (from bills). It no longer writes to
  localStorage.

### The plan screen, reworded

```
┌──────────────────────────────────────────────────────┐
│ Add your plan                                        │
│ Your plan sets what you should pay — a $60 specialist│
│ copay, a $1,500 deductible. Add it once and every    │
│ audit also checks the bill against those numbers.    │
│                                                      │
│ ┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐ │
│   📄 Your plan's benefits document                   │
│   The PDF that lists your copays, deductible and     │
│   out-of-pocket max · PDF or photo                   │
│   Not a bill or an insurance letter (EOB)            │
│ └ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘ │
│ ▸ Which document is this, and where do I find it?    │
│                                                      │
│          Not now — back to your bill                 │
└──────────────────────────────────────────────────────┘
```

Explainer body:
> Insurers name it differently: **Summary of Benefits and Coverage (SBC)**, **Plan Document**,
> **Summary Plan Description**, **Evidence of Coverage**, or **Benefits Booklet**. Any of them
> works. If yours is a long booklet, we find the benefits pages in it.
> Where to find it: your insurer's website or app → *Plan* or *Coverage* → *Documents*; your
> open-enrollment email; or ask HR.

The 39-second video link stays.

### Upload page: one status line under step 2

When no plan is on file:
```
  Your plan isn't added, so copays and your deductible aren't checked. Add your plan →
```
When a plan is on file:
```
  ✓ Also checking against your plan: Acme Silver PPO              Change
```

It sits below the "I don't have an EOB" checkbox and above step 3, in a light boxed row.
"Change" opens the plan screen (origin `upload`).

Both are muted at 13.5px, the same style as the itemized-bill video line. Delete the
`no-eob-note` sentence that sends people to "Your coverage" on the bills page; the status line
replaces it.

### Report: the footer becomes an action

Only the `no_plan` case with no plan on file changes:
```
  Not checked against your plan's copays and deductible. Add your plan → future audits will be.
```
The other three reasons (no coverage period, out of plan year, no dates) stay as they are.

### Bills: the coverage line

```
┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐
  No plan added — audits don't check copays or deductibles   Add plan
└ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘
```

### Analytics

- `stage_viewed` already records `onboarding`. Add `origin` to it so that plan adds can be told
  apart by entry point.
- `plan_added` gets the same `origin`.
- Update docs/ANALYTICS.md to match.

### Tests and docs to update

- `test/browser/ui.test.js`: wherever it expects onboarding after sign-in.
- `docs/TESTING.md`: the steps at lines ~259, ~381, ~747 and E7 describe the gate and its skip
  link. Rewrite them to the new routing.
- `DESIGN.md` signature pattern: "Your SBC says $60 copay" becomes "Your plan says…". This is
  finding copy only and needs no design-system change.

## Left to the builder

- Whether "Add your plan →" on the upload page also scrolls the plan screen's dropzone into
  view on phones.
