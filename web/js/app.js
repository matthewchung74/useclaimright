import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup,
  signOut,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail,
  sendEmailVerification,
  connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore, collection, query, orderBy, getDocs, getDocsFromServer, doc, getDoc,
  getDocFromServer, deleteDoc, addDoc, updateDoc, serverTimestamp, connectFirestoreEmulator,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  planYearWindow, visitsUsed, latestAccumulators, suggestedTrackers, warningLevel,
} from "./usage.js";
import { getFunctions, httpsCallable, connectFunctionsEmulator } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";
import { getAnalytics, logEvent } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app-check.js";
import { firebaseConfig, APP_CHECK_SITE_KEY } from "./firebase-config.js";
import { extractText } from "./extract.js";
import { pairFiles, classifyFile, uniqueDocs } from "./batch.js";
import { planYearStartMonthFrom, mergeSbcTrackers, deductibleTarget, oopTarget, targetLabel, planYearEndFrom } from "./plan.js";
import { crossBillDuplicates, runningTotals, groupAuditsByProvider, splitJustAudited, billKeyOf } from "./crossbill.js";
import { documentsRelated, wrongPatient } from "./eobmatch.js";
import { personKey } from "./person.js";
import { planBackLabel, planReturnSection, uploadPlanStatus, noPlanFooter } from "./planentry.js";
import { outcomeMessage, CHECKBACK_MESSAGE, ANSWERED_KEY, answeredIds, withAnswered, shouldAskOutcome } from "./outcome.js";

const $ = (id) => document.getElementById(id);
let currentSection = "signin";
const show = (id, params = {}) => {
  // Every screen transition goes through here, so this is the whole funnel in
  // one line. Defined above track(); both are module-level and only ever called
  // after evaluation, so the ordering is fine.
  if (currentSection !== id) track("stage_viewed", { stage: id, ...params });
  currentSection = id;
  for (const s of document.querySelectorAll("main > section")) s.hidden = s.id !== id;
  // Feedback bubble lives on the calm screens only — never over a review or spinner.
  const fbVisible = id === "bills" || id === "upload" || id === "report";
  $("fb-bubble").hidden = !fbVisible;
  if (!fbVisible) $("fb-card").hidden = true;
  // Rendered on every arrival so it is current after a round trip to the plan
  // screen, which is the point of offering the plan from here.
  if (id === "upload") renderUploadPlanStatus();
  window.scrollTo(0, 0);
};

if (!firebaseConfig.apiKey) {
  document.body.innerHTML =
    '<p style="max-width:32rem;margin:4rem auto;font-family:sans-serif">App not configured yet — fill in <code>web/js/firebase-config.js</code> (run <code>firebase apps:sdkconfig web</code>).</p>';
  throw new Error("firebase-config.js is empty");
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const functions = getFunctions(app, "us-central1");
// Local emulator wiring (firebase emulators:start) — dev/testing only.
if (["localhost", "127.0.0.1"].includes(location.hostname)) {
  connectAuthEmulator(auth, "http://localhost:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "localhost", 8080);
  connectFunctionsEmulator(functions, "localhost", 5001);
}
const analyzeFn = httpsCallable(functions, "analyze", { timeout: 300_000 });
const extractPlanFn = httpsCallable(functions, "extractPlan", { timeout: 300_000 });
const submitFeedbackFn = httpsCallable(functions, "submitFeedback", { timeout: 30_000 });
const generateLetterFn = httpsCallable(functions, "generateLetter", { timeout: 30_000 });
const choosePlanFn = httpsCallable(functions, "choosePlan", { timeout: 30_000 });
const createCheckoutSessionFn = httpsCallable(functions, "createCheckoutSession", { timeout: 30_000 });
// App Check attests that a request came from this app, not a script holding a
// minted account. Skipped when no site key is set — the Functions must stay on
// enforceAppCheck: false until both halves are in place, or every call 403s.
if (APP_CHECK_SITE_KEY) {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  });
}

let analytics = null;
try { analytics = getAnalytics(app); } catch { /* blocked or unsupported — fine */ }
// ---------- Analytics ----------
//
// ONE RULE, and it is not negotiable: no property may be derived from the
// contents of a document. No amounts, provider names, procedure codes, service
// dates, patient names, and no filenames — a filename is very often the patient's
// name. Everything below is structural: counts, booleans, and fixed enums whose
// values are enumerated in this file. If a property cannot be predicted by
// reading this source, it does not belong in an event.
//
// The funnel this answers: land → sign in → stage files → spend an audit → see a
// report → generate the letter. Plus where people fall out, which is the half
// that events named after successes can never tell you.
const track = (name, params) => {
  try { analytics && logEvent(analytics, name, params); } catch {}
};

// Errors are classified into a fixed vocabulary rather than forwarded. The
// message is app copy, but copy interpolates filenames in places, and this
// keeps that from ever becoming an analytics payload by accident.
const ERROR_REASONS = [
  [/daily limit|allowance|today's \d+ /i, "limit_reached"],
  [/itemized bill is required/i, "no_bill_staged"],
  [/don't have an EOB|no matching EOB/i, "eob_unacknowledged"],
  [/doesn't look like a Summary of Benefits/i, "not_an_sbc"],
  [/too large|20MB/i, "file_too_large"],
  [/email and password don't match/i, "bad_credentials"],
  [/already (registered|in use)/i, "email_in_use"],
  [/password/i, "password_problem"],
  [/enter your email/i, "email_missing"],
  [/couldn't read|unreadable|no text/i, "extraction_failed"],
  [/analysis error|try again/i, "analysis_failed"],
];
// The shape of a finished audit, structurally. "found" is a boolean rather than
// the dollar figure on purpose: whether the product worked is answerable without
// ever putting a number derived from someone's bill into analytics.
const auditShape = (data) => ({
  findings: (data?.findings || []).length,
  found: ((data?.totals?.totalAtStake) || 0) > 0,
  plan_applied: !!data?.planApplied,
});

const errorReason = (msg) => {
  for (const [re, slug] of ERROR_REASONS) if (re.test(msg)) return slug;
  return "other";
};

const OCR_CONFIDENCE_THRESHOLD = 75;

// Page images travel as bare base64; the data: prefix is a browser convenience.
const b64 = (dataUrl) => String(dataUrl).slice(String(dataUrl).indexOf(",") + 1);
// One path in, one path out. A PDF arrives as page images with text: "", an HTML
// or .txt file as text with no images, and the model gets whichever it is. The
// browser deliberately no longer reads a PDF's text layer for its own purposes:
// a second, invisible copy of the document is what let two guards run on text
// the review screen never showed, and then silently stop working.
const asDoc = (d) => (d ? { text: d.text || "", images: (d.images || []).map(b64) } : { text: "", images: [] });

// Confidence is a property of TEXT EXTRACTION, and a scanned page has none —
// the model reads it, and reports no score. Null means "no signal", which is
// not the same as zero; Math.min would have turned every scan into a low-
// quality warning.
const ocrConfidenceOf = (docs) => {
  const scores = docs.filter(Boolean).map((d) => d.confidence).filter((c) => typeof c === "number");
  return scores.length ? Math.min(...scores) : 100;
};

// A confirmation the app controls. Native confirm() is unstyled, cannot explain
// itself beyond one line, cannot mark which button is the dangerous one — and it
// freezes the renderer, so every destructive path was untestable by automation.
// Returns a promise so call sites read the same as they did.
// The server sends two kinds of failure. Most are diagnostics — an internal
// error, a dropped connection — and a member gets nothing from their wording.
// Two are copy, written to be read: resource-exhausted carries the daily
// allowance message, and unavailable carries the spend guard's "paused right
// now", which is the only thing that explains why retrying immediately will
// fail again too.
//
// Only resource-exhausted was ever surfaced. Flipping the guard off left every
// path saying "please try again", which is advice that cannot work and hides a
// deliberate, temporary pause behind what reads like a bug. Found by running G1
// on 2026-09-10; the guard itself was returning the right message all along.
const serverMessage = (e) =>
  e?.code === "functions/resource-exhausted" || e?.code === "functions/unavailable" ? e.message : null;

// The member's own daily cap and the global spend ceiling both arrive as
// resource-exhausted, and only the first is what showLimitDialog describes. The
// server marks the global one; an older deploy sends no details at all, so this
// keeps showing the dialog exactly as before rather than silently hiding it.
// The document paths — analyze and extractPlan — throw invalid-argument only for
// things a member can act on: a missing document, too many pages, pages too
// large, "this isn't a Summary of Benefits". Dropping those for a generic
// "please try again" hands someone with a 15MB scan advice that cannot work.
// submitFeedback also throws invalid-argument, but with schema errors that are
// ours to fix rather than theirs to read, so it stays on serverMessage alone.
const docMessage = (e) =>
  serverMessage(e) ?? (e?.code === "functions/invalid-argument" ? e.message : null);

const showLimitIfPersonal = (e, kind) => {
  if (e?.code === "functions/resource-exhausted" && e?.details?.scope !== "global") showLimitDialog(kind);
};

function confirmAction({ title, body, confirmLabel = "Confirm", danger = false }) {
  const dlg = $("confirm-dialog");
  $("cd-title").textContent = title;
  $("cd-body").textContent = body;
  $("cd-ok").textContent = confirmLabel;
  $("cd-ok").classList.toggle("danger", danger);
  return new Promise((resolve) => {
    const done = (answer) => {
      $("cd-ok").onclick = null;
      $("cd-cancel").onclick = null;
      dlg.onclose = null;
      dlg.onclick = null;
      if (dlg.open) dlg.close();
      resolve(answer);
    };
    $("cd-ok").onclick = () => done(true);
    $("cd-cancel").onclick = () => done(false);
    // Esc and backdrop dismissal must read as "no", never as consent.
    dlg.onclose = () => done(false);
    // A click on the backdrop lands on the <dialog> element itself; a click on
    // its contents does not. Without this the backdrop swallowed the click and
    // left the dialog open, which reads as a frozen page.
    dlg.onclick = (e) => { if (e.target === dlg) done(false); };
    dlg.showModal();
  });
}

// ---------- Auth ----------

$("google-signin").onclick = () =>
  signInWithPopup(auth, new GoogleAuthProvider())
    .then(() => track("signed_in", { method: "google" }))
    .catch((e) => setError("signin-error", authError(e)));

// Firebase's own messages are diagnostics, not copy: "Firebase: Error
// (auth/invalid-credential)." tells a member nothing and looks broken. Map the
// ones a real person actually hits; anything unmapped falls through to the raw
// message rather than a vague catch-all, because a message we have not seen
// before is more useful than "Something went wrong".
const AUTH_MESSAGES = {
  "auth/invalid-credential": "That email and password don't match. Check both, or reset your password.",
  "auth/invalid-login-credentials": "That email and password don't match. Check both, or reset your password.",
  "auth/wrong-password": "That email and password don't match. Check both, or reset your password.",
  // Normally unreachable, and deliberately kept. Firebase's email enumeration
  // protection (on by default) returns auth/invalid-credential for an unknown
  // address AND a wrong password, so the app cannot distinguish them and must
  // not appear to — verified on production 2026-08-25. This fires only if that
  // protection is switched off in the Console, which would be a decision to
  // leak account existence, not an accident.
  "auth/user-not-found": "No account with that email. Create one below, or sign in with Google.",
  "auth/email-already-in-use": "That email already has an account — sign in instead.",
  "auth/weak-password": "Passwords need to be at least 6 characters.",
  "auth/invalid-email": "That doesn't look like an email address.",
  "auth/missing-password": "Enter your password.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
  "auth/network-request-failed": "Couldn't reach the server. Check your connection and try again.",
  // Password sign-in is enabled per project. Without it every attempt fails
  // with this, and the message should say so rather than blame the member.
  "auth/operation-not-allowed": "Password sign-in isn't switched on for this app yet. Use Continue with Google.",
};
const authError = (e) => AUTH_MESSAGES[e?.code] || e?.message || "Sign-in failed. Try again.";

// One form, two modes. A separate sign-up screen doubles the markup to change
// one verb and one call, and makes "wrong mode" a navigation problem instead of
// a click.
let signupMode = false;
function setSignupMode(on) {
  signupMode = on;
  $("password-signin").textContent = on ? "Create account" : "Sign in";
  $("toggle-signup").textContent = on ? "I already have an account" : "Create an account";
  $("password-input").setAttribute("autocomplete", on ? "new-password" : "current-password");
  $("forgot-password").hidden = on;
  setError("signin-error", "");
  $("reset-sent").hidden = true;
  $("signin-suggest").hidden = true;
}

$("toggle-signup").onclick = (e) => { e.preventDefault(); setSignupMode(!signupMode); };

// The failures that mean "no account here" and "wrong password" alike. Firebase
// returns the same code for both while email enumeration protection is on, so
// this set is exactly the ambiguity — never a network error or a rate limit,
// where suggesting sign-up would send someone down the wrong path entirely.
const AMBIGUOUS_CREDENTIAL = new Set([
  "auth/invalid-credential", "auth/invalid-login-credentials",
  "auth/wrong-password", "auth/user-not-found",
]);

// Switch to create-account mode keeping what is already typed. setSignupMode
// only changes labels and autocomplete, so both fields survive — the point of
// the one form, two modes design is that this costs a click and no re-entry.
$("go-signup").onclick = (e) => {
  e.preventDefault();
  setSignupMode(true);
  $("password-input").focus();
};

$("password-signin").onclick = async () => {
  const email = $("email-input").value.trim();
  const password = $("password-input").value;
  if (!email) return setError("signin-error", "Enter your email.");
  if (!password) return setError("signin-error", "Enter your password.");
  setError("signin-error", "");
  const btn = $("password-signin");
  btn.disabled = true;
  try {
    if (signupMode) {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      // Started here so the link is on its way before the verify screen
      // renders, and deliberately not awaited: a slow or failing send must not
      // hold up an account that already exists. showVerify awaits this same
      // promise and is where any failure is reported.
      sendVerificationOnce(cred.user);
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    track("signed_in", { method: signupMode ? "password_signup" : "password" });
  } catch (e) {
    setError("signin-error", authError(e));
    // Only where the code genuinely cannot tell "no account" from "wrong
    // password". Offered, never taken automatically.
    $("signin-suggest").hidden = signupMode || !AMBIGUOUS_CREDENTIAL.has(e?.code);
  } finally {
    btn.disabled = false;
  }
};

// Enter submits from either field — a two-field form where the keyboard does
// nothing is a form people fight with.
for (const id of ["email-input", "password-input"]) {
  $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") $("password-signin").click(); });
}

$("forgot-password").onclick = async (e) => {
  e.preventDefault();
  const email = $("email-input").value.trim();
  if (!email) return setError("signin-error", "Enter your email first, then choose “Forgot password?”.");
  setError("signin-error", "");
  try {
    await sendPasswordResetEmail(auth, email);
    $("reset-sent").hidden = false;
  } catch (e2) {
    // Never confirm or deny that an address has an account: that turns the
    // reset form into an account-existence oracle.
    if (e2?.code === "auth/user-not-found") $("reset-sent").hidden = false;
    else setError("signin-error", authError(e2));
  }
};

$("menu-btn").onclick = (e) => {
  e.stopPropagation();
  $("menu").hidden = !$("menu").hidden;
};
document.addEventListener("click", (e) => {
  if (!$("menu").hidden && !$("menu").contains(e.target) && e.target !== $("menu-btn")) $("menu").hidden = true;
});

$("signout").onclick = () => signOut(auth);

// Dev helper doubling as "delete my data": wipes every owner-deletable
// document so the account behaves like a fresh sign-up. Server-managed
// rate-limit counters are Function-owned and intentionally survive.
$("reset-account").onclick = async () => {
  $("menu").hidden = true;
  if (!await confirmAction({
    title: "Erase everything?",
    body: "This deletes every audit, saved EOB, tracker and your plan. It cannot be undone. Today's usage counters stay as they are.",
    confirmLabel: "Erase everything", danger: true,
  })) return;
  const uid = auth.currentUser.uid;
  // The whole plan collection, not plan/active by name: extractPlan parks a
  // pending extraction alongside it, and "erase everything" that leaves a copy
  // of your plan behind is not what the dialog promised.
  const colls = ["audits", "eobs", "trackers", "plan"];
  try {
    for (const coll of colls) {
      // Read from the server, not the cache: a stale or partial cache would
      // hand us fewer documents than exist and the wipe would quietly miss them.
      const snap = await getDocsFromServer(collection(db, `users/${uid}/${coll}`));
      for (const d of snap.docs) await deleteDoc(d.ref);
    }

    // Verify before claiming success. "Erase all my data" must never reload
    // into a screen that still lists the data it promised to delete.
    const left = [];
    for (const coll of colls) {
      const n = (await getDocsFromServer(collection(db, `users/${uid}/${coll}`))).size;
      if (n) left.push(`${n} ${coll}`);
    }
    if (left.length) throw new Error(`${left.join(", ")} could not be deleted`);

    location.reload();
  } catch (e) {
    console.error(e);
    // Reset is reached from the account menu, so the error has to land on the
    // home screen — the audit form's error slot would be on a hidden section.
    // Deliberately no reload: reloading here is what makes a failed wipe look
    // like a successful one.
    show("bills");
    setError("bills-error", `Erase did not finish: ${e.message}. Your data is unchanged or partly deleted — try again, and tell us if it keeps failing.`);
  }
};

// ---------- Email confirmation (password accounts only) ----------
//
// A Google account arrives with emailVerified already true, so this whole path
// is invisible to it.
//
// The gate is client-side, which makes it a guard against the honest typo —
// which is what it is for — and NOT a security boundary. firestore.rules does
// not require request.auth.token.email_verified, and adding that one line is
// what would make it real. Deliberately not in this change: those rules lock
// out every account created before this shipped, so they must not go live until
// sending is confirmed working on production.
// One automatic send per session — and "per session" has to count a send that
// is still IN FLIGHT. Creating an account fires onAuthStateChanged immediately,
// so the sign-up path and the verify screen it routes to both ran before either
// could set a flag on completion, and Firebase got asked twice. Holding the
// promise makes the guard the send itself rather than its result.
let verifySend = null;

async function sendVerification(user) {
  try {
    await sendEmailVerification(user);
    return null;
  } catch (e) {
    return authError(e);
  }
}

// Cleared again if the send failed, so a failure does not count as the one
// allowed attempt and leave the screen with nothing on its way.
function sendVerificationOnce(user) {
  if (!verifySend) {
    verifySend = sendVerification(user).then((err) => {
      if (err) verifySend = null;
      return err;
    });
  }
  return verifySend;
}

function showVerify(user) {
  $("verify-email").textContent = user.email || "";
  setError("verify-error", "");
  $("verify-sent").hidden = true;
  show("verify");
  // Unconditional: the guard lives in sendVerificationOnce. This is also the
  // one place a send failure is reported — the sign-up path deliberately does
  // not report it, because both await the same promise and two copies of the
  // same error on two screens is worse than one on the screen you end up on.
  sendVerificationOnce(user).then((err) => { if (err) setError("verify-error", err); });
}

$("verify-resend").onclick = async () => {
  const user = auth.currentUser;
  if (!user) return;
  const btn = $("verify-resend");
  btn.disabled = true;
  setError("verify-error", "");
  const err = await sendVerification(user);
  if (err) setError("verify-error", err);
  else $("verify-sent").hidden = false;
  btn.disabled = false;
};

$("verify-continue").onclick = async () => {
  const user = auth.currentUser;
  if (!user) return;
  const btn = $("verify-continue");
  btn.disabled = true;
  setError("verify-error", "");
  try {
    // reload() refreshes emailVerified on the user object; getIdToken(true)
    // refreshes the same claim inside the ID token, which is a separate cache
    // and the one Firestore rules read. Without the second call the app would
    // believe the address is confirmed while the server still did not.
    await user.reload();
    await user.getIdToken(true);
    if (auth.currentUser?.emailVerified) await enterApp(auth.currentUser);
    else setError("verify-error", "Not confirmed yet. Open the link in the email, then try again.");
  } catch (e) {
    setError("verify-error", authError(e));
  } finally {
    btn.disabled = false;
  }
};

$("verify-signout").onclick = (e) => { e.preventDefault(); signOut(auth); };

// The signed-in landing sequence. Shared by onAuthStateChanged and the verify
// screen's "I've confirmed it", because confirming an address has to land in
// the same place a fresh sign-in does, not in a second, subtly different one.
async function enterApp(user) {
  // Plan first: the coverage cards and the dashboard's plan-year window read
  // activePlan, so loading history in parallel raced it — the out-of-pocket
  // card silently vanished and the deductible credited the EOB for the SBC's
  // limit, depending on which query returned first.
  await loadPlan();
  // Both awaited before routing: the bills list IS the home screen, so
  // showing it mid-query would flash "no bills audited yet" at a user who
  // has plenty.
  await loadHistory();
  // No first-run plan screen. It stood between a new member and the audit they
  // came for, asking for a document most people do not have to hand. The plan
  // is offered where its value shows instead: the upload page, the report and
  // the bills page (planentry.js).
  show("bills");
  // Returning from Stripe. Last, and only after history is loaded, because it
  // opens a specific audit and would otherwise be overridden by the routing
  // above.
  await resumeAfterCheckout();
}

// ---------- The sample audit ----------
//
// A visitor is asked for an account before being shown a single result. This
// renders one, from a committed fixture, with no sign-in and no model call.
//
// It goes through renderReport() — the REAL one — rather than a second copy of
// the report laid out on the marketing page. That is the whole design: on
// 2026-08-28 the dashboard was found duplicated inside <section id="upload">
// with 17 duplicated element ids, so getElementById always returned the wrong
// copy and the visible one was never populated. A hand-built sample report is
// that failure with a slower fuse, and the copy that rots is the one prospects
// see. Through the real renderer, drift is not possible.
const sampleMode = () => new URLSearchParams(location.search).get("sample") === "1";

async function showSample() {
  // Not awaited before the section switch, so a slow fetch does not leave the
  // visitor on a blank screen wondering.
  const res = await fetch("/sample-audit.json", { cache: "no-cache" });
  const data = await res.json();
  // Nothing may act on a report with no document behind it: no letter, no
  // delete, no re-open. The call to action here is signing up.
  lastAuditId = null;
  renderReport(data, {});
  $("gen-email").hidden = true;
  $("new-audit").hidden = true;
  $("sample-banner").hidden = false;
  $("sample-cta").hidden = false;
  show("report");
}

onAuthStateChanged(auth, async (user) => {
  document.body.classList.toggle("authed", !!user);
  // Before both branches. The URL has to be linkable by anyone — signed out for
  // a visitor, signed in so it can be shared and tested — and a signed-in person
  // who follows the link wants the sample, not to be bounced to their dashboard.
  if (sampleMode()) {
    // A sample that 404s must fall through to the normal route rather than
    // becoming a dead screen.
    try { await showSample(); return; } catch (e) { console.error("sample failed", e); }
  }
  if (!user) {
    verifySend = null; // the next account gets its own send
    show("signin");
    return;
  }
  $("user-email").textContent = user.email || "";
  for (const el of document.querySelectorAll(".ask-email")) {
    el.textContent = user.email || "your sign-in email";
  }
  // Arrivals are counted from auth state, not the sign-in click: Firebase keeps
  // the session, so a returning member never clicks. See docs/ANALYTICS.md.
  track("session_authed", {
    fresh: Date.now() - Date.parse(user.metadata?.creationTime ?? 0) < 120_000,
    verified: !!user.emailVerified,
  });
  // Before anything loads. Nothing below this line runs for an unconfirmed
  // address, so no plan, no history and no checkout resumption happens behind
  // the gate.
  if (!user.emailVerified) { showVerify(user); return; }
  await enterApp(user);
});

// Where the plan screen was opened from: "upload" | "report" | "bills". Every
// way out of the plan flow returns there (planReturnSection).
let planReturnTo = "bills";

function openOnboarding(origin) {
  planReturnTo = origin;
  $("skip-onboarding").textContent = planBackLabel(origin);
  setError("onboarding-error", "");
  show("onboarding", { origin });
}

$("skip-onboarding").onclick = (e) => {
  e.preventDefault();
  show(planReturnSection(planReturnTo, "cancelled"));
};

function renderUploadPlanStatus() {
  const st = uploadPlanStatus(activePlan?.structured, todayISO());
  $("plan-status-text").textContent = st.text;
  $("plan-status-link").textContent = st.linkText;
  $("plan-status").classList.toggle("checking", st.checking);
}

$("plan-status-link").onclick = (e) => { e.preventDefault(); openOnboarding("upload"); };

// The daily caps exist because the app is free and every audit is a real model
// call we pay for. A one-line red error made that read as a malfunction, so the
// limit gets its own dialog that says what the cap is and why it exists.
// Server counters roll over on the UTC date (functions/index.js checkRateLimit),
// so the reset is shown in the user's own timezone rather than as "UTC".
function showLimitDialog(kind) {
  const audits = kind !== "plans";
  // How many people hit the ceiling is the number that decides whether the cap
  // is protecting the budget or capping the business.
  track("limit_reached", { kind: audits ? "audits" : "plans" });
  const reset = new Date();
  reset.setUTCHours(24, 0, 0, 0);
  const sameDayLocal = reset.toDateString() === new Date().toDateString();
  $("ld-title").textContent = audits ? "That's today's 10 audits" : "That's today's 3 plan uploads";
  $("ld-lead").innerHTML = audits
    ? `UseClaimRight is free, and every audit is a real AI reading of your documents line by line —
       which costs us money each time. Capping it at <b>10 a day</b> is what keeps it free for
       everyone, and stops an automated script from running the bill up.`
    : `Reading a plan document is the same kind of paid AI call as an audit, so plan uploads
       get their own smaller cap of <b>3 a day</b>. You only need one per plan year, so this is
       usually only hit while testing.`;
  $("ld-reset-local").textContent =
    reset.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) +
    (sameDayLocal ? " today" : ` on ${reset.toLocaleDateString([], { weekday: "long" })}`);
  const dlg = $("limit-dialog");
  if (typeof dlg.showModal === "function") dlg.showModal();
}

function setError(id, msg) {
  const el = $(id);
  el.textContent = msg;
  el.hidden = !msg;
  // Clearing an error is not an error. Every visible failure in the app passes
  // through here, which makes this the only honest view of where people stall.
  if (msg) track("error_shown", { where: id, reason: errorReason(msg) });
}

// ---------- Pipeline state ----------

// Originals live ONLY in this object and are wiped after the user confirms
// the review screen. They are never transmitted.
let state = null;

function resetState() {
  state = {
    bill: null, // {text, previews, method, confidence}
    eob: null,
    activeDoc: "bill",
  };
  $("bill-file").value = "";
  $("eob-file").value = "";
  $("eob-picked").textContent = "";
  $("step-eob").classList.remove("open");   // a fresh form starts collapsed again
  $("step2-hint").hidden = false;
  $("saved-eob").value = "";
  setError("upload-error", "");
  batchFiles = [];
  batchQueue = null;
  batchIndex = 0;
  batchDocs = null;
  batchDocIndex = 0;
  // "I don't have an EOB" is a choice about ONE audit, not a standing
  // preference. Left ticked it disabled the EOB dropzone for every later
  // audit, suppressed saved-EOB pre-selection, and quietly forced bill-only
  // runs — the user just hit this mid-suite. Unticked before the selection
  // below, which bails out while it is checked.
  if ($("no-eob").checked) {
    $("no-eob").checked = false;
    $("no-eob").dispatchEvent(new Event("change"));
  }
  // After the file list is cleared — a stale EOB row from the previous audit
  // would otherwise suppress the saved-EOB pre-selection (bug found live).
  defaultEobSelection();
  renderSavedEobLabel();
  renderFiles();
  setBatchLabels(null);
}

// "No EOB" mode: bill-only audit with reduced scope.
$("no-eob").onchange = () => {
  const skip = $("no-eob").checked;
  $("no-eob-note").hidden = !skip;
  $("dz-eob").classList.toggle("disabled", skip);
  if (skip) {
    batchFiles = batchFiles.filter((b) => b.role !== "eob");
    $("eob-picked").textContent = "";
  }
  renderFiles(); // the summary names the EOB in play, so it changes with this
};

// Every file lands in one list, shown under the zone that matches its role.
// The filename decides bill vs EOB when it clearly says so (so "drop them all
// at once" works on either zone); otherwise the zone it landed in decides.
for (const kind of ["bill", "eob"]) {
  const input = $(`${kind}-file`);
  const zone = $(`dz-${kind}`);
  input.onchange = () => {
    addFiles([...input.files], kind);
    input.value = "";
  };
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("drag"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault(); zone.classList.remove("drag");
    if (e.dataTransfer.files[0]) addFiles([...e.dataTransfer.files], kind);
  });
}

// ---------- Files & pairing ----------

let batchFiles = []; // [{file, name, role}] everything uploaded, either zone
// Audit ids from the run that just finished, pinned at the top of the bills
// list. Session-scoped on purpose — it answers "what just happened", not
// "what is true", so it never persists and is cleared when a new run starts.
let justAuditedIds = [];
let batchQueue = null; // [{bill: File, eob: File|null, savedEob}] while a batch runs
let batchIndex = 0;
let batchDocs = null; // unique docs for the review-all screen (one tab each)
let batchDocIndex = 0;

const sameFile = (a, b) => a.name === b.name && a.file.size === b.file.size;

function addFiles(files, zoneKind) {
  let addedEob = false;
  for (const file of files) {
    const named = classifyFile(file.name);
    const entry = { file, name: file.name, role: named === "unknown" ? zoneKind : named };
    if (batchFiles.some((b) => sameFile(b, entry))) continue;
    batchFiles.push(entry);
    if (entry.role === "eob") addedEob = true;
  }
  if (addedEob) { // fresh file wins over a saved-library selection
    $("saved-eob").value = "";
    $("eob-picked").textContent = "";
  }
  setError("upload-error", "");
  renderFiles();
}

// The saved EOB that a run would actually use — the same condition run-audit
// applies, so the pairing summary and the run agree.
const appliedSavedEob = () =>
  !$("no-eob").checked && $("saved-eob").value
    ? savedEobs.find((e) => e.id === $("saved-eob").value)
    : null;

function renderFiles() {
  const { pairs, billOnly, orphanEobs } = pairFiles(batchFiles);
  // Step 2 appears once there is a bill to pair it with, and stays once shown —
  // collapsing it again mid-flow would yank content out from under someone who
  // is removing one file of several. Driven from here rather than the change
  // handler so it is correct on every path that mutates the list, including
  // batchBackToPanel() after a mid-batch error.
  if (batchFiles.some((b) => b.role === "bill")) {
    $("step-eob").classList.add("open");
    $("step2-hint").hidden = true;   // the prompt to add a bill has been answered
  }
  for (const kind of ["bill", "eob"]) {
    const list = $(`${kind}-list`);
    list.innerHTML = "";
    for (const entry of batchFiles.filter((b) => b.role === kind)) {
      const row = document.createElement("div");
      row.className = "batch-row";
      row.innerHTML = `<span class="fname">✓ ${escapeHtml(entry.name)}</span><button class="rm" title="Remove">✕</button>`;
      row.querySelector(".rm").onclick = () => {
        batchFiles = batchFiles.filter((b) => b !== entry);
        renderFiles();
      };
      list.appendChild(row);
    }
  }
  const audits = pairs.length + billOnly.length;
  const summary = $("audit-summary");
  summary.hidden = batchFiles.length < 2;
  if (!summary.hidden) {
    summary.innerHTML = [
      // Bills without an uploaded EOB are not necessarily bill-only: a selected
      // saved EOB is attached to each of them at run time, so say so here
      // rather than reporting "no matching EOB" for a bill that has one.
      `<b>${audits} audit${audits === 1 ? "" : "s"}</b>: ${pairs.length} bill+EOB pair${pairs.length === 1 ? "" : "s"}${billOnly.length ? `, ${billOnly.length} with ${appliedSavedEob() ? "your saved EOB" : "no EOB"}` : ""}.`,
      orphanEobs.length ? `⚠️ ${orphanEobs.length} EOB${orphanEobs.length === 1 ? " has" : "s have"} no matching bill and won't be audited.` : "",
      audits > 10 ? "⚠️ The server allows 10 audits per day — anything beyond that will fail until tomorrow." : "",
    ].filter(Boolean).join("<br>");
  }
  $("run-audit").textContent = audits > 1 ? `Start ${audits} audits →` : "Prepare audit →";
}

function setBatchLabels(text) {
  for (const id of ["batch-progress-review", "batch-progress-report"]) {
    $(id).textContent = text || "";
    $(id).hidden = !text;
  }
}

// After an error mid-batch, put the unprocessed remainder back in the lists.
// (A saved-EOB assignment is re-derived from the select on the next start.)
function batchBackToPanel() {
  if (!batchQueue) return;
  const rebuilt = [];
  const add = (entry) => {
    if (!rebuilt.some((o) => sameFile(o, entry))) rebuilt.push(entry);
  };
  for (const it of batchQueue.slice(batchIndex)) {
    add({ file: it.bill, name: it.bill.name, role: "bill" });
    if (it.eob) add({ file: it.eob, name: it.eob.name, role: "eob" });
  }
  batchFiles = rebuilt;
  batchQueue = null;
  setBatchLabels(null);
  renderFiles();
}

// ---------- Upload & processing ----------

$("run-audit").onclick = async () => {
  const { pairs, billOnly } = pairFiles(batchFiles);
  // Fired before extraction and before any model call, so the gap between this
  // and audit_started is the cost of the review step itself.
  track("audit_requested", {
    pairs: pairs.length,
    bill_only: billOnly.length,
    saved_eob: !!appliedSavedEob(),
    no_eob: $("no-eob").checked,
  });
  const skipEob = $("no-eob").checked;
  const savedEob = appliedSavedEob();
  const audits = pairs.length + billOnly.length;
  if (!audits) {
    return setError("upload-error", "The itemized bill is required.");
  }
  // Every bill that would run without an EOB needs an explicit acknowledgement.
  // This used to sit inside the single-audit branch, so a batch of two bills
  // with no EOB skipped the check entirely and audited them bill-only in
  // silence — spending the day's allowance on the weakest kind of audit.
  if (billOnly.length && !savedEob && !skipEob) {
    return setError("upload-error", billOnly.length === audits
      ? "Add your EOB (step 2), pick a saved one, or check “I don't have an EOB”."
      : `${billOnly.length} of these bills ${billOnly.length === 1 ? "has" : "have"} no matching EOB. ` +
        "Add the missing EOB, pick a saved one, or check “I don't have an EOB”.");
  }
  if (audits === 1) {
    const billFile = (pairs[0]?.bill ?? billOnly[0]).file;
    const eobFile = pairs[0]?.eob.file ?? null;
    return prepareAudit(billFile, eobFile, eobFile ? null : savedEob);
  }
  batchQueue = [
    ...pairs.map((p) => ({ bill: p.bill.file, eob: p.eob.file, savedEob: null })),
    ...billOnly.map((b) => ({ bill: b.file, eob: null, savedEob })),
  ];
  batchIndex = 0;
  track("batch_started");
  prepareBatch();
};

// eobFile: freshly uploaded File; savedEob: library entry (text already stored).
// At most one is non-null; both null means bill-only.
async function prepareAudit(billFile, eobFile, savedEob = null) {
  setBatchLabels(null);
  justAuditedIds = [];
  $("tab-bill").textContent = "Bill";
  if (billFile.size > 20e6 || (eobFile && eobFile.size > 20e6)) {
    return setError("upload-error", "Files must be under 20MB.");
  }

  resetStatePreservingFiles();
  show("processing");

  try {
    setStatus("Reading your documents…");
    const bill = await extractText(billFile);
    const eob = eobFile ? await extractText(eobFile) : null;

    if (savedEob) setBatchLabels(`Using saved EOB: ${savedEob.label}`);

    state.bill = { text: bill.text, images: bill.images, previews: bill.previews, method: bill.method, confidence: bill.confidence };
    if (savedEob) {
      // Library EOB: text stored from a previous session; the file itself was never kept.
      state.eob = { text: savedEobText(savedEob), previews: null, saved: true, confidence: 100 };
    } else if (eob) {
      state.eob = { text: eob.text, images: eob.images, previews: eob.previews, method: eob.method, confidence: eob.confidence };
    } else {
      state.eob = null;
    }

    state.activeDoc = state.eob ? "eob" : "bill";
    $("tab-eob").style.display = state.eob ? "" : "none";
    $("save-eob").checked = true;
    $("save-eob-wrap").hidden = !state.eob || state.eob.saved;
    renderReview();
    show("review");
    track("audit_prepared");
  } catch (e) {
    console.error(e);
    setError("upload-error", `Could not process the documents: ${e.message}`);
    show("upload");
    batchBackToPanel();
  }
}

function resetStatePreservingFiles() {
  state = { bill: null, eob: null, activeDoc: "bill" };
}

// Review-all batch flow: every unique document is extracted up front, the
// user reviews them all once, then the audits run without pausing.
async function prepareBatch() {
  resetStatePreservingFiles();
  justAuditedIds = [];
  batchDocs = null;
  $("tab-bill").textContent = "Bill";
  show("processing");
  try {
    const docs = uniqueDocs(batchQueue);
    for (const d of docs) {
      if (d.file && d.file.size > 20e6) throw new Error(`${d.file.name} is over 20MB`);
    }
    const prepared = [];
    for (const [i, d] of docs.entries()) {
      if (d.savedEob) {
        prepared.push({ name: `saved: ${d.savedEob.label}`, kind: "eob", saved: true,
          savedEob: d.savedEob, confidence: 100, text: savedEobText(d.savedEob) });
        continue;
      }
      setStatus(`Reading ${d.file.name} (${i + 1} of ${docs.length})…`);
      const ex = await extractText(d.file);
      prepared.push({ file: d.file, name: d.file.name, kind: d.kind,
        previews: ex.previews, method: ex.method, confidence: ex.confidence, text: ex.text, images: ex.images });
    }
    batchDocs = prepared;
    batchDocIndex = 0;
    $("save-eob").checked = true;
    $("save-eob-wrap").hidden = !batchDocs.some((d) => d.kind === "eob" && !d.saved);
    setBatchLabels(`Batch: ${batchQueue.length} audits — review every document below, then they run without stopping.`);
    renderReview();
    show("review");
    track("audit_prepared");
  } catch (e) {
    console.error(e);
    setError("upload-error", `Could not process the documents: ${e.message}`);
    batchDocs = null;
    show("upload");
    batchBackToPanel();
  }
}

// The uninterrupted run after the combined review: page images are released
// first, then each audit is sent in turn. On failure the unprocessed
// remainder (including the failed item) goes back to the pairing panel.
async function runBatch() {
  for (const d of batchDocs) { d.previews = null; }
  $("page-view").textContent = "";
  const byFile = new Map(batchDocs.filter((d) => d.file).map((d) => [d.file, d]));
  const bySaved = new Map(batchDocs.filter((d) => d.savedEob).map((d) => [d.savedEob.id, d]));
  const total = batchQueue.length;
  show("processing");
  try {
    for (; batchIndex < batchQueue.length; batchIndex++) {
      const it = batchQueue[batchIndex];
      const billDoc = byFile.get(it.bill);
      const eobDoc = it.eob ? byFile.get(it.eob) : it.savedEob ? bySaved.get(it.savedEob.id) : null;
      setStatus(`Analyzing audit ${batchIndex + 1} of ${total} — ${it.bill.name}…`);
      const payload = {
        bill: asDoc(billDoc),
        eob: asDoc(eobDoc),
        ocrConfidence: ocrConfidenceOf([billDoc, eobDoc]),
      };
      const { data } = await analyzeFn(payload);
      lastAuditId = data.auditId || null;
      if (data.auditId) justAuditedIds.push(data.auditId);
      if (eobDoc && !eobDoc.saved && $("save-eob").checked) {
        await maybeSaveEob(data.eob || eobDoc.text, data);
        eobDoc.saved = true; // shared EOB: save once, not once per audit
      }
      track("audit_completed", { ...auditShape(data), mode: "batch" });
    }
    batchQueue = null;
    batchDocs = null;
    setBatchLabels(null);
    // A batch ends on the bills list, not on one arbitrary report: the question
    // after N bills is "what did you find across all of these", and the
    // just-audited block answers it with every audit one click away.
    track("batch_completed", { audits: justAuditedIds.length });
    await loadHistory(); // refreshes allAudits (incl. these audits) + renders the list
    show("bills");
  } catch (e) {
    console.error(e);
    showLimitIfPersonal(e, "audits");
    setError("upload-error",
      `Audit ${batchIndex + 1} of ${total} failed: ${docMessage(e) ?? "analysis error — please try again."} The remaining documents are back below.`);
    show("upload");
    batchBackToPanel();
    batchDocs = null;
  }
}

function setStatus(msg) {
  $("processing-status").textContent = msg;
}

// ---------- Review (double-check) ----------

const tidy = (s) => (s ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

let reviewPage = 0;   // which page of the current document is on screen

function renderReview() {
  const docState = batchDocs ? batchDocs[batchDocIndex] : state[state.activeDoc];
  const pages = docState.previews || docState.images || [];
  if (reviewPage >= pages.length) reviewPage = 0;

  const view = $("page-view");
  const pills = $("page-pills");
  const textView = $("text-view");
  view.textContent = "";
  pills.textContent = "";
  // Both are scroll containers, and replacing their contents does NOT reset the
  // scroll position — so after reading to the bottom of one document, the next
  // one opened already scrolled to its end. Reset on every render, and again
  // once the image has loaded: the container is short until then, so a reset
  // before load can be undone when the real height arrives.
  view.scrollTop = 0;
  textView.scrollTop = 0;

  if (docState.saved) {
    // A saved EOB is text we kept; the file itself was never stored.
    view.hidden = true; pills.hidden = true;
    textView.hidden = false;
    textView.textContent = "This is a saved EOB. Its text was stored when you first uploaded it — the file itself was not, so there are no pages to show.\n\n" + tidy(docState.text);
  } else if (pages.length) {
    textView.hidden = true;
    view.hidden = false;
    const img = document.createElement("img");
    img.src = pages[reviewPage];
    img.alt = `Page ${reviewPage + 1} of ${pages.length}`;
    img.onload = () => { view.scrollTop = 0; };
    view.appendChild(img);
    // A booklet that was narrowed says so. Otherwise the heading claims we send
    // 135 pages while the server sees 18, and nothing on screen admits it.
    const nb = $("narrowed-note");
    if (nb) {
      const n = docState.narrowed;
      nb.hidden = !n;
      if (n) {
        const plans = [...new Set((n.sections || []).map((x) => x.plan).filter(Boolean))];
        nb.innerHTML =
          `Your plan document is <b>${n.total} pages</b>. We're sending the <b>${n.pages.length}</b> that ` +
          `look like the benefits schedule` +
          (plans.length > 1
            ? ` — it covers <b>${plans.length} plans</b> (${plans.map(escapeHtml).join(", ")}), ` +
              `and we'll work out which is yours from your EOB.`
            : `.`);
      }
    }

    // Only worth a control when there is somewhere to go.
    pills.hidden = pages.length < 2;
    if (pages.length > 1) {
      for (let i = 0; i < pages.length; i++) {
        const b = document.createElement("button");
        b.textContent = String(i + 1);
        b.className = i === reviewPage ? "active" : "";
        b.onclick = () => { reviewPage = i; renderReview(); };
        pills.appendChild(b);
      }
    }
  } else {
    // HTML and .txt uploads have no page to render — the text IS the document.
    view.hidden = true; pills.hidden = true;
    textView.hidden = false;
    textView.textContent = tidy(docState.text);
  }

  const rd = $("review-doc");
  rd.hidden = !batchDocs;
  if (batchDocs) {
    rd.innerHTML = `Reviewing <b>${escapeHtml(docState.name)}</b> — document ${batchDocIndex + 1} of ${batchDocs.length}`;
  }
  renderReviewTabs();
}

function renderReviewTabs() {
  const tabs = document.querySelector(".tabs");
  for (const b of tabs.querySelectorAll("button.doc-tab")) b.remove();
  const isBatch = !!batchDocs;
  $("tab-bill").style.display = isBatch ? "none" : "";
  $("tab-eob").style.display = isBatch || !state.eob ? "none" : "";
  // Same rule as the page pills: a switcher with nothing to switch to is a
  // control that can only disappoint. One document means no tab strip at all.
  const switchable = isBatch ? batchDocs.length : 1 + (state.eob ? 1 : 0);
  tabs.hidden = switchable < 2;
  if (!isBatch) {
    // A saved EOB was never uploaded in this run — say so, or the tab reads as a
    // file the member chose just now. Which saved EOB it is matters: it is the
    // difference between auditing against the right claim and the wrong one.
    $("tab-eob").textContent = state.eob?.saved ? "EOB (saved)" : "EOB";
    $("tab-bill").classList.toggle("active", state.activeDoc === "bill");
    $("tab-eob").classList.toggle("active", state.activeDoc === "eob");
    return;
  }
  batchDocs.forEach((d, i) => {
    const b = document.createElement("button");
    b.className = "doc-tab" + (i === batchDocIndex ? " active" : "");
    b.textContent = d.name;
    b.onclick = () => { batchDocIndex = i; reviewPage = 0; renderReview(); };
    tabs.appendChild(b);
  });
}

$("tab-bill").onclick = () => { state.activeDoc = "bill"; reviewPage = 0; renderReview(); };
$("tab-eob").onclick = () => { state.activeDoc = "eob"; reviewPage = 0; renderReview(); };


$("confirm-review").onclick = async () => {
  // The click that actually spends money. Everything before it is free, so the
  // drop-off between audit_requested and here is the review screen's cost.
  track("audit_started", { kind: state.sbcFlow ? "plan" : batchDocs ? "batch" : "single" });
  if (state.sbcFlow) return runSbcExtraction();
  if (batchDocs) return runBatch();
  const payload = {
    bill: asDoc(state.bill),
    eob: asDoc(state.eob),
    ocrConfidence: ocrConfidenceOf([state.bill, state.eob]),
  };
  const ocrLow = payload.ocrConfidence < OCR_CONFIDENCE_THRESHOLD;

  // Release the rendered page images; the text itself is what we are sending.
  state.bill.previews = null;
  if (state.eob) state.eob.previews = null;
  $("page-view").textContent = "";
  $("bill-file").value = "";
  $("eob-file").value = "";

  show("processing");
  // Same family as the report copy below: do not narrate an EOB to someone who
  // has just ticked "I don't have an EOB". Seen on production 2026-09-13 while
  // re-verifying E2 — smaller than the report line, and wrong in the same way.
  // `state.eob` is the right test HERE (unlike at the report, where the answer
  // must survive a reload): nothing has been sent yet, so this is the only
  // place that knows what the member actually staged.
  setStatus(state.eob
    ? "Analyzing your bill against the EOB…"
    : "Analyzing your bill…");
  try {
    const { data } = await analyzeFn(payload);
    lastAuditId = data.auditId || null;
    renderReport(data, { ocrLow, model: data.model, planApplied: data.planApplied, planReason: data.planReason,
      // NOT `!payload.eob`. asDoc(null) returns { text: "", images: [] } — an
      // object, and objects are truthy — so that test was false for every audit
      // ever run and this branch never once fired on a fresh report. Someone
      // who ticked "I don't have an EOB" was told "the bill and EOB appear
      // consistent" about a comparison that never ran. The copy fixed on
      // 2026-09-09 was correct; nothing ever reached it. Found on production
      // 2026-09-13 running E2.
      //
      // Judge it the way openAudit does, on what the model transcribed: no EOB
      // text means there was no EOB. That answer is also right for a saved EOB
      // pulled from the library, which `state.eob` would miss.
      noEob: !auditText(data, "eob"),
      // .text, not the doc itself: payload.bill is {text, images}, and stringifying
      // that yields "[object Object]" — no dates, no codes, so documentsRelated
      // reported "can't judge" and the warning was silently suppressed on the one
      // report that matters most, the one you see right after paying for the audit.
      // The client no longer holds any document text — pages are all it ever
      // had. Judge the pair on what the model transcribed, exactly as
      // openAudit() does, so this warning survives having no local text layer.
      pairUnrelated: unrelatedPair(auditText(data, "bill"), auditText(data, "eob")),
      // Dates and codes cannot see this one: two members of a household at one
      // clinic on one day share both. Only the claim-level patient differs.
      wrongPerson: wrongPatient(data.patientName, data.eobPatients),
      billUnidentified: unidentifiedBill(data) });
    show("report");
    track("audit_completed", { ...auditShape(data), mode: "single" });
    if (state.eob && !state.eob.saved && $("save-eob").checked) {
      await maybeSaveEob(data.eob || state.eob.text, data);
    }
    await loadHistory(); // refreshes allAudits (incl. this audit) + usage cards
    renderReportUsage(data);
  } catch (e) {
    console.error(e);
    showLimitIfPersonal(e, "audits");
    setError("upload-error", docMessage(e) ?? "Analysis failed — please try again.");
    show("upload");
    batchBackToPanel();
  }
};

// During a plan upload "Start over" means start the PLAN over. resetState()
// would also clear a bill staged on the upload page before the plan was opened
// from there — batchFiles survives everything else in the plan flow.
$("back-to-upload").onclick = () => {
  // setBatchLabels too: resetState() was what cleared "Reviewing your plan
  // document", and without it the banner sat on top of the next report opened.
  if (state.sbcFlow) { setBatchLabels(null); return openOnboarding(planReturnTo); }
  resetState(); show("upload");
};

const startAudit = () => { resetState(); show("upload"); };
$("go-audit").onclick = startAudit;
// The card, not just the button. Keyboard gets the same affordance the pointer
// does, which is the half people forget when they make a div clickable.
$("cta-card").onclick = startAudit;
$("cta-card").onkeydown = (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startAudit(); }
};
$("ld-close").onclick = () => $("limit-dialog").close();
$("ld-bills").onclick = () => { $("limit-dialog").close(); show("bills"); };
// The logo is the thing people click first to get home, and while signed in it
// was an href="/" that left the app for the marketing page. The header is the
// only control visible from every screen, so this is the one exit that is
// always in reach. Signed out it still goes to the marketing page, which is
// where a logo should go when there is no home to return to.
// Open the disclosure the first time someone reaches the audit form, then let it
// stay closed. The summary line is always visible either way, so what changes is
// how much prose a returning member re-reads — not whether they were told.
const WDG_SEEN = "ucr-seen-doc-disclosure";
{
  const d = $("where-docs-go");
  if (d) {
    d.open = localStorage.getItem(WDG_SEEN) !== "1";
    d.addEventListener("toggle", () => { if (d.open) localStorage.setItem(WDG_SEEN, "1"); });
    if (d.open) localStorage.setItem(WDG_SEEN, "1");
  }
}

$("logo-link").onclick = (e) => {
  if (!auth.currentUser) return;           // signed out: let the href do its job
  e.preventDefault();
  show("bills");
};

// ---------- Report ----------

const TYPE_LABELS = {
  duplicate_charge: "Duplicate charge",
  unbundling: "Unbundled charges",
  wrong_code: "Code / description mismatch",
  billed_vs_allowed_mismatch: "Billed above EOB allowed amount",
  not_in_eob: "On the bill, missing from the EOB",
  cost_share_error: "Cost-sharing math error",
  charity_care_eligible: "Financial assistance may apply",
  copay_mismatch: "Copay doesn't match your plan",
  coinsurance_mismatch: "Coinsurance math doesn't match",
  deductible_misapplied: "Deductible applied where plan says none",
  not_covered_per_plan: "Coverage question worth asking",
};

const fmt = (n) => (typeof n === "number" ? n.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "—");

let lastReport = null;
let lastAuditId = null;

// ---------- Feedback widget ----------

// `screen` reads section:origin for every sender, so a value in the alert email
// says both which screen it came from and which control was used.
async function sendFeedback({ message, category, screen, auditId }) {
  try {
    await submitFeedbackFn({
      message, category, screen,
      auditId: auditId ?? (currentSection === "report" ? lastAuditId : null),
    });
    return null;
  } catch (e) {
    console.error(e);
    return serverMessage(e) ?? "Couldn't send — try again.";
  }
}

let fbCategory = "question";
$("fb-bubble").onclick = () => {
  $("fb-card").hidden = !$("fb-card").hidden;
  if (!$("fb-card").hidden) $("fb-text").focus();
};
$("fb-close").onclick = () => { $("fb-card").hidden = true; };
for (const b of document.querySelectorAll(".fb-chips button")) {
  b.onclick = () => {
    fbCategory = b.dataset.cat;
    for (const o of document.querySelectorAll(".fb-chips button")) o.classList.toggle("active", o === b);
  };
}
$("fb-send").onclick = async () => {
  const message = $("fb-text").value.trim();
  if (!message) return;
  $("fb-send").disabled = true;
  $("fb-status").textContent = "Sending…";
  const error = await sendFeedback({ message, category: fbCategory, screen: `${currentSection}:bubble` });
  if (error) {
    $("fb-status").textContent = error;
    $("fb-send").disabled = false;
    return;
  }
  $("fb-status").textContent = "Thanks — we read every note.";
  $("fb-text").value = "";
  setTimeout(() => { $("fb-card").hidden = true; $("fb-status").textContent = ""; $("fb-send").disabled = false; }, 1200);
};

// ---------- "Was this right?" ----------
// Asked under a real audit with findings; each tap is an "outcome" feedback note
// tied to that audit. Rules in outcome.js; why in
// docs/superpowers/specs/2026-12-01-check-back-design.md.

function readAnswered() {
  try { return localStorage.getItem(ANSWERED_KEY); } catch { return null; }
}

// Every report render comes through here, so a "Thanks" left over from the last
// report is never shown on the next one.
function resetOutcomeCard(findingsCount) {
  const card = $("outcome-card");
  card.dataset.auditId = lastAuditId ?? "";
  card.querySelector(".outcome-ask").hidden = false;
  card.querySelector(".outcome-thanks").hidden = true;
  card.querySelector(".outcome-checkback-ask").hidden = false;
  for (const el of card.querySelectorAll(".outcome-status")) el.textContent = "";
  for (const b of card.querySelectorAll("button")) { b.disabled = false; b.hidden = false; }
  $("outcome-nothanks").hidden = false;
  card.hidden = !shouldAskOutcome({ findingsCount, auditId: lastAuditId, sample: sampleMode(),
    answered: answeredIds(readAnswered()) });
}

{
  const card = $("outcome-card");
  const ask = card.querySelector(".outcome-ask");
  const thanks = card.querySelector(".outcome-thanks");
  const answers = [...ask.querySelectorAll("button[data-answer]")];
  for (const btn of answers) {
    btn.onclick = async () => {
      const answer = btn.dataset.answer;
      const auditId = card.dataset.auditId;
      for (const b of answers) b.disabled = true;
      ask.querySelector(".outcome-status").textContent = "Sending…";
      const error = await sendFeedback({ message: outcomeMessage(answer), category: "outcome", screen: "report:outcome", auditId });
      if (!error) {
        try { localStorage.setItem(ANSWERED_KEY, withAnswered(readAnswered(), auditId)); } catch {}
        track("outcome_answered", { answer });
      }
      // Another report opened while this was sending: the card is that audit's
      // now, and a check-back offered on it would be about the wrong bill.
      if (card.dataset.auditId !== auditId) return;
      if (error) {
        ask.querySelector(".outcome-status").textContent = error;
        for (const b of answers) b.disabled = false;
        return;
      }
      ask.hidden = true;
      thanks.hidden = false;
    };
  }
  const yes = $("outcome-checkback");
  yes.onclick = async () => {
    const auditId = card.dataset.auditId;
    yes.disabled = true;
    thanks.querySelector(".outcome-status").textContent = "Sending…";
    const error = await sendFeedback({ message: CHECKBACK_MESSAGE, category: "outcome", screen: "report:checkback", auditId });
    if (!error) track("checkback_ok");
    if (card.dataset.auditId !== auditId) return;
    if (error) {
      thanks.querySelector(".outcome-status").textContent = error;
      yes.disabled = false;
      return;
    }
    thanks.querySelector(".outcome-checkback-ask").hidden = true;
    yes.hidden = true;
    $("outcome-nothanks").hidden = true;
    thanks.querySelector(".outcome-status").textContent = "We'll check back with you.";
  };
  $("outcome-nothanks").onclick = (e) => {
    e.preventDefault();
    card.hidden = true;
  };
}

// ---------- Inline "ask us" box ----------
// The same callable as the bubble, sent as a question and tagged with the step
// it was asked from, so the reply can be about that step.

{
  const box = $("ask-report");
  const form = box.querySelector(".ask-form");
  const done = box.querySelector(".ask-done");
  const text = box.querySelector("textarea");
  const send = box.querySelector(".ask-send");
  const status = box.querySelector(".ask-status");
  send.onclick = async () => {
    const message = text.value.trim();
    if (!message) { text.focus(); return; }
    send.disabled = true;
    send.textContent = "Sending…";
    const error = await sendFeedback({ message, category: "question", screen: "report:no-eob" });
    if (error) {
      status.textContent = error;
    } else {
      done.querySelector("blockquote").textContent = message;
      form.hidden = true;
      done.hidden = false;
    }
    send.disabled = false;
    send.textContent = "Send question";
  };
  box.querySelector(".ask-again").onclick = (e) => {
    e.preventDefault();
    done.hidden = true;
    text.value = "";
    form.hidden = false;
    text.focus();
  };
}

$("report-add-eob").onclick = startAudit;

const PLAN_TYPES = new Set(["copay_mismatch", "coinsurance_mismatch", "deductible_misapplied", "not_covered_per_plan"]);

// The three documents a finding can quote, in the order they are read: what you
// were charged, what the insurer allowed, what the plan promised.
const EVIDENCE_SOURCES = [["billQuote", "Bill"], ["eobQuote", "EOB"], ["sbcQuote", "SBC"]];

function renderReport(data, { ocrLow, model, planApplied, planReason, pairUnrelated, wrongPerson, noEob, billUnidentified } = {}) {
  const { findings = [], totals = {}, occurrenceTable = [] } = data;
  lastReport = { findings, totals, occurrenceTable };
  // Every report render goes through here — a fresh audit and one re-opened from
  // history alike — so this is the one place the three mutually exclusive cards
  // below the findings have to be reset. Leaving "coming soon" up from the last
  // report would attach it to an audit nobody asked about.
  $("email-card").hidden = true;
  $("letter-soon").hidden = true;
  // The sample's chrome, reset for every report — showSample() re-reveals it
  // straight after. Without this, viewing the sample and then a real audit in
  // the same session leaves someone else's bill wearing "this is made up", and
  // the buttons the sample hides never come back.
  $("sample-banner").hidden = true;
  $("sample-cta").hidden = true;
  $("gen-email").hidden = false;
  $("new-audit").hidden = false;
  resetOutcomeCard(findings.length);

  $("report-caveat").hidden = !ocrLow;
  $("report-thin-warning").hidden = !billUnidentified;

  // Backstop for a mismatched pair that got past the pre-send warning.
  //
  // "Every finding is not_in_eob" alone proved too narrow: a real mismatched
  // pair also yields bill-only findings (a duplicate line, a charity-care
  // flag), so the E6 fixture reported $2,260.50 with no warning at all. The
  // decisive evidence is the same one the pre-send banner uses — whether the
  // two documents share any dates or codes — so it is carried through here.
  const anyMissing = findings.some((f) => f.type === "not_in_eob");
  const allMissing = findings.length >= 2 && findings.every((f) => f.type === "not_in_eob");
  // A wrong-person pair is its own warning and outranks the generic one: it has
  // a specific, checkable cause, and "they share no dates or codes" would be
  // false here — a household's documents share both.
  const showPairWarn = wrongPerson || pairUnrelated || (anyMissing && allMissing);
  $("report-pair-warning").hidden = !showPairWarn;
  if (showPairWarn) {
    // Say which evidence fired: "every line missing" is untrue when the trigger
    // was two documents that simply don't correspond.
    const why = wrongPerson
      ? `<b>This EOB is for someone else.</b> The bill is for
         <b>${escapeHtml(data.patientName || "this patient")}</b>, but this statement covers
         ${(data.eobPatients || []).map((n) => `<b>${escapeHtml(n)}</b>`).join(", ") || "someone else"}.
         Charges here will look "missing from the EOB" simply because they sit on a different
         statement.`
      : pairUnrelated
      ? `<b>This EOB may not cover this bill.</b> They share no service dates and no procedure codes.
         ${findings.length
           ? `Charges here may be marked "missing from the EOB" only because your insurer never processed this bill.`
           : `A finding of "nothing wrong" carries no weight against the wrong EOB — re-run this bill against
              the EOB for this visit, or with no EOB at all.`}`
      : `<b>Every line on this bill came back missing from the EOB.</b>
         That usually means these two documents don't go together.`;
    $("report-pair-warning").innerHTML =
      `⚠️ ${why} Check you paired the right EOB before acting on the total below.`;
  }

  // Without an EOB these two come back as $0.00, which reads as "you owe
  // nothing" — say what's missing instead of printing a number.
  const needsEob = `<b class="muted" style="font-size:15px">needs EOB</b>`;
  $("report-totals").innerHTML = `
    <div class="tot"><span>Billed</span><b>${fmt(totals.billed)}</b></div>
    <div class="tot"><span>EOB allowed</span>${noEob ? needsEob : `<b>${fmt(totals.eobAllowed)}</b>`}</div>
    <div class="tot"><span>Your responsibility</span>${noEob ? needsEob : `<b>${fmt(totals.patientResponsibility)}</b>`}</div>
    <div class="tot hi"><span>Worth disputing</span><b>${fmt(totals.totalAtStake)}</b></div>`;

  $("report-noeob").hidden = !noEob;

  const byType = {};
  for (const f of findings) (byType[f.type] ||= []).push(f);

  $("report-findings").innerHTML = findings.length
    ? Object.entries(byType).map(([type, list]) => `
        <h3>${TYPE_LABELS[type] || type} <span class="count">${list.length}</span></h3>
        ${list.map((f) => PLAN_TYPES.has(f.type) ? `
          <div class="finding ${f.confidence}">
            <div class="f-head"><b>${fmt(f.amountAtStake)}</b><span class="conf">${f.confidence} confidence</span></div>
            <div class="xq"><span class="src">SBC</span>“${escapeHtml(f.evidence.sbcQuote)}”</div>
            <div class="xq"><span class="src">${f.evidence.billQuote ? "Bill" : "EOB"}</span>“${escapeHtml(f.evidence.billQuote || f.evidence.eobQuote)}”</div>
            <p>${escapeHtml(f.description)} — <mark>${fmt(f.amountAtStake)} you may not owe</mark>.</p>
            <p class="lineref">${escapeHtml(f.lineRef)}</p>
          </div>` : `
          <div class="finding ${f.confidence}">
            <div class="f-head"><b>${fmt(f.amountAtStake)}</b><span class="conf">${f.confidence} confidence</span></div>
            <p>${escapeHtml(f.description)}</p>
            <details><summary>Evidence</summary>
              ${/* All three guarded the same way. The bill line used to be
                    unconditional while the EOB line was guarded, so a finding
                    whose evidence lives entirely in one document — a
                    cost_share_error is pure EOB arithmetic and quotes no bill
                    line at all — rendered a literal Bill: “” . Empty quotes
                    under a heading called Evidence read as a bug in the thing
                    whose whole promise is showing its sources. The SBC quote
                    was simply never rendered here; a plan finding showed it in
                    the cross-reference block above and nowhere in Evidence. */""}
              ${EVIDENCE_SOURCES.map(([key, label]) => {
                const q = f.evidence[key];
                return q ? `<p><b>${label}:</b> “${escapeHtml(q)}”</p>` : "";
              }).join("")}
              <p class="lineref">${escapeHtml(f.lineRef)}</p>
            </details>
          </div>`).join("")}`).join("")
    : noEob
      // Someone who ticked "I don't have an EOB" was told "the bill and EOB
      // appear consistent" — about a document they had just said they do not
      // have, and about a comparison that never ran. A clean bill-only result
      // is the one place the report is most likely to be over-read as "all
      // checked, nothing wrong", when the strongest check is exactly the one
      // that was skipped. Say which check is missing.
      ? "<p>Nothing to dispute on the bill itself. We could not compare it against what your " +
        "insurer allowed, because there is no EOB — that is the strongest check. Run this again " +
        "when the EOB arrives.</p>"
      : "<p>No discrepancies found. The bill and EOB appear consistent.</p>";

  $("report-occurrences").innerHTML = occurrenceTable.length
    ? `<tr><th>Code</th><th>Description</th><th>Count</th><th>Unit charges</th></tr>` +
      occurrenceTable.map((r) =>
        `<tr><td>${escapeHtml(r.code)}</td><td>${escapeHtml(r.description)}</td><td>${r.count}</td><td>${r.unitCharges.map(fmt).join(", ")}</td></tr>`
      ).join("")
    : "";

  const note = $("plan-note");
  if (planApplied === false && planReason) {
    note.hidden = false;
    const planYearEnd = planYearEndFrom(activePlan?.structured).end;
    const footer = noPlanFooter(activePlan?.structured);
    note.innerHTML = planReason === "no_plan"
      // Telling someone with a plan on file to add one sends them to do a thing
      // they have already done, and costs a plan upload when they try.
      ? footer === "no_period"
        ? `Not checked against your plan — your plan document does not state a coverage period, so we cannot tell whether this bill falls inside it.`
        : footer === "ran_before"
          ? `Not checked against your plan — this audit ran before your plan was added. Future audits are checked against it.`
          : `Not checked against your plan's copays and deductible. <a href="#" id="plan-note-add">Add your plan →</a> future audits will be.`
      : planReason === "out_of_period"
        ? `Not checked against your plan — this bill's service dates fall outside your plan year${planYearEnd ? ` (ended ${escapeHtml(planYearEnd)})` : ""}.`
        : `Not checked against your plan — no service dates could be read from this bill.`;
    const add = $("plan-note-add");
    if (add) add.onclick = (e) => { e.preventDefault(); openOnboarding("report"); };
  } else { note.hidden = true; note.innerHTML = ""; }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

$("print-report").onclick = () => window.print();
$("new-audit").onclick = () => { resetState(); show("upload"); };

// ---------- Dispute email generator ----------

// The letter is built by the server from the stored audit, not here. It is the
// one thing there is any prospect of charging for, and a gate in the browser is
// decoration — so the text never exists client-side until the server hands it
// over. Free today; when there is a price, the check goes in the callable.
// The letter is built, server-side and working; what is switched off is offering
// it. Payments went off on 2026-09-07 (sandbox keys behind a live paywall), and
// rather than hand the letter out free while the regulatory question is open, the
// button now records the press and says so.
//
// This is the ONE line to flip when it comes back. The callable, the entitlement
// gate and the whole purchase path are untouched behind it, so re-enabling is not
// a rebuild — and `letter_requested` keeps accruing the demand signal meanwhile,
// which is the number docs/STRIPE.md §5.1 says has to arrive before any of it is
// worth doing.
const LETTER_ENABLED = false;

$("gen-email").onclick = async () => {
  if (!lastAuditId) return;
  if (!LETTER_ENABLED) {
    // The press IS the measurement — count it before anything can go wrong.
    track("letter_requested", { findings: (lastReport?.findings || []).length });
    $("paywall").hidden = true;
    $("letter-soon").hidden = false;
    $("letter-soon").scrollIntoView({ behavior: "smooth" });
    return;
  }
  const btn = $("gen-email");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Preparing…";
  try {
    const { data } = await generateLetterFn({ auditId: lastAuditId });
    $("paywall").hidden = true;
    $("email-text").value = data.letter;
    $("email-card").hidden = false;
    $("email-card").scrollIntoView({ behavior: "smooth" });
    // The paywall moment, if there is ever a paywall: this is the step whose
    // conversion rate decides whether the appeal letter is the thing to sell.
    track("dispute_email_generated", { findings: (lastReport?.findings || []).length });
  } catch (e) {
    // A refusal for payment is not an error to apologise for — it is the offer.
    if (e?.code === "functions/permission-denied") showPaywall(e?.details);
    else setError("report-error", e?.message || "Couldn't prepare the letter. Try again.");
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
};

// The price is whatever the server just said it is. Never hardcoded here, so
// the button cannot promise a number Stripe does not charge.
function showPaywall(details) {
  const cents = Number(details?.priceCents);
  $("buy-price").textContent = Number.isFinite(cents)
    ? `Unlock this letter — ${fmt(cents / 100)}`
    : "Unlock this letter";
  setError("paywall-error", "");
  $("paywall").hidden = false;
  $("paywall").scrollIntoView({ behavior: "smooth" });
}

$("buy-letter").onclick = async () => {
  if (!lastAuditId) return;
  const btn = $("buy-letter");
  btn.disabled = true;
  const label = $("buy-price").textContent;
  $("buy-price").textContent = "Opening checkout…";
  try {
    const { data } = await createCheckoutSessionFn({ auditId: lastAuditId });
    // Already paid on another device or tab — no reason to charge again.
    if (data.alreadyEntitled) { $("paywall").hidden = true; $("gen-email").click(); return; }
    if (!data.url) throw new Error("Checkout is unavailable right now.");
    window.location.assign(data.url);
  } catch (e) {
    setError("paywall-error", e?.message || "Couldn't open checkout. Try again.");
    btn.disabled = false;
    $("buy-price").textContent = label;
  }
};

// Coming back from Stripe. The audit id rides on the success URL because this
// is a fresh page load — nothing from before the redirect survives.
async function resumeAfterCheckout() {
  const q = new URLSearchParams(location.search);
  if (!q.has("paid")) return;
  const auditId = q.get("audit");
  // Clean the URL first, so a refresh does not look like a second purchase.
  history.replaceState(null, "", location.pathname);
  if (q.get("paid") !== "1" || !auditId) return;
  await openAudit(auditId);
  $("paywall").hidden = true;
  // The webhook may still be in flight; the letter call is what confirms it.
  $("gen-email").click();
}

$("copy-email").onclick = async () => {
  await navigator.clipboard.writeText($("email-text").value);
  $("copy-email").textContent = "Copied ✓";
  setTimeout(() => ($("copy-email").textContent = "Copy"), 1500);
};

$("download-email").onclick = () => {
  const blob = new Blob([$("email-text").value], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "dispute-email.txt";
  a.click();
  URL.revokeObjectURL(a.href);
};

// ---------- History + usage data ----------

let allAudits = [];   // normalized for usage.js
let allTrackers = []; // {id, label, codes, limit, planYearStartMonth}

const isoDate = (d) => d.toISOString().slice(0, 10);
const todayISO = () => isoDate(new Date());

// Mirrors DAILY_LIMIT in functions/index.js. The server is the authority — this
// is only for showing what is left, so a drift here costs a wrong label, never
// a wrong decision: the callable still rejects the 11th audit either way.
const DAILY_AUDIT_LIMIT = 10;

// Show what's left before the wall, not only at it. The counter is
// Function-owned and read-only to clients; it rolls over on the UTC date, so a
// stored day that isn't today means the allowance is untouched.
async function renderQuota() {
  const el = $("cta-quota");
  if (!el || !auth.currentUser) return;
  let used = 0;
  try {
    const snap = await getDoc(doc(db, `users/${auth.currentUser.uid}/meta/usage`));
    const d = snap.exists() ? snap.data() : null;
    if (d && d.day === todayUtc()) used = d.count || 0;
  } catch {
    el.textContent = ""; // never let a counter read block the page
    return;
  }
  const left = Math.max(0, DAILY_AUDIT_LIMIT - used);
  el.textContent = left === 0
    ? `0 of ${DAILY_AUDIT_LIMIT} audits left today`
    : `${left} of ${DAILY_AUDIT_LIMIT} audits left today`;
  el.className = left === 0 ? "out" : left <= 3 ? "low" : "";
}

// The server counts by UTC date (checkRateLimit), so the client must too —
// todayISO() is local and would roll over at the wrong moment.
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function loadHistory() {
  const user = auth.currentUser;
  if (!user) return;
  // Audits, trackers, and the EOB library are independent — fetch in parallel.
  const [snap] = await Promise.all([
    getDocs(query(collection(db, `users/${user.uid}/audits`), orderBy("createdAt", "desc"))),
    loadTrackers(),
    loadEobs(),
  ]);
  allAudits = [];
  snap.forEach((d) => {
    const a = d.data();
    const created = a.createdAt?.toDate?.();
    const findings = a.findings || [];
    allAudits.push({
      id: d.id,
      serviceDates: a.serviceDates || [],
      occurrenceTable: a.occurrenceTable || [],
      accumulators: a.accumulators || null,
      payerRemarks: a.payerRemarks || [],
      provider: a.provider || "",
      createdAtDate: created ? isoDate(created) : "",
      // Dashboard fields: identity of the paper (so the same bill audited twice
      // is never mistaken for a double-bill), money, and a human summary.
      billKey: billKeyOf(auditText(a, 'bill'), a.statementId, a.provider),
      patientName: a.patientName || "",
      atStake: a.totals?.totalAtStake || 0,
      findingTypes: findings.map((f) => f.type),
      summary: summarizeFindings(findings),
    });
  });
  renderDashboard();
  renderQuota();
  renderUsage();
}

// Whose bill is this? The dashboard groups by provider and shows date, finding
// and amount — everything EXCEPT the answer, once a household shares an account.
// Two family members seen the same day for the same code render as identical
// rows, and patientName was already in the dashboard model, read only by the
// duplicate check.
//
// Shown only when the history actually holds more than one person: a name on
// every row of a single-person account is noise. Same rule as the saved-EOB
// pre-selection — disambiguate only when there is something to disambiguate.
// Keyed, not raw: the model returns "Matthew T. Testpatient" on one audit and
// "matthew testpatient" on the next, and comparing the strings made those two
// people — switching this column on for a single-person account and rendering
// the same person twice. The key is the one the tracker and the duplicate check
// already use, so all three agree on how many people are on the account.
// Map key -> a display name, so the column has something to print.
const householdNames = () => {
  const m = new Map();
  for (const a of allAudits) {
    const k = personKey(a.patientName);
    if (k && !m.has(k)) m.set(k, (a.patientName || "").trim());
  }
  return m;
};

// "Jane Q. Testpatient" -> "Jane". A household tells its members apart by first
// name and the row has no width for more. Falls back to the full name when two
// members share one, the only case where more is clearer. Audits predating
// patientName have none; among named rows an unnamed one shows "—" rather than
// looking like it belongs to whoever is above it.
function shortPatient(name, household) {
  const full = (name || "").trim();
  if (!full) return "";
  const first = full.split(/\s+/)[0].toLowerCase();
  const clash = [...household.values()]
    .filter((n) => n.split(/\s+/)[0].toLowerCase() === first).length > 1;
  return clash ? full : full.split(/\s+/)[0];
}

// "Duplicate charge · Copay doesn't match your plan" — what was found, in the
// user's words, capped so a row stays one line.
function summarizeFindings(findings) {
  const labels = [...new Set(findings.map((f) => TYPE_LABELS[f.type] || f.type))];
  if (!labels.length) return "";
  return labels.slice(0, 2).join(" · ") + (labels.length > 2 ? ` +${labels.length - 2}` : "");
}

// True when a bill and EOB share no service dates and no procedure codes, i.e.
// they very likely don't belong together. Unreadable documents return related,
// so a doc we couldn't parse never raises a false alarm. Both texts come from
// the model's transcription; nothing is read from the file in the browser.
function unrelatedPair(billText, eobText) {
  if (!billText || !eobText) return false;
  const rel = documentsRelated(billText, eobText);
  return !rel.related && rel.confident;
}

// A bill the model could not identify at all: no provider name and no date of
// service anywhere on it. Both are extracted verbatim and never inferred, so two
// empties mean the page genuinely carries neither — a fragment of a statement
// rather than a statement.
//
// Worth its own warning because the findings most likely to fire on a fragment
// are the ones that need a stay to reason about. duplicate_charge asks whether a
// service was "billed more times than plausibly performed", and without dates
// there is nothing to measure the count against. On 2026-09-14 a real audit read
// 843 characters with no provider, no dates, no patient and no statement ID, and
// reported $3,523 worth disputing — a newborn's nursery stay, billed correctly.
// The prompt no longer treats missing dates as evidence of duplication, but that
// fixes one finding type; this says the quiet part for all of them.
//
// statementId is deliberately not part of the test: the schema notes it is empty
// whenever a bill simply prints no such number, which is common and normal.
const unidentifiedBill = (data) =>
  !String(data?.provider || "").trim() && !(data?.serviceDates || []).length;

async function openAudit(id) {
  const full = await getDoc(doc(db, `users/${auth.currentUser.uid}/audits/${id}`));
  const data = full.data();
  // The letter is fetched by id, so re-opening a stored report has to set this
  // too — not just a fresh run. Without it "Generate dispute email" silently
  // does nothing on every audit in the history.
  lastAuditId = id;
  $("paywall").hidden = true;
  setError("report-error", "");
  renderReport(data, {
    ocrLow: (data.ocrConfidence ?? 100) < OCR_CONFIDENCE_THRESHOLD,
    planApplied: data.planApplied, planReason: data.planReason,
    pairUnrelated: unrelatedPair(auditText(data, 'bill'), auditText(data, 'eob')),
    wrongPerson: wrongPatient(data.patientName, data.eobPatients),
    // The no-EOB choice is not stored on the audit, so a re-opened report has to
    // infer it the same way it infers everything else about the pair: from what
    // the model transcribed. No EOB text means there was no EOB.
    noEob: !auditText(data, 'eob'),
    billUnidentified: unidentifiedBill(data),
  });
  renderReportUsage(data);
  show("report");
}

async function deleteAudit(id) {
  if (!await confirmAction({
    title: "Delete this audit?",
    body: "The audit and its findings are removed permanently. Your other audits are untouched.",
    confirmLabel: "Delete audit", danger: true,
  })) return;
  await deleteDoc(doc(db, `users/${auth.currentUser.uid}/audits/${id}`));
  loadHistory();
}

const shortDate = (iso) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return Number.isFinite(y) ? new Date(Date.UTC(y, (m || 1) - 1, d || 1)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : iso;
};

function renderDashboard() {
  const household = householdNames();
  // The name earns a column only when there is someone to tell apart, and the
  // same cell is wanted by two row templates ninety lines apart.
  const whoCell = household.size > 1
    ? (b) => `<span class="who">${escapeHtml(shortPatient(b.patientName, household) || "—")}</span>`
    : () => "";
  const win = planYearWindow(allTrackers[0]?.planYearStartMonth || planYearStartMonthFrom(activePlan?.structured?.planYearStart), todayISO());
  const totals = runningTotals(allAudits, win);
  $("dash-subtitle").innerHTML = allAudits.length
    ? `${totals.audited} bill${totals.audited === 1 ? "" : "s"} audited this plan year · ${totals.findings} finding${totals.findings === 1 ? "" : "s"} — what's still worth disputing, and what's left of your coverage.`
    : "Audit a bill above and it'll show up here with what's worth disputing.";

  // Hero: the finding no single audit can produce.
  const dups = crossBillDuplicates(allAudits);
  const dc = $("dup-card");
  if (!dups.length) {
    dc.innerHTML = "";
  } else {
    const d = dups[0];
    dc.innerHTML = `<div class="dup-hero">
      <div class="dup-ribbon">Found by comparing your bills to each other</div>
      <div class="dup-body">
        <div class="dup-amount"><b>${fmt(d.amount)}</b><span>at stake</span></div>
        <div class="dup-main">
          <h3>The same visit is on two statements</h3>
          <p>${escapeHtml(d.provider || "This provider")} billed ${escapeHtml(d.code)}${d.description ? ` — ${escapeHtml(d.description)}` : ""} —
             for ${escapeHtml(shortDate(d.date))} on two different statements. You likely owe one, not both.</p>
          <div class="dup-statements">
            ${d.bills.map((b, i) => `<button class="dup-st" data-audit="${escapeHtml(b.auditId)}">
              <span><span class="pg-label">Statement ${String.fromCharCode(65 + i)}</span>
              <span class="when">audited ${escapeHtml(shortDate(b.statementDate))}</span></span>
              <b class="money-pill">${fmt(b.amount)}</b></button>`).join("")}
          </div>
          <details class="explain" style="margin-top:2px"><summary>Why this was flagged</summary>
            <p>Both statements list the same service code on the same date of service from the same provider,
            but they are different documents — so the visit appears to have been billed twice. Open each one to
            compare, then ask the provider to void the duplicate. If you uploaded the same bill twice, it is not
            counted here.</p>
          </details>
        </div>
      </div>
    </div>`;
    for (const b of dc.querySelectorAll(".dup-st")) b.onclick = () => openAudit(b.dataset.audit);
  }

  // What the run that just finished found. The same bills also appear in their
  // provider groups below — this is a lens on the list, not a second list.
  const just = splitJustAudited(allAudits, justAuditedIds);
  const ja = $("just-audited");
  if (!just.length) {
    ja.innerHTML = "";
  } else {
    const jt = runningTotals(just);
    ja.innerHTML = `<div class="just-block">
      <div class="just-head">Just audited
        <span class="count">${just.length} bill${just.length === 1 ? "" : "s"}</span>
        <span class="money-pill">${fmt(jt.atStake)}</span>
        <span class="muted">worth disputing</span></div>
      ${just.map((b) => `<div class="bill-row tap${b.atStake ? "" : " quiet"}">
        <span class="when">${escapeHtml(shortDate(b.serviceDates[0] || b.createdAtDate))}</span>
        ${whoCell(b)}
        <button class="what" data-audit="${escapeHtml(b.id)}">${escapeHtml(b.summary || "Nothing to dispute")}</button>
        ${b.atStake ? `<span class="money-pill">${fmt(b.atStake)}</span>` : ""}
      </div>`).join("")}
    </div>`;
    // The ROW is the target, not the 22px text line inside it. The ✕ stops
    // propagation itself, so deleting never opens the audit on the way past.
    for (const el of ja.querySelectorAll(".what")) {
      el.closest(".bill-row").onclick = () => openAudit(el.dataset.audit);
    }
  }

  // Bills, money first.
  const { groups, clean } = groupAuditsByProvider(allAudits);
  $("bills-total").innerHTML = totals.atStake
    ? `<span class="money-pill">${fmt(totals.atStake)}</span> <span class="muted">worth disputing across ${groups.length} provider${groups.length === 1 ? "" : "s"}</span>`
    : "";
  $("bills-sort").textContent = groups.length > 1 ? "Sorted by amount at stake" : "";

  const bg = $("bill-groups");
  bg.innerHTML = groups.length
    ? groups.map((g) => `<details class="prov-group" open>
        <summary><span class="caret">▾</span> ${escapeHtml(g.provider)}
          <span class="count">${g.bills.length} bill${g.bills.length === 1 ? "" : "s"}</span>
          <span class="money-pill">${fmt(g.atStake)}</span></summary>
        ${g.bills.map((b) => `<div class="bill-row tap">
          <span class="when">${escapeHtml(shortDate(b.serviceDates[0] || b.createdAtDate))}</span>
          ${whoCell(b)}
          <button class="what" data-audit="${escapeHtml(b.id)}">${escapeHtml(b.summary)}</button>
          <span class="money-pill">${fmt(b.atStake)}</span>
          <button class="rm" data-del="${escapeHtml(b.id)}" title="Delete this audit">✕</button>
        </div>`).join("")}
      </details>`).join("")
    : (allAudits.length ? "" : '<p class="muted">No bills audited yet — start one above and it\'ll show up here with what\'s worth disputing.</p>');

  $("clean-bills").innerHTML = clean.length
    ? `<details class="prov-group"><summary><span class="caret">▸</span> Clean bills
        <span class="count">${clean.length} with nothing to dispute</span></summary>
        ${clean.map((b) => `<div class="bill-row quiet">
          <span class="when">${escapeHtml(shortDate(b.serviceDates[0] || b.createdAtDate))}</span>
          <button class="what" data-audit="${escapeHtml(b.id)}">${escapeHtml(b.provider || "Provider not read")} — nothing to dispute</button>
          <button class="rm" data-del="${escapeHtml(b.id)}" title="Delete this audit">✕</button>
        </div>`).join("")}
      </details>`
    : "";

  for (const el of document.querySelectorAll("#bill-groups .what, #clean-bills .what")) {
    el.closest(".bill-row").onclick = () => openAudit(el.dataset.audit);
  }
  for (const el of document.querySelectorAll("#bill-groups .rm, #clean-bills .rm")) {
    // stopPropagation matters now that the row is clickable: without it, deleting
    // would ALSO open the audit underneath on the way past.
    el.onclick = (e) => { e.stopPropagation(); deleteAudit(el.dataset.del); };
  }
}

// How many limits came from the SBC — shown in the remove dialog so the count is
// in the promise rather than discovered afterwards.
const sbcTrackerCount = () => allTrackers.filter((t) => t.source === "sbc").length;

async function loadTrackers() {
  const user = auth.currentUser;
  if (!user) return;
  const snap = await getDocs(collection(db, `users/${user.uid}/trackers`));
  allTrackers = [];
  snap.forEach((d) => allTrackers.push({ id: d.id, ...d.data() }));
}

// Field names changed when on-device redaction was removed: `redactedText` and
// `redactedBill`/`redactedEob` described a step that no longer happens. Stored
// documents written before that change still carry the old names, so read both.
// Delete these once nothing pre-rename remains.
// Content fingerprint of an upload. SHA-256 over the raw bytes of every page in
// order, so it recognises the identical document whether or not any text can be
// read out of it — which is the whole point for a scan — and always returns 64
// characters, which is what the server stores.
async function filesHash(files) {
  try {
    const parts = await Promise.all(files.map((f) => f.arrayBuffer()));
    const total = parts.reduce((n, b) => n + b.byteLength, 0);
    const joined = new Uint8Array(total);
    let at = 0;
    for (const b of parts) { joined.set(new Uint8Array(b), at); at += b.byteLength; }
    const buf = await crypto.subtle.digest("SHA-256", joined);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return ""; // no hash is "cannot tell", never a false match
  }
}

const savedEobText = (e) => e?.text ?? e?.redactedText ?? "";
const planText = (p) => p?.text ?? p?.redactedText ?? "";
const auditText = (a, which) =>
  (which === "bill" ? a?.bill ?? a?.redactedBill : a?.eob ?? a?.redactedEob) ?? "";

// ---------- Saved EOBs (text library for reuse across bills) ----------

let savedEobs = []; // {id, label, text}

async function loadEobs() {
  const user = auth.currentUser;
  if (!user) return;
  const snap = await getDocs(
    query(collection(db, `users/${user.uid}/eobs`), orderBy("createdAt", "desc"))
  );
  savedEobs = [];
  const emptyEobs = [];
  snap.forEach((d) => {
    const e = { id: d.id, ...d.data() };
    // A saved EOB IS its text. Entries with none were written while PDFs were
    // being sent as pages and the client had no text to file — they carry a real
    // label and real metadata, so they look picked-correctly right up until the
    // audit runs against nothing and reports "no discrepancies found" on a bill
    // that has them. Never offer one; list it so it can be deleted.
    (savedEobText(e) ? savedEobs : emptyEobs).push(e);
  });

  $("saved-eob-wrap").hidden = !savedEobs.length && !emptyEobs.length;
  $("cta-eob").textContent = savedEobs.length ? `EOB on file: ${savedEobs[0].label}` : "";
  const sel = $("saved-eob");
  const prev = sel.value;
  sel.innerHTML = '<option value="">— choose a saved EOB —</option>' +
    savedEobs.map((e) => `<option value="${e.id}">${escapeHtml(e.label)}</option>`).join("");
  if (savedEobs.some((e) => e.id === prev)) sel.value = prev;
  defaultEobSelection();
  renderSavedEobLabel();

  const list = $("saved-eob-list");
  list.innerHTML = "";
  for (const e of [...savedEobs, ...emptyEobs]) {
    const broken = !savedEobText(e);
    const row = document.createElement("div");
    row.className = "batch-row";
    row.innerHTML = `<span class="fname">${escapeHtml(e.label)}${
      broken ? ` <span class="muted">— empty, can't be audited against. Delete it and save the EOB again.</span>` : ""
    }</span><button class="rm" title="Delete">✕</button>`;
    row.querySelector(".rm").onclick = async () => {
      if (await confirmAction({
        title: "Delete this saved EOB?",
        body: `“${e.label}” will no longer be available to audit future bills against.`,
        confirmLabel: "Delete", danger: true,
      })) {
        await deleteDoc(doc(db, `users/${auth.currentUser.uid}/eobs/${e.id}`));
        loadEobs();
      }
    };
    list.appendChild(row);
  }
}

// Pre-select a saved EOB only when there is exactly one, so the common case
// still costs zero clicks. With several, "most recent" is a guess — and since
// the browser only ever holds page images, there is nothing to check it
// against before the audit runs. A wrong EOB silently turns a real dispute into
// "no discrepancies found", so with a library of more than one, ask.
function defaultEobSelection() {
  if (savedEobs.length !== 1 || $("saved-eob").value || batchFiles.some((b) => b.role === "eob") || $("no-eob").checked) return;
  $("saved-eob").value = savedEobs[0].id;
  $("eob-picked").textContent = `✓ using saved: ${savedEobs[0].label} — change below if this isn't the right one`;
}

// The label has to follow the behaviour: it used to promise a pre-selection that
// now only happens with a library of one, and copy that describes something the
// screen isn't doing is how a wrong EOB gets past someone reading carefully.
function renderSavedEobLabel() {
  $("saved-eob-label").textContent = savedEobs.length === 1
    ? "Your saved EOB is pre-selected — new bills audit against it unless you upload a different one"
    : "Choose which saved EOB covers this bill — the wrong one makes an audit look clean when it isn't";
}

$("saved-eob").onchange = () => {
  if ($("saved-eob").value) {
    $("eob-picked").textContent = `✓ saved: ${$("saved-eob").selectedOptions[0].textContent}`;
    $("no-eob").checked = false;
    $("no-eob").dispatchEvent(new Event("change"));
  } else {
    $("eob-picked").textContent = "";
  }
  renderFiles();
};

async function maybeSaveEob(text, data) {
  if (!text) return; // nothing worth filing, and "" would match every later EOB
  if (savedEobs.some((e) => savedEobText(e) === text)) return; // already saved
  const label = `${data.provider || "EOB"} · ${(data.serviceDates || [])[0] || todayISO()}`;
  await addDoc(collection(db, `users/${auth.currentUser.uid}/eobs`), {
    label, text, createdAt: serverTimestamp(),
    // Matching metadata: lets future lone bills find this EOB by content.
    provider: data.provider || "",
    serviceDates: data.serviceDates || [],
    codes: (data.occurrenceTable || []).map((r) => r.code),
    // Who the EOB's claims are for. Stored so a saved statement can be checked
    // against the person on a future bill — see wrongPatient(). Only EOBs saved
    // after 2026-08-31 have it; older ones give an empty list, which the guard
    // reads as "cannot tell" rather than "no match".
    patients: data.eobPatients || [],
  });
  // No refresh here: the loadHistory() that follows every audit reloads the library.
  track("eob_saved");
}

// ---------- Your plan (SBC) ----------

let activePlan = null; // {structured, digest, text, sourceName, createdAt}

async function loadPlan() {
  const user = auth.currentUser;
  if (!user) return;
  try {
    const snap = await getDoc(doc(db, `users/${user.uid}/plan/active`));
    activePlan = snap.exists() ? snap.data() : null;
  } catch (e) {
    console.error("loadPlan failed — showing empty plan card", e);
    activePlan = null;
  }
  renderPlanCard();
}

// The plan chooser, for a document that describes several.
//
// The member's booklet holds three plans and never says which is theirs. We
// resolve it from their EOB, but a plan chosen on someone's behalf that they
// cannot see or correct is silent wrongness in a nicer wrapper — so the choice
// is always shown, always changeable, and the reason is always given.
//
// Lead with the numbers, not the acronyms. Nobody remembers "EPO", but "no
// deductible" versus "$500 then the plan pays" is recognisable.
function planChoices(plan) {
  const list = plan?.candidates ?? [];
  if (list.length < 2) return "";
  const money = (n) => (typeof n === "number" ? fmt(n) : null);
  const describe = (p) => {
    const ind = money(p?.deductible?.individual), fam = money(p?.deductible?.family);
    if (ind === null && fam === null) return "Deductible not stated";
    if (p.deductible.individual === 0) return "No deductible";
    return [ind && `${ind} per person`, fam && `${fam} per family`].filter(Boolean).join(" · ");
  };
  const rows = list.map((p, i) => `
    <label class="plan-choice${i === plan.resolvedIndex ? " chosen" : ""}">
      <input type="radio" name="plan-choice" value="${i}"${i === plan.resolvedIndex ? " checked" : ""}>
      <b>${escapeHtml(describe(p))}</b>
      <span class="muted">${escapeHtml(p?.planName || `Plan ${i + 1}`)}</span>
    </label>`).join("");
  const head = plan.resolvedIndex === null
    ? `<b>Which plan are you on?</b> ${escapeHtml(plan.resolvedWhy || "")} Until you say, bills are not checked against plan terms.`
    : `Using the plan below. ${escapeHtml(plan.resolvedWhy || "")}`;
  return `<div class="usage-card" id="plan-choices">
    <div class="muted" style="margin-bottom:8px">${head}</div>${rows}</div>`;
}

// Choosing writes the plan straight to Firestore. Rules allow the owner to
// delete their plan doc but not create or update it — extractPlan owns writes —
// so this goes through a callable rather than the client SDK.
async function wirePlanChoices() {
  const box = $("plan-choices");
  if (!box) return;
  for (const input of box.querySelectorAll('input[name="plan-choice"]')) {
    input.onchange = async () => {
      const index = Number(input.value);
      box.querySelectorAll("input").forEach((i) => { i.disabled = true; });
      try {
        await choosePlanFn({ index });
        await loadPlan();
        await applySbcConfiguration();
        renderPlanCard();
        renderUsage();
      } catch (e) {
        console.error(e);
        setError("bills-error", docMessage(e) ?? "Could not switch plans — please try again.");
        box.querySelectorAll("input").forEach((i) => { i.disabled = false; });
      }
    };
  }
}

function renderPlanCard() {
  const el = $("plan-card");
  const s = activePlan?.structured;
  const choices = planChoices(activePlan);
  // #plan-full sits OUTSIDE this card, so rewriting the card does not touch it
  // and View fills it only on click. Replace your plan with the panel open and
  // the old document's text stays on screen under the new plan's name —
  // verified on production 2026-09-12, reading Kaiser's "$0 deductible" beneath
  // "State Employee Health Plan: Plan C". Close it: the card is re-rendering
  // because the plan changed, so whatever is in there is about to be wrong.
  const full = $("plan-full");
  if (full) { full.hidden = true; full.querySelector("pre").textContent = ""; }
  if (!s && choices) {
    // Several plans, none resolved. Not "no plan on file" — we have their
    // document and are one answer away.
    el.innerHTML = choices;
    wirePlanChoices();
    return;
  }
  if (!s) {
    // Empty slot, not a warning: dashed border echoes the dropzone grammar.
    el.innerHTML = `<div class="usage-card plan-line" style="border:1px dashed var(--line)">
      <span class="muted">No plan added — audits don't check copays or deductibles</span>
      <span class="pl-actions"><a href="#" id="plan-add-now">Add plan</a></span>
    </div>`;
    $("plan-add-now").onclick = (e) => { e.preventDefault(); openOnboarding("bills"); };
  } else {
    // Plan on file: one quiet line — the numbers live on the deductible and
    // tracker cards; this line only identifies the plan and offers actions.
    // Expiry runs on the same window planApplies uses, inferred or printed —
    // otherwise a plan with no printed end never expires and quietly checks
    // next year's bills against this year's terms.
    const expired = planYearEndFrom(s).end && todayISO() > planYearEndFrom(s).end;
    el.innerHTML = `<div class="usage-card plan-top plan-line">
      <b><span style="color:var(--good)">✓</span> Plan on file: ${escapeHtml(s.planName || "")}</b>
      <span class="plan-period">${escapeHtml(s.planYearStart || "?")} → ${escapeHtml(planYearEndFrom(s).end || "?")}${planYearEndFrom(s).inferred ? " (assumed)" : ""}</span>
      <span class="pl-actions">
        <a href="#" id="plan-view">View</a>
        <a href="#" id="plan-replace">Replace</a>
        <a href="#" id="plan-remove" style="color:var(--bad)">Remove</a>
      </span>
    </div>
    ${expired ? `<div class="banner">Your plan year ended ${escapeHtml(planYearEndFrom(s).end)}${planYearEndFrom(s).inferred ? " (assumed — your plan document does not state one)" : ""} — upload your new SBC.</div>` : ""}
    ${choices}`;
    wirePlanChoices();
    $("plan-view").onclick = (e) => {
      e.preventDefault();
      const full = $("plan-full");
      full.querySelector("pre").textContent = planText(activePlan) || "No stored text.";
      full.hidden = !full.hidden;
    };
    $("plan-remove").onclick = async (e) => {
      e.preventDefault();
      if (!await confirmAction({
        title: "Remove your plan?",
        // Says what actually happens now. The old wording promised "trackers you've
        // created stay" while silently keeping SBC-created ones too — limits the
        // member never asked for, left labelled "from your SBC" with no SBC on file.
        body: `${s.planName || "Your plan"} will be removed, and audits will no longer be checked against it. `
          + `${sbcTrackerCount()} limit${sbcTrackerCount() === 1 ? "" : "s"} this plan set up will go with it. `
          + `Limits you added yourself, or accepted from an EOB, stay.`,
        confirmLabel: "Remove plan", danger: true,
      })) return;
      await deleteDoc(doc(db, `users/${auth.currentUser.uid}/plan/active`));
      // What the plan created goes with the plan. Manual and remark trackers are
      // the member's own and survive. Re-uploading an SBC recreates its limits,
      // and the counts are derived from audits, so nothing is really lost.
      for (const t of allTrackers.filter((t) => t.source === "sbc")) {
        await deleteDoc(doc(db, `users/${auth.currentUser.uid}/trackers/${t.id}`));
      }
      activePlan = null;
      $("plan-full").hidden = true;
      await loadTrackers();
      renderPlanCard();
      renderUsage();
    };
  }
  // Same destination as "Add now". It was a <label> wrapping a hidden file input,
  // so it could only open the OS dialog — no drag-and-drop, and the smallest
  // target on the card. The onboarding screen already has the dropzone and an
  // origin-aware way back ("Not now — back to your audits").
  const rep = $("plan-replace");
  if (rep) rep.onclick = (e) => { e.preventDefault(); openOnboarding("bills"); };
}

// The SBC dropzone is static markup in the onboarding section — wire it once.
{
  const input = $("sbc-file");
  input.onchange = () => { if (input.files.length) prepareSbc([...input.files]); input.value = ""; };
  const dz = $("dz-sbc");
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("drag"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault(); dz.classList.remove("drag");
    if (e.dataTransfer.files.length) prepareSbc([...e.dataTransfer.files]);
  });
}

const sbcErrTarget = () => (state?.sbcOrigin === "onboarding" ? "onboarding-error" : "bills-error");

// Takes one file or several. A scanner and a phone both produce ONE IMAGE PER
// PAGE, and every real SBC runs to five pages — so a single-file dropzone meant a
// scanned plan could not be uploaded at all. The bill and EOB zones have always
// accepted several; this one silently took files[0] and dropped the rest. Pages
// sort by filename, which is the order scanners number them in.
async function prepareSbc(input) {
  // [...input] copies a live FileList and leaves the caller's array alone.
  const files = [...input]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const file = files[0];
  const origin = !$("onboarding").hidden ? "onboarding" : "bills";
  if (files.some((f) => f.size > 20e6)) {
    return setError(origin === "onboarding" ? "onboarding-error" : "bills-error", "Files must be under 20MB.");
  }
  resetStatePreservingFiles();
  state.sbcFlow = true;
  state.sbcOrigin = origin;
  $("tab-bill").textContent = "Plan";
  show("processing");
  try {
    setStatus("Reading your plan document…");
    state.sbcName = files.length > 1 ? `${file.name} +${files.length - 1} more` : file.name;

    // Bytes FIRST, before any rendering. This check exists to avoid spending an
    // extraction, and doing it afterwards spent one anyway: on a re-uploaded
    // five-page scan that was five image decodes, five canvas draws and five
    // JPEG encodes on the main thread, all thrown away behind a spinner.
    //
    // One digest over all pages in order, not a join of per-page digests: the
    // server stores 64 characters, so a joined string was truncated to page one
    // and a five-page scan was recognised by its first page alone.
    state.sbcHash = await filesHash(files);
    if (activePlan?.sourceHash && state.sbcHash && activePlan.sourceHash === state.sbcHash) {
      show(state.sbcOrigin);
      return setError(sbcErrTarget(), "This plan is already on file.");
    }

    // Each file contributes its pages, in filename order, to ONE document — five
    // photographed pages are one Summary of Benefits, not five plans.
    //
    // images, not just previews: for a SCANNED SBC the text is "" and the pages
    // ARE the document. Dropping them sent an empty payload and the server
    // answered "The SBC is required, as text or page images."
    const parts = [];
    for (const f of files) parts.push(await extractText(f));
    state.bill = {
      text: parts.map((p) => p.text).filter(Boolean).join("\n\n"),
      images: parts.flatMap((p) => p.images || []),
      previews: parts.flatMap((p) => p.previews || []),
      narrowed: parts.find((p) => p.narrowed)?.narrowed ?? null,
      method: parts.some((p) => p.method === "image") ? "image" : parts[0].method,
      confidence: parts[0].confidence,
    };

    // The text comparison catches what the bytes cannot: the same plan
    // re-exported has different bytes and identical text. It needs the
    // extraction above, so it can only run here.
    if (activePlan && state.bill.text && planText(activePlan) === state.bill.text) {
      show(state.sbcOrigin);
      return setError(sbcErrTarget(), "This plan is already on file.");
    }
    state.activeDoc = "bill";
    $("tab-eob").style.display = "none";
    $("save-eob-wrap").hidden = true;
    setBatchLabels("Reviewing your plan document — plan documents contain little personal info, but check anyway.");
    renderReview();
    show("review");
  } catch (e) {
    console.error(e);
    setError(sbcErrTarget(), `Could not process the document: ${e.message}`);
    show(state.sbcOrigin);
  }
}

async function runSbcExtraction(force = false) {
  const sbc = asDoc(state.bill);
  const sourceName = state.sbcName || "";
  const sourceHash = state.sbcHash || "";
  state.bill.previews = null;
  $("page-view").textContent = "";
  show("processing");
  setStatus("Reading your plan's terms…");
  try {
    const { data } = await extractPlanFn({ sbc, sourceName, sourceHash, force });
    if (data.status === "confirm_older") {
      // The question is not "is this a duplicate" but "this one is OLDER — sure?",
      // so the title says that and the button carries the verb.
      const msg = `The plan on file covers ${data.existingPeriod.start} to ${data.existingPeriod.end}. ` +
        `This document covers ${data.incomingPeriod.start} to ${data.incomingPeriod.end}, which is earlier. ` +
        `Replacing it means audits are checked against the older terms.`;
      if (await confirmAction({ title: "Replace the plan on file with an older one?", body: msg, confirmLabel: "Replace anyway" })) {
        return runSbcExtraction(true);
      }
      show(planReturnSection(planReturnTo, "cancelled")); setBatchLabels(null); return;
    }
    await loadPlan();
    await applySbcConfiguration();
    setBatchLabels(null);
    const to = planReturnSection(planReturnTo, "added");
    show(to);
    track("plan_added", { origin: planReturnTo });
    if (to === "bills") $("plan-card").scrollIntoView({ behavior: "smooth" });
  } catch (e) {
    console.error(e);
    showLimitIfPersonal(e, "plans");
    setError(sbcErrTarget(), docMessage(e) ?? "Plan extraction failed — please try again.");
    show(state.sbcOrigin); setBatchLabels(null);
  }
}

// After a successful SBC extraction: create/update sbc-sourced trackers.
async function applySbcConfiguration() {
  const s = activePlan?.structured;
  if (!s) return;
  const month = planYearStartMonthFrom(s.planYearStart);
  const { create, update, remove } = mergeSbcTrackers(allTrackers, s.limits || [], month);
  const uid = auth.currentUser.uid;
  for (const t of create) {
    await addDoc(collection(db, `users/${uid}/trackers`), { ...t, createdAt: serverTimestamp() });
  }
  for (const u of update) {
    await updateDoc(doc(db, `users/${uid}/trackers/${u.id}`), u.changes);
  }
  // The limits of the plan that just left. Nothing is really lost: counts are
  // derived from audits, so re-uploading the old SBC brings its limits back
  // with their progress intact — the same argument Remove makes.
  for (const id of remove) {
    await deleteDoc(doc(db, `users/${uid}/trackers/${id}`));
  }
  if (create.length || update.length || remove.length) { await loadTrackers(); }
  renderUsage();
}

// ---------- Usage tracker UI ----------

const LEVEL_NOTES = {
  near: "One covered visit left this plan year.",
  at: "Limit reached — further visits may be your responsibility.",
  over: "Over the limit — visits beyond it are likely your responsibility.",
};

// One place computes a tracker's plan-year window, visit count, and warning
// level — the usage cards and the report line must never disagree.
function trackerStatus(t) {
  const w = planYearWindow(t.planYearStartMonth || 1, todayISO());
  const { count, contributions, byPerson, highest } = visitsUsed(allAudits, t, w);
  // A visit limit is per member, so everything shown follows whoever is nearest
  // their OWN limit — `highest` — never the household's total. With one person
  // on the account the two are the same number, which is why a single-person
  // account is unaffected. `count` stays for the "N across everyone" line.
  return { w, count, contributions, byPerson, highest, level: warningLevel(highest, t.limit) };
}

function renderUsage() {
  const list = $("usage-list");
  list.innerHTML = "";
  for (const t of allTrackers) {
    const { w, count, contributions, byPerson, highest, level } = trackerStatus(t);
    const shared = byPerson.length > 1;
    const card = document.createElement("div");
    card.className = `usage-card ${level}`;
    const pct = Math.min(100, t.limit > 0 ? (highest / t.limit) * 100 : 0);
    card.innerHTML = `
      <div class="usage-head">
        <b>${escapeHtml(t.label)}</b>${t.source === "sbc" && !t.confirmed ? ' <span class="count" title="Codes were suggested from your plan (SBC) — open the tracker and confirm them">from your plan (SBC) — check the codes</span>' : ""}
        <span style="display:flex;gap:10px;align-items:center">
          <span class="usage-count">${highest} / ${t.limit}</span>
          <button class="usage-del" title="Stop tracking">✕</button>
        </span>
      </div>
      <div class="progress"><div class="bar" style="width:${pct}%"></div></div>
      ${LEVEL_NOTES[level] ? `<div class="usage-note">${LEVEL_NOTES[level]}</div>` : ""}
      ${shared ? `<div class="per-person">${byPerson.map((p) => `
        <span><b>${escapeHtml(p.name || "Unattributed")}</b> ${p.count} of ${t.limit}</span>`).join("")}
        <span class="muted">Counted per person — a plan's visit limit usually applies to each
        member, not the household. ${count} across everyone.</span></div>` : ""}
      <details><summary class="muted">${contributions.length} contributing audit(s) · plan year ${w.start} → ${w.end}</summary>
        ${contributions.map((c) => `<div class="contrib">${c.dates.map(escapeHtml).join(", ")} · ${escapeHtml(c.code)}${c.provider ? " · " + escapeHtml(c.provider) : ""}${c.count > 1 ? ` · ×${c.count}` : ""}${c.approximate ? " · ~approximate" : ""}</div>`).join("") || '<div class="contrib">None yet in this plan year.</div>'}
      </details>`;
    card.querySelector(".usage-del").onclick = async () => {
      if (await confirmAction({
        title: "Stop tracking this limit?",
        body: `"${t.label}" is removed from Your coverage. Audits already run are unaffected.`,
        confirmLabel: "Stop tracking", danger: true,
      })) {
        await deleteDoc(doc(db, `users/${auth.currentUser.uid}/trackers/${t.id}`));
        loadTrackers().then(renderUsage);
      }
    };
    if (t.source === "sbc" && !t.confirmed) {
      card.querySelector("details").addEventListener("toggle", () => {
        t.confirmed = true;
        updateDoc(doc(db, `users/${auth.currentUser.uid}/trackers/${t.id}`), { confirmed: true });
      }, { once: true });
    }
    list.appendChild(card);
  }
  if (!allTrackers.length) {
    // "add a limit below" pointed at the custom-limit form, which is now hidden.
    // Limits arrive from the SBC or from an EOB remark, so say which one is
    // missing rather than naming a control that is not on the page.
    list.innerHTML = activePlan
      ? '<p class="muted">Nothing tracked yet. Your plan didn\'t list any visit limits we could read — ' +
        'if an EOB mentions one ("5 of 6 visits used"), we\'ll offer to track it in one click.</p>'
      : '<p class="muted">Nothing tracked yet. Add your plan above and any visit limits ' +
        'it lists — therapy visits, home health, and so on — get tracked here automatically.</p>';
  }

  // Deductible card — the SBC owns the limit, the EOB owns progress (see plan.js deductibleTarget).
  const dw = planYearWindow(allTrackers[0]?.planYearStartMonth || 1, todayISO());
  const { snapshot, asOf, summedApplied, disagreement } = latestAccumulators(allAudits, dw);
  const target = deductibleTarget(activePlan?.structured ?? null, snapshot);
  const dc = $("deductible-card");
  if (typeof snapshot?.deductibleToDate === "number" || target.limit !== null) {
    const applied = typeof snapshot?.deductibleToDate === "number" ? snapshot.deductibleToDate : (summedApplied ?? 0);
    const lim = target.limit !== null ? ` of ${fmt(target.limit)}` : "";
    // Say WHICH of the plan's two numbers this is. A household measuring against
    // $1,000 when the plan also prints $500 is correct, but indistinguishable from
    // a bug unless the card admits which one it chose.
    const label = targetLabel(target.scope);
    let sourcing;
    if (target.source === "sbc" && snapshot) {
      sourcing = `${label} from your plan (SBC). As stated on your most recent EOB (${escapeHtml(asOf)}).`;
    } else if (target.source === "sbc") {
      sourcing = `${label} from your plan (SBC).`;
    } else {
      sourcing = `As stated on your most recent EOB (${escapeHtml(asOf)}).`;
    }
    dc.innerHTML = `<div class="usage-card">
      <div class="usage-head"><b>Deductible</b><span class="usage-count">${fmt(applied)}${lim}</span></div>
      ${target.limit !== null ? `<div class="progress"><div class="bar" style="width:${Math.min(100, (applied / target.limit) * 100)}%"></div></div>` : ""}
      <div class="muted">${sourcing}${disagreement ? ` Note: your EOBs' per-claim amounts sum to ${fmt(summedApplied)} — the insurer's running total disagrees; worth a look.` : ""}${!target.conflict ? "" : target.source === "eob"
        ? ` Note: measured against your insurer's ${fmt(snapshot.deductibleLimit)} — your claims have already passed the ${fmt(target.sbcLimit)} on your SBC, so that may not be the plan you are on.`
        : ` Note: your EOB states a different annual deductible (${fmt(snapshot.deductibleLimit)}) than your SBC (${fmt(target.limit)}) — worth a look.`}
        ${target.limit !== null && applied < target.limit ? `<span style="float:right">${fmt(target.limit - applied)} to go</span>` : ""}</div>
    </div>`;
  } else {
    dc.innerHTML = "";
  }

  // Out-of-pocket max — extracted since the SBC feature landed, never shown
  // until now. Same precedence as the deductible; a slim row, not a full card.
  const oop = oopTarget(activePlan?.structured ?? null, snapshot);
  const oc = $("oop-card");
  const oopPaid = typeof snapshot?.oopToDate === "number" ? snapshot.oopToDate : null;
  if (oop.limit !== null || oopPaid !== null) {
    const pct = oop.limit ? Math.min(100, Math.round(((oopPaid ?? 0) / oop.limit) * 100)) : null;
    oc.innerHTML = `<div class="usage-card">
      <div class="usage-head"><b>Out-of-pocket maximum</b>
        <span class="usage-count">${fmt(oopPaid ?? 0)}${oop.limit !== null ? ` of ${fmt(oop.limit)}` : ""}${pct !== null ? ` · ${pct}%` : ""}</span></div>
      ${oop.limit !== null ? `<div class="progress"><div class="bar" style="width:${pct}%"></div></div>` : ""}
      ${oop.source === "sbc" ? `<div class="muted">${targetLabel(oop.scope)} from your plan (SBC).${!oop.conflict ? "" : oop.source === "eob" ? "" : ` Note: your EOB states a different out-of-pocket limit (${fmt(snapshot.oopLimit)}) than your SBC (${fmt(oop.limit)}) — worth a look.`}</div>` : ""}
    </div>`;
  } else {
    oc.innerHTML = "";
  }

  // Suggestion banner
  const suggestions = suggestedTrackers(allAudits, allTrackers);
  const sb = $("suggestion-banner");
  if (suggestions.length) {
    const s = suggestions[0];
    sb.hidden = false;
    sb.innerHTML = `💡 Your insurer mentioned a benefit limit for <b>${escapeHtml(s.code)}${s.description ? " — " + escapeHtml(s.description) : ""}</b>
      (“${escapeHtml(s.remark.slice(0, 120))}${s.remark.length > 120 ? "…" : ""}”). <button id="suggest-track" class="btn sm" style="margin-left:8px">Track it</button>`;
    $("suggest-track").onclick = async () => {
      // Zero-entry tracking: when the remark printed the limit, one click
      // creates the tracker — no form. Fallback: the prefilled form.
      if (Number.isFinite(s.limit) && s.limit > 0) {
        await addDoc(collection(db, `users/${auth.currentUser.uid}/trackers`), {
          label: s.description || `Code ${s.code}`,
          codes: [s.code],
          limit: s.limit,
          planYearStartMonth: planYearStartMonthFrom(activePlan?.structured?.planYearStart),
          source: "remark",
          createdAt: serverTimestamp(),
        });
        await loadTrackers();
        renderUsage();
        track("tracker_created", { source: "remark" });
        return;
      }
      // The remark named a limit but printed no number, so ask for it. The form
      // is hidden by default now, so it has to be revealed here.
      $("tracker-form-wrap").hidden = false;
      $("tracker-form-wrap").open = true;
      $("tf-preset").value = "custom";
      $("tf-codes").value = s.code;
      $("tf-limit").focus();
      $("tracker-form-wrap").scrollIntoView({ behavior: "smooth" });
    };
  } else {
    sb.hidden = true;
    sb.innerHTML = "";
  }
}

const PRESETS = {
  psych: { label: "Psychotherapy", codes: "90832, 90834, 90837" },
  pt: { label: "Physical therapy", codes: "97110, 97112, 97530" },
  chiro: { label: "Chiropractic", codes: "98940, 98941, 98942" },
  acu: { label: "Acupuncture", codes: "97810, 97811, 97813, 97814" },
  custom: { label: "", codes: "" },
};

$("tf-preset").onchange = () => {
  const p = PRESETS[$("tf-preset").value];
  if (p.codes) $("tf-codes").value = p.codes;
};
$("tf-codes").value = PRESETS.psych.codes;

$("tracker-form").onsubmit = async (e) => {
  e.preventDefault();
  const preset = PRESETS[$("tf-preset").value];
  const codes = $("tf-codes").value.split(/[,\s]+/).map((c) => c.trim()).filter(Boolean);
  const limit = parseInt($("tf-limit").value, 10);
  if (!codes.length || !Number.isFinite(limit) || limit < 1) return;
  const label = preset.label || `Codes ${codes.join(", ")}`;
  await addDoc(collection(db, `users/${auth.currentUser.uid}/trackers`), {
    label, codes, limit,
    planYearStartMonth: parseInt($("tf-month").value, 10) || 1,
    // SBC and remark trackers both carry a source; hand-made ones carried none,
    // so "how many limits did people have to enter themselves" was unanswerable
    // from the data as well as from the analytics.
    source: "manual",
    createdAt: serverTimestamp(),
  });
  $("tf-limit").value = "";
  $("tracker-form-wrap").open = false;
  $("tracker-form-wrap").hidden = true;   // back out of sight until a remark needs it
  await loadTrackers();
  renderUsage();
  track("tracker_created", { source: "manual" });
};

// Report integration: "visit N of L" line for the audit being viewed.
function renderReportUsage(data) {
  const el = $("report-usage");
  el.innerHTML = "";
  if (!allTrackers.length || !data?.occurrenceTable) return;
  const norm = (c) => String(c).trim().toUpperCase(); // match visitsUsed's normalization
  const codes = new Set(data.occurrenceTable.map((r) => norm(r.code)));
  const html = [];
  for (const t of allTrackers) {
    if (!(t.codes || []).some((c) => codes.has(norm(c)))) continue;
    const { count, level } = trackerStatus(t);
    html.push(`<div class="usage-card ${level}" style="margin:12px 0">
      <div class="usage-head"><b>${escapeHtml(t.label)}: visit ${count} of ${t.limit} this plan year</b></div>
      ${LEVEL_NOTES[level] ? `<div class="usage-note">${LEVEL_NOTES[level]}</div>` : ""}</div>`);
    if (level !== "ok") track("tracker_warning_shown");
  }
  el.innerHTML = html.join("");
}

resetState();
