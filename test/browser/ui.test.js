// The zero-audit half of the suite: layout, extraction and rendered copy.
//
// These are the checks that were manual until 2026-08-29 — and every stale
// claim found that day lived in this tier. A removed banner, a control that
// silently went back under 16px, a hero card that drifts below the fold: none
// of it costs an audit to catch, and none of it was being caught.
//
//   npm --prefix test/browser test
//
// Runs against web/ served locally, NOT production, so it tests the working
// tree — a failure here means "you broke it", not "the deploy is behind".
// Nothing here signs in: every assertion is a function of DOM + CSS, which is
// what makes the authenticated screens testable without an account.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WEB = join(ROOT, "web");
// The canonical committed copies. by-plan/ is derived and gitignored, so a
// clean checkout has these and may not have the plan folders yet.
const FIXTURES = join(ROOT, "test-fixtures", "img1");

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json", ".png": "image/png",
  ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".pdf": "application/pdf",
};

let server, browser, page, origin;

before(async () => {
  server = createServer(async (req, res) => {
    // Strip the query string, then normalise — a path that escapes web/ is a
    // request for something this server has no business serving.
    const rel = normalize(decodeURIComponent(req.url.split("?")[0])).replace(/^(\.\.[/\\])+/, "");
    let file = join(WEB, rel);
    if (rel === "/" || rel === "\\") file = join(WEB, "index.html");
    if (!file.startsWith(WEB)) { res.writeHead(403).end(); return; }
    // /app is served as app.html, matching the hosting rewrite.
    if (!existsSync(file) && existsSync(file + ".html")) file += ".html";
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  // iPhone SE / iPhone 12 mini width — the narrowest phone worth supporting.
  page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await page.goto(`${origin}/app`, { waitUntil: "domcontentloaded" });
});

after(async () => {
  await browser?.close();
  await new Promise((r) => server.close(r));
});

// Shows one screen and hides the rest. app.js may not have booted (it needs
// Firebase over the network), so this drives the DOM directly — the layout
// under test is a function of markup and CSS, not of sign-in.
const showSection = (id) =>
  page.evaluate((want) => {
    document.body.className = "authed";
    document.querySelectorAll("section[id]").forEach((s) => { s.hidden = s.id !== want; });
    return want;
  }, id);

const sectionIds = () => page.evaluate(() =>
  [...document.querySelectorAll("section[id]")].map((s) => s.id));

// ---------------------------------------------------------------------------
// PHONE1 — the app is designed against a 960px column
// ---------------------------------------------------------------------------

test("phone: no screen scrolls sideways", async () => {
  const offenders = [];
  for (const id of await sectionIds()) {
    await showSection(id);
    const bad = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [...document.querySelectorAll("*")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width && r.height && (r.right > vw + 1 || r.left < -1);
        })
        .map((el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : ""))
        .slice(0, 5);
    });
    if (bad.length) offenders.push(`${id}: ${bad.join(", ")}`);
  }
  assert.deepEqual(offenders, [], `elements past the viewport at 375px:\n${offenders.join("\n")}`);
});

test("phone: no form control is under 16px", async () => {
  // iOS Safari zooms the page on focus below 16px and does not zoom back. This
  // is the check that keeps the sign-in screen usable on an iPhone.
  const small = [];
  for (const id of await sectionIds()) {
    await showSection(id);
    // The tracker form is hidden until an EOB remark offers it; open it so its
    // four controls are measured rather than skipped.
    await page.evaluate(() => {
      const w = document.getElementById("tracker-form-wrap");
      if (w) { w.hidden = false; w.open = true; }
    });
    const found = await page.evaluate((sec) =>
      [...document.getElementById(sec).querySelectorAll("input,select,textarea")]
        .filter((el) => getComputedStyle(el).display !== "none")
        .filter((el) => el.type !== "checkbox" && el.type !== "radio")
        .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
        .map((el) => `${sec}: #${el.id || el.name || el.type}`), id);
    small.push(...found);
  }
  assert.deepEqual(small, [], `controls under 16px — iOS will zoom on focus:\n${small.join("\n")}`);
});

test("phone: tap targets reach 44px", async () => {
  // The documented exception: reCAPTCHA's attribution links are inline in a
  // wrapped 12px paragraph, where a 44px band would overlap its neighbours.
  const ALLOWED = ["Privacy Policy", "Terms of Service", "Full privacy policy"];
  const short = [];
  for (const id of await sectionIds()) {
    await showSection(id);
    const found = await page.evaluate((sec) =>
      [...document.getElementById(sec).querySelectorAll("button,a,select,summary")]
        .map((el) => ({ r: el.getBoundingClientRect(), t: (el.textContent || "").trim() }))
        .filter((x) => x.r.width && x.r.height && x.r.height < 44)
        .map((x) => `${sec}: "${x.t.slice(0, 30)}" ${Math.round(x.r.height)}px`), id);
    short.push(...found.filter((f) => !ALLOWED.some((a) => f.includes(a))));
  }
  assert.deepEqual(short, [], `tap targets under 44px:\n${short.join("\n")}`);
});

// The static pages are outside the sweep above, which is how the guide shipped
// with its video links at 38px while /app's were fixed: nothing visits it. Scoped
// to the video links — the dense in-page anchors and footer links on those pages
// are a pre-existing question, not this rule.
test("phone: video links on the static pages reach 44px", async () => {
  const short = [];
  for (const path of ["/dispute-a-medical-bill"]) {
    const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await p.goto(`${origin}${path}`, { waitUntil: "domcontentloaded" });
    short.push(...(await p.evaluate((where) =>
      [...document.querySelectorAll("a.vid")]
        .map((el) => ({ r: el.getBoundingClientRect(), t: (el.textContent || "").trim() }))
        .filter((x) => x.r.height < 44)
        .map((x) => `${where}: "${x.t.slice(0, 30)}" ${Math.round(x.r.height)}px`), path)));
    await p.close();
  }
  assert.deepEqual(short, [], `video links under 44px:\n${short.join("\n")}`);
});

test("phone: 'Worth disputing' is the first totals card", async () => {
  // The cards stack in one column below 560px. This figure is the product's
  // whole moment; fourth puts it off the bottom of an iPhone SE.
  await showSection("report");
  const first = await page.evaluate(() => {
    const g = document.getElementById("report-totals");
    g.innerHTML = `<div class="tot"><span>Billed</span><b>$2,115.00</b></div>
      <div class="tot"><span>EOB allowed</span><b>$841.75</b></div>
      <div class="tot"><span>Your responsibility</span><b>$186.35</b></div>
      <div class="tot hi"><span>Worth disputing</span><b>$822.15</b></div>`;
    return [...g.children]
      .map((c) => ({ l: c.querySelector("span").textContent, t: c.getBoundingClientRect().top }))
      .sort((a, b) => a.t - b.t)[0].l;
  });
  assert.equal(first, "Worth disputing");
});

// ---------------------------------------------------------------------------
// IMG1 — every real document is an image now, so this path is the product
// ---------------------------------------------------------------------------

const probe = (name) =>
  page.evaluate(async (n) => {
    const m = await import("/js/extract.js");
    const f = document.getElementById("__probe").files[0];
    if (!f || f.name !== n) return { ok: false, err: "fixture not staged" };
    try {
      const r = await m.extractText(f);
      return { ok: true, method: r.method, images: r.images.length, textLen: (r.text || "").length };
    } catch (e) {
      return { ok: false, err: String(e.message || e) };
    }
  }, name);

// A missing fixture must FAIL, not skip. The first run of this suite "passed"
// two extraction tests in 0.18ms because gen-by-plan.mjs had wiped the IMG1
// folder — a green tick for a check that never executed, which is the precise
// failure this whole suite exists to catch.
const fixture = (name) => {
  const f = join(FIXTURES, name);
  assert.ok(existsSync(f),
    `fixture missing: ${name}\nrun: sh test-fixtures/gen-img1.sh`);
  return f;
};

const stage = async (file) => {
  await page.evaluate(() => {
    if (!document.getElementById("__probe")) {
      const i = document.createElement("input");
      i.type = "file"; i.id = "__probe"; i.style.display = "none";
      document.body.appendChild(i);
    }
  });
  await page.setInputFiles("#__probe", file);
};

test("extraction: a PNG scan becomes one page image with no text", async () => {
  await stage(fixture("01-normal-scan.png"));
  const r = await probe("01-normal-scan.png");
  assert.ok(r.ok, r.err);
  assert.equal(r.method, "image");
  assert.equal(r.images, 1);
  assert.equal(r.textLen, 0, "an image carries no text; the model reads it");
});

test("extraction: HEIC is refused with instructions, not a riddle", async () => {
  // Apple's camera default since iOS 11, and Chrome reports it as
  // application/octet-stream — so it misses the image/* branch and used to hit
  // "Unsupported file type… Use PDF, photo, HTML, or text", telling someone who
  // just uploaded a photo to upload a photo.
  await stage(fixture("04-iphone.heic"));
  const r = await probe("04-iphone.heic");
  assert.equal(r.ok, false, "HEIC cannot be decoded by Chrome and must be refused");
  assert.match(r.err, /HEIC/i);
  assert.match(r.err, /Most Compatible|JPEG/, "the message must say what to do instead");
  assert.doesNotMatch(r.err, /Unsupported file type/, "the generic message is the bug");
});

// ---------------------------------------------------------------------------
// Rendered copy — the class of claim that rotted silently in TESTING.md
// ---------------------------------------------------------------------------

test("review screen describes pages, not extracted text", async () => {
  await showSection("review");
  const intro = await page.evaluate(() =>
    document.getElementById("review").innerText.replace(/\s+/g, " "));
  assert.match(intro, /pages go to the model/i);
  assert.doesNotMatch(intro, /What we'll analyze/i,
    "the extracted-text pane was removed when PDFs became page renders");
});


test("phone: a family bill row fits, and the finding keeps full width", async () => {
  // The dashboard groups by provider and shows date, finding and amount — which
  // is everything except WHOSE bill it is, once a household shares an account.
  // Adding the name to a four-column row at 360px squeezed the finding into
  // 61px and wrapped the row to 180px tall, so the row became two lines.
  await showSection("bills");
  const m = await page.evaluate(() => {
    const row = (who) => `<div class="bill-row tap">
        <span class="when">Mar 10, 2026</span>${who ? `<span class="who">${who}</span>` : ""}
        <button class="what">Duplicate charge · Billed above EOB allowed amount</button>
        <span class="money-pill">$85.00</span>
        <button class="rm" title="Delete this audit">✕</button></div>`;
    const read = (html) => {
      // #bill-groups is the DASHBOARD's list. #bill-list is the staged-files
      // list on the upload form, and injecting there measures an element inside
      // a hidden section — which is how the first pass at this check produced
      // confident numbers for the wrong thing.
      document.getElementById("bill-groups").innerHTML =
        `<details class="prov-group" open><summary>Testville Family Medicine</summary>${html}</details>`;
      const vw = document.documentElement.clientWidth;
      const r = document.querySelector(".bill-row");
      const what = r.querySelector(".what");
      return {
        overflow: [...r.children].filter((el) => el.getBoundingClientRect().right > vw + 1).length,
        height: Math.round(r.getBoundingClientRect().height),
        summaryWidth: Math.round(what.getBoundingClientRect().width),
      };
    };
    return { named: read(row("Matthew")), unnamed: read(row(null)) };
  });
  assert.equal(m.named.overflow, 0, "a named row must not push anything past the viewport");
  assert.equal(m.unnamed.overflow, 0);
  assert.equal(m.named.height, m.unnamed.height,
    "the name must cost no vertical space — it shares line one with the date");
  assert.ok(m.named.summaryWidth > 200,
    `the finding summary must keep the second line to itself, got ${m.named.summaryWidth}px`);
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// CONTAIN — nothing escapes the box that draws a border around it
//
// The float that hung below the deductible card passed every check in this file:
// the page did not scroll sideways, tap targets were fine, no text touched the
// screen edge. What it broke was containment, and nothing looked for that. A
// floated child adds no height to its parent, so the card stops short and the
// text sits outside its own frame — visible on a phone, invisible to a suite
// that only measures the viewport.
// ---------------------------------------------------------------------------

const BORDERED = ".card, .usage-card, .banner, .offer, .error, details.explain, .bill-row";

test("phone: no element escapes the bordered box it lives in", async () => {
  const offenders = [];
  for (const id of await sectionIds()) {
    await showSection(id);
    const bad = await page.evaluate((sel) => {
      // A CLOSED <details> still lays out its contents in some engines, so its
      // whole subtree reads as escaped. Only measure what is actually rendered.
      const shown = (el) => !(el.closest("details:not([open])") && !el.closest("summary"))
        && (typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null);
      const out = [];
      for (const box of document.querySelectorAll(sel)) {
        if (!shown(box)) continue;
        if (getComputedStyle(box).overflow !== "visible") continue; // clipped deliberately
        const b = box.getBoundingClientRect();
        if (b.height === 0) continue;
        // Step 2 of the upload form is a grid-row reveal collapsed to 0fr, and
        // its wrapper clips. Its contents still report rects far below the card,
        // which is not an escape — the clip is what the reader actually sees.
        const clipped = (el) => {
          for (let a = el.parentElement; a && a !== box; a = a.parentElement) {
            if (getComputedStyle(a).overflow !== "visible") return true;
          }
          return false;
        };
        for (const child of box.querySelectorAll("*")) {
          if (!shown(child) || clipped(child)) continue;
          const c = child.getBoundingClientRect();
          if (!c.width || !c.height) continue;
          if (c.bottom - b.bottom > 1 || c.right - b.right > 1) {
            out.push(`${child.tagName.toLowerCase()}${child.id ? "#" + child.id : ""} escapes ` +
              `${box.className.split(" ")[0]} by ${(c.bottom - b.bottom).toFixed(1)}px below`);
          }
        }
      }
      return out;
    }, BORDERED);
    for (const b of bad) offenders.push(`${id}: ${b}`);
  }
  assert.deepEqual(offenders, [], `content outside its own card:\n${offenders.join("\n")}`);
});

// FAM2 — the deductible card, the one screen only a signed-in household sees
//
// renderUsage() runs behind auth, so nothing here could reach the card and the
// first thing shipped into it was a layout bug: naming the scope ("Family
// target from your plan (SBC).") lengthened the sourcing line by one word,
// which pushed it onto a third line at 375px. The "to go" figure beside it is
// floated, and a float adds no height to its parent, so it hung 5px below the
// card's bottom border — dollar text sitting outside the box that owns it.
//
// The block is executed verbatim out of app.js rather than retyped, because a
// copy of the card here would keep passing after the real one changed.
// ---------------------------------------------------------------------------

// The verify screen is a hard gate — app.js turns away any unverified account —
// and the mail lands in Gmail's spam folder rather than the inbox. So the one
// sentence telling someone where to look has to be on screen when they arrive,
// not behind the "Send it again" button that only a persistent person presses.
test("verify screen warns about spam without needing a resend first", async () => {
  await showSection("verify");
  const m = await page.evaluate(() => {
    const visible = [...document.querySelectorAll("#verify p, #verify div")]
      .filter((el) => el.offsetParent !== null);
    return {
      text: visible.map((el) => el.textContent).join(" ").toLowerCase(),
      resendStillHidden: document.getElementById("verify-sent").hidden,
    };
  });
  assert.ok(m.resendStillHidden, "the post-resend line must not be what satisfies this test");
  assert.match(m.text, /spam/, "someone who checks an empty inbox must be told where else to look");
});

// A1 step 1 — the sign-up form must not offer to reset a password that does not
// exist yet. Verified by hand on 2026-09-09 for the landing screen and the
// gating; this checkpoint was the one nobody looked at, and it needs no account
// to check, so it should never have depended on someone remembering to look.
// ---------------------------------------------------------------------------
test("sign-up mode hides 'Forgot password?' and asks for a new password", async () => {
  await showSection("signin");
  const read = () => page.evaluate(() => ({
    submit: document.getElementById("password-signin").textContent.trim(),
    toggle: document.getElementById("toggle-signup").textContent.trim(),
    forgotHidden: document.getElementById("forgot-password").hidden,
    autocomplete: document.getElementById("password-input").getAttribute("autocomplete"),
  }));

  const signIn = await read();
  assert.equal(signIn.submit, "Sign in");
  assert.equal(signIn.toggle, "Create an account");
  assert.equal(signIn.forgotHidden, false, "an existing account must be able to reset");

  await page.click("#toggle-signup");
  const signUp = await read();
  assert.equal(signUp.submit, "Create account", "the button carries the verb");
  assert.equal(signUp.toggle, "I already have an account");
  assert.equal(signUp.forgotHidden, true, "there is no password yet to forget");
  assert.equal(signUp.autocomplete, "new-password",
    "otherwise the password manager offers the existing password for a new account");

  // Toggling back must restore it, or the reset path is lost until reload.
  await page.click("#toggle-signup");
  assert.deepEqual(await read(), signIn);
});

// PROXIMITY — a hint belongs to the thing it explains
//
// The spam hint on the verify screen was present, correct, and visible, so the
// test above passed. It sat 24px below the sentence it explained and 0px above
// the "Send it again" button, which reads as a caption for the button. Presence
// is not placement, and nothing measured placement.
//
// Stated generally: a hint between a sentence and a control belongs to the
// sentence, so it must not be nearer the control.
// ---------------------------------------------------------------------------
test("phone: a hint sits with the sentence it explains, not the button below it", async () => {
  const offenders = [];
  for (const id of await sectionIds()) {
    await showSection(id);
    const bad = await page.evaluate(() => {
      const shown = (el) => el && (typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null);
      const SAYS = "P, H1, H2, H3, .lead";
      const DOES = "BUTTON, INPUT, SELECT, A";
      const out = [];
      for (const hint of document.querySelectorAll(".muted")) {
        if (!shown(hint) || !hint.textContent.trim()) continue;
        const above = hint.previousElementSibling, below = hint.nextElementSibling;
        // Only the sandwich this rule can speak about: explained by what is
        // above, followed by something that acts.
        if (!shown(above) || !shown(below)) continue;
        if (!above.matches(SAYS) || !below.matches(DOES)) continue;
        const gapAbove = hint.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
        const gapBelow = below.getBoundingClientRect().top - hint.getBoundingClientRect().bottom;
        if (gapAbove > gapBelow) {
          out.push(`"${hint.textContent.trim().slice(0, 40)}…" is ${Math.round(gapAbove)}px from what it explains ` +
            `and ${Math.round(gapBelow)}px from the ${below.tagName.toLowerCase()} below it`);
        }
      }
      return out;
    });
    offenders.push(...bad.map((b) => `#${id}: ${b}`));
  }
  assert.deepEqual(offenders, [], `a hint reads as belonging to the control below it:\n${offenders.join("\n")}`);
});

test("phone: the deductible card names its scope and keeps the 'to go' inside the card", async () => {
  const src = await readFile(join(WEB, "js", "app.js"), "utf8");
  const between = (a, b) => {
    const i = src.indexOf(a), j = src.indexOf(b, i);
    assert.ok(i >= 0 && j > i, `renderUsage moved — this test can no longer find ${a}`);
    return src.slice(i, j);
  };
  const block = between("const applied = typeof snapshot?.deductibleToDate", '} else {\n    dc.innerHTML = ""');
  const fmtSrc = between("const fmt = (n) =>", "\n");
  const escSrc = between("function escapeHtml(s) {", "\n}\n") + "\n}";

  await showSection("bills");
  // One SBC printing both of the plan's figures; the EOB decides which one the
  // household is measured against, which is the whole point of the label.
  const render = (deductibleLimit, deductibleToDate) => page.evaluate(async (a) => {
    const [block, fmtSrc, escSrc, deductibleLimit, deductibleToDate] = a;
    const { deductibleTarget, targetLabel } = await import("/js/plan.js");
    const fmt = new Function(`${fmtSrc} return fmt;`)();
    const escapeHtml = new Function(`${escSrc} return escapeHtml;`)();
    const card = new Function("snapshot", "summedApplied", "target", "asOf",
      "disagreement", "dc", "fmt", "escapeHtml", "targetLabel", block);
    const snapshot = { deductibleToDate, deductibleLimit };
    const dc = document.getElementById("deductible-card");
    card(snapshot, null, deductibleTarget({ deductible: { individual: 500, family: 1000 } }, snapshot),
      "2026-08-25", false, dc, fmt, escapeHtml, targetLabel);
    const el = dc.querySelector(".usage-card");
    const togo = el.querySelector("span[style*=float]");
    return {
      text: el.innerText.replace(/\s+/g, " "),
      overflow: togo.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom,
    };
  }, [block, fmtSrc, escSrc, deductibleLimit, deductibleToDate]);

  const family = await render(1000, 640);
  assert.match(family.text, /Family target from your plan \(SBC\)/,
    `a household measured against the family figure must be told so, got: ${family.text}`);
  assert.ok(family.overflow <= 0,
    `"to go" escaped the card by ${family.overflow.toFixed(1)}px`);

  const individual = await render(500, 320);
  assert.match(individual.text, /Individual target from your plan \(SBC\)/,
    `the individual figure must be named too, got: ${individual.text}`);
  assert.ok(individual.overflow <= 0,
    `"to go" escaped the card by ${individual.overflow.toFixed(1)}px`);
});

// ---------------------------------------------------------------------------
// The plan screen used to lead with an acronym (SBC) most members have never
// heard, as a gate before their first audit. It now describes the document by
// what is in it, lists the names insurers give it once, and the upload page
// says whether this audit will be checked against a plan at all.
// ---------------------------------------------------------------------------
test("plan copy: the plan screen describes the document, and upload carries a status row", async () => {
  await showSection("onboarding");
  const m = await page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const status = q("#upload #plan-status");
    return {
      h1: q("#onboarding h1")?.textContent.trim(),
      dz: q("#dz-sbc b")?.textContent.trim(),
      hint: q("#dz-sbc .hint")?.textContent ?? "",
      lead: q("#onboarding .lead")?.textContent ?? "",
      explain: q("#onboarding details.explain")?.textContent ?? "",
      hasLink: !!q("#upload #plan-status #plan-status-link"),
      afterNoEob: !!status && !!(q("#no-eob").compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING),
      noEobNote: q("#no-eob-note")?.textContent ?? "",
    };
  });
  assert.equal(m.h1, "Add your plan");
  assert.equal(m.dz, "Your plan's benefits document");
  assert.match(m.hint, /lists your copays, deductible and out-of-pocket max/);
  assert.match(m.lead, /\$60/);
  assert.match(m.lead, /\$1,500/);
  for (const name of ["Summary of Benefits and Coverage (SBC)", "Plan Document", "Summary Plan Description",
    "Evidence of Coverage", "Benefits Booklet"]) {
    assert.ok(m.explain.includes(name), `explainer must name "${name}"`);
  }
  assert.ok(m.hasLink, "#upload needs #plan-status with #plan-status-link");
  assert.ok(m.afterNoEob, "#plan-status sits after the no-EOB checkbox");
  assert.doesNotMatch(m.noEobNote, /Your coverage/, "the status row replaces the pointer to the bills page");
});

// ---------------------------------------------------------------------------
// A1 — the module boots and every control it wires is actually bound
//
// The one failure that has reached production: app.js referenced an identifier
// nothing bound, and the module threw on load, so the dashboard was blank for
// every signed-in user. Nothing in node --test can see it — the file is only
// ever evaluated by a browser. This is that check, and it is why this test
// loads the page properly (networkidle) instead of reusing the shared page,
// which deliberately does not wait for app.js to boot.
// ---------------------------------------------------------------------------
test("app.js loads clean and binds every control it wires", async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  try {
    await p.goto(`${origin}/app`, { waitUntil: "networkidle" });
    const state = await p.evaluate(() => {
      // Every id app.js assigns an onclick to. A typo in either place — the
      // markup or the module — shows up here as an unbound control rather than
      // as a dead button someone finds in production.
      const wired = [
        "google-signin", "password-signin", "toggle-signup", "forgot-password",
        "go-signup", "verify-continue", "verify-resend", "verify-signout",
        "menu-btn", "signout", "reset-account", "skip-onboarding", "plan-status-link",
      ];
      return {
        missing: wired.filter((id) => !document.getElementById(id)),
        unbound: wired.filter((id) => {
          const el = document.getElementById(id);
          return el && typeof el.onclick !== "function";
        }),
      };
    });
    assert.deepEqual(state.missing, [], `app.js wires ids that app.html does not have: ${state.missing.join(", ")}`);
    assert.deepEqual(state.unbound, [], `controls with no handler — app.js threw before reaching them: ${state.unbound.join(", ")}`);
    // App Check runs reCAPTCHA Enterprise against registered origins only, so
    // 127.0.0.1 always fails it. That one is expected; anything else is not.
    //
    // So is a DNS failure. app.js loads Firebase and pdf.js from CDNs, and this
    // test asserts the MODULE is clean — a transient ERR_NAME_NOT_RESOLVED says
    // the machine's resolver blinked, not that anything here is broken. It went
    // red roughly one run in ten on exactly that, which is worse than useless:
    // a suite that cries wolf gets its failures waved through, and this is the
    // test that would otherwise catch a control losing its handler.
    const flaky = /app-?check|recaptcha|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED/i;
    const real = errors.filter((e) => !flaky.test(e));
    assert.deepEqual(real, [], `errors on load:\n${real.join("\n")}`);
  } finally {
    await p.close();
  }
});

// ---------------------------------------------------------------------------
// "Start over" on a plan's review screen starts the PLAN over. It used to call
// resetState(), which also wiped a bill staged on the upload page before the
// plan screen was opened from there. Its replacement must still clear the
// "Reviewing your plan document" banner, which otherwise sat on top of the next
// report opened. Nothing here signs in: staging and the plan's review screen
// are local (pages render in the browser; nothing is sent until confirm).
// ---------------------------------------------------------------------------
test("plan flow: Start over keeps the staged bill and clears the plan banner", async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  try {
    await p.goto(`${origin}/app`, { waitUntil: "networkidle" });
    const visible = () => p.evaluate(() =>
      [...document.querySelectorAll("main > section")].filter((s) => !s.hidden).map((s) => s.id)[0]);
    await p.evaluate(() => { document.body.className = "authed"; document.getElementById("go-audit").click(); });
    await p.setInputFiles("#bill-file", join(ROOT, "test-fixtures", "series", "t2-bill.pdf"));
    await p.evaluate(() => document.getElementById("plan-status-link").click());
    assert.equal(await visible(), "onboarding");
    await p.setInputFiles("#sbc-file", join(ROOT, "test-fixtures", "fake-sbc.pdf"));
    await p.waitForFunction(() => !document.getElementById("review").hidden, null, { timeout: 30000 });
    await p.evaluate(() => document.getElementById("back-to-upload").click());
    assert.equal(await visible(), "onboarding", "Start over in the plan flow returns to the plan screen");
    const banners = await p.evaluate(() => ["batch-progress-review", "batch-progress-report"]
      .map((id) => ({ id, hidden: document.getElementById(id).hidden, text: document.getElementById(id).textContent })));
    for (const b of banners) {
      assert.ok(b.hidden && !b.text, `#${b.id} still shows "${b.text}" after Start over`);
    }
    await p.evaluate(() => document.getElementById("skip-onboarding").click());
    assert.equal(await visible(), "upload");
    assert.match(await p.evaluate(() => document.getElementById("bill-list").textContent), /t2-bill\.pdf/,
      "the bill staged before the plan screen opened is still staged");
  } finally {
    await p.close();
  }
});

// ---------------------------------------------------------------------------
// E1b, X1, REV1 and TAP1 used to be run by hand on production, signed in, with
// screenshots. None of them needs an account or a model: they are the upload
// form, the confirm dialog, the review screen and two click targets, all of
// which app.js drives locally. Moved here 2026-11-30 so they run on every
// `npm test` instead of once a pass at the cost of an agent session.
// ---------------------------------------------------------------------------

// The real app, booted, with the signed-in layout forced on. Nothing here
// reaches Firebase: staging, the review screen and confirmAction are local.
const openApp = async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await p.goto(`${origin}/app`, { waitUntil: "networkidle" });
  return p;
};
const visibleSection = (p) => p.evaluate(() =>
  [...document.querySelectorAll("main > section")].filter((s) => !s.hidden).map((s) => s.id)[0]);
const startAuditForm = (p) => p.evaluate(() => {
  document.body.className = "authed";
  document.getElementById("go-audit").click();
});

test("E1b: the audit form opens at step 1, reveals step 2 on a bill, and counts a batch", async () => {
  const p = await openApp();
  try {
    await startAuditForm(p);
    assert.equal(await visibleSection(p), "upload");
    const fresh = await p.evaluate(() => {
      const up = document.getElementById("upload");
      const shown = (el) => el.checkVisibility();
      return {
        hints: [...up.querySelectorAll("#dz-bill .hint, #dz-eob .hint")].map((h) => h.textContent),
        steps: [...up.querySelectorAll(".step-n")].filter(shown).map((s) => s.textContent.trim()),
        open: document.getElementById("step-eob").classList.contains("open"),
        hint: shown(document.getElementById("step2-hint")) ? document.getElementById("step2-hint").textContent.trim() : null,
        dashHeadings: [...up.querySelectorAll("h1,h2,h3")].map((h) => h.textContent.trim())
          .filter((t) => /^(Bills & coverage|Your bills|Your coverage)$/.test(t)),
        explainInStep2: [...document.querySelectorAll("#step-eob details.explain summary")].some((x) => x.textContent.includes("What's an EOB")),
      };
    });
    assert.equal(fresh.hints.length, 2);
    for (const h of fresh.hints) assert.match(h, /Drop one or more files, or click to choose/);
    assert.deepEqual(fresh.steps, ["1", "2", "3"], "all three step headings are visible on arrival");
    assert.equal(fresh.open, false, "step 2's inputs start collapsed");
    assert.equal(fresh.hint, "Add your bill above and this opens up.");
    assert.deepEqual(fresh.dashHeadings, [], "the dashboard must not be duplicated inside the form");
    assert.ok(fresh.explainInStep2, "the EOB explainer sits with step 2, the insurance-letter step");

    // The reveal is a real transition on grid-template-rows, not a jump.
    const anim = await p.evaluate(() => {
      const el = document.getElementById("step-eob");
      el.classList.add("open"); void el.offsetHeight;
      const running = el.getAnimations().map((a) => a.transitionProperty);
      el.classList.remove("open"); void el.offsetHeight;
      el.getAnimations().forEach((a) => a.finish());
      return running;
    });
    assert.ok(anim.includes("grid-template-rows"), `step 2 should ease open, transitions: ${anim.join(", ")}`);

    await p.setInputFiles("#bill-file", join(ROOT, "test-fixtures", "series", "t2-bill.pdf"));
    const staged = await p.evaluate(() => ({
      open: document.getElementById("step-eob").classList.contains("open"),
      hintHidden: document.getElementById("step2-hint").hidden,
    }));
    assert.ok(staged.open && staged.hintHidden, "staging a bill opens step 2 and retires the hint");

    await p.setInputFiles("#bill-file", join(ROOT, "test-fixtures", "series", "t3-bill.pdf"));
    const two = await p.evaluate(() => ({
      rows: document.querySelectorAll("#bill-list .batch-row").length,
      button: document.getElementById("run-audit").textContent,
      summary: document.getElementById("audit-summary").textContent.replace(/\s+/g, " ").trim(),
    }));
    assert.equal(two.rows, 2, "bills accumulate; the second does not replace the first");
    assert.equal(two.button, "Start 2 audits →");
    assert.equal(two.summary, "2 audits: 0 bill+EOB pairs, 2 with no EOB.");

    await p.evaluate(() => { for (const b of document.querySelectorAll("#bill-list .rm")) b.click(); });
    const cleared = await p.evaluate(() => ({
      rows: document.querySelectorAll("#bill-list .batch-row").length,
      button: document.getElementById("run-audit").textContent,
      open: document.getElementById("step-eob").classList.contains("open"),
    }));
    assert.equal(cleared.rows, 0);
    assert.equal(cleared.button, "Prepare audit →");
    assert.ok(cleared.open, "removing the bill leaves step 2 open — collapsing mid-edit yanks content away");

    await p.evaluate(() => document.getElementById("go-audit").click());
    assert.equal(await p.evaluate(() => document.getElementById("step-eob").classList.contains("open")), false,
      "a fresh form collapses step 2 again");
  } finally {
    await p.close();
  }
});

test("E1b: the disclosure keeps its load-bearing sentence outside the toggle, and the menu's erase is red", async () => {
  const p = await openApp();
  try {
    const first = await p.evaluate(() => {
      const d = document.getElementById("where-docs-go");
      const cs = (id) => getComputedStyle(document.getElementById(id)).color;
      return {
        open: d.open,
        summary: d.querySelector("summary").textContent.replace(/\s+/g, " "),
        detail: d.querySelector("summary + div").textContent.replace(/\s+/g, " "),
        signout: cs("signout"),
        reset: cs("reset-account"),
        bad: getComputedStyle(document.documentElement).getPropertyValue("--bad").trim(),
        resetText: document.getElementById("reset-account").textContent.trim(),
      };
    });
    assert.ok(first.open, "open on a first visit");
    assert.match(first.summary, /including your name and everything else printed on them/,
      "the fact that matters must never move behind the toggle");
    assert.match(first.detail, /not used to train/);
    assert.match(first.detail, /"not used for training" is not the same as "not stored"/);
    assert.match(first.detail, /Full privacy policy/);
    assert.equal(first.resetText, "Reset account — erase all my data");
    assert.notEqual(first.reset, first.signout, "the destructive item must not look like Sign out");
    assert.equal(first.reset, "rgb(178, 59, 59)", `reset reads in --bad (${first.bad})`);

    await p.reload({ waitUntil: "networkidle" });
    assert.equal(await p.evaluate(() => document.getElementById("where-docs-go").open), false,
      "collapsed on return — a paragraph nobody re-reads is a worse disclosure than a sentence they do");
  } finally {
    await p.close();
  }
});

test("X1: the confirm dialog asks the question, names the verb, and every dismissal declines", async () => {
  // The dialog machinery, driven through the one path that needs no data:
  // "Reset account". Declining must return before anything touches Firestore.
  const p = await openApp();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  try {
    await p.evaluate(() => { document.body.className = "authed"; });
    const open = () => p.evaluate(() => document.getElementById("reset-account").click());
    const state = () => p.evaluate(() => {
      const d = document.getElementById("confirm-dialog");
      const ok = document.getElementById("cd-ok");
      return { open: d.open, title: document.getElementById("cd-title").textContent,
        verb: ok.textContent, danger: ok.classList.contains("danger"),
        bg: getComputedStyle(ok).backgroundColor,
        body: document.getElementById("cd-body").textContent };
    });

    await open();
    const s = await state();
    assert.ok(s.open, "a branded <dialog>, not an OS confirm");
    assert.equal(s.title, "Erase everything?");
    assert.equal(s.verb, "Erase everything", "the button carries the verb, never OK");
    assert.ok(s.danger);
    assert.equal(s.bg, "rgb(178, 59, 59)", "destructive confirms are red");
    assert.match(s.body, /usage counters stay/, "the body says what survives");

    for (const [how, dismiss] of [
      ["Cancel", () => p.click("#cd-cancel")],
      ["Esc", () => p.keyboard.press("Escape")],   // a real key press; a synthetic KeyboardEvent does not close a dialog
      ["backdrop", () => p.mouse.click(4, 4)],
    ]) {
      // The <dialog>'s close event is queued, not synchronous: reopening before
      // it lands lets the stale event close the new dialog, and every later
      // dismissal would then "pass" against a dialog that was never open.
      if (!(await state()).open) {
        await p.waitForTimeout(150);
        await open();
      }
      assert.ok((await state()).open, `the dialog must be open before testing ${how}`);
      await dismiss();
      assert.equal((await state()).open, false, `${how} closes the dialog`);
    }
    assert.deepEqual(errors, [], "a declined erase must not reach Firestore (it would throw signed out)");
  } finally {
    await p.close();
  }
});

test("X1: every confirm in app.js asks a question with a verb, and only the older-plan one is not red", async () => {
  const src = await readFile(join(WEB, "js", "app.js"), "utf8");
  const calls = [...src.matchAll(/confirmAction\(\{([\s\S]*?)\}\)/g)].map((m) => m[1])
    .filter((c) => /title:/.test(c));   // the calls, not the definition
  assert.equal(calls.length, 6, "six actions confirm: audit, saved EOB, plan, tracker, older plan, erase");
  for (const c of calls) {
    const title = c.match(/title:\s*"([^"]+)"/)?.[1];
    const verb = c.match(/confirmLabel:\s*"([^"]+)"/)?.[1];
    assert.ok(title?.endsWith("?"), `title must ask the question: ${title}`);
    assert.ok(verb && !/^(OK|Confirm)$/i.test(verb), `"${title}" needs a verb, got ${verb}`);
    const danger = /danger:\s*true/.test(c);
    assert.equal(danger, !/older one/.test(title),
      `"${title}": destructive confirms are red, replacing with an older plan destroys nothing`);
  }
});

test("REV1: the review screen shows one page large, pills only for several, and text when there are no pages", async () => {
  const p = await openApp();
  try {
    await startAuditForm(p);
    const review = () => p.evaluate(() => ({
      h1: document.querySelector("#review h1").textContent,
      pills: document.getElementById("page-pills").hidden ? 0 : document.querySelectorAll("#page-pills button").length,
      active: document.querySelector("#page-pills button.active")?.textContent ?? null,
      img: document.querySelector("#page-view img")?.alt ?? null,
      pageViewHidden: document.getElementById("page-view").hidden,
      textView: document.getElementById("text-view").hidden ? null : document.getElementById("text-view").textContent,
      tabsHidden: document.querySelector("#review .tabs").hidden,
    }));
    const toReview = () => p.waitForFunction(() => !document.getElementById("review").hidden, null, { timeout: 30000 });

    // One page: no pills, no tab strip — a control that can do nothing.
    await p.setInputFiles("#bill-file", join(ROOT, "test-fixtures", "series", "t2-bill.pdf"));
    await p.evaluate(() => { document.getElementById("no-eob").checked = true; document.getElementById("run-audit").click(); });
    await toReview();
    const one = await review();
    assert.equal(one.h1, "This is what we send");
    assert.equal(one.pills, 0);
    assert.equal(one.img, "Page 1 of 1");
    assert.ok(one.tabsHidden, "one document means no tab strip at all");

    // Text upload: nothing to render, so the text itself is shown.
    await p.evaluate(() => document.getElementById("back-to-upload").click());
    await startAuditForm(p);
    await p.setInputFiles("#bill-file", join(ROOT, "test-fixtures", "dup-perdiem-bill.txt"));
    await p.evaluate(() => { document.getElementById("no-eob").checked = true; document.getElementById("run-audit").click(); });
    await toReview();
    const text = await review();
    assert.equal(text.pills, 0);
    assert.ok(text.pageViewHidden, "no page view for a text upload");
    assert.ok(text.textView && text.textView.length > 50, "the text itself is what is shown and sent");

    // Five pages: five numbered pills, page 1 active; a pill moves the page.
    await p.evaluate(() => document.getElementById("back-to-upload").click());
    await startAuditForm(p);
    await p.evaluate(() => document.getElementById("plan-status-link").click());
    await p.setInputFiles("#sbc-file", join(ROOT, "test-fixtures", "real-sbc", "cms-2025.pdf"));
    await toReview();
    const five = await review();
    assert.equal(five.pills, 5);
    assert.equal(five.active, "1");
    await p.evaluate(() => [...document.querySelectorAll("#page-pills button")][2].click());
    const third = await review();
    assert.equal(third.active, "3");
    assert.equal(third.img, "Page 3 of 5");
  } finally {
    await p.close();
  }
});

test("TAP1: the audit card is one target for pointer and keyboard", async () => {
  const p = await openApp();
  try {
    const home = () => p.evaluate(() => {
      document.body.className = "authed";
      document.querySelectorAll("main > section").forEach((s) => { s.hidden = s.id !== "bills"; });
      window.scrollTo(0, 0);
    });
    const card = await p.evaluate(() => {
      const c = document.getElementById("cta-card");
      return { role: c.getAttribute("role"), tabindex: c.tabIndex, cursor: getComputedStyle(c).cursor };
    });
    assert.equal(card.role, "button");
    assert.equal(card.tabindex, 0, "focusable");
    assert.equal(card.cursor, "pointer");

    await home();
    // The padding, not the button: a point inside the card and outside #go-audit.
    const pt = await p.evaluate(() => {
      const c = document.getElementById("cta-card").getBoundingClientRect();
      const b = document.getElementById("go-audit").getBoundingClientRect();
      const x = c.left + 8, y = c.top + 8;
      return { x, y, onButton: x >= b.left && x <= b.right && y >= b.top && y <= b.bottom };
    });
    assert.equal(pt.onButton, false);
    await p.mouse.click(pt.x, pt.y);
    assert.equal(await visibleSection(p), "upload", "anywhere on the card opens the form");

    for (const key of ["Enter", "Space"]) {
      await home();
      await p.focus("#cta-card");
      await p.keyboard.press(key);
      assert.equal(await visibleSection(p), "upload", `${key} on the focused card opens the form`);
    }
  } finally {
    await p.close();
  }
});

test("TAP1: a bill row opens its audit anywhere, and ✕ deletes without opening it", async () => {
  // The row markup and its handlers, executed verbatim out of renderDashboard
  // rather than retyped — a copy here would keep passing after the real one
  // changed. openAudit and deleteAudit are recorded instead of run.
  const src = await readFile(join(WEB, "js", "app.js"), "utf8");
  const start = src.indexOf("const { groups, clean } = groupAuditsByProvider(allAudits);");
  const endMark = "deleteAudit(el.dataset.del); };\n  }";
  const end = src.indexOf(endMark, start);
  assert.ok(start >= 0 && end > start, "renderDashboard moved — this test can no longer find the bill rows");
  const block = src.slice(start, end + endMark.length);
  const fmtAt = src.indexOf("const fmt = (n) =>");
  const fmtSrc = src.slice(fmtAt, src.indexOf("\n", fmtAt));

  await showSection("bills");
  const r = await page.evaluate(async ([block, fmtSrc]) => {
    const { groupAuditsByProvider } = await import("/js/crossbill.js");
    const fmt = new Function(`${fmtSrc} return fmt;`)();
    window.__calls = [];
    const run = new Function("$", "groupAuditsByProvider", "allAudits", "totals", "fmt", "escapeHtml",
      "shortDate", "whoCell", "openAudit", "deleteAudit", block);
    run((id) => document.getElementById(id), groupAuditsByProvider,
      [{ id: "a1", provider: "Testville Clinic", findingTypes: ["duplicate_charge"], atStake: 85,
        summary: "Duplicate charge", serviceDates: ["2026-03-10"] }],
      { atStake: 85 }, fmt, (s) => String(s), (d) => d, () => "",
      (id) => window.__calls.push(["open", id]), (id) => window.__calls.push(["delete", id]));
    const row = document.querySelector("#bill-groups .bill-row");
    row.scrollIntoView({ block: "center" });
    const rr = row.getBoundingClientRect();
    const rm = row.querySelector(".rm").getBoundingClientRect();
    return { row: { x: rr.left, y: rr.top, h: rr.height },
      rm: { x: rm.left + rm.width / 2, y: rm.top + rm.height / 2, w: rm.width, h: rm.height } };
  }, [block, fmtSrc]);

  assert.ok(r.row.h >= 44, `the row is the target, got ${r.row.h}px tall`);
  assert.ok(r.rm.w >= 30 && r.rm.h >= 30, `✕ needs room around it, got ${r.rm.w}×${r.rm.h}`);

  // The row's left edge, outside the text line; then the ✕.
  await page.mouse.click(r.row.x + 4, r.row.y + r.row.h / 2);
  await page.mouse.click(r.rm.x, r.rm.y);
  assert.deepEqual(await page.evaluate(() => window.__calls), [["open", "a1"], ["delete", "a1"]],
    "the row opens its audit; the ✕ deletes and must NOT also open the audit underneath");
});

// ---------------------------------------------------------------------------
// The no-upload sample. It is the first thing a visitor sees work, so it has to
// render — and it has to stay free. Both are asserted here because both are the
// kind of thing that breaks silently: a fixture drifts from the schema and the
// groups render unlabelled, or someone wires the sample to a live call and it
// starts costing a model call per curious visitor.
// ---------------------------------------------------------------------------
test("sample: /app?sample=1 renders a real report with no sign-in and no model call", async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const calls = [];
  p.on("request", (r) => { if (/analyze|extractPlan|generateLetter/.test(r.url())) calls.push(r.url()); });
  try {
    await p.goto(`${origin}/app?sample=1`, { waitUntil: "networkidle" });
    await p.waitForTimeout(1200);
    const state = await p.evaluate(() => {
      const vis = (id) => { const e = document.getElementById(id); return e && !e.hidden; };
      return {
        section: [...document.querySelectorAll("main > section")].find((s) => !s.hidden)?.id,
        totals: [...document.querySelectorAll("#report-totals .tot")].map((e) => e.textContent.replace(/\s+/g, " ").trim()),
        groups: [...document.querySelectorAll("#report h3")].map((e) => e.textContent.trim()),
        evidence: document.querySelectorAll("#report .finding details").length,
        banner: vis("sample-banner"),
        cta: vis("sample-cta"),
        // Nothing may act on a report with no document behind it.
        genEmailHidden: !vis("gen-email"),
        newAuditHidden: !vis("new-audit"),
        outcomeCard: !!document.getElementById("outcome-card"),
        outcomeHidden: !vis("outcome-card"),
      };
    });
    assert.equal(state.section, "report", "the sample must land on the report, not the sign-in card");
    assert.ok(state.banner, "the made-up-bill banner must be visible above the totals");
    assert.ok(state.cta, "the sign-up call to action must be visible");
    assert.ok(state.genEmailHidden && state.newAuditHidden,
      "the letter and new-audit buttons act on an audit the sample does not have");
    // The figures a real run produced. If these drift, the fixture was edited by
    // hand — which is the one thing its own _source note forbids.
    for (const want of ["$2,115.00", "$841.75", "$186.35", "$842.39"]) {
      assert.ok(state.totals.some((t) => t.includes(want)), `totals missing ${want}: ${state.totals.join(" | ")}`);
    }
    // Four groups, six findings: the three coinsurance mismatches share one heading.
    assert.equal(state.groups.length, 4, `expected 4 finding groups, got: ${state.groups.join(", ")}`);
    assert.ok(state.evidence >= 1, "at least one finding must carry an openable Evidence block — it is the proof");
    assert.deepEqual(calls, [], `the sample must cost nothing, but called: ${calls.join(", ")}`);
    // Findings, but no audit behind them: "Was this right?" would be a note
    // about a made-up bill, from someone who may not be signed in.
    assert.ok(state.outcomeCard && state.outcomeHidden, "the sample must not ask whether its findings were right");
  } finally {
    await p.close();
  }
});

// ---------------------------------------------------------------------------
// The "Was this right?" card (docs/superpowers/specs/2026-12-01-check-back-design.md).
// Driven on the sample page, because that is a page where app.js has provably
// booted and bound its handlers; the card is then revealed as it would be for a
// real audit "a1". submitFeedback is intercepted, so what each tap sends is
// asserted exactly and nothing reaches a server.
// ---------------------------------------------------------------------------
async function outcomePage({ fail = false } = {}) {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const sent = [];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
  await p.route("**/submitFeedback", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    sent.push(JSON.parse(req.postData()).data);
    return fail
      ? route.fulfill({ status: 500, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ error: { status: "INTERNAL", message: "INTERNAL" } }) })
      : route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ result: { ok: true } }) });
  });
  await p.goto(`${origin}/app?sample=1`, { waitUntil: "networkidle" });
  await p.waitForSelector("#report-findings .finding");
  await p.evaluate(() => {
    localStorage.removeItem("ucr-outcome-answered");
    const card = document.getElementById("outcome-card");
    card.dataset.auditId = "a1";
    card.hidden = false;
  });
  return { p, sent };
}

const cardState = (p) => p.evaluate(() => {
  const card = document.getElementById("outcome-card");
  const vis = (sel) => { const e = card.querySelector(sel); return !!e && !e.hidden; };
  return {
    hidden: card.hidden,
    noPrint: card.classList.contains("no-print"),
    ask: vis(".outcome-ask"),
    thanks: vis(".outcome-thanks"),
    buttonsEnabled: [...card.querySelectorAll(".outcome-ask button")].every((b) => !b.disabled),
    status: card.querySelector(".outcome-ask .outcome-status")?.textContent.trim() ?? "",
    answered: JSON.parse(localStorage.getItem("ucr-outcome-answered") || "[]"),
    text: card.textContent.replace(/\s+/g, " "),
  };
});

test("outcome: Yes sends an outcome note for this audit, then offers the check-back", async () => {
  const { p, sent } = await outcomePage();
  try {
    await p.click('#outcome-card button[data-answer="yes"]');
    await p.waitForFunction(() => !document.querySelector("#outcome-card .outcome-thanks").hidden);
    const s = await cardState(p);
    assert.deepEqual(sent, [{ message: "Was this right? yes", category: "outcome", screen: "report:outcome", auditId: "a1" }]);
    assert.ok(s.thanks && !s.ask, "after an answer the card asks to check back");
    assert.match(s.text, /check back in a few weeks/);
    assert.deepEqual(s.answered, ["a1"], "the audit is remembered as answered");
    assert.ok(s.noPrint, "the card is not part of a printed report");
  } finally {
    await p.close();
  }
});

test("outcome: Yes, check back sends the second note; No thanks sends nothing", async () => {
  let { p, sent } = await outcomePage();
  try {
    await p.click('#outcome-card button[data-answer="yes"]');
    await p.waitForFunction(() => !document.querySelector("#outcome-card .outcome-thanks").hidden);
    await p.click("#outcome-checkback");
    await p.waitForFunction(() => /We'll check back with you/.test(document.getElementById("outcome-card").textContent));
    assert.deepEqual(sent[1], { message: "OK to check back: yes", category: "outcome", screen: "report:checkback", auditId: "a1" });
    assert.equal(sent.length, 2);
  } finally {
    await p.close();
  }
  ({ p, sent } = await outcomePage());
  try {
    await p.click('#outcome-card button[data-answer="not_sure"]');
    await p.waitForFunction(() => !document.querySelector("#outcome-card .outcome-thanks").hidden);
    await p.click("#outcome-nothanks");
    await p.waitForTimeout(300);
    const s = await cardState(p);
    assert.equal(sent.length, 1, `No thanks must send nothing, sent: ${JSON.stringify(sent)}`);
    assert.equal(sent[0].message, "Was this right? not sure");
    assert.ok(s.hidden, "No thanks closes the card");
  } finally {
    await p.close();
  }
});

test("outcome: a send that returns after another report opened leaves that report's card alone", async () => {
  // Answer on audit a1, then open a2 while the note is still in flight. The
  // reply belongs to a1: a2's card must stay on its own "Was this right?", or a
  // check-back tapped there is consent about a bill nobody was asked about.
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const sent = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
  await p.route("**/submitFeedback", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    sent.push(JSON.parse(req.postData()).data);
    await gate;
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ result: { ok: true } }) });
  });
  try {
    await p.goto(`${origin}/app?sample=1`, { waitUntil: "networkidle" });
    await p.waitForSelector("#report-findings .finding");
    await p.evaluate(() => {
      localStorage.removeItem("ucr-outcome-answered");
      const card = document.getElementById("outcome-card");
      card.dataset.auditId = "a1";
      card.hidden = false;
    });
    await p.click('#outcome-card button[data-answer="no"]');
    await p.waitForFunction(() => document.querySelector("#outcome-card .outcome-ask .outcome-status").textContent === "Sending…");
    while (!sent.length) await p.waitForTimeout(20);
    // What resetOutcomeCard does when a2's report renders.
    await p.evaluate(() => {
      const card = document.getElementById("outcome-card");
      card.dataset.auditId = "a2";
      card.querySelector(".outcome-ask").hidden = false;
      card.querySelector(".outcome-thanks").hidden = true;
      for (const el of card.querySelectorAll(".outcome-status")) el.textContent = "";
      for (const b of card.querySelectorAll("button")) b.disabled = false;
    });
    release();
    await p.waitForTimeout(400);
    const s = await cardState(p);
    assert.equal(sent[0].auditId, "a1");
    assert.ok(s.ask && !s.thanks, "a2's card must still ask its own question, not offer a check-back");
    assert.deepEqual(s.answered, ["a1"], "a1 was answered; a2 was not");
  } finally {
    await p.close();
  }
});

test("outcome: a failed send keeps the buttons and says why", async () => {
  const { p, sent } = await outcomePage({ fail: true });
  try {
    await p.click('#outcome-card button[data-answer="no"]');
    // Past "Sending…": the send has to have come back before anything is judged.
    await p.waitForFunction(() => {
      const t = document.querySelector("#outcome-card .outcome-ask .outcome-status")?.textContent.trim();
      return t && t !== "Sending…";
    });
    const s = await cardState(p);
    assert.equal(sent.length, 1);
    assert.ok(s.ask && !s.thanks, "a failed send must not advance to the check-back step");
    assert.ok(s.buttonsEnabled, "the buttons come back so the answer can be sent again");
    assert.ok(s.status, "the card says the send failed");
    assert.deepEqual(s.answered, [], "a failed send is not an answer");
  } finally {
    await p.close();
  }
});

// ---------------------------------------------------------------------------
// The landing page's section padding. `section.block { padding: 64px 0 }` is
// element+class (0,1,1) and beat `.wrap { padding: 0 24px }` (0,1,0), so every
// <section class="block wrap"> silently lost its side padding and ran edge to
// edge below 1040px. Invisible on a desktop, because max-width supplies the
// margin there instead — which is exactly why it survived until someone looked
// at the page on a phone.
// ---------------------------------------------------------------------------
test("landing: no section text touches the screen edge on a phone", async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 812 } });
  try {
    await p.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
    const tight = await p.evaluate(() => {
      const bad = [];
      for (const el of document.querySelectorAll("h1,h2,h3,p,li,a.btn")) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        // The CONTENT edge, not the border box. An element that supplies its own
        // inset — the footer disclaimer carries `padding: 0 24px` — sits at x=0
        // quite correctly, and measuring the box alone flags it as broken.
        const cs = getComputedStyle(el);
        const left = r.left + parseFloat(cs.paddingLeft);
        const right = r.right - parseFloat(cs.paddingRight);
        // 12px is generous — the design uses 24px — but under it is a layout
        // fault rather than a matter of taste.
        if (left < 12 || right > window.innerWidth - 12) {
          bad.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} "${(el.textContent || "").trim().slice(0, 30)}" left=${Math.round(left)}`);
        }
      }
      return [...new Set(bad)].slice(0, 8);
    });
    assert.deepEqual(tight, [], `content reaching the viewport edge at 375px:\n${tight.join("\n")}`);
  } finally {
    await p.close();
  }
});
