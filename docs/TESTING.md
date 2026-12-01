# Test Plans

What to run before and after a change, and how. History — every "verified on production"
write-up and incident report this file used to carry — is in `docs/TESTING-HISTORY.md`.

## Start here

1. **Run tier 1. It is free and fails faster than you can click.**

   ```
   npm --prefix functions test       # pure functions, cost ledger, plan/usage/crossbill logic
   npm --prefix test/browser test    # doc drift, layout at 375px, rendered copy, E1b/X1/REV1/TAP1
   ```

2. **Pick tier-2 plans from the table below** by what changed, what they cost, and whether they
   wipe data. Each plan says its fixtures, steps and ✓ checkpoints.
3. **Session setup for tier 2:** open https://useclaimright.web.app/app, hard-refresh, already
   signed in. An agent does not sign in and does not create accounts. Snapshot the account first
   if any plan you will run is marked destructive (see **Snapshots**).
4. **After each plan, update its row in the run log.** A plan with no date has not run on the
   current build, whatever its prose says.

⚠️ **The model changed on 2026-11-30** (gemini-3.6-flash → gemini-4-hydrogen at low thinking).
Every run-log result that made a model call predates it. Until re-run, treat those rows as the
last result on 3.6-flash, the way the 2026-08-26 Vertex move was handled.

⚠️ **`fake-sbc.pdf`'s plan year ends 2026-12-31.** From 2027-01-01 the plans that put it on file
(M1, E5) will show "Your plan year ended 2026-12-31 — upload your new SBC.", the upload status
row will read "…ended 2026-12-31, so bills after that aren't checked against it. Replace", and
audits of 2026 fixtures dated inside it still apply the plan. Regenerate the fixture with a 2027
period before then, or expect those three differences.

## Release gate

Before `firebase deploy`:

1. Both tier-1 suites green (above). `firebase.json` runs them as a predeploy step.
2. The server state layers, which a plain `npm test` **skips** without the emulator — so a green
   `npm test` proves neither:
   ```
   export PATH="/opt/homebrew/opt/openjdk/bin:$PATH"
   firebase emulators:exec --only firestore --project demo-useclaimright "npm --prefix functions test"
   npm --prefix functions run test:integration   # with `npm --prefix functions run emulators` running
   ```
   A skip here is a fail for release purposes.
3. **When the prompt, schema, model or thinking level changed:** `node functions/compare-models.mjs`
   must exit 0. It runs the known-answer audits and plan extractions against the live model
   (about $1–2), and it is the only check that a model change has not degraded accuracy.

After the deploy: the owner runs **E1** on production (1 audit) and compares the four totals to
its table. Anything else is a full pass.

## Plans: cost, tier, and when to run them

Daily limits per account: **10 audits, 3 plan uploads.** Destructive plans need a snapshot first.
Tier 1 plans run in `npm test` and cost nothing.

| Plan | Tier | Audits | Plan uploads | Destructive | Suggested day |
|---|---|---|---|---|---|
| E1 | 2 | 1 | 0 | no | 1 — first, with no plan on file |
| E1b | 1 | 0 | 0 | no | `npm test` |
| M1 | 2 | 0 | 1 | no | 1 |
| M2 | 2 | 1 | 0 | no | 1 |
| M3 | 2 | 1 | 0 | no | 1 |
| M4 | 2 | 2 | 0 | no | 1 |
| M5 | 2 | 1 | 0 | no | 1 |
| D1 | 2 | 1 | 0 | no | 1, after M4 |
| M6 | 2 | 0 | 0 | no | 1 |
| E2 | 2 | 1 | 0 | no | 1 |
| E6 | 2 | 1 | 0 | no | 1 |
| M7 | 2 | 1 | 0 | no | 1 |
| E3 | 2 | 0 | 0 | removes the plan | 1, then E5 |
| E4 | 2 | 0 | 1 | no | 1 |
| E5 | 2 | 0 | 1 | no | 1, after E3 |
| R2 | 2 (step 1: 3) | 0 | 0 | no | 1 |
| F1 | 2 | 0 | 0 | no | any |
| X1 | 1 + 2 | 0 | 0 | yes (tier-2 paths delete) | any, snapshot |
| E7 | 2 | 0 | 0 | **yes — wipes the account** | last |
| E8 | 1 (folded into E1, M1) | 0 | 0 | no | `npm test` |
| C1 | 2 | 0 | 1 | replaces the plan | 3 |
| C3 | 2 | 0 | 3 | replaces the plan | 2 |
| C4 | 2 | 1 | 0 | no | blocked — needs its bill generator |
| C5 | 2 | 1 | 0 | no | 2 |
| C6 | 2 | 0 | 1 | replaces the plan | 4, or when the booklet changes |
| FAM1 | 2 | 2 (+1 control) | 0 | no | 2 |
| FAM2 | 2 | 0 | 0 | no | 3, after FAM1 and P1 |
| FAM3 | 1 | 0 | 0 | no | `npm test` |
| FAM4 | 2 | 1 | 0 | no | 2 |
| FAM5 | 2 | 0 | 0 | no | 3, after FAM1 |
| S2 | 2, optional | 1 | 1 | replaces the plan | when the image path changes |
| S4 | 2 | 0 | 1 | replaces the plan | 3 |
| P1 | 2 | 0 | 1 | replaces the plan | 3 |
| IMG1 | 1 | 0 | 0 | no | `npm test` |
| G1 | 3 (owner) | 0 | 0 | takes audits down briefly | when the guard changes |
| A1 | 3 | 0 | 0 | creates an account | optional |
| PAY1 | 2 (card steps: 3) | 0 | 0 | no | when payments change |
| REV1 | 1 | 0 | 0 | no | `npm test` |
| PHONE1 | 1 | 0 | 0 | no | `npm test` |
| TAP1 | 1 | 0 | 0 | no | `npm test` |

**Day 1 (core)** is exactly the daily limit: 10 audits (E1, M2, M3, M4×2, M5, D1, E2, E6, M7) and
3 plan uploads (M1, E4, E5), plus the free plans. Order: E1 → M1 → M2 → M3 → M4 → M5 → D1 → M6 →
E2 → E6 → M7 → E3 → E4 → E5 → R2 → F1, then E7 if you are running it.
**Day 2:** C3 (3 uploads), FAM1, FAM4, C5. **Day 3:** P1 → FAM2 → FAM5 → C1 → S4.
Let the daily cap hit once per pass before resetting counters (see **Shared facts**).

## Who runs what, and what "optional" means here

Three tiers. A plan belongs to one, and the tier is a fact about *what the plan needs*, not
about how important it is.

### 1 — Automated. Every `npm test`, no browser session, no audits, no model

`npm --prefix test/browser test` and `npm --prefix functions test`. Doc drift, layout at 375px,
the message matrix, section detection, the real carrier documents and member booklet read
without a model, and the plans that need no account: E1b, X1's dialog mechanics, REV1, TAP1,
PHONE1, IMG1.

### 2 — Agent-runnable. Claude in Chrome, against production, with screenshots

**The default tier: everything not named in tier 1 or tier 3.** Signed in as the existing account,
driving the real site.

- Modal dialogs are drivable: `find` locates buttons inside a `<dialog>` by name. Esc must be a
  real key press — a synthetic `KeyboardEvent("Escape")` does not close a dialog.
- File uploads: `find` the input, then `file_upload` with the path. Never click a file input.
  AcroForm claim PDFs (C5) do not stage this way; flatten them to PNG first
  (`pdftoppm -r 150`).
- Destructive plans are safe once the account is snapshotted (see **Snapshots**).

**Take a screenshot at every visual ✓ and at every step whose result goes in the run log.** A
run-log row that says "✓ correct" with nothing behind it is what this file exists to stop.

### 3 — Needs a person. Optional, and the suite is not "incomplete" without them

Blocked on something an agent must not do, not on effort. Skip them and say so.

| Plan | Why | What an agent CAN still do |
|---|---|---|
| **A1** | Creates an account and types a password | Nothing. Run it yourself, or leave it |
| **R2**, step 1 only | Signs out and back in, which needs the password | Steps 2-6 — they read whatever audits exist |
| **PAY1**, card steps only | Types card numbers into Stripe, even test ones | Step 1, the paywall gate: no card needed, and it is the step that matters most |
| **G1** | Flips `meta/guard`, a global switch that takes audits down for every user until restored; the agent's classifier refuses it, correctly | Nothing. The owner runs it, or grants the write for one session |

## Run log — what has actually been executed

One row per plan, latest run only. Full write-ups of earlier runs are in
`docs/TESTING-HISTORY.md`. **Model-dependent rows dated before 2026-11-30 predate the switch to gemini-4-hydrogen;
E1, M1 and M2 have been re-run on it.**

| Plan | Last run | By | Result |
|---|---|---|---|
| E1 | 2026-11-30 | person | ✓ gemini-4-hydrogen@low: $2,115.00 / $841.75 / $186.35 / **$822.15** (145.50 + 658.65 + 18.00); the $18.00 is the code-side check, first production run. No dropped quotes. $0.035 |
| E1b | 2026-11-30 | tier 1 | ✓ automated in `ui.test.js` ("E1b: …", two tests). Last manual run 2026-09-09 |
| M1 | 2026-11-30 | person | ✓ gemini-4-hydrogen@low, from the report footer's Add your plan: Acme Silver PPO 2026-01-01 → 2026-12-31; deductible $50.00 of $1,500.00, OOP $0.00 of $6,000.00; Rehabilitation 0/20, Outpatient mental health 0/6. $0.013 |
| M2 | 2026-11-30 | person | ✓ gemini-4-hydrogen@low: $210.00 / $95.00 / $95.00 / **$150.00** — $115 billed-above-allowed + $35 copay mismatch quoting the SBC row; tracker 1 of 20. $0.027 |
| M3 | 2026-09-13 | agent | ✓ $175.00 / $120.00 / $120.00 / **$55.00**, no plan-mismatch findings; tracker 1 of 6 |
| M4 | 2026-09-13 | agent | ✓ "2 audits: 2 bill+EOB pairs"; one review, 3 tabs; landed on Bills & coverage, JUST AUDITED 2 bills · $110.00; consolidated EOB saved once |
| M5 | 2026-09-13 | agent | ✓ nothing pre-selected with 4 saved EOBs; $175.00 / $0.00 / $175.00 / **$175.00**, one `not_in_eob`; no "every line came back missing" warning |
| M6 | 2026-09-13 | agent | ✓ "This plan is already on file."; `meta/usage` unchanged — no plan upload spent |
| M7 | 2026-09-14 | agent | ✓ 💡 banner on the t5 remark, one-click Track it stored `source: "remark"`, limit 6, codes ["90837"] |
| D1 | 2026-09-13 | agent | ✓ hero "FOUND BY COMPARING YOUR BILLS TO EACH OTHER", $175.00, 90837, Feb 12, 2026, Statement A / B without statement numbers; in neither report |
| E2 | 2026-09-13 | agent | ✓ $175.00 / $0.00 / $0.00 / $0.00, no EOB-comparison findings, "there is **no EOB**" copy |
| E3 | 2026-09-13 | agent | ✓ dialog counted "10 limits" against 11 trackers (one remark-sourced); SBC limits went, the remark tracker stayed |
| E4 | 2026-09-13 | agent | ✓ rejected, plan on file untouched. Error copy has since changed to "…Summary of Benefits or plan document." |
| E5 | 2026-09-13 | agent | ✓ replaced with Kaiser: 3 Kaiser trackers, both Acme trackers gone. 14-page SBC took ~100s |
| E6 | 2026-09-13 | agent | ✓ report banner "This EOB may not cover this bill"; $2,115.00 / $0.00 / $845.00 / $2,115.00 |
| E7 | 2026-09-13 | agent | ✓ 0 audits, 0 trackers, 0 eobs, plan gone; `meta/usage` byte-identical. Landed on the since-removed plan screen; the bills-page landing is new (E8, emulator only) |
| E8 | 2026-11-29 | agent | ✓ all eight original steps on the **local emulator** with real Vertex calls. Now folded into E1 and M1 and tier-1 tests |
| X1 | 2026-11-30 | tier 1 + agent | ✓ dialog mechanics, copy and colour automated in `ui.test.js` ("X1: …"). Per-action paths last run on production 2026-09-14: five of six, Cancel/Esc/backdrop each `ROUND TRIP: EXACT`; "delete a saved EOB" never run |
| R2 | 2026-09-09 | agent+you | ✓ steps 2-4; step 1 attested by the owner 2026-09-10, not verified by the agent |
| F1 | 2026-09-13 | agent | ✓ from a report; Firestore `feedback` doc with `screen: "report"` and the auditId |
| A1 | 2026-09-10 | you+agent | ✓ steps 1, 3-6 and the edge cases; step 2's "Send it again" and "Sign out and start again" not covered |
| C1 | 2026-09-12 | agent | ✓ Kaiser CalPERS: deductible **$0**, OOP **$1,500**; no NaN, no "$0 of $0"; coverage examples did not leak in |
| C3 | 2026-09-12 | agent | ✓ Blue Shield $1,000 / **$4,000** (participating, not $6,000); BCBS KS Plan A $1,000 / $5,250; Kansas QHP $2,000 / $8,200 |
| C4 | | | blocked: needs `gen-carrier-pairs.mjs` and its answer key |
| C5 | 2026-09-13 | agent | ✓ UB-04 as images: $0.00 across the four cards, no invented responsibility; footer "no service dates could be read" |
| C6 | 2026-09-13 | agent | ✓ "135 pages … sending the 24 … 3 plans"; all three plans extracted, none pre-selected |
| FAM1 | 2026-09-14 | agent | ✓ Sarah and Matthew attributed from the patient field; each $85.00 / $32.00 / $0.00 / $85.00; "2 bills · $170.00", no hero |
| FAM2 | 2026-09-14 | agent | ✓ deductible **$640.00 of $1,000.00**, "Family target from your plan (SBC)."; OOP $640.00 of $5,000.00 |
| FAM3 | 2026-11-30 | tier 1 | ✓ pairing covered by `batch.test.js`; last production run 2026-09-14 |
| FAM4 | 2026-09-14 | agent | ✓ "This EOB is for someone else." naming both people; $85.00 / $0.00 / $85.00 / $85.00 |
| FAM5 | 2026-09-14 | agent | ✓ badge 1 / 2 (highest member, not household); per-person block; "2 across everyone" |
| S2 | 2026-09-14 | agent | ✓ both documents as PNGs: identical to E1's figures to the cent. S3 (scanned SBC, now merged here): printed figures matched, `outOfPocketMax` came back empty once |
| S4 | 2026-09-14 | agent | ✓ five PNGs: plan name, year and deductible identical to the text run; 5 limits vs 6 |
| P1 | 2026-09-14 | agent | ✓ cms-2025: 2025-01-01 → 2025-12-31, $500 / $1,000 family, 6 limits with CPT hints; out-of-period banner and report footer both fired |
| IMG1 | 2026-09-14 | tier 1 | ✓ automated in `images.test.js` |
| G1 | 2026-09-10 | you | ✓ kill switch 637ms, independence, ceiling across shards. 2026-09-13 pass blocked by the classifier, correctly |
| PAY1 | 2026-09-13 | agent | ✓ payments off: "Appeal letters are coming soon", no letter text on the page |
| REV1 | 2026-11-30 | tier 1 | ✓ steps 1-3 automated in `ui.test.js` ("REV1: …"); step 4 last seen on M5's review screen 2026-09-13 |
| PHONE1 | 2026-11-30 | tier 1 | ✓ `ui.test.js` "phone: …" tests |
| TAP1 | 2026-11-30 | tier 1 | ✓ automated in `ui.test.js` ("TAP1: …", two tests) |

## Known gaps — cases with no plan at all

These have **nothing written for them**, so they are invisible unless listed. Two entries here
became FAM4 and FAM5 and both found real bugs on their first run — keep this list honest rather
than short.

| Gap | Why it might matter |
|---|---|
| **No successful `analyze` end to end below production** | `integration.test.js` covers refusals only. The real order — plan gate, reconcile, EOB total check, evidence check, stored totals — runs nowhere but production |
| **A real EOB and a real itemized bill** | Every bill and EOB the audit reads, we wrote (C4's Cigna sample is the closest). Layout variety across real payers is untested, and it is the hardest part of the product |
| **Same person, two valid EOBs** | Matthew + `family-eob` and Matthew + `matthew-eob` must agree |
| **A child's bill under a parent's name** | A provider may print the guarantor rather than the patient; `personOf` would then merge two people |
| **Two members whose names collide** | A Jr/Sr pair, or "M. Chung" beside "Matthew Chung" — FAM1's failure in reverse |
| **A document still over the page limit after narrowing** | `booklet.test.js` narrows a real 135-page booklet to 24 pages; a document that survives narrowing and is still too long has never been sent |
| **A booklet with no schedule of benefits** | Aetna issues the booklet and the schedule separately; a member uploading only the booklet sends pages with no figures |
| **Rasterised family EOB** | A photo of the household letter that came in the post |
| **EXIF-rotated JPEG** | IMG1 rotates pixels; a real phone photo is stored upright with an orientation tag. The most common real input and the least tested |
| **A figure obscured by glare or shadow** | What matters is whether the model *invents* a figure — the false-positive direction |
| **Two audits at once** | Two tabs, or a second audit started mid-run, against the daily counter |
| **A partly-readable document** | One clear page and one unreadable page in the same PDF |
| **Very long histories** | Dashboard, trackers and cross-bill check are O(audits); nothing has run past ~20 |
| **App Check enforcement** | The client mints tokens; `APP_CHECK=on` has never been switched on, so a request without a token has never been shown to be rejected |
| **iOS Safari and real touch** | PHONE1 is Chromium at a phone viewport, not a phone |

## What you can reorder, and what you can't

Most plans are self-contained. The ones that aren't consume state an earlier plan produced, and
**they fail silently** — a plausible-looking wrong report. Check this table before jumping.

| Plan | Needs first | What breaks if you skip it |
|---|---|---|
| **E1** | **no plan on file** | Its footer and Add-your-plan checks need the no-plan state. Run it before M1, or after E3. |
| **M1** | E1 | E1's EOB applies $50.00, which M1's deductible card reads. |
| M2, M3, M4, M6, E2, D1 | **M1** (plan on file) | The plan-gate assertions pass vacuously with no plan. |
| E3 | M1 | Nothing to remove. |
| E5 | **E3** | Restores what E3 removed. |
| **M5** | **M4** (saves the consolidated EOB) | Picks whatever EOB *is* in the library, and the missing-claim assertion means nothing. |
| **D1** | **M4** | Its single audit pairs with the t2 audit M4 left on file. |
| R2 | M4 | Needs a saved EOB in the library. |
| X1 | M1 + M4 + any audit | Needs an audit, a saved EOB, a plan and a tracker to have something to delete. |
| M7 | **no mental-health tracker** | With a plan on file that tracker exists, so the remark path never appears. Delete it first. |
| FAM2 | **FAM1** and **P1** | Reads FAM1's audits against cms-2025's family figures. |
| FAM5 | **FAM1** | Needs two people's audits sharing a code. |
| PAY1 | any audit **with findings** | A clean audit is free by design. |
| E7 | **run last** | Destructive: wipes the account. |

Free to run in any order, no prior state: **E4, E6, F1, A1, FAM1, P1, G1, C1, C3, C5**, and the
Always-on checks. **C1, C3, C6, P1, S2 and S4 replace the plan on file** — snapshot first, or be
holding the document you will restore from.

**Before any plan that reads the EOB library, expand "My saved EOBs" and look at it.** A library
missing the EOB a plan expects, or holding another provider's, is the likeliest reason a plan
"passes" while asserting nothing.

**Automated tests first:** both tier-1 suites (see **Start here**).

## Shared facts

**Snapshots.** `scripts/account-snapshot.py` round-trips `audits`, `trackers`, `eobs`,
`plan/active` and `meta/usage`. Prove it on a throwaway uid before erasing anything:

```
python3 scripts/account-snapshot.py save    <uid>
python3 scripts/account-snapshot.py restore throwaway-uid
python3 scripts/account-snapshot.py verify  throwaway-uid    # must print EXACT
#   ... run the destructive plan ...
python3 scripts/account-snapshot.py restore <uid>
python3 scripts/account-snapshot.py verify  <uid>            # must print EXACT
```

`restore` creates and updates but does **not** delete documents created since the snapshot —
trackers a new plan added must be removed by hand before `verify` says EXACT. Get the uid from
the signed-in browser: `getAuth().currentUser.uid`.

**Daily limits and resetting them.** 10 audits and 3 plan uploads per account per UTC day, at
`users/{uid}/meta/usage`. The 11th audit shows the dialog "That's today's 10 audits" with the
reset time in local time, and fires `limit_reached` and `error_shown`. A rejected plan upload
(E4) still consumes its allowance. Let the cap hit once per pass, check the dialog, then reset:

```
firebase firestore:delete "users/<uid>/meta/usage" --force
```

This also resets the plan-upload and feedback counts. **Reset account does not reset them** —
that is deliberate, and E7 checks it.

**Kill switch and ceiling.** `meta/guard`: `auditsEnabled`, `plansEnabled`, `dailyCalls` (default
2000 model calls a day across all users). Changed in the console, no deploy. G1 is the plan.

**Phone layout.** Chrome's window cannot be made phone-width, so phone checks run in Playwright
at 375px (`ui.test.js`), or in DevTools device mode by hand.

**Reading the totals tables.** Every plan that spends an audit gives the four totals cards —
Billed, EOB allowed, Your responsibility, Worth disputing — with the arithmetic behind Worth
disputing. Amounts are model-extracted: treat them as ± a few dollars, but **the relationships
must hold exactly** — Worth disputing equals its listed findings summed, and EOB allowed is $0.00
whenever there is no EOB.

**Moving between plans.**
- **Bills & coverage is home** — every sign-in lands there, and so does every batch. The audit
  form is reached from the "**Audit a new bill**" card; **the logo, top left, goes back** from
  anywhere.
- From a report, **New audit** goes straight to a cleared audit form.
- From a review you don't want to analyze, **Start over** costs nothing.
- Staged files you no longer want: the **✕** on each row.
- After a deploy, an open tab may run old JS for up to five minutes; prime it with
  `fetch(url, { cache: "reload" })` before concluding a fix did not work.

---

# The no-plan state

## E1 — No plan on file: honest footer + core audit value
**Use case:** a member who has not added their plan still gets the full bill-vs-EOB audit, the
report says the plan check did not run, and offers the plan right there.
**Data:** `fake-bill.pdf` + `fake-eob.pdf` (ED visit, planted errors). **Cost:** 1 audit.

1. With no plan on file, land on **Bills & coverage**.
   ✓ The "**Audit a new bill**" card is the first thing on the page, above the empty state.
   Under "Your coverage", the dashed reminder "No plan added — audits don't check copays or
   deductibles · Add plan".
2. Click **Start an audit →**. Stage `fake-bill.pdf` on the bill zone, then `fake-eob.pdf` on the
   insurance-letter zone. ✓ One "✓ file ✕" row under each.
   ✓ The upload status row reads "Your plan isn't added, so copays and your deductible aren't
   checked. **Add your plan →**".
3. **Prepare audit →**, review both tabs. ✓ Each tab shows the rendered pages, large, under
   "This is what we send". Member names render in the clear.
4. **Looks right — analyze.**
   ✓ **The four totals cards:**

   | Card | Expected | Why |
   |---|---|---|
   | Billed | **$2,115.00** | the bill's line items |
   | EOB allowed | **$841.75** | the plan's allowed amount |
   | Your responsibility | **$186.35** | what the EOB says you owe |
   | Worth disputing | **$822.15** | $145.50 duplicate + $658.65 billed-above-allowed + $18.00 cost-share error |

   ✓ **Duplicate charge** $145.50 — 80053 billed twice (occurrence table count 2).
   ✓ **Billed above EOB allowed** $658.65 — the bill demands ~$845 against $186.35 responsibility.
   ✓ **Cost-share error** $18.00, high confidence. Written by the code, not the model
   (`applyEobTotalCheck` in `functions/schema.js`): the model copies the EOB's per-line patient
   responsibility amounts and its stated total, and the code adds them up. The finding reads
   "The EOB's per-line patient responsibility amounts add up to $168.35 ($8.24 + $4.55 +
   $124.00 + $27.70 + $3.86), but the EOB states a total of $186.35, $18.00 more than its own
   lines." Its EOB evidence is the stated-total line only.
   ✓ **Charity care eligible** $186.35 is shown but **not** in Worth disputing — an avenue, not an
   overcharge.
   ✓ Sanity check: Worth disputing equals duplicate + billed-above-allowed + cost-share error,
   exactly. If it ever includes the charity-care figure, that is a double-count bug.
   ✓ No cost-share finding at all if the model's stated total disagrees with its own
   `totals.patientResponsibility` (a wrong-column read); any sum-vs-total finding the model wrote
   itself is removed either way.
   ✓ The found-money card is labelled just "**Worth disputing**".
   ✓ Footer: "Not checked against your plan's copays and deductible. **Add your plan →** future
   audits will be."
5. Click **Add your plan →** in the footer. ✓ The plan screen, whose **Not now** link reads
   "Not now — back to your audit"; it returns to the same report. Add nothing — M1 adds the plan.

**False-positive control:** M3 must stay at $55.00 with no `cost_share_error`.

## E1b — Intake and account menu (tier 1)
Automated in `test/browser/ui.test.js`: "E1b: the audit form opens at step 1, reveals step 2 on
a bill, and counts a batch" and "E1b: the disclosure keeps its load-bearing sentence outside the
toggle, and the menu's erase is red". Covers the dropzone copy, the three step headings, step
2's collapsed inputs and its hint, the reveal transition, two bills accumulating into
"2 audits: 0 bill+EOB pairs, 2 with no EOB.", the EOB explainer's place in step 2, the
disclosure (open on a first visit, collapsed on return, the name sentence never behind the
toggle) and the red "Reset account — erase all my data".

Not automated: the account menu's email wrapping, which needs a signed-in account. Glance at
it during any tier-2 pass.

---

# Main case — the plan journey

## M1 — Add the plan from the upload page
**Use case:** a member adds their plan where they meet the question — setting up an audit — and
comes back to the bill they staged.
**Data:** `fake-sbc.pdf` (Acme Silver PPO: deductible $1,500/$3,000, OOP $6,000/$12,000, period
2026-01-01 → 2026-12-31, mental health 6/yr, rehab 20/yr, a planted "$60 copay" rehab row), and
`series/t2-bill.pdf` to stage. **Cost:** 1 plan upload.

1. **Start an audit**, stage `t2-bill.pdf`, click **Add your plan →** on the status row.
   ✓ The "**Add your plan**" screen; its **Not now** link reads "Not now — back to your bill".
2. Drop `fake-sbc.pdf`. ✓ Review screen, single document: no tab strip; the page is the plan
   itself, never a previously uploaded bill. **Looks right — analyze.**
3. ✓ Back on the upload page with `t2-bill.pdf` still staged, and the row reads
   "Also checking against your plan: Acme Silver PPO · **Change**" (a ✓ before it).
   Remove the staged bill with its **✕**.
4. Click the logo. Under **Your coverage**:
   ✓ One line: "✓ Plan on file: Acme Silver PPO", "2026-01-01 → 2026-12-31", **View · Replace ·
   Remove**.
   ✓ Two trackers tagged "**from your plan (SBC) — check the codes**" (6/yr mental health,
   20/yr rehab).
   ✓ Deductible card "**$50.00 of $1,500.00**" — "Individual target from your plan (SBC)."
   ($50.00 is E1's EOB; it reads $0.00 only if E1 did not run.)
   ✓ **View** toggles the stored plan text.

## M2 — Audit with a planted plan violation
**Use case:** the audit quotes the plan against the bill and highlights the dollar gap.
**Data:** `series/p1-bill.pdf` + `series/p1-eob.pdf` (PT 97110, 2026-03-20; EOB member
responsibility $95 vs the plan's "$60 copay, deductible does not apply"). **Cost:** 1 audit.

1. Upload both, Prepare, review, analyze.
   ✓ **The four totals cards:**

   | Card | Expected | Why |
   |---|---|---|
   | Billed | **$210.00** | the bill's line items |
   | EOB allowed | **$95.00** | what the plan allowed |
   | Your responsibility | **$95.00** | what the EOB says you owe |
   | Worth disputing | **$150.00** | $115.00 billed-above-allowed + $35.00 copay mismatch — and nothing else |

   ✓ "**Copay doesn't match your plan**" ($35.00, medium confidence): mono `SBC` quote of the
   rehab row, mono `BILL` quote, ending in highlighted "**$35.00 you may not owe**".
   ✓ "**Billed above EOB allowed**" ($115, high confidence).
   ✓ Tracker line "Rehabilitation…: visit 1 of 20". ✓ No "not checked" footer.

## M3 — Consistent claim: no false positives + combined deductible sourcing
**Use case:** plan terms that agree with the EOB stay silent; the deductible card merges the
plan's target with the EOB's progress.
**Data:** `series/t1-bill.pdf` + `series/t1-eob.pdf` (90837, $175 billed, $120 to deductible —
consistent with the plan's "$0 coinsurance after deductible" row). **Cost:** 1 audit.

1. Upload both, Prepare, review, analyze.
   ✓ **The four totals cards** — the "t-series shape" other plans refer to:

   | Card | Expected | Why |
   |---|---|---|
   | Billed | **$175.00** | the bill's line items |
   | EOB allowed | **$120.00** | what the plan allowed |
   | Your responsibility | **$120.00** | applied to the deductible, per the plan |
   | Worth disputing | **$55.00** | billed-above-allowed only ($175 − $120) |

   ✓ NO plan-mismatch findings and NO `cost_share_error`. One "Billed above EOB allowed" $55 is
   expected.
   ✓ Mental-health tracker: "visit 1 of 6".
   ✓ Deductible card: "**$120.00 of $1,500.00** — Individual target from your plan (SBC). As
   stated on your most recent EOB (2026-01-15)."

## M4 — Batch with a consolidated EOB, plan still applied
**Use case:** many bills and one EOB in a single review pass; plan checks apply to every audit.
**Data:** `series/t2-bill.pdf`, `series/t3-bill.pdf`, `series/t-eob.pdf` (consolidated, covering
t1–t3; leave "save this EOB" checked). **Cost:** 2 audits.

1. Add the bills first, then the EOB (the EOB zone opens once a bill is staged).
   ✓ Summary "2 audits: 2 bill+EOB pairs."; button "Start 2 audits →".
2. Start. ✓ Per-document extraction progress, then ONE review screen with 3 tabs and
   "Reviewing <name> — document N of 3".
3. Confirm once. ✓ "Analyzing audit 1 of 2… 2 of 2", then the batch **lands on Bills & coverage**.
   ✓ A "JUST AUDITED" block: "**2 bills** · **$110.00** worth disputing", one row per audit.
   ✓ Each row opens that audit; each report has the t-series shape ($175 / $120 / $120 / $55).
   ✓ The same two bills also appear in their provider group below.
   ✓ No false `not_in_eob` for t2/t3; no `deductible_misapplied`; each audit's `serviceDates`
   holds only its own bill's date.
   ✓ Mental-health tracker reaches 3/6; deductible $360.

## M5 — EOB library reuse + missing-claim detection
**Use case:** a saved consolidated EOB is reused for the next bill; a claim it does not cover is
flagged. **Data:** `series/t4-bill.pdf` alone (April — not in the consolidated EOB).
**Cost:** 1 audit.

1. Expand "My saved EOBs". ✓ The consolidated EOB is saved ONCE despite two audits sharing it.
2. Stage `t4-bill.pdf`.
   ✓ With more than one saved EOB, **nothing is pre-selected**, and the label reads "Choose which
   saved EOB covers this bill — the wrong one makes an audit look clean when it isn't". Pick the
   consolidated Testville EOB. (A single saved EOB is pre-selected.)
3. Prepare, review, analyze.
   ✓ Review: "Using saved EOB: …", tab labelled "EOB (saved)", and a note that its text was kept
   and the file was not, so there are no pages (REV1 step 4).
   ✓ "**On the bill, missing from the EOB**" (`not_in_eob`); mental-health tracker 4/6.

   | Card | Expected | Why |
   |---|---|---|
   | Billed | **$175.00** | the bill's line items |
   | EOB allowed | **$0.00** | the EOB never adjudicated this visit |
   | Your responsibility | **$175.00** | nothing allowed, so all of it |
   | Worth disputing | **$175.00** | one `not_in_eob` |

   ✓ **No** "every line came back missing" warning — that needs 2+ `not_in_eob` findings — and
   **no** mismatched-pair warning, because the bill and EOB share code 90837. E6 is the same
   totals with the warning shown; that discrimination is the point.

## M6 — Plan lifecycle: duplicate re-upload
**Use case:** re-uploading the same plan never re-extracts or spends an upload.
**Data:** the same `fake-sbc.pdf`, via **Replace**. **Cost:** 0.

1. Replace → the same document → confirm.
   ✓ "**This plan is already on file.**" — immediate, no "Reading your plan's terms…", no plan
   upload consumed (`meta/usage` unchanged); its **Not now** link reads "Not now — back to your
   audits".
   ✓ The same with a scanned plan: the check hashes the file bytes first.

## M7 — Zero-entry tracking from remarks
**Use case:** when an EOB remark prints the limit, one click tracks it — no typing.
**Data:** `series/t5-bill.pdf` + `series/t5-eob.pdf`. **Cost:** 1 audit.

1. Delete the mental-health tracker (with a plan on file it already exists, and the remark path
   never appears). Audit the t5 pair. ✓ The t-series shape.
2. ✓ The 💡 banner: "Your insurer mentioned a benefit limit for 90837 — Psychotherapy, 60
   minutes ('5 of 6 covered outpatient mental health visits used this plan year.')" with
   **Track it**. ONE click creates the tracker with no form: Firestore shows `limit: 6`,
   `codes: ["90837"]`, `source: "remark"`, and no "check the codes" tag.
   ✓ The manual form is labelled "**Add a limit the insurer mentioned**".

The t4–t6 run (3 audits, tracker red after t6, deductible $720 of $1,500) adds nothing the
remark regex tests (`usage.test.js`, "a remark naming the benefit between 'covered' and 'visits'
still suggests a tracker") do not already pin.

## D1 — Bills & coverage dashboard, incl. cross-bill duplicate
**Use case:** the cumulative view, and the one finding no single audit can produce — the same
visit billed on two statements.
**Data:** `series/t2-bill-rebill.pdf` + `series/t2-eob.pdf` (a second statement for the 2026-02-12
visit — same provider, same 90837, different statement date and account number), with M4's t2
audit on file and the plan on file. **Cost:** 1 audit.

1. Audit the re-bill pair. ✓ Its report has the t-series shape, and **no duplicate finding** —
   no single audit can see it. Click the logo.
2. ✓ **Hero card**: "FOUND BY COMPARING YOUR BILLS TO EACH OTHER", **$175.00 at stake**, "The
   same visit is on two statements", naming the provider, 90837 and Feb 12, 2026, with
   Statement A / Statement B each showing its audited date and amount — never a statement
   number — and "Why this was flagged". Clicking a statement opens that audit.
3. ✓ **Your bills**: one group per provider (differing extraction casing is still one group),
   sorted by amount at stake, header pill "worth disputing across 1 provider".
4. ✓ **Your coverage**: deductible sourced "Individual target from your plan (SBC). As stated on
   your most recent EOB (…)."; the out-of-pocket card carries the same sourcing.

The negative control — the same bill audited twice, or as a PDF and a photo, is not a duplicate —
is pinned by `crossbill.test.js` ("the SAME bill audited twice is never a duplicate",
"REGRESSION: the same bill as a PDF and as a photo is ONE paper", "billKeyOf: the same statement
survives the model attaching a field label"). Do not spend audits on it.

---

# Exceptions

## E2 — No EOB (bill-only) with a plan on file
**Use case:** bill-only audits still get plan checks.
**Data:** `series/t5-bill.pdf`, "I don't have an EOB" ticked. **Cost:** 1 audit.

1. Stage the bill, tick the checkbox. ✓ The note: "No EOB yet? We can still catch duplicate
   charges and coding issues on the bill itself. … the audit gets stronger when it arrives."
2. Prepare, review (one document, no tab strip), analyze.
   ✓ NO EOB-comparison finding types (`billed_vs_allowed_mismatch`, `not_in_eob`,
   `cost_share_error`).

   | Card | Expected | Why |
   |---|---|---|
   | Billed | **$175.00** | the only figure a bill alone supports |
   | EOB allowed | **$0.00** | forced to zero with no EOB |
   | Your responsibility | **$0.00** | likewise |
   | Worth disputing | **$0.00** | t5 is clean |

   ✓ The report says there is **no EOB** rather than calling the bill and EOB consistent.
   ✓ No "not checked" footer (2026-05-13 is in the plan year).

## E3 — Remove the plan
**Use case:** removing the plan reverts to the no-plan state; the member's own limits survive.
**Cost:** 0. **Destructive:** removes the plan (E5 restores it).

1. **Remove** on the plan line. ✓ Dialog "Remove your plan?": "Acme Silver PPO will be removed,
   and audits will no longer be checked against it. N limits this plan set up will go with it.
   Limits you added yourself, or accepted from an EOB, stay." — **Remove plan**, red. "2 limits"
   is right straight after M1; the count is however many plan-created trackers are on file (1
   after M7 deletes the mental-health one).
2. Confirm. ✓ "No plan added — audits don't check copays or deductibles · Add plan" returns.
   ✓ Plan-created trackers are gone; a remark tracker (M7) stays.
   ✓ The deductible card falls back to EOB-stated values ("As stated on your most recent EOB"),
   with no "from your plan" line; with no EOB figures at all the cards disappear.

## E4 — Wrong document on the plan dropzone
**Use case:** a non-plan upload is rejected cleanly, storing nothing.
**Data:** `series/t6-bill.pdf` as the plan. **Cost:** 1 plan upload (spent even on rejection).

1. **Add plan** (or **Replace**), drop it, confirm the review.
   ✓ "**This doesn't look like a Summary of Benefits or plan document.**" in the error slot.
   ✓ Nothing stored; a plan already on file is untouched.

## E5 — Restore the plan
**Data:** `fake-sbc.pdf`. **Cost:** 1 plan upload.

1. ✓ **Add plan** under "Your coverage" opens "Add your plan" with a real dropzone and "Not now —
   back to your audits". **Replace** on a plan line opens the same screen.
2. Upload `fake-sbc.pdf`. ✓ M1's step-4 checkpoints repeat; trackers update in place — no
   duplicates.

## E6 — Wrong EOB paired with a bill
**Use case:** pairing the wrong EOB is called out, not reported as "you may not owe the whole bill".
**Data:** `fake-bill.pdf` (ED, 2026-06-12) + `series/p1-eob.pdf` (PT, 2026-03-20). One bill and one
EOB pair regardless of filename. **Cost:** 1 audit (steps 1-2 are free).

1. Stage both, Prepare. ✓ "1 audit: 1 bill+EOB pair." The review screen carries no warning — the
   check runs on the report.
2. Optional, free: **Start over**, stage `p1-bill.pdf` + `p1-eob.pdf`, Prepare — a genuine pair.
3. Analyze the mismatched pair. **Assert on the report you get straight after the run**, not a
   re-opened one — they take different code paths, and only the re-opened one was checked for
   months.
   ✓ Above the totals: "⚠️ **This EOB may not cover this bill.** They share no service dates and
   no procedure codes. …"

   | Card | Expected |
   |---|---|
   | Billed | ~$2,115.00 |
   | EOB allowed | **$0.00** |
   | Your responsibility | ≈ the bill |
   | Worth disputing | ≈ the whole bill, never more than Billed |

   ✓ A mismatched pair that yields **zero** findings must still show the warning, with copy
   saying "nothing wrong" carries no weight against the wrong EOB.

## X1 — Destructive confirmations (tier 1 + per-action paths)
**Automated** in `ui.test.js`: "X1: the confirm dialog asks the question, names the verb, and
every dismissal declines" drives the real dialog through **Reset account** (no data needed):
title "Erase everything?", verb "Erase everything", red, and Cancel, a real Esc press and a
backdrop click each close it without erasing. "X1: every confirm in app.js asks a question with
a verb, and only the older-plan one is not red" checks all six call sites' copy.

**Tier 2, with data on the account (snapshot first):** for each of delete an audit · delete a
saved EOB · remove the plan · stop tracking a limit · replace a plan with an older one, open the
dialog and decline once. ✓ The page stays responsive and nothing is deleted. "Delete a saved
EOB" has never been run on production.

## E7 — Reset account returns you to a fresh home page
**Use case:** "erase all my data" means a genuinely fresh account.
**Cost:** 0. **Destructive: wipes the account. Snapshot first** (see **Shared facts**), or run it
last on a scratch account.

1. With a plan on file, **☰ → Reset account — erase all my data**, confirm.
   ✓ After the reload: **Bills & coverage**, with "No plan added — audits don't check copays or
   deductibles · Add plan".
   ✓ Firestore: 0 audits, 0 eobs, 0 trackers, no `plan` documents.
   ✓ `meta/usage` byte-identical before and after — reset does not buy audits.
2. Contrast **E3**: removing only the plan leaves everything else.

What reset leaves behind is a known gap against `web/privacy.html`'s promise: the Auth account
and email, `feedback` documents, `meta/usage`, and server logs.

## E8 — The plan is offered where it matters (folded into E1 and M1)
The first-run plan gate was removed on 2026-11-29. What E8 checked now lives elsewhere:
- landing on Bills & coverage with no plan screen in the way: E1 step 1, R2 step 1;
- the status row and the Add-your-plan round trip from the upload page: M1;
- the report footer's Add-your-plan link and its way back: E1 step 5;
- back labels per origin, where each exit returns, the status-row copy per plan state and the
  footer choice: `planentry.test.js`;
- **Start over** on a plan's review keeps the staged bill: `ui.test.js` "plan flow: Start over
  keeps the staged bill and clears the plan banner".

## R2 — Home routing, the "Worth disputing" label, and the pairing summary (step 1 needs a person)
**Data:** any existing audits; a saved EOB in the library (after M4). **Cost:** 0.

1. Sign out and back in. ✓ **Bills & coverage**, already populated — no flash of "No bills
   audited yet".
2. ✓ The feedback bubble is visible on the bills list, the audit form and reports.
3. Open any report. ✓ The fourth card reads exactly "**Worth disputing**".
4. ✓ **The logo** returns to the list from every screen while signed in (never the marketing
   page); "New audit" goes to the form.
5. ✓ "**Audit a new bill**" shows "EOB on file: …" when the library has one; "Start an audit →"
   opens a cleared form.
6. Stage two bills with no EOB file and a saved EOB selected.
   ✓ "**2 audits**: 0 bill+EOB pairs, 2 **with your saved EOB**."
   ✓ Tick "I don't have an EOB": it changes in place to "2 with **no** EOB". Untick, re-pick: it
   changes back.
   ✓ On the review screen the saved EOB is its own tab. **Start over**, then ✕ both bills.

## F1 — Feedback widget
**Cost:** 0 audits (20 feedback a day).

1. ✓ The teal chat bubble, bottom-right, on the audit form and reports; NOT on sign-in, the plan
   screen, processing or review.
2. Click it → "Send feedback", Bug/Idea/Other, textarea, Send. Send a note.
   ✓ "Thanks — we read every note." and the card closes itself.
   ✓ Firestore `feedback` holds uid, email, message, category, screen and — from a report — the
   auditId.
3. On a report with findings (not the sample), the **Was this right?** card sits under the report.
   Tap **Yes**. ✓ An alert email: category `outcome`, "Was this right? yes", the audit id and your
   address. ✓ The card asks "Can we check back in a few weeks…" with your email.
   Tap **Yes, check back**. ✓ "We'll check back with you." ✓ `node functions/followups.mjs` lists
   this audit under "OK to check back". A second alert email arrives only if five minutes passed
   since the first — the alert's floor (docs/ALERTS.md), so its absence is not a failure.
   ✓ Re-open the same audit: no card. Each tap is one of the 20 feedback a day.
   No thanks, a failed send and the sample are covered by `ui.test.js` ("outcome: …", "sample: …").

# Auth

## A1 — Two ways in, and the failures a real person hits (OPTIONAL — needs a person)
**Data:** a throwaway address. **Cost:** 0.

1. **Create an account** (email + password). ✓ Lands on **Confirm your email**. ✓ The toggle reads
   "I already have an account" and "Forgot password?" is hidden (also in `ui.test.js`).
2. **Confirm.** ✓ "I've confirmed it — continue" before opening the link says "Not confirmed yet.
   Open the link in the email, then try again." ✓ After the link: **Bills & coverage**.
   ✓ "Send it again" shows "Sent — check your inbox, and your spam folder."
   ✓ "Sign out and start again" returns to the sign-in card.
3. **Sign out, sign back in.** ✓ No confirm screen the second time.
4. **Google** lands the same place and never sees the confirm screen.
5. ✓ Exactly two routes: "Continue with Google" and email + password.

**Edge cases — our copy, never a raw `Firebase: Error (auth/…)`:**
- Wrong password, and an unknown email in sign-in mode → the SAME "That email and password don't
  match. Check both, or reset your password." (enumeration protection makes them
  indistinguishable, and the app must not pretend otherwise).
- Existing email in sign-up mode → "That email already has an account — sign in instead."
- Password under 6 characters → "Passwords need to be at least 6 characters."
- Malformed address → "That doesn't look like an email address."
- Empty email or password → asks for it, no network call.
- Provider switched off → "Password sign-in isn't switched on for this app yet. Use Continue
  with Google."
- "Forgot password?" with an address that has no account → the same "check your inbox".
- Enter submits from both fields; the button disables in flight.
- ✓ The error renders under "Sign in", above "Create an account · Forgot password?".
- ✓ After a credential failure only: "No account yet? Create one with this email.", keeping both
  typed values. Not after a network failure.

**Known limitation:** the confirm gate is client-side. `firestore.rules` does not require
`email_verified`, so it stops a typo, not an attacker.

# Carrier, family, scans and real documents

## C1 — A plan with no deductible at all
**Data:** `test-fixtures/carrier/kaiser-calpers-2026.pdf` (run `test-fixtures/carrier/fetch.sh`
first — gitignored). Kaiser CalPERS, 14 pages, "The plan's overall deductible $0".
**Cost:** 1 plan upload. **Replaces the plan.**

| Check | Expected |
|---|---|
| Extracted deductible | `0`, individual and family — not null, not borrowed from the previous plan |
| Deductible card | absent, or sensible at zero. **Never** "met $0 of $0" with a full bar, never NaN |
| Out-of-pocket | **$1,500** individual — the medical limit, not the $8,650 prescription one on the same line |
| Coverage examples (pp. 12-14) | "Peg is Having a Baby" and the like are NOT extracted as benefits |

## C3 — Three more carrier layouts
**Data:** `blueshield-ppo-2026.pdf`, `bcbsks-plan-a-2026.pdf`, `qhp-ks-2026.pdf`.
**Cost:** 3 plan uploads. **Replaces the plan.**

For each: deductible and out-of-pocket match what `test/browser/carrier.test.js` reads from the
text layer; the plan year is the printed 2026 one; the plan name is the carrier's.
✓ **Blue Shield out-of-pocket $4,000** — the participating-provider figure, not $6,000
non-participating. This is the network-split test (C2's document could not fail it and was cut).

## C4 — A real carrier EOB against a bill we wrote (blocked)
**Data:** `eob-cigna-sample.pdf` (real) + a bill generated to match it. **Blocked** until
`gen-carrier-pairs.mjs` and `carrier-expected.json` exist. **Cost:** 1 audit per planted defect.

| Bill says | Expected finding |
|---|---|
| responsibility $60.00 against the EOB's figure | `billed_vs_allowed_mismatch`, for the exact difference |
| a line the EOB does not carry | `not_in_eob` |
| the same CPT twice on one date | `duplicate_charge` |
| everything agreeing | **no findings** — the negative control, not optional |

Cigna's sample is a 2015 claim: against a 2026 plan the report should say the service dates fall
outside the plan year.

## C5 — A provider claim form is not a patient bill
**Data:** `claim-ub04-montana.pdf` or `claim-cms1500-montana.pdf`, flattened to PNG
(`pdftoppm -r 150`). **Cost:** 1 audit.

✓ The report must **not** invent a patient responsibility — a claim form has no such field.
Either it audits sensibly or says it is a claim form; today it returns $0.00 across the cards with
"no service dates could be read from this bill".

## C6 — A member's own plan booklet, end to end
**Data:** `test-fixtures/private/booklet.pdf` (2026) or `booklet-2027.pdf` — gitignored, not
fetchable; see `test-fixtures/private/README.md`. **Cost:** 1 plan upload. **Replaces the plan.**

The client half is automated in `test/browser/booklet.test.js` (narrowing to 24 of 135 pages,
pdf.js agreeing with poppler). On production:
1. ✓ Review: "Your plan document is **135 pages**. We're sending the **24** that look like the
   benefits schedule — it covers **3 plans** (…)".
2. ✓ All three plans extracted (EPO $0, PPO $500/$1,500, HDHP $2,500/$5,000); none pre-selected
   unless the member's EOBs agree on one; a choice survives a re-upload.
3. ✓ The plan year is read from the cover ("Revised 01-01-2026") and Plan Information; if the
   status row says the plan "doesn't state its plan year", no bill is checked against it — record
   which.

## FAM1 — Two family members are not one person billed twice
**Data:** `family/matthew-bill.pdf`, `family/sarah-bill.pdf`, `family/family-eob.pdf` — both bills
90686, $85.00, 03/10/2026, and **both name Matthew as GUARANTOR** (the trap). **Cost:** 2 audits
(+1 for the control).

1. Audit Matthew's bill + the family EOB. ✓ ≈ $85.00 worth disputing, one
   `billed_vs_allowed_mismatch`.
2. Audit Sarah's bill + the family EOB. ✓ Same shape.
3. Logo. ✓ **No duplicate hero.** ✓ "2 bills · $170.00", rows named **Matthew** and **Sarah**.
4. ✓ The audits are attributed to **Matthew T. Testpatient** and **Sarah L. Testpatient** — from
   the patient field. Both "Matthew" means the model took the guarantor.

**Control (+1 audit):** `emma-bill.pdf` + the family EOB. ✓ A `duplicate_charge` of $210.00 IS
reported (99213 twice on one statement). Suppressing duplicates wholesale passes steps 1-3 and
fails here. Re-auditing the same bill is pinned by `crossbill.test.js`; do not spend an audit on it.

## FAM2 — A family plan measures against the FAMILY deductible
**Data:** FAM1's audits, with `real-sbc/cms-2025.pdf` on file (P1): $500 individual / $1,000
family. `family-eob.pdf` states $640.00 of $1,000.00 family met. **Cost:** 0.

1. **Your coverage.** ✓ "**$640.00 of $1,000.00**", "Family target from your plan (SBC).", not past
   100%, no conflict warning. ✓ Out-of-pocket the same way against the family maximum.

The scope edge cases (individual EOB, a figure matching neither, no EOB figure) are pinned by
`plan.test.js` ("an individual EOB still picks the individual limit", "a limit matching NEITHER
figure is still a genuine conflict", "with no EOB figure, individual is the default").

## FAM3 — A consolidated EOB pairs with a differently-named bill (tier 1)
Pairing is pure and pinned by `functions/test/batch.test.js`: "one bill and one EOB pair even
when the filenames disagree", "the one-and-one rescue does not fire when there is real
ambiguity", "matching stems still pair normally, untouched by the rescue". Any tier-2 plan that
stages `matthew-bill.pdf` + `family-eob.pdf` (FAM1) sees it on screen.

## FAM4 — The wrong family member's EOB
**Data:** `family/matthew-bill.pdf` + `family/sarah-eob.pdf` (Sarah's own statement, same code,
same day). **Cost:** 1 audit.

1. Audit the pair. ✓ "⚠️ **This EOB is for someone else.** The bill is for **Matthew T.
   Testpatient**, but this statement covers **Sarah L. Testpatient**. …" — and it outranks the
   generic mismatched-pair copy, which would be false here.
2. ✓ FAM1 must still show no such warning: the consolidated EOB lists every member.

## FAM5 — Plan limits are counted per member
**Data:** FAM1's audits (Matthew and Sarah both 90686). **Cost:** 0.

1. Create a tracker over 90686 with limit 2. ✓ The badge shows the **highest single member**
   (1 / 2), not the household (2 / 2). ✓ A per-person line names both, with "Counted per person —
   … **2 across everyone**". ✓ The level follows the per-member figure.

The counting itself is pinned by `usage.test.js` ("visitsUsed: a household is counted per member,
not pooled", "one person is unchanged", "a name written two ways is one person", "audits with no
patient land in one unattributed bucket"). This plan checks the card renders it.

## S2 — Degraded scans: an EOB and a plan as images (optional)
Every document reaches the model as page images, PDF or photo alike, so text-versus-scan is no
longer a distinction. What is left worth a run is image *quality*.
**Data:** `by-plan/S1-scan-read-by-model/scanned-bill-1.png` + `by-plan/S2-scanned-eob/eob-scan.png`;
`by-plan/S3-scanned-sbc/sbc-scan.png` (`fake-sbc.pdf` rasterised). **Cost:** 1 audit + 1 plan
upload. **The plan upload replaces the plan.**

1. Audit the two PNGs. ✓ Within a few dollars of E1's table; `eobPatients` read from the scan.
2. Upload the SBC scan. ✓ Every **printed** figure matches M1 — name, period, deductible,
   out-of-pocket. Inferred CPT codes may differ; that is why trackers say "check the codes".
   The last run lost `outOfPocketMax` once — record whether it recurs.

## S4 — A genuinely multi-page scan
**Data:** `by-plan/S4-multipage-scan/` — `real-sbc/cms-2025.pdf` as five PNGs at 110dpi.
**Cost:** 1 plan upload. **Replaces the plan.**

1. Drop all five on the plan dropzone. ✓ Five page pills on review, each renders.
2. ✓ Plan name, period and deductible identical to P1's run; the limits deeper in the document
   are found.

## IMG1 — Image edge cases (tier 1)
Automated in `test/browser/images.test.js`: every accepted image becomes one render with no text;
rotated and upside-down images are accepted (the reviewer judges legibility); HEIC is refused with
instructions naming Settings → Camera → Formats. Not covered: EXIF-rotated JPEGs, photos of
screens, creased pages (see **Known gaps**).

## P1 — Extraction works on documents we did not write
**Data:** `real-sbc/cms-2025.pdf`. **Cost:** 1 plan upload. **Replaces the plan.**

1. Upload it. ✓ "Insurance Company 1: Plan Option 1", 2025-01-01 → 2025-12-31, deductible $500 /
   $1,000, out-of-pocket $2,500 / $5,000. ✓ Limits carry CPT hints (home health 60,
   rehabilitation 60).
2. ✓ It is out of period: the plan line shows "Your plan year ended 2025-12-31 — upload your new
   SBC.", and an audit of a 2026 bill reports "Not checked against your plan — this bill's
   service dates fall outside your plan year (ended 2025-12-31)."
3. Leave it on file for FAM2.

`cms-2019.pdf` and `cms-older.pdf` are the same $500 / $1,000 plan; the carrier SBCs (C1, C3) are
the layout variety now.
✓ `real-eob/cms-sample-eob.pdf` on the plan dropzone is rejected as E4 is (optional, +1 upload).

## G1 — The spend guard stops model calls without a deploy (owner only — needs a person)
**Data:** Firestore `meta/guard`. **Cost:** 0 audits.

1. `auditsEnabled = false`. Try an audit. ✓ "**Audits are paused right now.**" in well under a
   second — a model call takes 10-20s, so the latency proves none was made. ✓ Nothing charged,
   no audit written.
2. Set it back to `true`. ✓ The next audit runs, no deploy.

Independence, the ceiling across shards, fail-open and day scoping are pinned by
`guard.test.js` and `integration.test.js`.

## PAY1 — Buying an appeal letter (sandbox only — card steps need a person)
**Prerequisite:** `PAYMENTS=on` in `functions/.env` and a redeploy, plus sandbox
`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. An unsigned POST to the webhook returns **400**
when on, **503** when off.
**Data:** any audit WITH findings. **Cost:** $0 real money.

Stripe test cards: `4242 4242 4242 4242` succeeds · `4000 0000 0000 0002` declined ·
`4000 0000 0000 9995` insufficient funds · `4000 0025 0000 3155` 3-D Secure.

1. **The gate.** Generate dispute email. ✓ With payments **off**: "Appeal letters are coming
   soon", "Nothing here is blocked in the meantime". With payments **on**: the paywall card,
   "Unlock this letter — $4.99". ✓ Either way, **no letter text anywhere on the page** and no
   raw error.
2. **Cancel** on Stripe's page. ✓ Back on the app, paywall still showing, no charge.
3. **Buy** with 4242. ✓ "UseClaimRight appeal letter", $4.99, Sandbox badge; the letter appears
   with your bill and EOB quoted; no `?paid=1` left in the address bar.
4. Refresh, re-open, Generate again. ✓ Free every time; Stripe shows one payment.
5. A DIFFERENT audit with findings. ✓ The paywall again — per-audit.
6. Declined card. ✓ Not returned as paid; still locked.
7. An audit with NO findings. ✓ "Good news — this audit found no discrepancies…", no paywall.
8. Stripe dashboard. ✓ One payment per purchase; webhook deliveries **200**.

⚠️ **Switch it off afterwards:** `PAYMENTS=off` and redeploy — deleting the variable does not
work, a deployed function keeps it. Verify with an unsigned POST → **503**.

## REV1 — The review screen shows the pages we send (tier 1)
Automated in `ui.test.js`: "REV1: the review screen shows one page large, pills only for several,
and text when there are no pages" — a one-page bill shows "This is what we send", one page, no
pills and no tab strip; a `.txt` bill shows its text and no page view; a five-page plan shows five
pills, page 1 active, and pill 3 moves to "Page 3 of 5".
Step 4, a saved EOB showing "its text was stored … the file itself was not", needs a saved EOB
and is checked in M5.

## PHONE1 — Phone layout (tier 1)
`ui.test.js` "phone: …" tests at 375×812: no horizontal overflow, no form control under 16px,
tap targets at 44px (except reCAPTCHA's inline attribution links), "Worth disputing" first, no
element escaping its bordered box.

## TAP1 — One rule for what is tappable (tier 1)
**If a card or row exists to do ONE thing, the whole card or row is the target**; destructive
controls stay their own target with room around them. Automated in `ui.test.js`:
"TAP1: the audit card is one target for pointer and keyboard" (a click in the card's padding,
Enter and Space on the focused `role="button"` card) and "TAP1: a bill row opens its audit
anywhere, and ✕ deletes without opening it" (the real row markup and handlers out of
`renderDashboard`: the row's edge opens the audit; the ✕ deletes and does **not** also open it).

---

# Reference

## Always-on checks (every pass)
- **Evidence is real:** spot-check two findings per pass — the quoted line must appear verbatim
  in the document it cites. Check each audit's `droppedUnverified`: non-zero means the model
  invented evidence and `verifyEvidence` dropped it; read the log.
- **Disclosure:** the audit form's "Where your documents go" summary names "Google's Gemini models
  on Vertex AI" and says the documents include "your name and everything else printed on them".
- **Daily cap:** once per pass (see **Shared facts**).

## Background-tab check
Chrome freezes `requestAnimationFrame` in hidden tabs. After touching extraction: start an audit,
switch tabs during "Reading your documents…", wait ~30s, come back. ✓ Extraction completed
(pdf.js renders with `intent:"print"`).

## The cost ledger
Every way a request can end, and what it charges. `functions/test/budget.test.js` is this table;
a new failure path needs a row before it can be merged.

| outcome | member's daily count | shared spend ceiling |
|---|---|---|
| the model ran and answered | +1 | +1 |
| audits or plans paused (kill switch) | 0 | 0 |
| global ceiling reached | 0 | 0 |
| the model failed, or returned invalid output | 0 | 0 |
| duplicate plan (caught before the model) | 0 | 0 |
| not a plan (E4 — the model ran and said so) | +1 | +1 |
| "Replace anyway" on an older plan | +1 total | +1 total |

## The integration layer
`functions/test/integration.test.js` runs the real exported handlers against the Firestore
emulator. It covers refusal and accounting paths, not a successful audit (see **Known gaps**).
It skips without the emulator, which is why the release gate runs it explicitly.

## The message matrix
`test/browser/messages.test.js` lists every `HttpsError` the server throws and whether the member
reads it or a fallback. Adding a throw without classifying it fails the suite.

## Not covered, by design
- Cross-bill duplicates spanning **different providers for the same visit** (facility +
  physician): the detector keys on provider on purpose.
