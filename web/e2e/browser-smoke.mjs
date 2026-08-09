/**
 * Production browser smoke for Codex Browser's injected browser-client runtime.
 * It deliberately creates only a local draft and never sends an agent message.
 */
export async function runBrowserSmoke(browser, baseUrl = 'http://127.0.0.1:4173/') {
  const tab = await browser.tabs.new();
  const viewport = await browser.capabilities.get('viewport');
  const report = {};

  try {
    await tab.goto(baseUrl);
    await tab.playwright.waitForTimeout(800);
    report.home = await tab.playwright.evaluate(() => ({
      connected: document.querySelector('.conn-dot')?.getAttribute('title') === 'connected',
      sessions: document.querySelectorAll('.session-row').length,
    }));
    assert(report.home.connected && report.home.sessions > 0, 'connected session list');

    const rows = tab.playwright.locator('.session-row');
    let selectedNonEmpty = false;
    for (let index = 0; index < Math.min(await rows.count(), 10); index += 1) {
      await rows.nth(index).click();
      await tab.playwright.waitForTimeout(350);
      if (await tab.playwright.locator('.msg').count()) {
        selectedNonEmpty = true;
        break;
      }
    }
    report.session = await tab.playwright.evaluate(() => ({
      messages: document.querySelectorAll('.msg').length,
      composer: !!document.querySelector('textarea'),
      dictation: !!document.querySelector('button[aria-label="Start dictation"]'),
      attachment: !!document.querySelector('button[aria-label="Attach image or audio"]'),
    }));
    assert(selectedNonEmpty && Object.values(report.session).every(Boolean), 'real session controls and transcript');

    const themeBefore = await tab.playwright.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await tab.playwright.getByRole('button', { name: 'Toggle theme' }).click();
    const themeAfter = await tab.playwright.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await tab.playwright.getByRole('button', { name: 'Toggle theme' }).click();
    report.theme = themeBefore !== themeAfter;
    assert(report.theme, 'theme toggle');

    const search = tab.playwright.getByRole('textbox', { name: 'Search sessions…' });
    const term = await tab.playwright.evaluate(() => document.querySelector('.session-row .title')?.textContent?.trim().slice(0, 12) || 'Codex');
    await search.fill(term);
    await tab.playwright.waitForTimeout(100);
    report.search = await tab.playwright.evaluate(() => document.querySelectorAll('.session-row').length > 0);
    await search.fill('');
    assert(report.search, 'session search');

    await tab.playwright.locator('.new-btn').click();
    report.draft = await tab.playwright.evaluate(() => ({
      heading: document.querySelector('main h2')?.textContent,
      project: !!document.querySelector('input[aria-label="Project working directory"]'),
      sendDisabled: document.querySelector('button[aria-label="Send"]')?.disabled === true,
    }));
    assert(report.draft.heading === 'Let’s build' && report.draft.project && report.draft.sendDisabled, 'safe new-task draft');

    await viewport.set({ width: 390, height: 844 });
    await tab.playwright.waitForTimeout(150);
    report.phone = await tab.playwright.evaluate(() => ({
      nav: getComputedStyle(document.querySelector('.mobile-nav')).display === 'flex',
      noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth,
      width: innerWidth,
    }));
    assert(report.phone.nav && report.phone.noHorizontalOverflow && report.phone.width === 390, 'phone layout');

    await tab.playwright.getByRole('button', { name: 'Sessions' }).click();
    report.drawer = await tab.playwright.evaluate(() => document.querySelector('.app')?.classList.contains('sidebar-open') === true);
    assert(report.drawer, 'phone session drawer');
    await tab.playwright.locator('.scrim').click();

    await tab.playwright.getByRole('button', { name: 'Hide message controls' }).click();
    report.compactComposer = await tab.playwright.evaluate(() => (
      document.querySelector('.composer')?.classList.contains('collapsed') === true
      && getComputedStyle(document.querySelector('.mobile-nav')).display === 'none'
    ));
    assert(report.compactComposer, 'compact phone composer');
    await tab.playwright.getByRole('button', { name: 'Show message controls' }).click();

    report.consoleErrors = await tab.dev.logs({ levels: ['error'], limit: 20 });
    assert(report.consoleErrors.length === 0, 'browser console');
    return report;
  } finally {
    await viewport.reset();
    await tab.close();
  }
}

function assert(condition, label) {
  if (!condition) throw new Error(`browser smoke failed: ${label}`);
}
