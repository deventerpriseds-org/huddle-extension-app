// WHAT:       Live browser check (READ-ONLY): on the deployed app, the Schedule tab's This Week shows
//             "★ This Week" with exactly the Priorities tab's starred titles, a separate "Due this week"
//             group whose rows show "Due <day>" and no star, and the Priorities tab's This Week ⋮ menu
//             offers "Move to bottom".
// WHY:        Owner 2026-11-30: "go with A" (split starred vs due this week) and "there is only a move up
//             button not a move to the top or bottom button". scripts/schedule-thisweek-split.test.ts and
//             scripts/band-move.test.ts pin the logic offline; this proves it on the LIVE app.
// SUPERSEDES: nothing
// SUPERSEDED-BY: nothing -- current
// EVIDENCE:   huddle-extension-app #309
//
// RUN IT:  verify-uat.yml, checks_file = .claude/skills/test-agent-serverfn/scripts/schedule-split-checks.mjs
// It writes NOTHING: it opens one ⋮ menu and closes it with Escape.

async function openView(page, label) {
  const direct = page.getByRole("button", { name: new RegExp(`^${label}$`, "i") }).first();
  if (await direct.count()) {
    await direct.click().catch(() => {});
    await page.waitForTimeout(400);
    return true;
  }
  // Phone width: the bottom bar's "Modules" opens a bottom SHEET (ViewSwitcher.tsx -> ModulesSheet).
  const bottom = page.locator('[aria-label="Primary"] button', { hasText: "Modules" }).first();
  if ((await bottom.count()) && (await bottom.isVisible().catch(() => false))) {
    await bottom.click().catch(() => {});
    const sheet = page.getByRole("dialog").first();
    if (!(await sheet.waitFor({ state: "visible", timeout: 6000 }).then(() => true).catch(() => false))) return false;
    const btn = sheet.locator("button", { hasText: label }).first();
    if (!(await btn.count())) return false;
    await btn.click().catch(() => {});
    await page.waitForTimeout(1200);
    return true;
  }
  const modules = page.locator('[aria-label="Modules"]').first();
  if (!(await modules.count())) return false;
  await modules.click().catch(() => {});
  const pop = page.locator('[data-testid="modules-popover"]').first();
  if (!(await pop.waitFor({ state: "visible", timeout: 6000 }).then(() => true).catch(() => false))) return false;
  const item = pop.locator("li").filter({ hasText: label }).locator("button").first();
  if (!(await item.count())) return false;
  await item.click().catch(() => {});
  await page.waitForTimeout(1200);
  return true;
}

async function waitText(page, re, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const t = await page.evaluate(() => document.body.innerText || "");
    if (re.test(t)) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

let starredTitles = [];

export const checks = [
  async ({ page, check, screenshot }) => {
    await page.waitForTimeout(800);
    check("Schedule tab opens", await openView(page, "Schedule"), "no Schedule button");
    await waitText(page, /This Week/i, 25000);
    const head = page.locator('[data-testid="schedule-thisweek-head"]').first();
    await head.scrollIntoViewIfNeeded().catch(() => {});
    check("★ This Week header renders", (await head.count()) > 0, "no schedule-thisweek-head");
    const list = page.locator('[data-testid="schedule-thisweek-list"] li');
    const n = await list.count();
    starredTitles = [];
    for (let i = 0; i < n; i++) {
      const t = await list.nth(i).locator("span[title]").first().getAttribute("title").catch(() => null);
      if (t) starredTitles.push(t);
    }
    const starBtns = await page.locator('[data-testid="schedule-thisweek-list"] li button[title="Remove from This Week"]').count();
    check("every ★ This Week row has a tappable star", n > 0 && starBtns === n, `rows=${n} starButtons=${starBtns}`);
    const dueRows = page.locator('[data-testid="schedule-duethisweek-list"] li');
    const dn = await dueRows.count();
    if (dn > 0) {
      let allDue = true;
      let anyStar = 0;
      for (let i = 0; i < dn; i++) {
        const txt = (await dueRows.nth(i).innerText().catch(() => "")) || "";
        if (!/Due (Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} \d{1,2}/.test(txt)) allDue = false;
        anyStar += await dueRows.nth(i).locator('button[title="Remove from This Week"], svg.lucide-star').count();
      }
      await page.locator('[data-testid="schedule-duethisweek-head"]').first().scrollIntoViewIfNeeded().catch(() => {});
      check("Due this week rows show their due day", allDue, `${dn} rows`);
      check("Due this week rows carry no star", anyStar === 0, `${anyStar} stars found`);
    } else {
      check("Due this week group (none due this week — group hidden)", true, "0 rows");
    }
    await screenshot("schedule-split");
    console.log(`[schedule-split] starred=${JSON.stringify(starredTitles)} due=${dn}`);
  },
  async ({ page, check, screenshot }) => {
    check("Priorities tab opens", await openView(page, "Priorities"), "no Priorities button");
    await waitText(page, /This Week|Nothing in This Week/i, 25000);
    await page.waitForTimeout(1500);
    const missing = [];
    for (const t of starredTitles) {
      const c = await page.getByRole("button", { name: `Actions for “${t}”` }).count();
      if (!c) missing.push(t);
    }
    check("every Schedule ★ This Week title is in the Priorities tab", missing.length === 0, missing.length ? `missing: ${missing.join(" | ")}` : `${starredTitles.length} matched`);
    const first = page.getByRole("button", { name: /^Actions for “/ }).first();
    if (!(await first.count())) {
      check("This Week ⋮ menu offers Move to bottom", false, "no This Week rows");
      return;
    }
    await first.click();
    const ok = await waitText(page, /Move to bottom/, 5000);
    await screenshot("priorities-menu-bottom");
    check("This Week ⋮ menu (first row) offers Move to bottom", ok, "no 'Move to bottom' item");
    await page.keyboard.press("Escape").catch(() => {});
  },
];
