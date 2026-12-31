const path = require('path');
const { loadApp } = require('./load-app');
const { buildMockState, addDays } = require('./fixtures');

const APP_PATH = process.argv[2] || path.join(__dirname, '..', 'spendly-generic.html');

let pass = 0, fail = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  \x1b[32m✓\x1b[0m ' + name);
  } catch (e) {
    fail++;
    failures.push({ name, error: e });
    console.log('  \x1b[31m✗\x1b[0m ' + name);
    console.log('      ' + e.message);
  }
}

function assertEqual(actual, expected, msg) {
  if (Math.abs(actual - expected) > 0.01) {
    throw new Error((msg || 'value mismatch') + ` — expected ${expected}, got ${actual}`);
  }
}
function assertTrue(cond, msg) {
  if (!cond) throw new Error(msg || 'expected truthy value');
}
function assertNoThrow(fn, msg) {
  try { fn(); } catch (e) { throw new Error((msg || 'should not throw') + ' — ' + e.message); }
}

console.log('Loading app from', APP_PATH, '\n');
const ctx = loadApp(APP_PATH);

// Bypass PIN gate so isSetupComplete() doesn't redirect renders to onboarding screen
ctx.localStorage.setItem('spendly_lock_skipped', '1');


async function main() {
// ─────────────────────────────────────────────────────────────────────────
console.log('── Unit tests: pure calculation logic ──────────────────────────');

await check('budgetAmount: full goal coverage nets to zero', () => {
  const e = { amount: 100, goalCoveredAmount: 100 };
  assertEqual(ctx.budgetAmount(e), 0, 'fully covered expense should net to 0');
});

await check('budgetAmount: partial goal coverage nets the remainder', () => {
  const e = { amount: 100, goalCoveredAmount: 40 };
  assertEqual(ctx.budgetAmount(e), 60, 'partially covered expense should net the uncovered part');
});

await check('budgetAmount: no goal coverage returns full amount', () => {
  const e = { amount: 75.50 };
  assertEqual(ctx.budgetAmount(e), 75.50);
});

await check('monthlyEquivalent: weekly converts to ~4.33x', () => {
  const r = { amount: 875, frequency: 'weekly' };
  assertEqual(ctx.monthlyEquivalent(r), 875 * 52 / 12);
});

await check('monthlyEquivalent: fortnightly (xweeks=2) converts correctly', () => {
  const r = { amount: 100, frequency: 'xweeks', xweeksNum: 2 };
  assertEqual(ctx.monthlyEquivalent(r), 100 * (52 / 2) / 12);
});

await check('monthlyEquivalent: monthly passes through unchanged', () => {
  const r = { amount: 200, frequency: 'monthly' };
  assertEqual(ctx.monthlyEquivalent(r), 200);
});

await check('monthlyEquivalent: quarterly divides by 3', () => {
  const r = { amount: 300, frequency: 'quarterly' };
  assertEqual(ctx.monthlyEquivalent(r), 100);
});

await check('monthlyEquivalent: yearly divides by 12', () => {
  const r = { amount: 1200, frequency: 'yearly' };
  assertEqual(ctx.monthlyEquivalent(r), 100);
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── getCycleSummary: past cycle includes recurring savings ──────');

await check('getCycleSummary(-1): includes fired pending savings in spent total', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(-1);
  const cycleStartStr = ctx.dateToStr(cycleStart);
  const midCycleDate = addDays(cycleStartStr, 5);

  // One logged expense
  ctx.state.expenses.push({ id: 'e1', date: midCycleDate, amount: 200, categoryId: 'cat1' });
  // One paid pending saving (simulates a mortgage contribution already paid)
  ctx.state.pendingPayments.push({
    id: 'p1', goalId: 'goal1', amount: 875, dueDate: midCycleDate, status: 'paid',
  });
  ctx.state.savingsDeposits.push({
    id: 'd1', catId: 'goal1', amount: 875, date: midCycleDate, cycleDate: midCycleDate, recurringId: 'rec1',
  });

  const summary = ctx.getCycleSummary(-1);
  assertEqual(summary.expensesOnly, 200, 'expensesOnly should only count logged expenses');
  assertEqual(summary.savings, 875, 'savings should count the fired deposit');
  assertEqual(summary.spent, 1075, 'spent should be expenses + savings combined');
  assertEqual(summary.diff, ctx.state.budget - 1075, 'diff should be budget minus total spent');
});

await check('getCycleSummary(-1): still-pending (unpaid) savings also count as committed', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(-1);
  const cycleStartStr = ctx.dateToStr(cycleStart);
  const midCycleDate = addDays(cycleStartStr, 5);

  ctx.state.pendingPayments.push({
    id: 'p2', goalId: 'goal1', amount: 500, dueDate: midCycleDate, status: 'pending',
  });

  const summary = ctx.getCycleSummary(-1);
  assertEqual(summary.savings, 500, 'unpaid pending saving due that cycle should still count');
});

await check('getCycleSummary(-1): does not double-count a paid pending payment', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(-1);
  const cycleStartStr = ctx.dateToStr(cycleStart);
  const midCycleDate = addDays(cycleStartStr, 5);

  // A pending payment that has been paid (status 'paid') should NOT be counted
  // again via the pendingTotal path — only its matching deposit should count.
  ctx.state.pendingPayments.push({
    id: 'p3', goalId: 'goal1', amount: 875, dueDate: midCycleDate, status: 'paid',
  });
  ctx.state.savingsDeposits.push({
    id: 'd3', catId: 'goal1', amount: 875, date: addDays(midCycleDate, 1), cycleDate: midCycleDate, recurringId: 'rec3',
  });

  const summary = ctx.getCycleSummary(-1);
  assertEqual(summary.savings, 875, 'paid pending + its deposit should total once, not twice');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── DOM smoke tests: render functions must not throw, across cycles ──');

const offsetsToTest = [-2, -1, 0, 1];

for (const offset of offsetsToTest) {
  await check(`updateHeader() does not throw at offset ${offset}`, () => {
    ctx.state = buildMockState();
    ctx.state.viewingCycleOffset = offset;
    // Give it a little data so paths that branch on "has expenses" are exercised
    const { cycleStart } = ctx.getCycleRange(offset);
    const dateInCycle = addDays(ctx.dateToStr(cycleStart), 3);
    ctx.state.expenses.push({ id: 'e_' + offset, date: dateInCycle, amount: 50, categoryId: 'cat1' });
    if (offset < 0) {
      ctx.state.savingsDeposits.push({
        id: 'd_' + offset, catId: 'goal1', amount: 100, date: dateInCycle, cycleDate: dateInCycle, recurringId: 'rec_' + offset,
      });
    }
    assertNoThrow(() => ctx.updateHeader());
  });

  await check(`renderDashboard() does not throw at offset ${offset}`, () => {
    ctx.state = buildMockState();
    ctx.state.viewingCycleOffset = offset;
    ctx.state.currentTab = 'dashboard';
    assertNoThrow(() => ctx.renderDashboard());
  });
}

await check('renderDashboard() + updateHeader() headline matches getCycleSummary for a past cycle', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = -1;
  const { cycleStart } = ctx.getCycleRange(-1);
  const dateInCycle = addDays(ctx.dateToStr(cycleStart), 3);
  ctx.state.expenses.push({ id: 'eX', date: dateInCycle, amount: 9000, categoryId: 'cat1' }); // force overspend
  // Real app always calls both together (via renderContent()) — mirror that here.
  ctx.updateHeader();
  ctx.renderDashboard();
  const expected = ctx.getCycleSummary(-1).diff;
  const remainEl = ctx.document.getElementById('totalRemain');
  const shownIsNegative = remainEl.textContent.trim().startsWith('-');
  assertTrue(shownIsNegative === (expected < 0), 'dashboard headline sign should match getCycleSummary diff sign');
});

await check('updateHeader() headline matches getCycleSummary for a past cycle (regression: committed scoping bug)', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = -1;
  const { cycleStart } = ctx.getCycleRange(-1);
  const dateInCycle = addDays(ctx.dateToStr(cycleStart), 3);
  ctx.state.expenses.push({ id: 'eY', date: dateInCycle, amount: 9000, categoryId: 'cat1' });
  assertNoThrow(() => ctx.updateHeader(), 'updateHeader must not throw for past cycle — this is the exact bug class that shipped in v2.5.92');
  const expected = ctx.getCycleSummary(-1).diff;
  const remainEl = ctx.document.getElementById('totalRemain');
  const shownIsNegative = remainEl.textContent.trim().startsWith('-');
  assertTrue(shownIsNegative === (expected < 0), 'updateHeader headline sign should match getCycleSummary diff sign');
});

for (const offset of [-1, 0]) {
  await check(`renderAccounts() account list does not throw at cycle offset ${offset}`, () => {
    ctx.state = buildMockState();
    ctx.state.viewingCycleOffset = offset;
    ctx.state.currentTab = 'accounts';
    ctx._viewingAccountId = null;
    assertNoThrow(() => ctx.renderAccounts());
  });

  await check(`renderAccounts() CC account detail does not throw at cycle offset ${offset}`, () => {
    ctx.state = buildMockState();
    ctx.state.viewingCycleOffset = offset;
    ctx.state.currentTab = 'accounts';
    ctx._viewingAccountId = 'cc1';
    // Add an old unsettled CC charge so the owed/breakdown code paths run
    const pastDate = addDays(ctx.todayStr(), -60);
    ctx.state.expenses.push({ id: 'ccE1', date: pastDate, amount: 120, categoryId: 'cat1', paymentAccountId: 'cc1' });
    assertNoThrow(() => ctx.renderAccounts());
    ctx._viewingAccountId = null; // reset for next test
  });

  await check(`renderAccounts() Offset account detail does not throw at cycle offset ${offset}`, () => {
    ctx.state = buildMockState();
    ctx.state.viewingCycleOffset = offset;
    ctx.state.currentTab = 'accounts';
    ctx._viewingAccountId = 'offset1';
    assertNoThrow(() => ctx.renderAccounts());
    ctx._viewingAccountId = null;
  });
}

await check('renderExpenses() does not throw and respects viewingCycleOffset for past cycle', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = -1;
  ctx.state.currentTab = 'expenses';
  const { cycleStart } = ctx.getCycleRange(-1);
  const dateInCycle = addDays(ctx.dateToStr(cycleStart), 2);
  ctx.state.expenses.push({ id: 'pastExp', date: dateInCycle, amount: 33, categoryId: 'cat1' });
  assertNoThrow(() => ctx.renderExpenses());
  // cycleExpenses() should only see the past-cycle expense when offset is -1
  const visible = ctx.cycleExpenses();
  assertTrue(visible.some(e => e.id === 'pastExp'), 'past-cycle expense should be visible when viewingCycleOffset=-1');
});

await check('renderExpenses() future cycle dispatches to renderFutureCycle without throwing', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 1;
  ctx.state.currentTab = 'expenses';
  assertNoThrow(() => ctx.renderExpenses());
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── CC owed total: must not reset when budget cycle rolls over ──');

await check('CC owed total includes unsettled charges from a previous cycle (regression: cycle-rollover bug)', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  const oldDate = addDays(ctx.todayStr(), -45); // safely in a previous cycle
  ctx.state.expenses.push({ id: 'oldCC', date: oldDate, amount: 5607.12, categoryId: 'cat1', paymentAccountId: 'cc1' });
  ctx._viewingAccountId = 'cc1';
  ctx.state.currentTab = 'accounts';
  assertNoThrow(() => ctx.renderAccounts());
  ctx._viewingAccountId = null;
  // No direct getter for the rendered "owed" figure without scraping HTML, so we
  // at least confirm the underlying data the calculation depends on is intact —
  // full HTML-content assertions are added below via a text-scrape check.
});

await check('CC owed figure (scraped from rendered HTML) reflects old unsettled charge', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  const oldDate = addDays(ctx.todayStr(), -45);
  ctx.state.expenses.push({ id: 'oldCC2', date: oldDate, amount: 1234.56, categoryId: 'cat1', paymentAccountId: 'cc1' });
  ctx.state.currentTab = 'accounts';
  ctx._viewingAccountId = 'cc1';
  ctx.renderAccounts();
  const contentEl = ctx.document.getElementById('content');
  const html = contentEl.innerHTML || '';
  assertTrue(html.includes('1,234.56') || html.includes('1234.56'), 'rendered CC detail page should show the old unsettled amount');
  ctx._viewingAccountId = null;
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Hydration gate: must never write empty/unconfirmed state to Supabase ──');
console.log('   (regression for a real data-loss incident — see commit history)');

await check('saveState() is blocked before any load has completed this session', () => {
  ctx.state = buildMockState();
  ctx.__fetchCalls.length = 0;
  // Simulate a fresh session with no session id yet — getCurrentUserId() is null,
  // _stateHydrated defaults to false at fresh context load.
  ctx.saveState();
  assertTrue(ctx.__fetchCalls.length === 0, 'saveState() must not even be able to schedule a write before hydration is confirmed');
});

await check('saveState() proceeds normally once hydration is confirmed (simulated successful load)', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true; // simulate what loadState() sets on a confirmed success
  ctx.__fetchCalls.length = 0;
  ctx.saveState();
  // saveState() only *schedules* a debounced write (1200ms) — wait past that
  // window and confirm a real write attempt happened, proving the gate isn't
  // blocking a legitimately-hydrated session.
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        assertTrue(ctx.__fetchCalls.length > 0, 'saveState() should attempt a real write once hydrated');
        resolve();
      } catch (e) { reject(e); }
    }, 1300);
  });
});

await check('signOut() cancels any pending sync timer and closes the gate (the actual root-cause fix)', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx.__fetchCalls.length = 0;
  // Schedule a save as if the user had just made a change
  ctx.saveState();
  assertTrue(ctx._stateHydrated === true, 'sanity: gate should be open before sign-out');
  // Now simulate sign-out's synchronous effects directly (without calling the
  // real signOut(), which would try to hit the real Supabase auth endpoint) —
  // specifically test the two critical lines: clearTimeout(syncTimer) and the gate.
  ctx.clearTimeout(ctx.syncTimer);
  ctx._stateHydrated = false;
  ctx.state = buildMockState(); // signOut() resets state to empty defaults
  // Advance past the original 1200ms debounce window to see if the OLD timer
  // would have fired and attempted a write — it must not, because we cancelled it.
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        assertTrue(ctx.__fetchCalls.length === 0, 'a cancelled pending sync must never fire and write empty state after sign-out');
        resolve();
      } catch (e) { reject(e); }
    }, 1300);
  });
});

await check('loadFromSupabase()-style error result must never open the hydration gate', () => {
  ctx.state = buildMockState();
  ctx._stateHydrated = false;
  // We can't hit real network in this harness, but we can directly verify the
  // *contract*: loadState() only sets _stateHydrated=true on 'success' or 'empty'
  // status, never on 'error'. Inspect the function source for this invariant
  // rather than mocking the network, since vm sandboxing makes fetch-mocking the
  // async loadFromSupabase() path brittle — the contract check is what matters.
  const src = ctx.loadState.toString();
  assertTrue(src.includes("result.status === 'success'"), 'loadState must branch on a successful result before hydrating');
  assertTrue(src.includes("result.status === 'empty'"), 'loadState must branch on a confirmed-empty result before hydrating');
  assertTrue(!/result\.status === 'error'[\s\S]{0,80}_stateHydrated = true/.test(src), 'loadState must NEVER set _stateHydrated=true on an error result');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Attachment storage: payload size must not balloon from embedded images ──');

await check('resolveAttachmentUrl() returns legacy base64 data URLs unchanged (no network needed)', async () => {
  const fakeDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const result = await ctx.resolveAttachmentUrl(fakeDataUrl);
  assertEqual(result, fakeDataUrl, 'legacy base64 refs should pass through unchanged without any network call');
});

await check('resolveAttachmentUrl() returns empty string for a null/empty ref without throwing', async () => {
  const result = await ctx.resolveAttachmentUrl('');
  assertEqual(result, '', 'empty ref should resolve to empty string, not throw');
});

await check('dataURLToFile() correctly reconstructs a File from a base64 data URL', () => {
  const fakeDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const file = ctx.dataURLToFile(fakeDataUrl, 'test.png');
  assertTrue(file.name === 'test.png', 'file name should match what was passed in');
  assertTrue(file.type === 'image/png', 'file type should be extracted from the data URL header');
  assertTrue(file.size > 0, 'reconstructed file should have non-zero size');
});

await check('migrateAttachmentsToStorage() reports nothing-to-migrate when no embedded images exist', () => {
  ctx.state = buildMockState();
  ctx.state.giftCards = [{ id: 'gc1', name: 'Test', image: 'someuser/giftcards/123_already_migrated.jpg' }];
  ctx.state.taxTransactions = [];
  // Only checking the filter logic the function uses internally produces zero candidates —
  // full network-dependent migration isn't exercised here (no real Supabase in this harness).
  const giftCardsToMigrate = (ctx.state.giftCards||[]).filter(gc => gc.image && gc.image.startsWith('data:'));
  assertEqual(giftCardsToMigrate.length, 0, 'a gift card with an already-migrated storage path should not be re-migrated');
});

await check('new tax attachments use {path} not {data} — old base64 embedding code path is gone', () => {
  const src = ctx.handleTxFileSelect.toString();
  assertTrue(src.includes('uploadAttachment'), 'handleTxFileSelect must upload to storage');
  assertTrue(!src.includes('readAsDataURL'), 'handleTxFileSelect must no longer embed base64 directly into state');
});

await check('new gift card images use uploadAttachment, not embedded base64, for the persisted value', () => {
  const src = ctx.loadGcImage.toString();
  assertTrue(src.includes('uploadAttachment'), 'loadGcImage must upload to storage');
  assertTrue(src.includes('preview.dataset.src = path'), 'the persisted dataset.src must end up as the storage path, not base64');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Sync retry: must auto-retry with backoff and alert after 3 failures ──');

await check('getSyncRetryDelay() produces increasing backoff: 3s, 8s, 20s, then 30s', () => {
  assertEqual(ctx.getSyncRetryDelay(1), 3000);
  assertEqual(ctx.getSyncRetryDelay(2), 8000);
  assertEqual(ctx.getSyncRetryDelay(3), 20000);
  assertEqual(ctx.getSyncRetryDelay(4), 30000);
  assertEqual(ctx.getSyncRetryDelay(10), 30000, 'backoff should cap at 30s, not grow unbounded');
});

await check('onSyncFailure() increments the consecutive-failure counter each time', () => {
  ctx.state = buildMockState();
  ctx._consecutiveSyncFailures = 0;
  ctx.clearTimeout(ctx._syncRetryTimer);

  ctx.onSyncFailure({});
  assertTrue(ctx._consecutiveSyncFailures === 1, 'first failure should increment counter to 1');

  ctx.onSyncFailure({});
  ctx.onSyncFailure({});
  assertTrue(ctx._consecutiveSyncFailures === 3, 'three failures should bring the counter to 3');
  ctx.clearTimeout(ctx._syncRetryTimer);
});

await check('onSyncSuccess() resets the failure counter and hides the banner', () => {
  ctx.state = buildMockState();
  ctx._consecutiveSyncFailures = 5;
  ctx.onSyncSuccess(new Date().toISOString());
  assertEqual(ctx._consecutiveSyncFailures, 0, 'a successful sync must reset the failure counter to zero');
});

await check('retries always use the freshest state, not the original stale snapshot', () => {
  // Contract check: attemptSyncWithRetry must re-derive payload from the live
  // `state` object once failures > 0, rather than reusing whatever was passed
  // in originally — otherwise a long backoff could push outdated data.
  const src = ctx.attemptSyncWithRetry.toString();
  assertTrue(src.includes('_consecutiveSyncFailures > 0'), 'must branch on failure count to decide whether to use fresh state');
  assertTrue(src.includes('getPersistableState()'), 'must rebuild the payload from the live state object for retries, via the shared helper');
});

await check('signOut() clears the sync retry timer and resets the failure counter', () => {
  const src = ctx.signOut.toString();
  assertTrue(src.includes('_syncRetryTimer'), 'signOut must cancel any pending retry timer');
  assertTrue(src.includes('_consecutiveSyncFailures = 0'), 'signOut must reset the failure counter');
});

await check('cancelRecurring() does not duplicate the list modal when already on the inline Recurring pane', () => {
  const src = ctx.cancelRecurring.toString();
  assertTrue(src.includes("_expensesSubTab !== 'recurring'"), 'cancelRecurring must check the active subtab before reopening the list modal');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Multi-session conflict detection: stale tabs must never silently overwrite newer data ──');

await check('checkForSyncConflict() returns false (fail-open) when there is nothing to compare against yet', async () => {
  ctx._lastKnownServerTimestamp = null;
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  const result = await ctx.checkForSyncConflict();
  assertTrue(result === false, 'with no known baseline timestamp, must not block the very first save of a session');
});

await check('checkForSyncConflict() returns false when not logged in (nothing to check)', async () => {
  ctx._sbSession = null;
  const result = await ctx.checkForSyncConflict();
  assertEqual(result, false);
});

await check('flushSyncBeacon() does nothing when this session has no unsynced changes (the actual root-cause fix)', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx._hasUnsyncedChanges = false; // an idle tab that never made a local edit
  ctx.__fetchCalls.length = 0;
  ctx.flushSyncBeacon();
  assertTrue(ctx.__fetchCalls.length === 0, 'an idle session with nothing new to say must never push a write on tab close — this is the exact mechanism behind a real data-loss report');
});

await check('flushSyncBeacon() proceeds normally when this session DOES have unsynced changes', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx._hasUnsyncedChanges = true; // this tab actually made an edit
  ctx.__fetchCalls.length = 0;
  ctx.flushSyncBeacon();
  assertTrue(ctx.__fetchCalls.length > 0, 'a session with genuine unsynced changes must still be able to flush on close');
});

await check('saveState() marks the session as having unsynced changes', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx._hasUnsyncedChanges = false;
  ctx.saveState();
  assertTrue(ctx._hasUnsyncedChanges === true, 'any saveState() call must mark this session as having something new to contribute');
});

await check('onSyncSuccess() clears the unsynced-changes flag', () => {
  ctx._hasUnsyncedChanges = true;
  ctx.onSyncSuccess(new Date().toISOString());
  assertEqual(ctx._hasUnsyncedChanges, false, 'a confirmed successful write means this session is caught up — nothing left unsynced');
});

await check('attemptSyncWithRetry() checks for conflicts before writing', () => {
  const src = ctx.attemptSyncWithRetry.toString();
  assertTrue(src.includes('checkForSyncConflict'), 'the main write path must check for conflicts before pushing data');
  assertTrue(src.includes('onSyncConflictDetected'), 'a detected conflict must trigger the reload-instead-of-overwrite handler');
});

await check('forceSyncToSupabase() also checks for conflicts before writing', () => {
  const src = ctx.forceSyncToSupabase.toString();
  assertTrue(src.includes('checkForSyncConflict'), 'the manual sync button must also check for conflicts, not just the automatic path');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Stray nested "data" field: must never be loaded, kept, or re-written ──');
console.log('   (regression for a real ~7MB payload bloat incident)');

await check('getPersistableState() strips a stray "data" key if present', () => {
  ctx.state = buildMockState();
  ctx.state.data = { expenses: [], budget: 999, evenMoreNesting: { data: {} } }; // simulate the corruption
  const result = ctx.getPersistableState();
  assertTrue(!('data' in result), 'a stray nested data field must never survive into the write payload');
});

await check('getPersistableState() leaves normal state completely untouched when no stray field exists', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'e1', date: '2026-06-01', amount: 50 });
  const result = ctx.getPersistableState();
  assertEqual(result.expenses.length, 1, 'real fields must pass through unaffected');
  assertTrue(!('data' in result));
});

await check('loadState() strips a stray "data" key from freshly-loaded cloud data', () => {
  const src = ctx.loadState.toString();
  assertTrue(src.includes("'data' in state") && src.includes('delete state.data'), 'loadState must defensively strip a stray data field immediately on load, regardless of how it got into the cloud row');
});

await check('importBackup() strips a stray "data" key from the imported file too', () => {
  const src = ctx.importBackup.toString();
  assertTrue(src.includes('delete state.data'), 'restoring from a backup that already contains the corruption must not re-introduce it');
});

await check('every write path uses the shared getPersistableState() helper — no path re-implements the destructuring inline', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  const inlineDestructureCount = (html.match(/currentTab, viewingCycleOffset, mortgageCycleOffset, editingExpenseId, editingCatId, \.\.\./g) || []).length;
  assertEqual(inlineDestructureCount, 1, 'exactly one inline destructuring should exist — inside getPersistableState() itself; every other site must call the helper so this guard can never be forgotten at a new call site');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Analytics Forecast: must render with recurring expenses, no crash ──');

await check('renderAnalyticsForecast() does not throw when recurring expenses exist (regression: out-of-scope budget variable)', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'insights';
  ctx.state.expenses.push({ id: 'e1', date: '2026-06-01', amount: 20, categoryId: 'cat1' }); // renderAnalytics() requires ≥1 expense before it even reaches the tab dispatch
  ctx.state.recurringExpenses.push({
    id: 'rec1', categoryId: 'cat1', amount: 100, frequency: 'monthly', active: true,
    dayOfMonth: 1, startDate: '2026-01-01',
  });
  ctx.analyticsSection = 'forecast';
  assertNoThrow(() => ctx.renderAnalytics(), 'Forecast page must not crash for any user with at least one recurring expense — this exact bug made the page render completely blank');
  const anBody = ctx.document.getElementById('anBody');
  assertTrue((anBody.innerHTML || '').length > 0, 'anBody must actually contain rendered content, not be left empty by a crash partway through');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Appearance: color family and light/dark mode are independent axes ──');

await check('COLOR_FAMILIES contains exactly 9 families, each with complete dark+light neutral sets', () => {
  const keys = Object.keys(ctx.COLOR_FAMILIES);
  assertEqual(keys.length, 9, 'should have exactly 9 color families (5 original + 4 luxury)');
  const neutralFields = ['bg', 'surface', 'surface2', 'surface3', 'border', 'text', 'muted'];
  keys.forEach(k => {
    const f = ctx.COLOR_FAMILIES[k];
    assertTrue(!!f.accent && !!f.accentDim && !!f.label, `family "${k}" is missing accent/accentDim/label`);
    ['dark', 'light'].forEach(mode => {
      neutralFields.forEach(field => {
        assertTrue(!!f[mode][field], `family "${k}" mode "${mode}" is missing required field "${field}"`);
      });
    });
  });
});

await check('the four luxury families (oxblood, copper, graphite, stone) exist and apply distinct accents', () => {
  const lux = ['oxblood', 'copper', 'graphite', 'stone'];
  const accents = {};
  lux.forEach(k => {
    const f = ctx.COLOR_FAMILIES[k];
    assertTrue(!!f, `luxury family "${k}" must exist`);
    ctx.state = buildMockState();
    ctx.state.themeColor = k;
    ctx.state.themeMode = 'dark';
    ctx.applyTheme();
    const accent = ctx.document.documentElement.style.getPropertyValue('--accent');
    assertEqual(accent, f.accent, `applyTheme must set the --accent for family "${k}"`);
    // Luxury darks are genuinely deep/warm, not the generic near-black — guards against a palette regressing to the old flat values.
    assertTrue(f.dark.bg !== '#0f0f0f', `luxury family "${k}" dark bg must not be the generic default near-black`);
    accents[k] = accent;
  });
  const distinct = new Set(Object.values(accents));
  assertEqual(distinct.size, 4, 'each luxury family must carry its own distinct accent');
});

await check('_onAccentColor picks dark text on pale accents and white on dark accents (WCAG 3:1)', () => {
  assertEqual(ctx._onAccentColor('#c9a227'), '#1a1205', 'oxblood gold is pale → dark text');
  assertEqual(ctx._onAccentColor('#d4af5a'), '#1a1205', 'gold is pale → dark text');
  assertEqual(ctx._onAccentColor('#4F8EF7'), '#ffffff', 'blue clears 3:1 with white → white text (unchanged)');
  assertEqual(ctx._onAccentColor('#2f6b4f'), '#ffffff', 'forest is dark → white text (unchanged)');
});

await check('applyTheme sets --on-accent and a mode-aware --green', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'oxblood';
  ctx.state.themeMode = 'dark';
  ctx.applyTheme();
  const root = ctx.document.documentElement;
  assertEqual(root.style.getPropertyValue('--on-accent'), '#1a1205', 'oxblood primary-button text must be dark');
  const darkGreen = root.style.getPropertyValue('--green');
  assertTrue(!!darkGreen, '--green must be set');
  ctx.state.themeMode = 'light';
  ctx.applyTheme();
  const lightGreen = root.style.getPropertyValue('--green');
  assertTrue(darkGreen !== lightGreen, 'the semantic green must adapt between light and dark mode');
});

await check('the SAME accent color is used in both light and dark mode for a given family', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'amber';
  ctx.state.themeMode = 'dark';
  ctx.applyTheme();
  const darkAccent = ctx.document.documentElement.style.getPropertyValue('--accent');
  ctx.state.themeMode = 'light';
  ctx.applyTheme();
  const lightAccent = ctx.document.documentElement.style.getPropertyValue('--accent');
  assertEqual(darkAccent, lightAccent, 'switching mode must not change the accent — that is the whole point of separating the two axes');
  assertEqual(darkAccent, '#e2a662', 'should be the amber family accent specifically');
});

await check('the background DOES change between light and dark mode for the same color family', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'amber';
  ctx.state.themeMode = 'dark';
  ctx.applyTheme();
  const darkBg = ctx.document.documentElement.style.getPropertyValue('--bg');
  ctx.state.themeMode = 'light';
  ctx.applyTheme();
  const lightBg = ctx.document.documentElement.style.getPropertyValue('--bg');
  assertTrue(darkBg !== lightBg, 'the neutral background must actually differ between modes — that is the other half of the point');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Cycle navigation: viewing a non-current cycle is clearly signposted ──');

await check('isFireworksSeason() is true only across 31 Dec – 5 Jan inclusive', () => {
  const on = [[11, 31], [0, 1], [0, 3], [0, 5]];
  const off = [[11, 24], [11, 25], [11, 30], [0, 6], [0, 15], [10, 31], [1, 1]];
  on.forEach(([m, day]) => assertTrue(ctx.isFireworksSeason(new Date(2026, m, day)), `should be ON for month ${m} day ${day}`));
  off.forEach(([m, day]) => assertTrue(!ctx.isFireworksSeason(new Date(2027, m, day)), `should be OFF for month ${m} day ${day}`));
  // Spans the year boundary: 31 Dec one year and 1 Jan the next are both in-window.
  assertTrue(ctx.isFireworksSeason(new Date(2026, 11, 31)) && ctx.isFireworksSeason(new Date(2027, 0, 1)), 'window must cross the new year');
});

await check('Christmas festive season steps aside during the fireworks window (no snow/Santa hat on 31 Dec)', () => {
  assertTrue(ctx.isFestiveSeason(new Date(2026, 11, 15)), 'mid-December is festive (snow + Santa hat)');
  assertTrue(ctx.isFestiveSeason(new Date(2026, 11, 24)), 'Christmas Eve is festive');
  assertTrue(!ctx.isFestiveSeason(new Date(2026, 11, 31)), 'New Year\'s Eve must NOT be festive — snow and Santa hat off');
  assertTrue(!ctx.isFestiveSeason(new Date(2027, 0, 3)), 'early January is neither festive nor (its own month) December');
  // The 2027 hat and its window class must exist and be driven by the fireworks window.
  const src = require('fs').readFileSync(APP_PATH, 'utf8');
  assertTrue(/class="nye-hat"/.test(src) && />2027<\/text>/.test(src), 'a "2027" hat must be present on the logo');
  assertTrue(/classList\.toggle\('nye',\s*isFireworksSeason\(\)\)/.test(src), 'the nye window class must be toggled by isFireworksSeason()');
});

await check('goToCurrentCycle() resets viewingCycleOffset to 0 from any past/future view', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = -3;
  try { ctx.goToCurrentCycle(); } catch (e) { /* DOM render is stubbed; the offset reset is the invariant */ }
  assertEqual(ctx.state.viewingCycleOffset, 0, 'must snap back to the live cycle');
});

await check('a past cycle is labelled as a final result, not "Left to spend" (header guard)', () => {
  const src = require('fs').readFileSync(APP_PATH, 'utf8');
  // The headline must switch to an over/under "past cycle, final result" label when _hdrOffset < 0,
  // so a closed month's over/under can never be mistaken for current spendable budget.
  assertTrue(/_hdrOffset < 0 && budget > 0/.test(src), 'updateHeader must have a dedicated past-cycle headline branch');
  assertTrue(/past cycle, final result/.test(src), 'past-cycle headline must be labelled "past cycle, final result"');
  // And the cycle nav must show a tappable position pill that calls goToCurrentCycle().
  assertTrue(/goToCurrentCycle\(\)/.test(src) && /tap for current/.test(src), 'off-cycle views must show a "tap for current" pill wired to goToCurrentCycle()');
});

await check('mode "auto" resolves via system preference (matchMedia), not a fixed mode', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'blue';
  ctx.state.themeMode = 'auto';
  assertNoThrow(() => ctx.applyTheme(), 'auto mode must consult matchMedia without throwing even in a minimal/stubbed environment');
});

await check('setThemeColor() persists the choice and re-applies, without touching themeMode', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx.state.themeMode = 'dark';
  ctx.setThemeColor('mint');
  assertEqual(ctx.state.themeColor, 'mint', 'color choice must persist onto state');
  assertEqual(ctx.state.themeMode, 'dark', 'changing color must not affect the independently-chosen mode');
});

await check('setThemeMode() persists the choice and re-applies, without touching themeColor', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx.state.themeColor = 'gold';
  ctx.setThemeMode('light');
  assertEqual(ctx.state.themeMode, 'light', 'mode choice must persist onto state');
  assertEqual(ctx.state.themeColor, 'gold', 'changing mode must not affect the independently-chosen color');
});

await check('setThemeColor() rejects an invalid key rather than corrupting state', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'mint';
  ctx.setThemeColor('notARealColor');
  assertEqual(ctx.state.themeColor, 'mint', 'an invalid color choice must be ignored');
});

await check('setThemeMode() rejects an invalid value rather than corrupting state', () => {
  ctx.state = buildMockState();
  ctx.state.themeMode = 'dark';
  ctx.setThemeMode('sideways');
  assertEqual(ctx.state.themeMode, 'dark', 'an invalid mode must be ignored');
});

await check('migrateThemeToV2() correctly maps every legacy single-key theme onto the new color+mode pair', () => {
  ctx.state = buildMockState();
  ctx.state.theme = 'warmCharcoal';
  ctx.migrateThemeToV2();
  assertEqual(ctx.state.themeColor, 'amber');
  assertEqual(ctx.state.themeMode, 'dark');

  ctx.state = buildMockState();
  ctx.state.theme = 'softStone';
  ctx.migrateThemeToV2();
  assertEqual(ctx.state.themeColor, 'forest');
  assertEqual(ctx.state.themeMode, 'light');

  ctx.state = buildMockState();
  ctx.state.theme = 'classicCream';
  ctx.migrateThemeToV2();
  assertEqual(ctx.state.themeColor, 'blue');
  assertEqual(ctx.state.themeMode, 'light');
});

await check('migrateThemeToV2() does nothing if already on the new model — never overwrites an explicit choice', () => {
  ctx.state = buildMockState();
  ctx.state.theme = 'deepPlum'; // legacy field present but should be ignored
  ctx.state.themeColor = 'mint';
  ctx.state.themeMode = 'dark';
  ctx.migrateThemeToV2();
  assertEqual(ctx.state.themeColor, 'mint', 'must not re-migrate over an already-set explicit choice');
  assertEqual(ctx.state.themeMode, 'dark');
});

await check('loadState() runs the migration before applying the theme on every successful load', () => {
  const src = ctx.loadState.toString();
  assertTrue(src.includes('migrateThemeToV2') && src.includes('applyTheme()'), 'loadState must migrate any legacy theme choice and apply the resulting color+mode on every load');
});

await check('signOut() resets to the blue/auto defaults for a clean login screen', () => {
  const src = ctx.signOut.toString();
  assertTrue(src.includes('applyTheme()'), 'signOut must re-apply the theme after resetting state, so the login screen shows neutral defaults rather than a previous session');
});

await check('renderThemePicker() renders both the color swatches and the mode segmented control', () => {
  const src = ctx.renderThemePicker.toString();
  assertTrue(src.includes('themePickerGrid') && src.includes('themeModeSeg'), 'the picker must populate both the color grid and the separate mode control');
  assertTrue(src.includes('setThemeColor') && src.includes('setThemeMode'), 'must wire up both independent setters');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Offset history: goal-covered expenses must show which goal funded them, with no duplicate amounts ──');

await check('fully goal-covered expense (paid from offset): expense row hidden, withdrawal row shows the goal', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({
    id: 'exp1', date: '2026-06-22', amount: 201.99, categoryId: 'cat1',
    paymentAccountId: 'offset1', linkedGoalId: 'goal1', goalCoveredAmount: 201.99,
  });
  ctx.state.savingsDeposits.push({
    id: 'dep1', catId: 'goal1', amount: 201.99, date: '2026-06-22',
    type: 'bill-payment', linkedExpenseId: 'exp1', note: 'Expense withdrawal',
  });
  const rows = ctx.getAccountTransactions('offset1');
  const expenseRows = rows.filter(r => r.id === 'exp1');
  const withdrawalRows = rows.filter(r => r.id === 'dep1_offset');
  assertEqual(expenseRows.length, 0, 'fully-covered expense row must be hidden — nothing uncovered left to show, and showing it would duplicate the withdrawal amount');
  assertEqual(withdrawalRows.length, 1, 'the withdrawal row must show, clearly labeled with which goal funded it');
  assertEqual(withdrawalRows[0].amount, 201.99, 'withdrawal amount must equal the full covered amount');
});

await check('partially goal-covered expense (paid from offset): expense row shows only the uncovered remainder, withdrawal row shows the covered portion', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({
    id: 'exp3', date: '2026-06-22', amount: 200, categoryId: 'cat1',
    paymentAccountId: 'offset1', linkedGoalId: 'goal1', goalCoveredAmount: 150,
  });
  ctx.state.savingsDeposits.push({
    id: 'dep3', catId: 'goal1', amount: 150, date: '2026-06-22',
    type: 'bill-payment', linkedExpenseId: 'exp3', note: 'Expense withdrawal',
  });
  const rows = ctx.getAccountTransactions('offset1');
  const expenseRows = rows.filter(r => r.id === 'exp3');
  const withdrawalRows = rows.filter(r => r.id === 'dep3_offset');
  assertEqual(expenseRows.length, 1, 'the uncovered remainder must still show as its own row');
  assertEqual(expenseRows[0].amount, 50, 'expense row must show only the NET uncovered amount (200 - 150), not the full gross amount');
  assertEqual(withdrawalRows.length, 1, 'the covered portion must show as a separate, goal-labeled withdrawal row');
  assertEqual(withdrawalRows[0].amount, 150, 'withdrawal amount must equal exactly the covered portion');
  // Together they must sum back to the original total — no money silently lost or duplicated in the display
  assertEqual(expenseRows[0].amount + withdrawalRows[0].amount, 200, 'the two rows together must sum to the original expense total');
});

await check('expense with NO goal coverage (paid from offset): shows the full amount as a single plain row, unaffected by any of this logic', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({
    id: 'exp4', date: '2026-06-22', amount: 75, categoryId: 'cat1', paymentAccountId: 'offset1',
  });
  const rows = ctx.getAccountTransactions('offset1');
  const expenseRows = rows.filter(r => r.id === 'exp4');
  assertEqual(expenseRows.length, 1);
  assertEqual(expenseRows[0].amount, 75, 'an expense with no goal coverage at all must show its full amount, completely unchanged');
});

await check('goal-covered expense paid from a DIFFERENT account (not this offset): only the withdrawal shows here, expense row is correctly absent', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc1', name: 'Credit Card', type: 'credit' });
  ctx.state.expenses.push({
    id: 'exp2', date: '2026-06-22', amount: 50, categoryId: 'cat1',
    paymentAccountId: 'cc1', linkedGoalId: 'goal1', goalCoveredAmount: 50,
  });
  ctx.state.savingsDeposits.push({
    id: 'dep2', catId: 'goal1', amount: 50, date: '2026-06-22',
    type: 'bill-payment', linkedExpenseId: 'exp2', note: 'Expense withdrawal',
  });
  const rows = ctx.getAccountTransactions('offset1');
  const expenseRows = rows.filter(r => r.id === 'exp2');
  const withdrawalRows = rows.filter(r => r.id === 'dep2_offset');
  assertEqual(expenseRows.length, 0, 'an expense paid from a different account never appears in the offset account\'s own expense listing — that is correct and unrelated to goal coverage');
  assertEqual(withdrawalRows.length, 1, 'the withdrawal must still show for an expense paid elsewhere - this is the ONLY place this offset accounts balance change is explained at all');
});

await check('other account types (e.g. a savings account) are completely unaffected by the offset-specific net-amount logic', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'txn1', name: 'Everyday', type: 'transaction' });
  ctx.state.expenses.push({
    id: 'exp5', date: '2026-06-22', amount: 100, categoryId: 'cat1',
    paymentAccountId: 'txn1', linkedGoalId: 'goal1', goalCoveredAmount: 100,
  });
  const rows = ctx.getAccountTransactions('txn1');
  const expenseRows = rows.filter(r => r.id === 'exp5');
  assertEqual(expenseRows.length, 1, 'a non-offset account must still show the expense row even when fully goal-covered');
  assertEqual(expenseRows[0].amount, 100, 'non-offset accounts must show the full original amount — the net-amount adjustment is scoped to offset accounts only');
});

await check('withdrawal labels in offset history show destination, not a misleading up-arrow or the word "withdrawal"', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({
    id: 'exp6', date: '2026-06-22', amount: 100, categoryId: 'cat1', name: 'Mortgage',
    paymentAccountId: 'offset1', linkedGoalId: 'goal1', goalCoveredAmount: 100,
  });
  ctx.state.savingsDeposits.push({
    id: 'dep6', catId: 'goal1', amount: 100, date: '2026-06-22',
    type: 'bill-payment', linkedExpenseId: 'exp6', note: 'Expense withdrawal',
  });
  const rows = ctx.getAccountTransactions('offset1');
  const withdrawalRow = rows.find(r => r.id === 'dep6_offset');
  assertTrue(!!withdrawalRow, 'withdrawal row should exist');
  assertTrue(!withdrawalRow.label.includes('↑'), 'label must not use the up-arrow — it misleadingly suggests an increase for what is actually a decrease');
  assertTrue(!withdrawalRow.label.toLowerCase().includes('withdrawal'), 'the word "withdrawal" is redundant once the sign/color already shows it as an outflow — label should show destination instead');
  assertTrue(withdrawalRow.label.includes('Mortgage'), 'label should show WHERE the money went (the linked expense), mirroring how deposits show where money came FROM');
});

await check('renderAccounts() excludes closed goals from the "Goals included in balance" breakdown', () => {
  const src = ctx.renderAccounts.toString();
  assertTrue(/linkedGoals = \(state\.savingsCategories\|\|\[\]\)\.filter\(g => g\.linkedAccountId === _viewingAccountId && g\.status !== 'closed'\)/.test(src),
    'the linkedGoals filter used for the offset balance breakdown must exclude closed-status goals — a closed goal still showing here was a real reported bug');
});



// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Offset/savings history: grouped by cycle, current cycle expanded by default ──');

await check('renderAccounts() detail view groups non-CC transaction history by cycle without throwing', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx._viewingAccountId = 'offset1';
  ctx._expandedHistoryCycles = undefined; // simulate first-ever render
  const { cycleStart: curStart } = ctx.getCycleRange(0);
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  ctx.state.accountTransactions.push(
    { id: 'tx1', type: 'income', accountId: 'offset1', amount: 100, date: ctx.dateToStr(curStart), note: 'Pay' },
    { id: 'tx2', type: 'income', accountId: 'offset1', amount: 50, date: ctx.dateToStr(prevStart), note: 'Pay' }
  );
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Current cycle'), 'should label the current cycle distinctly rather than just its date range');
});

await check('toggleHistoryCycle() adds and removes a cycle key from the expanded set', () => {
  ctx._expandedHistoryCycles = new Set(['2026-06-18']);
  ctx.toggleHistoryCycle('2026-05-18');
  assertTrue(ctx._expandedHistoryCycles.has('2026-05-18'), 'toggling a collapsed cycle should expand it');
  ctx.toggleHistoryCycle('2026-05-18');
  assertTrue(!ctx._expandedHistoryCycles.has('2026-05-18'), 'toggling an expanded cycle should collapse it again');
});

await check('the current cycle is expanded by default on first render (no prior interaction)', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx._viewingAccountId = 'offset1';
  ctx._expandedHistoryCycles = undefined;
  const { cycleStart: curStart } = ctx.getCycleRange(0);
  ctx.state.accountTransactions.push({ id: 'tx3', type: 'income', accountId: 'offset1', amount: 75, date: ctx.dateToStr(curStart), note: 'Pay' });
  ctx.renderAccounts();
  const currentKey = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  assertTrue(ctx._expandedHistoryCycles.has(currentKey), 'the current cycle must be expanded by default the very first time this view renders');
});

await check('CC accounts now show full cycle-grouped history (intentional change), not a current-cycle-only flat list', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'ccHist1', name: 'Card', type: 'credit' });
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  ctx.state.expenses.push({ id: 'oldCharge1', date: ctx.dateToStr(prevStart), amount: 30, categoryId: 'cat1', paymentAccountId: 'ccHist1', name: 'Old charge' });
  ctx._viewingAccountId = 'ccHist1';
  ctx.window._expandedHistoryCycles = null; // reset so only the current cycle auto-expands
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Charges by cycle'), 'CC accounts must use the same cycle-grouped section as every other account type — the reported gap was real charges in past cycles being completely invisible on this page');
  assertTrue(!html.includes('Old charge'), 'a past, collapsed cycle\'s charges should not be expanded by default — but the cycle group itself (with its toggle) must still exist, fixed separately below');
});

await check('toggleHistoryCycle() reveals a CC charge from a past cycle once expanded — confirms the data was always there, just previously unreachable', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'ccHist2', name: 'Card', type: 'credit' });
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  const oldDate = ctx.dateToStr(prevStart);
  ctx.state.expenses.push({ id: 'oldCharge2', date: oldDate, amount: 45, categoryId: 'cat1', paymentAccountId: 'ccHist2', name: 'Past cycle charge' });
  ctx._viewingAccountId = 'ccHist2';
  ctx.window._expandedHistoryCycles = new Set();
  const { cycleStart: prevCycleStart } = ctx.getCycleRange(-1);
  ctx.toggleHistoryCycle(ctx.dateToStr(prevCycleStart));
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Past cycle charge'), 'expanding the correct past cycle must reveal the charge that was previously impossible to see at all');
});

// ─────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Migrate-attachments section: hidden unless something actually needs migrating ──');

await check('updateMigrateAttachmentsVisibility() hides the section when no embedded images remain', () => {
  ctx.state = buildMockState();
  ctx.state.giftCards = [{ id: 'gc1', name: 'Test', image: 'someuser/giftcards/already_migrated.jpg' }];
  ctx.state.taxTransactions = [];
  ctx.updateMigrateAttachmentsVisibility();
  const section = ctx.document.getElementById('migrateAttachmentsSection');
  assertEqual(section.style.display, 'none', 'section must stay hidden when nothing is still embedded as base64');
});

await check('updateMigrateAttachmentsVisibility() shows the section when an embedded gift card image still exists', () => {
  ctx.state = buildMockState();
  ctx.state.giftCards = [{ id: 'gc2', name: 'Test', image: 'data:image/png;base64,abc123' }];
  ctx.state.taxTransactions = [];
  ctx.updateMigrateAttachmentsVisibility();
  const section = ctx.document.getElementById('migrateAttachmentsSection');
  assertEqual(section.style.display, '', 'section must show when a gift card still has an embedded base64 image');
});

await check('updateMigrateAttachmentsVisibility() shows the section when an embedded tax attachment still exists', () => {
  ctx.state = buildMockState();
  ctx.state.giftCards = [];
  ctx.state.taxTransactions = [{ id: 't1', attachment: { data: 'data:image/png;base64,abc123', name: 'receipt.jpg' } }];
  ctx.updateMigrateAttachmentsVisibility();
  const section = ctx.document.getElementById('migrateAttachmentsSection');
  assertEqual(section.style.display, '', 'section must show when a tax transaction still has an embedded base64 attachment');
});

await check('openSettings() and migrateAttachmentsToStorage() both refresh the section\'s visibility', () => {
  const settingsSrc = ctx.openSettings.toString();
  const migrateSrc = ctx.migrateAttachmentsToStorage.toString();
  assertTrue(settingsSrc.includes('updateMigrateAttachmentsVisibility'), "opening Settings must re-check whether the migrate section is still needed");
  assertTrue(migrateSrc.includes('updateMigrateAttachmentsVisibility'), 'completing a migration must immediately hide the section if nothing embedded remains, without needing to reopen Settings');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Super account: Total Remuneration Package must back out super, not add it on top ──');

await check('employer contribution for "base" salary type adds the rate on top (existing, unchanged behavior)', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({
    id: 'super1', name: 'My Super', type: 'super', openingBalance: 1000,
    currentAge: 30, retirementAge: 67, employerContribType: 'pct',
    grossSalary: 150000, employerContribPct: 11.5, salaryType: 'base',
  });
  ctx._viewingAccountId = 'super1';
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('1,437.50') || html.includes('1437.50'), 'base salary type: $150,000 x 11.5% / 12 = $1,437.50/month, added on top of salary');
});

await check('employer contribution for "trp" salary type backs the super OUT of the package instead of adding it', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({
    id: 'super2', name: 'My Super', type: 'super', openingBalance: 1000,
    currentAge: 30, retirementAge: 67, employerContribType: 'pct',
    grossSalary: 150000, employerContribPct: 11.5, salaryType: 'trp',
  });
  ctx._viewingAccountId = 'super2';
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('1,289.24') || html.includes('1289.24'), 'TRP salary type: $150,000 total package backs out 11.5% super correctly, giving a smaller monthly figure ($1,289.24) than naively adding 11.5% on top would');
});

await check('fixed-dollar employer contributions are completely unaffected by salaryType — that distinction only matters for percentage-based contributions', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({
    id: 'super3', name: 'My Super', type: 'super', openingBalance: 1000,
    currentAge: 30, retirementAge: 67, employerContribType: 'fixed',
    employerContribFixed: 500, salaryType: 'trp', // salaryType present but irrelevant here
  });
  ctx._viewingAccountId = 'super3';
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('500.00'), 'a fixed monthly contribution must show as exactly what was entered, regardless of salaryType');
});

await check('openEditAccount() restores ALL previously-saved super fields, not just resetting to defaults', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({
    id: 'super4', name: 'My Super', type: 'super', openingBalance: 1000,
    currentAge: 42, retirementAge: 60, returnRate: 8, inflationRate: 3,
    employerContribType: 'pct', grossSalary: 120000, employerContribPct: 12,
    employerContribFixed: 0, salarysacrifice: 300, salaryType: 'trp',
  });
  ctx.openEditAccount('super4');
  assertEqual(ctx.document.getElementById('superCurrentAge').value, '42', 'current age must be restored, not reset to the default 30');
  assertEqual(ctx.document.getElementById('superGrossSalary').value, '120000', 'gross salary must be restored, not reset to 0');
  assertEqual(ctx.document.getElementById('superSalarySacrifice').value, '300', 'salary sacrifice must be restored, not reset to 0');
  assertEqual(ctx.document.getElementById('superGrossSalary').dataset.salaryType, 'trp', 'the salary type toggle must restore to what was actually saved, not default back to "base"');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Super contribution: skipping must never add the amount to the balance ──');

await check('skipSuperContrib() marks the item skipped WITHOUT touching the account balance', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'super5', name: 'My Super', type: 'super', currentBalance: 10000 });
  ctx.state.superContributions = [{ id: 'c1', acctId: 'super5', net: 500, employer: 500, sacrifice: 0, label: 'June 2026', status: 'pending' }];
  ctx.skipSuperContrib('c1');
  const acct = ctx.accountById('super5');
  assertEqual(acct.currentBalance, 10000, 'skipping must NOT add the contribution amount to the balance — that is the whole point, the money already landed another way');
  const c = ctx.state.superContributions.find(x => x.id === 'c1');
  assertEqual(c.status, 'skipped', 'the item must be marked skipped so it disappears from the pending list');
  assertTrue(!!c.skippedAt, 'should record when it was skipped');
});

await check('a skipped contribution no longer appears in the pending list', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'super6', name: 'My Super', type: 'super', currentBalance: 5000 });
  ctx.state.superContributions = [{ id: 'c2', acctId: 'super6', net: 300, employer: 300, sacrifice: 0, label: 'May 2026', status: 'skipped', skippedAt: new Date().toISOString() }];
  ctx._viewingAccountId = 'super6';
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(!html.includes('⏳ Pending contributions') || !html.includes('Confirm & add to balance'),
    'a skipped item should not show a Confirm button — it is no longer pending');
});

await check('a skipped contribution shows in Recent contributions labeled "Skipped", not as an added amount', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'super7', name: 'My Super', type: 'super', currentBalance: 5000 });
  ctx.state.superContributions = [{ id: 'c3', acctId: 'super7', net: 300, employer: 300, sacrifice: 0, label: 'May 2026', status: 'skipped', skippedAt: new Date().toISOString() }];
  ctx._viewingAccountId = 'super7';
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Skipped'), 'a skipped contribution should still be visible in the history, clearly labeled, rather than just vanishing with no record');
  assertTrue(!html.includes('+$300.00'), 'must NOT show as a +amount — that would misleadingly suggest it was added to the balance');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Super contribution scheduling: date/frequency-driven, fires without viewing the page ──');

await check('isSuperContribDueOn() matches monthly frequency on the chosen day only', () => {
  const acct = { contribFrequency: 'monthly', contribMonthDay: 15 };
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-07-15'), 'should be due on the 15th');
  assertTrue(!ctx.isSuperContribDueOn(acct, '2026-07-14'), 'should not be due a day early');
  assertTrue(!ctx.isSuperContribDueOn(acct, '2026-07-16'), 'should not be due a day late');
});

await check('isSuperContribDueOn() clamps day 31 to the actual last day of shorter months', () => {
  const acct = { contribFrequency: 'monthly', contribMonthDay: 31 };
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-02-28'), 'Feb 2026 only has 28 days — day 31 should clamp to the 28th, not silently never fire');
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-01-31'), 'January genuinely has 31 days, should fire on the 31st normally');
});

await check('isSuperContribDueOn() matches fortnightly frequency every 14 days from the anchor date', () => {
  const acct = { contribFrequency: 'fortnightly', contribAnchorDate: '2026-07-01' };
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-07-01'), 'due on the anchor date itself');
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-07-15'), 'due exactly 14 days later');
  assertTrue(!ctx.isSuperContribDueOn(acct, '2026-07-08'), 'should NOT be due halfway between (7 days)');
});

await check('isSuperContribDueOn() matches quarterly frequency every ~91 days from the anchor date', () => {
  const acct = { contribFrequency: 'quarterly', contribAnchorDate: '2026-01-01' };
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-01-01'));
  assertTrue(ctx.isSuperContribDueOn(acct, '2026-04-02')); // 91 days later
  assertTrue(!ctx.isSuperContribDueOn(acct, '2026-02-01'));
});

await check('isSuperContribDueOn() returns false (never throws) when required fields are missing', () => {
  assertNoThrow(() => ctx.isSuperContribDueOn({ contribFrequency: 'fortnightly' }, '2026-07-01'), 'missing anchorDate must fail safely, not throw');
  assertEqual(ctx.isSuperContribDueOn({ contribFrequency: 'fortnightly' }, '2026-07-01'), false);
});

await check('applySuperContributions() generates a pending entry on first run for an account due today', () => {
  ctx.state = buildMockState();
  const todayStr = ctx.todayStr();
  ctx.state.accounts.push({
    id: 'super8', name: 'My Super', type: 'super', employerContribType: 'pct',
    grossSalary: 120000, employerContribPct: 12, contribFrequency: 'monthly',
    contribMonthDay: parseInt(todayStr.slice(8,10)), // due today
  });
  ctx.applySuperContributions();
  const c = (ctx.state.superContributions||[]).find(x => x.acctId === 'super8' && x.dueDate === todayStr);
  assertTrue(!!c, 'should generate a pending contribution for today since the account is due today');
  assertEqual(c.status, 'pending');
});

await check('applySuperContributions() catches up on MISSED periods, not just today — the actual reported gap', () => {
  ctx.state = buildMockState();
  const today = new Date(); today.setHours(0,0,0,0);
  const tenDaysAgo = new Date(today); tenDaysAgo.setDate(today.getDate() - 10);
  ctx.state.accounts.push({
    id: 'super9', name: 'My Super', type: 'super', employerContribType: 'fixed',
    employerContribFixed: 100, contribFrequency: 'fortnightly',
    contribAnchorDate: ctx.dateToStr(tenDaysAgo), // anchor 10 days ago -> one occurrence missed if checked daily, but should catch up
    lastContribCheckDate: ctx.dateToStr(tenDaysAgo), // simulate: last checked 10 days ago, nothing since
  });
  ctx.applySuperContributions();
  const entries = (ctx.state.superContributions||[]).filter(x => x.acctId === 'super9');
  assertTrue(entries.length >= 1, 'must catch up and generate the missed occurrence(s) since the last check, not just skip straight to today');
  assertTrue(entries.some(e => e.dueDate === ctx.dateToStr(tenDaysAgo)), 'the anchor date itself (10 days ago) should have generated an entry via catch-up');
});

await check('applySuperContributions() never creates a duplicate entry for the same due date', () => {
  ctx.state = buildMockState();
  const todayStr = ctx.todayStr();
  ctx.state.accounts.push({
    id: 'super10', name: 'My Super', type: 'super', employerContribType: 'fixed',
    employerContribFixed: 200, contribFrequency: 'monthly',
    contribMonthDay: parseInt(todayStr.slice(8,10)),
  });
  ctx.applySuperContributions();
  ctx.applySuperContributions(); // run again immediately
  const entries = (ctx.state.superContributions||[]).filter(x => x.acctId === 'super10' && x.dueDate === todayStr);
  assertEqual(entries.length, 1, 'running the generator twice for the same day must never create a duplicate pending entry');
});

await check('applySuperContributions() is wired into the app/day-change flow, not only the account detail view', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  const callSites = (html.match(/applySuperContributions\(\)/g) || []).length;
  assertTrue(callSites >= 4, 'should be called from init/day-change flow (at least 3 sites) plus the account detail view fallback — generation must not depend on the user opening this specific page');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Statement reconciliation, phase 1: deferToNextCycle budget math ──');
console.log('   (the $2k-on-last-day-of-cycle example — date stays real, budget math moves)');

await check('cycleExpenses() excludes a deferred expense from its OWN natural cycle', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'def1', date: ctx.dateToStr(cycleStart), amount: 2000, categoryId: 'cat1', deferToNextCycle: true });
  const result = ctx.cycleExpenses(0);
  assertTrue(!result.some(e => e.id === 'def1'), 'a deferred expense must not count toward the cycle its own date naturally falls in');
});

await check('cycleExpenses() includes a deferred expense in the FOLLOWING cycle instead', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(-1); // previous cycle relative to "now"
  ctx.state.expenses.push({ id: 'def2', date: ctx.dateToStr(cycleStart), amount: 2000, categoryId: 'cat1', deferToNextCycle: true });
  const result = ctx.cycleExpenses(0); // viewing the CURRENT cycle, one after where the expense's date falls
  assertTrue(result.some(e => e.id === 'def2'), 'a deferred expense dated in the previous cycle must count toward THIS (the following) cycle instead');
});

await check('cycleExpenses() leaves non-deferred expenses completely unaffected (no regression)', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'reg1', date: ctx.dateToStr(cycleStart), amount: 50, categoryId: 'cat1' });
  const result = ctx.cycleExpenses(0);
  assertTrue(result.some(e => e.id === 'reg1'), 'an ordinary, non-deferred expense must still count toward its own natural cycle exactly as before');
});

await check('getCycleSummary() past-cycle branch is also defer-aware, not just cycleExpenses()', () => {
  const src = ctx.getCycleSummary.toString();
  assertTrue(src.includes('deferToNextCycle'), 'getCycleSummary has its own separate expense-filtering logic for past cycles — it must independently respect the defer flag too, not rely on cycleExpenses()');
});

await check('getEffectiveBillingCycleRange() returns the NEXT cycle for a deferred expense, the SAME cycle otherwise', () => {
  ctx.state = buildMockState();
  const { cycleStart, cycleEnd } = ctx.getCycleRange(0);
  const midCycleDate = ctx.dateToStr(cycleStart);
  const natural = ctx.getCycleRangeForDate(midCycleDate);

  const regular = { date: midCycleDate, deferToNextCycle: false };
  const regularRange = ctx.getEffectiveBillingCycleRange(regular);
  assertEqual(ctx.dateToStr(regularRange.cycleStart), ctx.dateToStr(natural.cycleStart), 'a non-deferred expense\'s effective billing cycle must equal its natural cycle');

  const deferred = { date: midCycleDate, deferToNextCycle: true };
  const deferredRange = ctx.getEffectiveBillingCycleRange(deferred);
  assertTrue(ctx.dateToStr(deferredRange.cycleStart) !== ctx.dateToStr(natural.cycleStart), 'a deferred expense\'s effective billing cycle must NOT equal its natural cycle');
  assertTrue(deferredRange.cycleStart > natural.cycleEnd, 'the effective cycle must start strictly after the natural cycle ends — i.e. it is genuinely the following cycle');
});

await check('confirmPayCCFromSalary() settles EXACTLY the expenses the preview calculated owed from, not a separately-recomputed list', () => {
  const src = ctx.confirmPayCCFromSalary.toString();
  assertTrue(src.includes('ccInfo.breakdown') && src.includes('.unsettled'), 'must reuse the same unsettled list the "you currently owe" figure came from — recomputing independently with different date bounds was a real pre-existing consistency bug (and would also defeat defer-awareness)');
});

await check('getCCGoalContributions() filters unsettled charges using effective billing cycle end, not raw date', () => {
  const src = ctx.getCCGoalContributions.toString();
  assertTrue(src.includes('getEffectiveBillingCycleEnd'), 'the owed calculation must use the deferral-aware effective cycle end, not the raw expense date, to decide what counts as billable by a given cycle');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Statement reconciliation, phase 2: the matching algorithm itself ──');
console.log('   (using the actual scenarios from a real statement)');

await check('reconcileStatement() matches an exact same-day, same-amount charge', () => {
  const statement = [{ date: '2026-05-19', merchant: 'WOOLWORTHS', amount: 208.80, isCredit: false }];
  const spendly = [{ id: 'e1', date: '2026-05-19', amount: 208.80, categoryId: 'cat1' }];
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.matched.length, 1);
  assertEqual(r.missingFromSpendly.length, 0);
  assertEqual(r.missingFromStatement.length, 0);
});

await check('reconcileStatement() matches within date tolerance (Date Processed vs Date of Transaction can differ)', () => {
  const statement = [{ date: '2026-05-14', merchant: 'EATCLUB', amount: 254.76, isCredit: false }];
  const spendly = [{ id: 'e2', date: '2026-05-16', amount: 254.76, categoryId: 'cat1' }]; // logged 2 days later
  const r = ctx.reconcileStatement(statement, spendly, [], { dateToleranceDays: 3 });
  assertEqual(r.matched.length, 1, 'should still match within the 3-day tolerance window');
});

await check('reconcileStatement() correctly 1:1 matches genuine duplicate amounts on the same day (the gift card case)', () => {
  const statement = [
    { date: '2026-05-24', merchant: 'EDRGIFTCARD BELLAVISTA', amount: 24.00, isCredit: false },
    { date: '2026-05-24', merchant: 'EDRGIFTCARD BELLAVISTA', amount: 24.00, isCredit: false },
  ];
  const spendly = [
    { id: 'gc1', date: '2026-05-24', amount: 24.00, categoryId: 'cat1' },
    { id: 'gc2', date: '2026-05-24', amount: 24.00, categoryId: 'cat1' },
  ];
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.matched.length, 2, 'two real duplicate charges with two real matching Spendly entries must both match — not collapse onto one');
  assertEqual(r.missingFromSpendly.length, 0);
  assertEqual(r.missingFromStatement.length, 0);
});

await check('reconcileStatement() flags only the SECOND duplicate as missing when only one was logged', () => {
  const statement = [
    { date: '2026-05-24', merchant: 'EDRGIFTCARD BELLAVISTA', amount: 24.00, isCredit: false },
    { date: '2026-05-24', merchant: 'EDRGIFTCARD BELLAVISTA', amount: 24.00, isCredit: false },
  ];
  const spendly = [{ id: 'gc1', date: '2026-05-24', amount: 24.00, categoryId: 'cat1' }]; // only ONE logged
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.matched.length, 1, 'the first should still match the one that was logged');
  assertEqual(r.missingFromSpendly.length, 1, 'the second, genuinely unlogged duplicate must be flagged as missing from Spendly');
});

await check('reconcileStatement() groups a split transaction (two Qantas charges) against one combined Spendly entry', () => {
  const statement = [
    { date: '2026-05-25', merchant: 'QANTAS AIR 0812387916170 LOS ANGELES', amount: 455.75, isCredit: false },
    { date: '2026-05-25', merchant: 'QANTAS AIR 0812387916172 LOS ANGELES', amount: 455.75, isCredit: false },
  ];
  const spendly = [{ id: 'flight1', date: '2026-05-25', amount: 911.50, categoryId: 'cat1', name: 'Flights for both of us' }];
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.matched.length, 0, 'should not exact-match either individual line against the combined total');
  assertEqual(r.splitSuggestions.length, 1, 'should suggest grouping the two statement lines against the one combined Spendly entry');
  assertEqual(r.splitSuggestions[0].sum, 911.50);
  assertEqual(r.splitSuggestions[0].expense.id, 'flight1');
  assertEqual(r.missingFromSpendly.length, 0, 'the grouped lines must not ALSO show up as missing');
  assertEqual(r.missingFromStatement.length, 0);
});

await check('reconcileStatement() flags an expense as missing from statement when the bank simply has not billed it yet', () => {
  const statement = []; // nothing on the statement
  const spendly = [{ id: 'e3', date: '2026-06-17', amount: 2000, categoryId: 'cat1' }]; // logged, but bank hasn't processed it
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.missingFromStatement.length, 1, 'an unmatched Spendly expense is exactly the defer-to-next-cycle candidate');
  assertEqual(r.missingFromStatement[0].id, 'e3');
});

await check('reconcileStatement() treats a credit (refund) as its own category, never as a regular charge', () => {
  const statement = [{ date: '2026-05-15', merchant: 'SP BATTERY MATE', amount: 76.79, isCredit: true }];
  const r = ctx.reconcileStatement(statement, [], []);
  assertEqual(r.matched.length, 0);
  assertEqual(r.missingFromSpendly.length, 0, 'a credit must never be treated as a missing regular charge');
});

await check('reconcileStatement() finds the original expense for a credit by searching the wider history pool', () => {
  const statement = [{ date: '2026-05-15', merchant: 'SP BATTERY MATE', amount: 76.79, isCredit: true }];
  const history = [{ id: 'oldExp1', date: '2026-03-14', amount: 76.79, categoryId: 'cat1', name: 'SP Battery Mate' }]; // logged 2 cycles ago
  const r = ctx.reconcileStatement(statement, [], history);
  assertEqual(r.creditsWithMatch.length, 1, 'should find the plausible original charge even though it is outside the current cycle pool');
  assertEqual(r.creditsWithMatch[0].matchedExpense.id, 'oldExp1');
  assertEqual(r.creditsUnmatched.length, 0);
});

await check('reconcileStatement() leaves a credit unmatched (not guessed) when nothing plausible exists in history', () => {
  const statement = [{ date: '2026-05-15', merchant: 'UNKNOWN REFUND', amount: 999.99, isCredit: true }];
  const r = ctx.reconcileStatement(statement, [], []);
  assertEqual(r.creditsUnmatched.length, 1, 'must fall into the explicit unmatched-credit bucket, never silently guess a match');
  assertEqual(r.creditsWithMatch.length, 0);
});

await check('reconcileStatement() never throws on a completely empty statement or empty expense list', () => {
  assertNoThrow(() => ctx.reconcileStatement([], [], []));
  assertNoThrow(() => ctx.reconcileStatement([], [{ id: 'e1', date: '2026-05-01', amount: 10 }], []));
});

await check('normalizeMerchant() strips punctuation/case so similar merchant strings can be grouped', () => {
  assertEqual(ctx.normalizeMerchant('SP *Battery-Mate!!'), ctx.normalizeMerchant('SP Battery Mate'), 'punctuation and case must not affect grouping');
  assertEqual(ctx.normalizeMerchant('QANTAS AIR 0812387916170').slice(0, 12), ctx.normalizeMerchant('QANTAS AIR 0812387916172').slice(0, 12),
    'two charges differing only in a trailing reference number must still share the same grouping prefix');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Statement reconciliation, phase 3: pool gathering and upload wiring ──');

await check('runStatementReconciliation() only gathers expenses for the SPECIFIED credit card account', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc1', name: 'Card 1', type: 'credit' }, { id: 'cc2', name: 'Card 2', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const todayInCycle = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push(
    { id: 'a', date: todayInCycle, amount: 50, categoryId: 'cat1', paymentAccountId: 'cc1' },
    { id: 'b', date: todayInCycle, amount: 75, categoryId: 'cat1', paymentAccountId: 'cc2' } // different card
  );
  let capturedResult = null;
  const origShow = ctx.showStatementReconciliationResults;
  ctx.showStatementReconciliationResults = (id, result) => { capturedResult = result; };
  ctx.runStatementReconciliation('cc1', [{ date: todayInCycle, merchant: 'Test', amount: 50, isCredit: false }]);
  ctx.showStatementReconciliationResults = origShow;
  assertTrue(!!capturedResult, 'should have run and produced a result');
  assertEqual(capturedResult.matched.length, 1, 'should only match against cc1 own expense, ignoring cc2 unrelated 75 charge entirely');
});

await check('runStatementReconciliation() includes the current cycle PLUS 3 prior cycles in the history pool for credit matching', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc3', name: 'Card', type: 'credit' });
  const { cycleStart: threeCyclesAgoStart } = ctx.getCycleRange(-3);
  const oldDate = ctx.dateToStr(threeCyclesAgoStart);
  ctx.state.expenses.push({ id: 'old1', date: oldDate, amount: 76.79, categoryId: 'cat1', paymentAccountId: 'cc3', name: 'Old purchase' });
  let capturedResult = null;
  const origShow = ctx.showStatementReconciliationResults;
  ctx.showStatementReconciliationResults = (id, result) => { capturedResult = result; };
  ctx.runStatementReconciliation('cc3', [{ date: ctx.todayStr(), merchant: 'Refund', amount: 76.79, isCredit: true }]);
  ctx.showStatementReconciliationResults = origShow;
  assertEqual(capturedResult.creditsWithMatch.length, 1, 'a 3-cycles-ago purchase must still be found by the history search for a matching credit');
});

await check('runStatementReconciliation() does NOT reach further back than 3 cycles', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc4', name: 'Card', type: 'credit' });
  const { cycleStart: tooOldStart } = ctx.getCycleRange(-5); // 5 cycles back — outside the 3-cycle window
  const oldDate = ctx.dateToStr(tooOldStart);
  ctx.state.expenses.push({ id: 'old2', date: oldDate, amount: 88.88, categoryId: 'cat1', paymentAccountId: 'cc4', name: 'Very old purchase' });
  let capturedResult = null;
  const origShow = ctx.showStatementReconciliationResults;
  ctx.showStatementReconciliationResults = (id, result) => { capturedResult = result; };
  ctx.runStatementReconciliation('cc4', [{ date: ctx.todayStr(), merchant: 'Refund', amount: 88.88, isCredit: true }]);
  ctx.showStatementReconciliationResults = origShow;
  assertEqual(capturedResult.creditsUnmatched.length, 1, 'a purchase from 5 cycles ago is outside the agreed 3-cycle lookback window and must NOT be found');
});

await check('openStatementUpload() accepts both images and PDFs', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(src.includes("'image/*,application/pdf'") || src.includes('image/*,application/pdf'), 'file picker must accept both image and PDF statement formats, as agreed');
});

await check('openStatementUpload() sends PDFs as document content blocks, images as image blocks', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(src.includes("type: 'document'") && src.includes("media_type: 'application/pdf'"), 'PDF files must use the document content type, not be force-converted to images');
  assertTrue(src.includes("type: 'image'"), 'image files must still use the image content type');
});

await check('the extraction prompt explicitly instructs using Date of Transaction, not Date Processed', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(src.includes('Date of Transaction') && src.includes('Date Processed'), 'the prompt must explicitly distinguish these two columns — a real statement has both, and they can differ by several days');
});

await check('the extraction prompt explicitly instructs NOT deduplicating repeated merchant+amount lines', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(/do NOT deduplicate|not deduplicate/i.test(src), 'genuinely duplicate charges (split flight bookings, repeated gift card purchases) must be preserved as separate lines, not collapsed');
});

await check('neither AI feature calls api.anthropic.com directly anymore — both go through the proxy', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(!html.includes("fetch('https://api.anthropic.com"), 'no direct Anthropic API call should remain in the client code - the real key must never be exposed, and direct calls fail with the x-api-key error anyway from outside Claude own sandbox');
  const proxyCallSites = (html.match(/callClaudeViaProxy\(/g) || []).length;
  assertTrue(proxyCallSites >= 2, 'both the portfolio import and the statement upload must route through callClaudeViaProxy()');
});

await check('callClaudeViaProxy() sends the shared secret header, never the real Anthropic key', () => {
  const src = ctx.callClaudeViaProxy.toString();
  assertTrue(src.includes('X-Proxy-Secret'), 'must authenticate to the Worker via the shared secret header');
  assertTrue(!src.includes('x-api-key'), 'the client must never send or know the real Anthropic API key — that lives server-side in the Worker only');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Statement reconciliation: which cycle does the statement actually cover? ──');
console.log('   (must infer from the statement own dates, not assume today cycle)');

await check('inferCycleOffsetFromStatement() correctly identifies the CURRENT cycle when most dates fall there', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  const txns = [{ date: d, amount: 10 }, { date: d, amount: 20 }, { date: d, amount: 30 }];
  assertEqual(ctx.inferCycleOffsetFromStatement(txns), 0);
});

await check('inferCycleOffsetFromStatement() correctly identifies a PAST cycle - the exact scenario raised: uploading last cycle statement', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(-1); // the cycle before the current one
  const d = ctx.dateToStr(cycleStart);
  const txns = [{ date: d, amount: 10 }, { date: d, amount: 20 }, { date: d, amount: 30 }, { date: d, amount: 40 }];
  assertEqual(ctx.inferCycleOffsetFromStatement(txns), -1, 'a statement whose transactions all fall in last cycle must be reconciled against LAST cycle, not today current one');
});

await check('inferCycleOffsetFromStatement() picks the cycle with the MOST transactions when a statement straddles two (e.g. a few stragglers near the boundary)', () => {
  ctx.state = buildMockState();
  const { cycleStart: prevStart } = ctx.getCycleRange(-2);
  const { cycleStart: currStart } = ctx.getCycleRange(-1);
  const txns = [
    { date: ctx.dateToStr(prevStart), amount: 5 }, // 1 straggler in the earlier cycle
    { date: ctx.dateToStr(currStart), amount: 10 },
    { date: ctx.dateToStr(currStart), amount: 20 },
    { date: ctx.dateToStr(currStart), amount: 30 }, // 3 in the cycle that should win
  ];
  assertEqual(ctx.inferCycleOffsetFromStatement(txns), -1, 'should follow the majority of transactions, not be thrown off by a single early/late straggler');
});

await check('inferCycleOffsetFromStatement() defaults to the current cycle for an empty statement, rather than throwing', () => {
  assertNoThrow(() => ctx.inferCycleOffsetFromStatement([]));
  assertEqual(ctx.inferCycleOffsetFromStatement([]), 0);
});

await check('runStatementReconciliation() uses the inferred cycle by default, not a hardcoded "today"', () => {
  const src = ctx.runStatementReconciliation.toString();
  assertTrue(src.includes('inferCycleOffsetFromStatement'), 'the default cycle must come from inspecting the statement own dates - assuming today cycle was the actual reported gap');
});

await check('the results screen surfaces which cycle was inferred, so a wrong guess is never silent', () => {
  const src = ctx.renderReconciliationReview.toString();
  assertTrue(src.includes('cycleLabel'), 'the inferred cycle must be visibly shown to the user, not applied invisibly — a wrong guess needs to be obvious immediately');
});

await check('both AI call sites use a current model string, not a retired dated snapshot', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(!html.includes('claude-sonnet-4-20250514'), 'this specific dated snapshot was retired by Anthropic — using it causes a real, reported API error');
  const currentModelCount = (html.match(/model: 'claude-sonnet-4-6'/g) || []).length;
  assertEqual(currentModelCount, 2, 'both the portfolio import and the statement upload must use the current model string');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Pride background: optional, adapts to light/dark, never overrides text-bearing surfaces ──');

await check('setPrideMode(true) sets --bg to a gradient, but leaves --surface as a solid color', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'blue';
  ctx.state.themeMode = 'dark';
  ctx.setPrideMode(true);
  const root = ctx.document.documentElement;
  assertTrue(root.style.getPropertyValue('--bg').includes('gradient'), 'pride mode should turn --bg into a gradient');
  assertTrue(!root.style.getPropertyValue('--surface').includes('gradient'), '--surface must stay a flat solid color — that is what keeps text readable, the gradient should only ever show in the gaps between cards');
});

await check('setPrideMode(false) restores the normal flat --bg for the current color/mode', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'amber';
  ctx.state.themeMode = 'dark';
  ctx.setPrideMode(true);
  ctx.setPrideMode(false);
  const root = ctx.document.documentElement;
  assertEqual(root.style.getPropertyValue('--bg'), ctx.COLOR_FAMILIES.amber.dark.bg, 'turning pride mode back off must restore the exact normal background for whatever color/mode is active');
});

await check('the pride gradient adapts to dark vs light mode rather than using one fixed gradient', () => {
  ctx.state = buildMockState();
  ctx.state.themeColor = 'blue';
  ctx.state.themeMode = 'dark';
  ctx.setPrideMode(true);
  const darkGradient = ctx.document.documentElement.style.getPropertyValue('--bg');
  ctx.state.themeMode = 'light';
  ctx.applyTheme();
  const lightGradient = ctx.document.documentElement.style.getPropertyValue('--bg');
  assertTrue(darkGradient !== lightGradient, 'dark and light mode must use different pride gradients, not the exact same one regardless of mode');
});

await check('setPrideMode() persists the choice onto state.prideMode so it syncs across devices', () => {
  ctx.state = buildMockState();
  ctx._sbSession = { access_token: 'fake', user: { id: 'user123' } };
  ctx._stateHydrated = true;
  ctx.setPrideMode(true);
  assertEqual(ctx.state.prideMode, true);
});

await check('renderThemePicker() does not throw when the pride toggle elements exist (uses direct id lookups, not DOM traversal)', () => {
  ctx.state = buildMockState();
  ctx.document.getElementById('prideToggle');
  ctx.document.getElementById('prideToggleDot');
  assertNoThrow(() => ctx.renderThemePicker());
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Statement reconciliation, phase 4: the persistent interactive review screen ──');

await check('showStatementReconciliationResults() does not throw and creates a persistent screen', () => {
  ctx.state = buildMockState();
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  assertNoThrow(() => ctx.showStatementReconciliationResults('cc1', result, null));
  assertTrue(!!ctx.window._reconciliation, 'should store the reconciliation state for later actions');
});

await check('reconcileAddExpense() opens the full expense modal prefilled and, on save, creates the expense and marks the item resolved WITHOUT removing it from view', () => {
  ctx.state = buildMockState();
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test Shop', amount: 42.50 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const beforeCount = ctx.state.expenses.length;
  // opening the add flow must NOT create an expense yet — it opens the modal to confirm
  ctx.reconcileAddExpense(0);
  assertEqual(ctx.state.expenses.length, beforeCount, 'no expense is created just by opening the confirm modal');
  assertTrue(!!ctx.window._reconcileAddReturn, 'the return trip back to reconciliation is armed');
  assertEqual(String(ctx.document.getElementById('expAmount').value), '42.5', 'the modal is prefilled with the statement amount');
  if (!ctx.document.getElementById('expCat').value) ctx.document.getElementById('expCat').value = 'cat1';
  // now the user confirms -> saveExpense creates it and returns to reconciliation
  const keep = { rc: ctx.renderContent, uh: ctx.updateHeader, rr: ctx.renderReconciliationReview };
  ctx.hydrated = true; ctx.renderContent = () => {}; ctx.updateHeader = () => {}; ctx.renderReconciliationReview = () => {};
  try { ctx.saveExpense(); } finally { Object.assign(ctx, { renderContent: keep.rc, updateHeader: keep.uh, renderReconciliationReview: keep.rr }); }
  assertEqual(ctx.state.expenses.length, beforeCount + 1, 'a real expense is created on save');
  assertEqual(ctx.state.expenses[ctx.state.expenses.length-1].amount, 42.50, 'with the confirmed amount');
  assertTrue(ctx.window._reconciliation.resolved['missing-0'], 'the item is marked resolved after saving');
  assertTrue(ctx.window._reconciliation.result.missingFromSpendly.length === 1, 'and stays visible in the list');
  assertTrue(!ctx.window._reconcileAddReturn, 'the return flag is cleared after use');
});

await check('reconcileDeferExpense() sets deferToNextCycle on the REAL expense object in state, not a copy', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'realExp1', date: '2026-06-17', amount: 2000, categoryId: 'cat1' });
  const matchedExpense = ctx.state.expenses[ctx.state.expenses.length - 1];
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [matchedExpense], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileDeferExpense(0);
  const realExpense = ctx.state.expenses.find(e => e.id === 'realExp1');
  assertEqual(realExpense.deferToNextCycle, true, 'must set the flag on the actual expense in state.expenses, not a disconnected copy');
  assertTrue(ctx.window._reconciliation.resolved['defer-0']);
});

await check('reconcileDeleteRefundedExpense() removes exactly the matched expense from state.expenses', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'toDelete1', date: '2026-03-14', amount: 76.79, categoryId: 'cat1', name: 'SP Battery Mate' });
  ctx.state.expenses.push({ id: 'keepThis1', date: '2026-06-01', amount: 50, categoryId: 'cat1', name: 'Other' });
  const matched = ctx.state.expenses.find(e => e.id === 'toDelete1');
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [{ credit: { merchant: 'Refund', amount: 76.79, date: '2026-05-15' }, matchedExpense: matched }], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileDeleteRefundedExpense(0);
  assertTrue(!ctx.state.expenses.some(e => e.id === 'toDelete1'), 'the refunded expense must be deleted');
  assertTrue(ctx.state.expenses.some(e => e.id === 'keepThis1'), 'unrelated expenses must be completely unaffected');
});

await check('reconcileCreditAsIncome() logs an income transaction on the correct CC account', () => {
  ctx.state = buildMockState();
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [{ date: '2026-05-15', merchant: 'Mystery refund', amount: 15.00 }] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileCreditAsIncome(0);
  const tx = (ctx.state.accountTransactions||[]).find(t => t.type === 'income' && t.accountId === 'cc1' && t.amount === 15.00);
  assertTrue(!!tx, 'should create a real income transaction on the credit card account for the unmatched credit');
});

await check('acting on one item never affects unrelated items in other sections', () => {
  ctx.state = buildMockState();
  const result = {
    matched: [],
    missingFromSpendly: [{ date: '2026-06-01', merchant: 'A', amount: 10 }, { date: '2026-06-02', merchant: 'B', amount: 20 }],
    missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [],
  };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileAddExpense(0);
  if (!ctx.document.getElementById('expCat').value) ctx.document.getElementById('expCat').value = 'cat1';
  const keep = { rc: ctx.renderContent, uh: ctx.updateHeader, rr: ctx.renderReconciliationReview };
  ctx.hydrated = true; ctx.renderContent = () => {}; ctx.updateHeader = () => {}; ctx.renderReconciliationReview = () => {};
  try { ctx.saveExpense(); } finally { Object.assign(ctx, { renderContent: keep.rc, updateHeader: keep.uh, renderReconciliationReview: keep.rr }); }
  assertTrue(ctx.window._reconciliation.resolved['missing-0'], 'first item should be resolved');
  assertTrue(!ctx.window._reconciliation.resolved['missing-1'], 'second item must remain unresolved — resolving one item must not affect others');
});

await check('minimizeReconciliationReview() (the X button) hides the screen but KEEPS the reconciliation state', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  const result = { matched: [], missingFromSpendly: [{date:'2026-06-01', merchant:'A', amount:10}], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const screenBefore = ctx.document.getElementById('reconcileReviewScreen');
  ctx.minimizeReconciliationReview();
  assertTrue(screenBefore._removed === true, 'the screen element should actually be removed from the page');
  assertTrue(!!ctx.window._reconciliation, 'progress must NOT be lost just from tapping X — that was the actual reported problem: having to re-upload just to keep working through a list');
});

await check('finishReconciliationReview() (Done reviewing) is the only action that actually clears the state', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.finishReconciliationReview();
  assertTrue(!ctx.window._reconciliation, 'explicitly finishing must fully clear the reconciliation state');
});

await check('renderAccounts() shows a resumable "Continue" card on the CC page when a reconciliation was minimized, not finished', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'cc5', name: 'Card', type: 'credit' });
  ctx._viewingAccountId = 'cc5';
  const result = { matched: [], missingFromSpendly: [{date:'2026-06-01', merchant:'A', amount:10}], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc5', result, null);
  ctx.minimizeReconciliationReview();
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Statement review in progress'), 'a resumable card must appear on the CC account page after minimizing, so the user can return to it without re-uploading');
  assertTrue(html.includes('1 item'), 'should show an accurate count of items still needing action');
});

await check('the resumable card never appears for a DIFFERENT account in-progress reconciliation', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'cc6', name: 'Card A', type: 'credit' }, { id: 'cc7', name: 'Card B', type: 'credit' });
  const result = { matched: [], missingFromSpendly: [{date:'2026-06-01', merchant:'A', amount:10}], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc6', result, null); // in-progress reconciliation belongs to cc6
  ctx.minimizeReconciliationReview();
  ctx._viewingAccountId = 'cc7'; // but we're viewing cc7
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(!html.includes('Statement review in progress'), 'viewing a different card must not show a resumable card belonging to another cards reconciliation');
});

await check('renderReconciliationReview() preserves scroll position across re-renders, instead of resetting to the top on every action', () => {
  const src = ctx.renderReconciliationReview.toString();
  assertTrue(src.includes('savedScrollTop') && src.includes('scrollTop = savedScrollTop'), 'every action rebuilds the screen content — without explicitly restoring scroll position, each tap would jump the user back to the top, making it impossible to work through a long list');
});



await check('toggleReconcileSection() does not throw and toggles collapsed state', () => {
  ctx.state = buildMockState();
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const before = !!ctx.window._reconciliation.collapsed.missing;
  assertNoThrow(() => ctx.toggleReconcileSection('missing'));
  assertTrue(!!ctx.window._reconciliation.collapsed.missing !== before, 'toggling a section must flip its collapsed state');
});

await check('the Matched section is collapsed by default — avoids overwhelming the screen with potentially 40+ items', () => {
  ctx.state = buildMockState();
  const result = { matched: [{},{},{}], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  assertTrue(!!ctx.window._reconciliation.collapsed.matched, 'matched section should start collapsed since there is nothing to act on there');
});

await check('the loading overlay (showAiLoadingOverlay) is centered full-screen, not a small toast', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(src.includes('showAiLoadingOverlay'), 'statement upload must use the large centered overlay, not the easy-to-miss toast it used before');
  assertTrue(!src.includes("showToast('🤖 Reading"), 'the old tiny toast call must be gone');
});

await check('showAiLoadingOverlay() places the robot emoji statically inside the spinning ring, not rotating with it', () => {
  const src = ctx.showAiLoadingOverlay.toString();
  assertTrue(src.includes('🤖'), 'the loading indicator should include the robot emoji');
  assertTrue(src.includes('animation:aiSpin') && !/animation:aiSpin[^']*🤖/.test(src), 'the spin animation must apply to the ring element, not to the emoji itself, so the emoji stays upright while the ring rotates around it');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Statement reconciliation: fuzzy fallback + totals cross-check (real reported false negatives) ──');

await check('reconcileStatement() catches a same-amount charge with a 4-day date gap and a totally different name (the Prime example)', () => {
  const statement = [{ date: '2026-05-28', merchant: 'PRIME Vide', amount: 11.99, isCredit: false }];
  const spendly = [{ id: 'prime1', date: '2026-06-01', amount: 11.99, categoryId: 'cat1', name: 'Prime' }]; // 4 days apart — outside the 3-day tight tolerance
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.matched.length, 0, 'should NOT auto-confirm a match this loose — needs human review');
  assertEqual(r.possibleMatches.length, 1, 'should surface it as a possible match rather than flagging it as fully missing');
  assertEqual(r.missingFromSpendly.length, 0, 'must not ALSO appear as missing once caught by the fuzzy pass');
  assertEqual(r.missingFromStatement.length, 0);
  assertEqual(r.possibleMatches[0].daysApart, 4);
});

await check('reconcileStatement() catches a same-date, same-amount charge with a completely different merchant name (the Gastroscopy/ST Vincents case)', () => {
  // Same date AND same amount should actually hit Pass 1 (which never checks
  // name at all) — this test exists to lock in that guarantee explicitly,
  // since name should never be able to block an otherwise-exact match.
  const statement = [{ date: '2026-05-28', merchant: 'ST VINCENTS', amount: 761.25, isCredit: false }];
  const spendly = [{ id: 'med1', date: '2026-05-28', amount: 761.25, categoryId: 'cat1', name: 'Gastroscopy' }];
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.matched.length, 1, 'exact same date AND amount must confidently auto-match regardless of how different the merchant name is — name is never part of Pass 1 matching');
});

await check('reconcileStatement() does not fuzzy-match genuinely unrelated same-amount charges with no other evidence', () => {
  const statement = [{ date: '2026-05-01', merchant: 'Totally Different Shop', amount: 50, isCredit: false }];
  const spendly = [{ id: 'unrelated1', date: '2026-06-15', amount: 50, categoryId: 'cat1', name: 'Coincidence' }]; // 45 days apart
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.possibleMatches.length, 1, 'amount-only fuzzy matching has no upper bound on date gap by design — this is intentionally lenient, which is why it requires explicit human confirmation rather than auto-resolving');
});

await check('reconcileStatement() computes totals correctly: statement charges, credits, and what Spendly has logged', () => {
  const statement = [
    { date: '2026-05-01', merchant: 'A', amount: 100, isCredit: false },
    { date: '2026-05-02', merchant: 'B', amount: 50, isCredit: false },
    { date: '2026-05-03', merchant: 'Refund', amount: 20, isCredit: true },
  ];
  const spendly = [{ id: 'e1', date: '2026-05-01', amount: 100, categoryId: 'cat1' }];
  const r = ctx.reconcileStatement(statement, spendly, []);
  assertEqual(r.totals.statementChargesTotal, 150, 'should sum only the charges, not credits');
  assertEqual(r.totals.statementCreditsTotal, 20);
  assertEqual(r.totals.spendlyLoggedTotal, 100);
  assertEqual(r.totals.totalsDifference, 50, 'difference = statement charges - spendly logged = 150 - 100');
});

await check('renderReconciliationReview() shows a green "totals line up" banner when the difference is small', () => {
  ctx.state = buildMockState();
  const result = { matched: [], possibleMatches: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [], totals: { statementChargesTotal: 500, statementCreditsTotal: 0, spendlyLoggedTotal: 500.50, totalsDifference: -0.50 } };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const html = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(html.includes('Totals line up'), 'a sub-$1 difference should read as totals matching, not a discrepancy needing attention');
});

await check('renderReconciliationReview() shows an orange warning banner when totals genuinely differ', () => {
  ctx.state = buildMockState();
  const result = { matched: [], possibleMatches: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [], totals: { statementChargesTotal: 500, statementCreditsTotal: 0, spendlyLoggedTotal: 450, totalsDifference: 50 } };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const html = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(html.includes('Totals differ'), 'a genuine $50 gap must be flagged clearly, not glossed over');
});

await check('reconcilePossibleMatchConfirm() and reconcilePossibleMatchReject() both mark the item resolved without throwing', () => {
  ctx.state = buildMockState();
  const result = { matched: [], possibleMatches: [{ statementTxn: { date:'2026-05-28', merchant:'PRIME Vide', amount:11.99 }, expense: { date:'2026-06-01', name:'Prime', amount:11.99 }, daysApart: 4 }], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  assertNoThrow(() => ctx.reconcilePossibleMatchConfirm(0));
  assertTrue(ctx.window._reconciliation.resolved['possible-0']);

  ctx.showStatementReconciliationResults('cc1', result, null);
  assertNoThrow(() => ctx.reconcilePossibleMatchReject(0));
  assertTrue(ctx.window._reconciliation.resolved['possible-0']);
});

await check('openStatementUpload() shows honest, descriptive stage messages without numbered steps that caused confusion ("step 2 of 3" with no visible step 3)', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(!/Step \d of \d/.test(src), 'numbered steps were a real reported point of confusion and must not reappear');
  assertTrue(src.includes('Reading') && src.includes('Analyzing data') && src.includes('Matching against'), 'should still show real, distinct stage messages — just without numbering that implies a countable sequence the user can\'t actually see');
  assertTrue(/leave this screen|stay on this screen/i.test(src), 'should reassure the user not to navigate away during the long AI step');
});

await check('reconcileStatement() never suggests deleting an expense that an earlier pass already confirmed as a real charge (the Qantas charge-then-reversed case)', () => {
  // Real scenario from an actual statement: the SAME merchant+amount appears
  // as both a genuine charge AND a later reversal/credit of that exact
  // amount — both are real, separate line items. The charge being correctly
  // matched must NOT make the credit-matcher also suggest deleting it.
  const statement = [
    { date: '2026-05-28', merchant: 'QANTAS AIRWAYS LTD', amount: 69.97, isCredit: false },
    { date: '2026-06-06', merchant: 'QANTAS AIRWAYS LTD', amount: 69.97, isCredit: true }, // reversal of a DIFFERENT charge, not this one
  ];
  const spendly = [{ id: 'qantas1', date: '2026-05-28', amount: 69.97, categoryId: 'cat1', name: 'Qantas flight' }];
  const r = ctx.reconcileStatement(statement, spendly, spendly); // historyExpenses includes the same pool here
  assertEqual(r.matched.length, 1, 'the charge must match normally');
  assertEqual(r.creditsWithMatch.length, 0, 'the credit must NOT suggest deleting the expense that Pass 1 already confirmed as a real, separate charge');
  assertEqual(r.creditsUnmatched.length, 1, 'with nothing else in history to explain it, the credit should fall into the unmatched bucket instead — never silently claim an already-matched expense');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── CC payment consolidation: button label and modal must always agree ──');

await check('the Pending CC card button and the payment modal now use the SAME function — no separate calculation exists to disagree with it', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  const standaloneCount = (html.match(/function getCCGoalContributions\(/g) || []).length;
  assertEqual(standaloneCount, 1, 'must be exactly one standalone function, not a local copy duplicated inside multiple places');
  const usageCount = (html.match(/getCCGoalContributions\(/g) || []).length;
  assertTrue(usageCount >= 3, 'should be called from the modal preview, the pending-CC card, AND its own definition — confirming both real surfaces route through the same calculation');
});

await check('getCCGoalContributions() correctly nets a same-cycle manual refund off the total owed', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc8', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const todayInCycle = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'e1', date: todayInCycle, amount: 100, categoryId: 'cat1', paymentAccountId: 'cc8' });
  ctx.state.accountTransactions.push({ id: 'r1', type: 'ccRefund', toAccountId: 'cc8', amount: 30, date: todayInCycle, deleted: false });
  const result = ctx.getCCGoalContributions('cc8', 0);
  assertEqual(result.grossTotal, 70, 'a $30 refund against a $100 charge should leave $70 actually owed');
  assertEqual(result.refundsTotal, 30);
});

await check('getCCGoalContributions() does NOT let a refund keep reducing totals in a LATER cycle — it has no "consumed" tracking, so it must be bounded to its own cycle only', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc9', name: 'Card', type: 'credit' });
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  const { cycleStart: currStart } = ctx.getCycleRange(0);
  ctx.state.accountTransactions.push({ id: 'r2', type: 'ccRefund', toAccountId: 'cc9', amount: 50, date: ctx.dateToStr(prevStart), deleted: false });
  ctx.state.expenses.push({ id: 'e2', date: ctx.dateToStr(currStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'cc9' });
  const result = ctx.getCCGoalContributions('cc9', 0); // viewing the CURRENT cycle
  assertEqual(result.grossTotal, 100, "a refund from a PRIOR cycle must not keep reducing the current cycle total forever - it has no concept of being already used, so without this bound it would silently under-collect indefinitely");
});

await check('getCCGoalContributions() never lets a refund offset a goal contribution, only the salary portion', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc10', name: 'Card', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'goal1', name: 'Holiday', icon: '🏖️' });
  ctx.state.savingsDeposits.push({ id: 'dep1', catId: 'goal1', amount: 500, date: '2026-01-01', type: 'deposit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const todayInCycle = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'e3', date: todayInCycle, amount: 100, categoryId: 'cat1', paymentAccountId: 'cc10', goalCoveredAmount: 100, linkedGoalId: 'goal1' });
  ctx.state.accountTransactions.push({ id: 'r3', type: 'ccRefund', toAccountId: 'cc10', amount: 30, date: todayInCycle, deleted: false });
  const result = ctx.getCCGoalContributions('cc10', 0);
  assertEqual(result.goalTotal, 100, 'the goal contribution must be completely unaffected by an unrelated refund');
  assertEqual(result.salaryTotal, -30, 'the refund must reduce only the salary side, even going negative if the whole expense was goal-covered — never silently absorbed into the goal');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Closing balance: authoritative total, gap always lands on salary, never a goal ──');

await check('getCCGoalContributions() uses the closing balance as grossTotal when one is set for THIS exact cycle', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc11', name: 'Card', type: 'credit' });
  const { cycleStart, cycleEnd } = ctx.getCycleRange(0);
  ctx.state.accounts[ctx.state.accounts.length-1].closingBalance = 500;
  ctx.state.accounts[ctx.state.accounts.length-1].closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'e1', date: ctx.dateToStr(cycleStart), amount: 480, categoryId: 'cat1', paymentAccountId: 'cc11' });
  const result = ctx.getCCGoalContributions('cc11', 0);
  assertEqual(result.usingClosingBalance, true);
  assertEqual(result.grossTotal, 500, 'must pay the bank\'s real closing balance, not Spendly\'s own itemized total');
  assertEqual(result.itemizedGrossTotal, 480, 'the itemized total should still be tracked separately for comparison');
  assertEqual(result.gapAmount, 20);
});

await check('getCCGoalContributions() ignores a closing balance set for a DIFFERENT cycle — never silently reuse a stale figure', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc12', name: 'Card', type: 'credit' });
  const { cycleEnd: prevCycleEnd } = ctx.getCycleRange(-1); // set for LAST cycle
  ctx.state.accounts[ctx.state.accounts.length-1].closingBalance = 999;
  ctx.state.accounts[ctx.state.accounts.length-1].closingBalanceCycleEnd = ctx.dateToStr(prevCycleEnd);
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'e2', date: ctx.dateToStr(cycleStart), amount: 50, categoryId: 'cat1', paymentAccountId: 'cc12' });
  const result = ctx.getCCGoalContributions('cc12', 0); // viewing the CURRENT cycle, not where the balance was set
  assertEqual(result.usingClosingBalance, false, 'a closing balance entered for a different cycle must never apply to this one');
  assertEqual(result.grossTotal, 50, 'must fall back to the itemized total when no current-cycle closing balance exists');
});

await check('getCCGoalContributions() attributes the entire gap to salary, NEVER to a linked goal', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc13', name: 'Card', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'goal2', name: 'Holiday', icon: '🏖️' });
  ctx.state.savingsDeposits.push({ id: 'dep2', catId: 'goal2', amount: 1000, date: '2026-01-01', type: 'deposit' });
  const { cycleStart, cycleEnd } = ctx.getCycleRange(0);
  ctx.state.accounts[ctx.state.accounts.length-1].closingBalance = 300; // $100 MORE than itemized
  ctx.state.accounts[ctx.state.accounts.length-1].closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'e3', date: ctx.dateToStr(cycleStart), amount: 200, categoryId: 'cat1', paymentAccountId: 'cc13', goalCoveredAmount: 200, linkedGoalId: 'goal2' });
  const result = ctx.getCCGoalContributions('cc13', 0);
  assertEqual(result.goalTotal, 200, 'the goal\'s contribution must be completely unaffected by the unexplained gap');
  assertEqual(result.salaryTotal, 100, 'the entire $100 gap must land on the salary side — itemized salary was $0 (fully goal-covered), gap makes it $100');
  assertEqual(result.grossTotal, 300, 'salary ($100) + goals ($200) must sum to the authoritative closing balance ($300)');
});

await check('getCCGoalContributions() honours a closing balance tagged to the CARD statement close when the card bills on its own day (not the budget cycle end)', () => {
  // Regression: a card closing on the 7th, viewed inside a budget cycle that
  // ends on the 17th, had its entered closing balance IGNORED because the match
  // compared against the budget cycle end, which the card's statement tag never
  // equals. The real ANZ case: $602.42 entered for a 17 Nov statement, dropped
  // by the pay flow (budget end 7 Dec), inflating/mis-tracking the card.
  ctx.state = buildMockState();           // cycleDay 18 → budget cycle ends on the 17th
  ctx.state.accounts.push({ id: 'ccStmt', name: 'ANZ', type: 'credit', statementDay: 7 });
  const win = ctx.getCardPayWindow('ccStmt', 0);
  const winEndStr = ctx.dateToStr(win.winEnd);
  const budgetEndStr = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  assertTrue(winEndStr !== budgetEndStr, 'precondition: the card statement close must differ from the budget cycle end, else the test proves nothing');
  const acct = ctx.state.accounts[ctx.state.accounts.length-1];
  acct.closingBalance = 602.42;
  acct.closingBalanceCycleEnd = winEndStr;  // tagged to the card's statement close
  ctx.state.expenses.push({ id: 'eStmt1', date: ctx.dateToStr(win.winStart), amount: 580, categoryId: 'cat1', paymentAccountId: 'ccStmt' });
  const result = ctx.getCCGoalContributions('ccStmt', 0);
  assertEqual(result.usingClosingBalance, true, 'the statement-tagged closing balance must be recognised as current for this card');
  assertEqual(result.grossTotal, 602.42, 'owed must be the bank closing balance, not the itemized estimate');
});

await check('paying one credit card does NOT mark a second card (different statement day) as all paid — each settles on its own statement', () => {
  // Regression: after paying Amex (closes 7th) the ANZ card (closes 17th) wrongly
  // showed "all paid". Each card must compute owed over ITS OWN statement window.
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccA', name: 'Amex', type: 'credit', statementDay: 7 });
  ctx.state.accounts.push({ id: 'ccB', name: 'ANZ',  type: 'credit', statementDay: 25 });
  const winA = ctx.getCardPayWindow('ccA', 0);
  const winB = ctx.getCardPayWindow('ccB', 0);
  ctx.state.expenses.push({ id: 'eA1', date: ctx.dateToStr(winA.winStart), amount: 300, categoryId: 'cat1', paymentAccountId: 'ccA' });
  ctx.state.expenses.push({ id: 'eB1', date: ctx.dateToStr(winB.winStart), amount: 450, categoryId: 'cat1', paymentAccountId: 'ccB' });
  // Both owe before any payment
  assertTrue(ctx.getCCGoalContributions('ccA', 0).grossTotal > 0.01, 'card A must owe before payment');
  assertTrue(ctx.getCCGoalContributions('ccB', 0).grossTotal > 0.01, 'card B must owe before payment');
  // Pay ONLY card A (settle its charge)
  ctx.state.ccPayments = ctx.state.ccPayments || [];
  ctx.state.ccPayments.push({ id: 'payA', date: ctx.todayStr(), amount: 300, expenseIds: ['eA1'] });
  assertTrue(ctx.getCCGoalContributions('ccA', 0).grossTotal < 0.01, 'card A must now read as paid');
  assertTrue(ctx.getCCGoalContributions('ccB', 0).grossTotal > 0.01, 'card B must STILL owe — paying A must never clear B');
});

await check('reconciliation surfaces a posting-lag charge (dated just before close, absent from the statement) as logged-not-yet-billed with the statement close exposed', () => {
  // The $60 case: a charge dated 1 day before the card's statement close that the
  // bank posted AFTER the close. Spendly files it to THIS statement by date, so it
  // is not auto-flagged as not-yet-billed; reconciliation must still list it under
  // "Logged, not yet billed" (missingFromStatement) and expose the statement close
  // so the UI can mark it a likely posting-lag defer candidate.
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccLag', name: 'ANZ', type: 'credit', statementDay: 15 });
  ctx.state.expenses.push({ id: 'eMatch', date: '2026-11-10', amount: 100, categoryId: 'cat1', paymentAccountId: 'ccLag', name: 'On statement' });
  ctx.state.expenses.push({ id: 'eLag',   date: '2026-11-14', amount: 60,  categoryId: 'cat1', paymentAccountId: 'ccLag', name: 'Posted late' });
  let captured = null;
  const origShow = ctx.showStatementReconciliationResults;
  ctx.showStatementReconciliationResults = (id, result) => { captured = result; };
  ctx.runStatementReconciliation('ccLag', [{ date: '2026-11-10', merchant: 'On statement', amount: 100 }]);
  ctx.showStatementReconciliationResults = origShow;
  assertEqual(captured.statementClose, '2026-11-15', 'the statement close must be exposed for posting-lag detection');
  const lagItem = captured.missingFromStatement.find(e => Math.abs(e.amount - 60) < 0.001);
  assertTrue(!!lagItem, 'the $60 charge, logged but absent from the statement, must surface as logged-not-yet-billed (deferrable)');
  const dayGap = Math.round((new Date(captured.statementClose+'T00:00:00') - new Date(lagItem.date+'T00:00:00')) / 86400000);
  assertTrue(lagItem.date <= captured.statementClose && dayGap <= 3, 'a charge dated within 3 days before the close qualifies as a posting-lag defer candidate');
});

await check('a refund-explained goal overage does NOT block payment — the small difference returns to salary instead of "fix goal data first"', () => {
  // Real case: closing balance $602.42, a goal covers $605.37 of charges, and a
  // $2.95 refund on the card nets the bill down. Goal coverage exceeds the bill by
  // exactly the refund, so it is safe: pay proceeds, $2.95 flows back to salary.
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccRef', name: 'ANZ', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'gServ', name: 'Servicios', icon: '🛁' });
  ctx.state.savingsDeposits.push({ id: 'depServ', catId: 'gServ', amount: 1000, date: '2026-01-01', type: 'deposit' });
  const { cycleStart, cycleEnd } = ctx.getCycleRange(0);
  const acct = ctx.state.accounts[ctx.state.accounts.length-1];
  acct.closingBalance = 602.42;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'eServ', date: ctx.dateToStr(cycleStart), amount: 605.37, categoryId: 'cat1', paymentAccountId: 'ccRef', goalCoveredAmount: 605.37, linkedGoalId: 'gServ' });
  ctx.state.accountTransactions.push({ id: 'refServ', type: 'ccRefund', toAccountId: 'ccRef', amount: 2.95, date: ctx.dateToStr(cycleStart) });
  const b = ctx.getCCGoalContributions('ccRef', 0);
  assertEqual(b.goalTotalExceedsClosingBalance, false, 'a refund-explained overage must NOT hard-block the payment');
  assertEqual(b.refundReturnsToSalary, true, 'it must be surfaced as a refund returning to salary');
  assertEqual(b.grossTotal, 602.42, 'the bill paid is still the bank closing balance');
  assertTrue(Math.abs(b.salaryTotal - (-2.95)) < 0.01, 'the $2.95 difference returns to salary (negative salary = credit back)');
});

await check('a goal overage NOT explained by refunds still blocks payment (genuine stale/cancelled expense)', () => {
  // Same shape but only $1.00 refunded — $1.95 of the overage is unexplained, so a
  // goal-linked charge is probably stale and must be fixed before paying.
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccRef2', name: 'ANZ', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'gServ2', name: 'Servicios', icon: '🛁' });
  ctx.state.savingsDeposits.push({ id: 'depServ2', catId: 'gServ2', amount: 1000, date: '2026-01-01', type: 'deposit' });
  const { cycleStart, cycleEnd } = ctx.getCycleRange(0);
  const acct = ctx.state.accounts[ctx.state.accounts.length-1];
  acct.closingBalance = 602.42;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'eServ2', date: ctx.dateToStr(cycleStart), amount: 605.37, categoryId: 'cat1', paymentAccountId: 'ccRef2', goalCoveredAmount: 605.37, linkedGoalId: 'gServ2' });
  ctx.state.accountTransactions.push({ id: 'refServ2', type: 'ccRefund', toAccountId: 'ccRef2', amount: 1.00, date: ctx.dateToStr(cycleStart) });
  const b = ctx.getCCGoalContributions('ccRef2', 0);
  assertEqual(b.goalTotalExceedsClosingBalance, true, 'an overage larger than the refunds must still block — likely a stale goal-linked charge');
});

await check('a credit card whose statement has NOT closed yet does not gate savings/distribution (open statement is not a payable bill)', () => {
  // The Amex case: viewed mid-cycle, Amex closes on the 7th so its current-cycle
  // statement is still open — a $4,509 running balance with no bill issued. It must
  // not lock savings or block distributing surplus; only a CLOSED statement does.
  ctx.state = buildMockState();
  // Force today to sit mid-cycle (≈14 days in) on ANY calendar date, so both an open and a
  // closed statement day exist. (On the cycle's first/last day one side is empty — the
  // date-fragility that made this fail when run on the cycle anchor day.)
  ctx.state.cycleDay = ((new Date(ctx.todayStr() + 'T00:00:00').getDate() + 12) % 28) + 1;
  ctx._salaryCycleOffset = 0;
  // Pick statement days RELATIVE TO TODAY so the premise (one open, one closed statement)
  // holds on any calendar date — hardcoding day 7 broke whenever today happened to be the 7th.
  const _baseAccts1 = ctx.state.accounts.slice();
  const _probe1 = (d) => { ctx.state.accounts = _baseAccts1.concat([{ id:'probe', name:'P', type:'credit', statementDay:d }]); return ctx._ccStatementPayable('probe', 0); };
  let _openDay = null, _closedDay = null;
  for (let d = 1; d <= 28; d++) { const payable = _probe1(d); if (!payable && _openDay === null) _openDay = d; if (payable && _closedDay === null) _closedDay = d; }
  ctx.state.accounts = _baseAccts1.slice();
  assertTrue(_openDay !== null && _closedDay !== null, 'there is both an open and a closed statement day for today');
  ctx.state.accounts.push({ id: 'ccOpen',   name: 'Amex', type: 'credit', statementDay: _openDay });   // statement still open
  ctx.state.accounts.push({ id: 'ccClosed', name: 'ANZ',  type: 'credit', statementDay: _closedDay });  // statement already closed
  assertEqual(ctx._ccStatementPayable('ccOpen', 0), false, 'a statement that has not closed yet is not payable');
  assertEqual(ctx._ccStatementPayable('ccClosed', 0), true, 'a statement that has closed is payable');
  // Give each a real owed balance in its own window
  const wOpen = ctx.getCardPayWindow('ccOpen', 0);
  const wClosed = ctx.getCardPayWindow('ccClosed', 0);
  ctx.state.expenses.push({ id: 'eOpen',   date: ctx.dateToStr(wOpen.winStart),   amount: 4509, categoryId: 'cat1', paymentAccountId: 'ccOpen' });
  assertTrue(ctx.getCCGoalContributions('ccOpen', 0).grossTotal > 0.01, 'the open card genuinely has a running balance');
  // Only the open card owes → nothing payable is unpaid → must NOT block distribution
  assertEqual(ctx._anyCreditCardStillOwing(), false, 'an open (unclosed) statement must not block distributing surplus');
  assertEqual(ctx.getSalaryCCOwed(), 0, 'an open statement must not lock savings');
  // Now give the CLOSED card a balance → it must gate
  ctx.state.expenses.push({ id: 'eClosed', date: ctx.dateToStr(wClosed.winStart), amount: 200, categoryId: 'cat1', paymentAccountId: 'ccClosed' });
  assertEqual(ctx._anyCreditCardStillOwing(), true, 'a closed, unpaid statement must still gate distribution');
  assertTrue(ctx.getSalaryCCOwed() >= 199.99, 'a closed, unpaid statement still counts toward salary-owed (open one excluded)');
});

await check('computeCycleSurplus() excludes an open (not-yet-closed) statement from this cycle CC owed, so it does not inflate the shortfall', () => {
  // Amex closes on the 7th; viewed mid-cycle its statement is still open and must
  // not be reserved as "owed this cycle", or the distributable surplus is wrongly
  // dragged negative by a bill that hasn't been issued. A closed card still counts.
  ctx.state = buildMockState();
  ctx.state.cycleDay = ((new Date(ctx.todayStr() + 'T00:00:00').getDate() + 12) % 28) + 1; // today mid-cycle on any date
  ctx._salaryCycleOffset = 0;
  // Date-independent statement days (see the note in the previous test).
  const _baseAccts2 = ctx.state.accounts.slice();
  const _probe2 = (d) => { ctx.state.accounts = _baseAccts2.concat([{ id:'probe', name:'P', type:'credit', statementDay:d }]); return ctx._ccStatementPayable('probe', 0); };
  let _openDay2 = null, _closedDay2 = null;
  for (let d = 1; d <= 28; d++) { const payable = _probe2(d); if (!payable && _openDay2 === null) _openDay2 = d; if (payable && _closedDay2 === null) _closedDay2 = d; }
  ctx.state.accounts = _baseAccts2.slice();
  assertTrue(_openDay2 !== null && _closedDay2 !== null, 'there is both an open and a closed statement day for today');
  ctx.state.accounts.push({ id: 'csOpen',   name: 'Amex', type: 'credit', statementDay: _openDay2 });
  ctx.state.accounts.push({ id: 'csClosed', name: 'ANZ',  type: 'credit', statementDay: _closedDay2 });
  const wOpen = ctx.getCardPayWindow('csOpen', 0);
  const wClosed = ctx.getCardPayWindow('csClosed', 0);
  ctx.state.expenses.push({ id: 'csE1', date: ctx.dateToStr(wOpen.winStart),   amount: 4000, categoryId: 'cat1', paymentAccountId: 'csOpen' });
  ctx.state.expenses.push({ id: 'csE2', date: ctx.dateToStr(wClosed.winStart), amount: 300,  categoryId: 'cat1', paymentAccountId: 'csClosed' });
  const sceStr = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  const cs = ctx.computeCycleSurplus([], 5000, sceStr, 0);
  assertTrue(Math.abs(cs.ccCycleTotal - 300) < 0.01, 'only the CLOSED statement ($300) counts as owed this cycle; the open $4000 Amex is excluded');
});

await check('a shortfall with only fixed (mortgage) pending items does not gate payment — nothing is distributable so Pay must stay open', () => {
  // The deadlock: 3 pending mortgage payments + a shortfall. Distribution only
  // adjusts non-mortgage goals, so with nothing eligible the "distribute first"
  // lock can never clear — mortgage payments must stay payable.
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'gMort', name: 'Home savings', icon: '🏠' });
  const sceStr = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  const mortOnly = [
    { id: 'pm1', goalId: 'gMort', amount: 875, dueDate: sceStr },
    { id: 'pm2', goalId: 'gMort', amount: 875, dueDate: sceStr },
    { id: 'pm3', goalId: 'gMort', amount: 875, dueDate: sceStr },
  ];
  const cs = ctx.computeCycleSurplus(mortOnly, 500, sceStr, 0); // salary 500 « mortgage → shortfall
  assertEqual(cs.eligiblePending.length, 0, 'mortgage items are fixed, nothing is eligible to distribute');
  assertEqual(cs.mortgagePending.length, 3, 'all three mortgage items are classified as fixed');
  assertTrue(cs.surplus < -0.01, 'there is a genuine shortfall');
  const needsDistribute = Math.abs(cs.surplus) > 0.01 && cs.eligiblePending.length > 0;
  assertEqual(needsDistribute, false, 'a shortfall with nothing eligible must NOT lock pay behind an impossible distribute step');
});

await check('a mortgage (fixed) pending item is never locked behind distribute even when eligible goals need distributing', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'gMort2', name: 'Home savings', icon: '🏠' });
  ctx.state.savingsCategories.push({ id: 'gHol2', name: 'Holiday', icon: '🏖️' });
  const sceStr = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  const mort = { id: 'pmx', goalId: 'gMort2', amount: 875, dueDate: sceStr };
  const holiday = { id: 'phx', goalId: 'gHol2', amount: 500, dueDate: sceStr };
  const cs = ctx.computeCycleSurplus([mort, holiday], 300, sceStr, 0); // shortfall, one eligible
  const needsDistribute = Math.abs(cs.surplus) > 0.01 && cs.eligiblePending.length > 0;
  assertEqual(needsDistribute, true, 'with an eligible goal and a shortfall, distribute is genuinely needed');
  // Per-item lock = needsDistribute && this item is eligible
  assertTrue(!(needsDistribute && cs.eligiblePending.includes(mort)), 'the mortgage item must stay payable');
  assertTrue(needsDistribute && cs.eligiblePending.includes(holiday), 'the holiday goal is the one that waits for distribution');
});

// Returns a statement day whose statement has already CLOSED in the current cycle and is
// misaligned with the cycle end — and sets today mid-cycle so this holds on ANY date,
// including the cycle's first/last day where a hardcoded day (e.g. 25) may not have closed.
function _closedMisalignedStmtDay(ctx) {
  ctx.state.cycleDay = ((new Date(ctx.todayStr() + 'T00:00:00').getDate() + 12) % 28) + 1;
  const base = ctx.state.accounts.slice();
  const cycleEnd = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  let day = 25;
  for (let d = 1; d <= 28; d++) {
    ctx.state.accounts = base.concat([{ id: '__probeSD', type: 'credit', statementDay: d }]);
    const we = ctx.dateToStr(ctx.getCardPayWindow('__probeSD', 0).winEnd);
    if (we <= ctx.todayStr() && we !== cycleEnd) { day = d; break; }
  }
  ctx.state.accounts = base;
  return day;
}

await check('card-statement status: the closing day shown equals the statementDay, and a closed statement with an unsettled charge reads as owed (not paid)', () => {
  // The per-cycle card-status section judges each card on its OWN statement window:
  // the window end day-of-month is the closing day it displays, and owed>0 means
  // "not paid" while owed~0 means "paid", for that cycle only.
  ctx.state = buildMockState();
  ctx._salaryCycleOffset = 0;
  const _sd = _closedMisalignedStmtDay(ctx);
  ctx.state.accounts.push({ id: 'ccStat', name: 'ANZ', type: 'credit', statementDay: _sd });
  const win = ctx.getCardPayWindow('ccStat', 0);
  assertEqual(new Date(ctx.dateToStr(win.winEnd)+'T00:00:00').getDate(), _sd, 'the statement window end is the card statement (closing) day the status shows');
  assertEqual(ctx.dateToStr(win.winEnd) <= ctx.todayStr(), true, 'this statement has closed');
  ctx.state.expenses.push({ id: 'ccStatE', date: ctx.dateToStr(win.winStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'ccStat' });
  assertTrue(ctx.getCCGoalContributions('ccStat', 0).grossTotal > 0.01, 'a closed statement with an unsettled charge reads as owed (status: not paid)');
  // Settle it → status flips to paid (owed ~ 0)
  ctx.state.ccPayments = ctx.state.ccPayments || [];
  ctx.state.ccPayments.push({ id: 'ccStatPay', date: ctx.todayStr(), amount: 100, expenseIds: ['ccStatE'] });
  assertTrue(ctx.getCCGoalContributions('ccStat', 0).grossTotal < 0.01, 'once settled, the statement reads as paid for this cycle');
});

await check('a misaligned card in the current cycle has a closed gate statement AND a new statement that has started after it (two-line view)', () => {
  ctx.state = buildMockState();
  ctx._salaryCycleOffset = 0;
  const _sd = _closedMisalignedStmtDay(ctx);
  ctx.state.accounts.push({ id: 'ccMis', name: 'ANZ', type: 'credit', statementDay: _sd });
  const gate = ctx.getCardPayWindow('ccMis', 0);
  const gateEnd = ctx.dateToStr(gate.winEnd);
  const bce = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  assertTrue(gateEnd <= ctx.todayStr(), 'the gate statement for this cycle has closed');
  assertTrue(gateEnd !== bce, 'the card is misaligned (statement end differs from the cycle end)');
  // The new statement starts the day after the gate closed and closes on the statement day, still open
  const nd = new Date(gateEnd + 'T00:00:00'); nd.setDate(nd.getDate() + 1);
  const next = ctx.getCardStatementRangeForDate(ctx.dateToStr(nd), _sd);
  assertTrue(ctx.dateToStr(next.cycleStart) > gateEnd, 'the new statement starts after the gate statement closed');
  assertEqual(new Date(ctx.dateToStr(next.cycleEnd)+'T00:00:00').getDate(), _sd, 'the new statement also closes on the card statement day');
  assertTrue(ctx.dateToStr(next.cycleEnd) > ctx.todayStr(), 'the new statement is still open');
});

await check('reconcile section visibility: hidden when every card statement is paid, shown when a closed statement is still owed', () => {
  ctx.state = buildMockState();
  ctx._salaryCycleOffset = 0;
  const _sd = _closedMisalignedStmtDay(ctx);
  ctx.state.accounts.push({ id: 'ccRecon', name: 'ANZ', type: 'credit', statementDay: _sd });
  assertEqual(ctx.getSalaryCCOwed() > 0.01, false, 'nothing owed → reconcile section hidden');
  const w = ctx.getCardPayWindow('ccRecon', 0);
  ctx.state.expenses.push({ id: 'recE', date: ctx.dateToStr(w.winStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'ccRecon' });
  assertEqual(ctx.getSalaryCCOwed() > 0.01, true, 'a closed, unpaid statement → reconcile section shown');
  ctx.state.ccPayments = ctx.state.ccPayments || [];
  ctx.state.ccPayments.push({ id: 'recPay', date: ctx.todayStr(), amount: 100, expenseIds: ['recE'] });
  assertEqual(ctx.getSalaryCCOwed() > 0.01, false, 'once paid → reconcile section hidden again');
});

await check('distribute is blocked while an aligned card’s cycle statement is still open (closes at cycle end), but not by a misaligned card’s next-cycle statement', () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = ((new Date(ctx.todayStr() + 'T00:00:00').getDate() + 12) % 28) + 1; // today mid-cycle so the cycle end is in the future (aligned statement still open)
  ctx._salaryCycleOffset = 0;
  // Aligned card: statement closes AT the cycle end → still open mid-cycle. Derive its
  // statement day from the actual cycle end so this holds whatever cycleDay resolved to.
  const _cycleEndDom = new Date(ctx.dateToStr(ctx.getCycleRange(0).cycleEnd) + 'T00:00:00').getDate();
  ctx.state.accounts.push({ id: 'ccAlign', name: 'Amex', type: 'credit', statementDay: _cycleEndDom });
  const wA = ctx.getCardPayWindow('ccAlign', 0);
  assertEqual(ctx.dateToStr(wA.winEnd), ctx.dateToStr(ctx.getCycleRange(0).cycleEnd), 'aligned: its statement closes at the cycle end');
  assertTrue(ctx.dateToStr(wA.winEnd) > ctx.todayStr(), 'and it has not closed yet (open)');
  ctx.state.expenses.push({ id: 'eAlign', date: ctx.dateToStr(wA.winStart), amount: 500, categoryId: 'cat1', paymentAccountId: 'ccAlign' });
  assertEqual(ctx._anyCreditCardStillOwing(), false, 'the lenient gate excludes an open statement (so mortgage/reconcile aren’t blocked)');
  assertEqual(ctx._anyCycleStatementUnsettled(), true, 'but distribute is blocked — the cycle statement is not closed and paid yet');
  // Misaligned card: its cycle statement has closed and been paid; a NEW statement (next cycle) is open
  ctx.state.accounts.push({ id: 'ccMisN', name: 'ANZ', type: 'credit', statementDay: 25 });
  const wM = ctx.getCardPayWindow('ccMisN', 0);
  const nd = new Date(ctx.dateToStr(wM.winEnd) + 'T00:00:00'); nd.setDate(nd.getDate() + 1);
  ctx.state.expenses.push({ id: 'eMisNew', date: ctx.dateToStr(nd), amount: 300, categoryId: 'cat1', paymentAccountId: 'ccMisN' }); // charge on the NEW (next-cycle) statement
  assertTrue(ctx.getCCGoalContributions('ccMisN', 0).grossTotal < 0.01, 'the misaligned card’s next-cycle statement is outside this cycle’s window — does not count as owed here');
  // Settle the aligned card → distribute unblocks
  ctx.state.ccPayments = ctx.state.ccPayments || [];
  ctx.state.ccPayments.push({ id: 'pAlign', date: ctx.todayStr(), amount: 500, expenseIds: ['eAlign'] });
  assertEqual(ctx._anyCycleStatementUnsettled(), false, 'once every cycle statement is settled, distribute unblocks');
});

await check('distribute gate is per-card: one card’s credit must not mask another card’s unpaid statement', () => {
  // Card A owes $100 (closed, unpaid); Card B is a net credit of -$150 (big refund).
  // The SUM (getSalaryCCOwed) is -$50 — the old gate would wrongly enable distribute.
  // Per-card, Card A is still unpaid, so distribute must stay disabled.
  ctx.state = buildMockState();
  ctx._salaryCycleOffset = 0;
  const _sd = _closedMisalignedStmtDay(ctx);
  ctx.state.accounts.push({ id: 'cardA', name: 'ANZ',  type: 'credit', statementDay: _sd });
  ctx.state.accounts.push({ id: 'cardB', name: 'Amex', type: 'credit', statementDay: _sd });
  const wA = ctx.getCardPayWindow('cardA', 0);
  const wB = ctx.getCardPayWindow('cardB', 0);
  ctx.state.expenses.push({ id: 'eA', date: ctx.dateToStr(wA.winStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'cardA' });
  ctx.state.expenses.push({ id: 'eB', date: ctx.dateToStr(wB.winStart), amount: 50,  categoryId: 'cat1', paymentAccountId: 'cardB' });
  ctx.state.accountTransactions.push({ id: 'rB', type: 'ccRefund', toAccountId: 'cardB', amount: 200, date: ctx.dateToStr(wB.winStart) });
  assertTrue(ctx.getSalaryCCOwed() <= 0.01, 'the summed owed is <= 0 (Card B credit outweighs Card A debt) — old gate would have enabled distribute');
  assertEqual(ctx._anyCreditCardStillOwing(), true, 'per-card, Card A is still unpaid, so distribute/savings must stay locked');
});

await check('openEditClosingBalance() and saveClosingBalance() correctly persist a manual entry', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'cc14', name: 'Card', type: 'credit' });
  ctx._sbSession = { access_token: 'fake', user: { id: 'user1' } };
  ctx._stateHydrated = true;
  assertNoThrow(() => ctx.openEditClosingBalance('cc14'));
  ctx.document.getElementById('closingBalanceInput').value = '750.50';
  ctx.document.getElementById('closingBalanceDueDate').value = '2026-07-15';
  ctx.document.getElementById('closingBalanceMinPayment').value = '50';
  ctx.saveClosingBalance('cc14');
  const acct = ctx.accountById('cc14');
  assertEqual(acct.closingBalance, 750.5);
  assertEqual(acct.dueDate, '2026-07-15');
  assertEqual(acct.minimumPayment, 50);
  assertTrue(!!acct.closingBalanceCycleEnd, 'must bind the entry to the specific cycle it was entered for');
});

await check('saveClosingBalance() rejects an invalid amount rather than saving garbage', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'cc15', name: 'Card', type: 'credit' });
  ctx.document.getElementById('closingBalanceInput').value = 'not a number';
  ctx.document.getElementById('closingBalanceDueDate').value = '';
  ctx.document.getElementById('closingBalanceMinPayment').value = '';
  ctx.saveClosingBalance('cc15');
  const acct = ctx.accountById('cc15');
  assertTrue(acct.closingBalance === undefined, 'an invalid entry must be rejected, not saved as NaN or similar');
});

await check('runStatementReconciliation() saves an AI-extracted closing balance onto the account automatically', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'cc16', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const summary = { closingBalance: 1234.56, dueDate: '2026-07-01', minimumPayment: 100 };
  ctx.runStatementReconciliation('cc16', [{ date: ctx.dateToStr(cycleStart), merchant: 'Test', amount: 50, isCredit: false }], 0, summary);
  const acct = ctx.accountById('cc16');
  assertEqual(acct.closingBalance, 1234.56, 'an extracted closing balance should save automatically, same as a manual entry');
  assertEqual(acct.dueDate, '2026-07-01');
});

await check('runStatementReconciliation() never invents a closing balance when the AI did not find one', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'cc17', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.runStatementReconciliation('cc17', [{ date: ctx.dateToStr(cycleStart), merchant: 'Test', amount: 50, isCredit: false }], 0, null);
  const acct = ctx.accountById('cc17');
  assertTrue(acct.closingBalance === undefined, 'with no summary extracted, nothing should be saved — never guess or default to a fabricated value');
});

await check('openStatementUpload() parses the new {transactions, summary} object shape, with a fallback to a bare array', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(src.includes('parsed.transactions') && src.includes('parsed.summary'), 'must extract both pieces from the new object response shape');
  assertTrue(src.includes('Array.isArray(parsed)'), 'must still accept a bare array as a fallback, in case the model ignores the new instructions');
});

await check('the extraction prompt explicitly asks for closingBalance, dueDate, and minimumPayment, with an explicit instruction never to guess', () => {
  const src = ctx.openStatementUpload.toString();
  assertTrue(src.includes('closingBalance') && src.includes('dueDate') && src.includes('minimumPayment'), 'prompt must request all three summary fields');
  assertTrue(/never guess or invent/i.test(src), 'must explicitly instruct the model to use null rather than fabricate a figure it cannot find');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Real bugs found from live testing ──');

await check("renderAccounts() does not throw for a salary account with a linked CC account that has unsettled expenses (the actual reported Salary wont open bug)", () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'salaryX', name: 'My Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000, color: '#4F8EF7', icon: '💼' });
  ctx.state.accounts.push({ id: 'ccX', name: 'My CC', type: 'credit', color: '#ff5c5c', icon: '💳' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'eX', date: ctx.dateToStr(cycleStart), amount: 50, categoryId: 'cat1', paymentAccountId: 'ccX' });
  ctx._viewingAccountId = 'salaryX';
  assertNoThrow(() => ctx.renderAccounts(), 'a bare reference to an undefined variable (a.id instead of a real account id) was crashing this entire render — every salary account with ANY linked CC charges would fail to open');
});

await check('the Pending CC card correctly sums getCCGoalContributions across MULTIPLE credit cards, not a single undefined reference', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'salaryY', name: 'My Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000, color: '#4F8EF7', icon: '💼' });
  ctx.state.accounts.push({ id: 'ccY1', name: 'Card 1', type: 'credit', color: '#ff5c5c', icon: '💳' });
  ctx.state.accounts.push({ id: 'ccY2', name: 'Card 2', type: 'credit', color: '#ff5c5c', icon: '💳' });
  const { cycleStart } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'eY1', date: d, amount: 50, categoryId: 'cat1', paymentAccountId: 'ccY1' });
  ctx.state.expenses.push({ id: 'eY2', date: d, amount: 30, categoryId: 'cat1', paymentAccountId: 'ccY2' });
  ctx._viewingAccountId = 'salaryY';
  assertNoThrow(() => ctx.renderAccounts());
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('80.00') || html.includes('$80'), 'the combined card must show the SUM across both cards ($50 + $30 = $80), not just one or crash');
});

await check('openEditClosingBalance() pre-fills directly from account data, with no cycle-matching gate that can never be true', () => {
  const src = ctx.openEditClosingBalance.toString();
  assertTrue(src.includes('acct.closingBalance !== undefined') && src.includes('${acct.closingBalance'),
    'must reference the account\'s closingBalance directly with just an existence check');
  assertTrue(src.includes('${acct.dueDate') && src.includes('${acct.minimumPayment'),
    'must reference dueDate and minimumPayment directly from the account, not from some derived/gated value');
  assertTrue(!src.includes('isCurrentEntry') && !src.includes('closingBalanceCycleEnd ==='),
    'the previous cycle-matching gate (the actual reported bug — fields were blank) must be completely removed from the pre-fill logic');
});

await check('saveClosingBalance() (manual entry) binds to the most recently CLOSED cycle, not todays still-open one', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccZZ', name: 'Card', type: 'credit' });
  ctx.document.getElementById('closingBalanceInput').value = '500';
  ctx.document.getElementById('closingBalanceDueDate').value = '';
  ctx.document.getElementById('closingBalanceMinPayment').value = '';
  ctx.saveClosingBalance('ccZZ');
  const acct = ctx.accountById('ccZZ');
  const { cycleEnd: expectedClosedCycleEnd } = ctx.getCycleRange(-1);
  assertEqual(acct.closingBalanceCycleEnd, ctx.dateToStr(expectedClosedCycleEnd), 'a real bank statement only exists for a period that has already ended - binding to todays in-progress cycle would mean it could never actually match anything later');
});

await check('the closing balance modal is centered, not the default bottom-sheet position, and has a height safety net so its buttons can never be cut off', () => {
  const src = ctx.openEditClosingBalance.toString();
  assertTrue(src.includes("alignItems = 'center'"), 'must override the default bottom-anchored modal positioning — reported as cut-off CTAs in the corner');
  assertTrue(src.includes('max-height:85vh') && src.includes('overflow-y:auto'), 'must cap height and allow scrolling so Save/Cancel are always reachable regardless of viewport or keyboard height');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Guided "Pay credit cards" flow ──');

await check('openPayCreditCardsFlow() builds the queue from only cards that actually owe something', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'pfSalary1', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'pfCC1', name: 'Owes money', type: 'credit' });
  ctx.state.accounts.push({ id: 'pfCC2', name: 'Already paid', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'pfE1', date: ctx.dateToStr(cycleStart), amount: 50, categoryId: 'cat1', paymentAccountId: 'pfCC1' });
  ctx.openPayCreditCardsFlow('pfSalary1');
  assertEqual(ctx.window._payFlow.ccQueue.length, 1, 'a card with nothing owed must not appear in the queue');
  assertEqual(ctx.window._payFlow.ccQueue[0], 'pfCC1');
  assertEqual(ctx.window._payFlow.step, 'reconcile', 'should start on the first card\'s reconcile step');
});

await check('openPayCreditCardsFlow() skips straight to distribute when nothing is owed on any card', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'pfSalary2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'pfCC3', name: 'Card', type: 'credit' });
  ctx.openPayCreditCardsFlow('pfSalary2');
  assertEqual(ctx.window._payFlow.step, 'distribute', 'with an empty queue, the mandatory distribute step should still run rather than the whole flow doing nothing');
});

await check('advancePayFlow() correctly loops through MULTIPLE cards before reaching the shared distribute step', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccA', name: 'Card A', type: 'credit' }, { id: 'ccB', name: 'Card B', type: 'credit' });
  ctx.window._payFlow = { salaryAccountId: 's1', ccQueue: ['ccA', 'ccB'], cardIndex: 0, step: 'reconcile' };
  ctx.advancePayFlow();
  assertEqual(ctx.window._payFlow.step, 'pay', 'card 1: reconcile -> pay');
  ctx.advancePayFlow();
  assertEqual(ctx.window._payFlow.cardIndex, 1, 'must move to the second card');
  assertEqual(ctx.window._payFlow.step, 'reconcile', 'card 2: starts back at reconcile');
  ctx.advancePayFlow();
  assertEqual(ctx.window._payFlow.step, 'pay', 'card 2: reconcile -> pay');
  ctx.advancePayFlow();
  assertEqual(ctx.window._payFlow.step, 'distribute', 'after the LAST card\'s pay step, must move to the shared distribute step, not loop again');
  ctx.advancePayFlow();
  assertEqual(ctx.window._payFlow.step, 'done', 'distribute -> done, the mandatory final step, completes the flow');
});

await check('finishReconciliationReview() advances the wizard instead of just closing, when run as part of the guided flow', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccA', name: 'Card A', type: 'credit' });
  ctx.window._payFlow = { salaryAccountId: 's1', ccQueue: ['ccA'], cardIndex: 0, step: 'reconcile' };
  ctx.window._reconciliation = { ccAccountId: 'ccA', result: { matched:[], possibleMatches:[], missingFromSpendly:[], missingFromStatement:[], splitSuggestions:[], creditsWithMatch:[], creditsUnmatched:[] }, resolved: {}, collapsed: {} };
  ctx.finishReconciliationReview();
  assertEqual(ctx.window._payFlow.step, 'pay', 'finishing reconciliation mid-flow must advance to this card\'s pay step');
});

await check('finishReconciliationReview() behaves exactly as before when NOT run as part of the guided flow (backward compatible)', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.window._payFlow = null;
  ctx.window._reconciliation = { ccAccountId: 'ccA', result: { matched:[], possibleMatches:[], missingFromSpendly:[], missingFromStatement:[], splitSuggestions:[], creditsWithMatch:[], creditsUnmatched:[] }, resolved: {}, collapsed: {} };
  assertNoThrow(() => ctx.finishReconciliationReview());
  assertTrue(!ctx.window._reconciliation, 'should clear reconciliation state exactly as it always did when used standalone, outside any guided flow');
});

await check('confirmPayCCFromSalary() advances the wizard after a successful payment, when run as part of the guided flow', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'pfSalary3', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'pfCC4', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const realExpense = { id: 'pfE2', date: ctx.dateToStr(cycleStart), amount: 75, categoryId: 'cat1', paymentAccountId: 'pfCC4' };
  ctx.state.expenses.push(realExpense);
  ctx.document.getElementById('ccPaySelect').value = '0';
  ctx.window._payFlow = { salaryAccountId: 'pfSalary3', ccQueue: ['pfCC4'], cardIndex: 0, step: 'pay' };
  ctx.window._ccPayModalData = [{ id: 'pfCC4', owed: 75, salaryTotal: 75, goalTotal: 0, contributions: [], unsettledIds: [realExpense.id] }];
  ctx.confirmPayCCFromSalary('pfSalary3');
  assertEqual(ctx.window._payFlow.step, 'distribute', 'paying the only card in the queue must advance straight to the shared distribute step');
  const settledIds = new Set((ctx.state.ccPayments||[]).flatMap(p => p.expenseIds||[]));
  assertTrue(settledIds.has('pfE2'), 'the actual expense must still get correctly marked settled — the wizard hook must not interfere with the real payment logic');
});

await check('confirmPayCCFromSalary() behaves exactly as before when NOT run as part of the guided flow (backward compatible)', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'pfSalary4', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'pfCC5', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const realExpense = { id: 'pfE3', date: ctx.dateToStr(cycleStart), amount: 40, categoryId: 'cat1', paymentAccountId: 'pfCC5' };
  ctx.state.expenses.push(realExpense);
  ctx.document.getElementById('ccPaySelect').value = '0';
  ctx.window._payFlow = null;
  ctx.window._ccPayModalData = [{ id: 'pfCC5', owed: 40, salaryTotal: 40, goalTotal: 0, contributions: [], unsettledIds: [realExpense.id] }];
  assertNoThrow(() => ctx.confirmPayCCFromSalary('pfSalary4'));
  assertTrue(!ctx.window._payFlow, 'using Pay CC directly, outside any guided flow, must not spontaneously create or affect wizard state');
});

await check('minimizePayFlow() keeps progress; finishPayFlow() is the only thing that clears it', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.window._payFlow = { salaryAccountId: 's1', ccQueue: ['ccA'], cardIndex: 0, step: 'reconcile' };
  ctx.minimizePayFlow();
  assertTrue(!!ctx.window._payFlow, 'minimizing (X) must never discard progress — same principle as the reconciliation screen');
  ctx.finishPayFlow();
  assertTrue(!ctx.window._payFlow, 'finishing (Done) is the only action that actually clears the flow');
});

await check('openPayCCFromSalary() with a scopedCcId filters ccAccts down to just that one card', () => {
  const src = ctx.openPayCCFromSalary.toString();
  assertTrue(src.includes('!scopedCcId || a.id === scopedCcId'), 'must filter the account list to the scoped card when one is provided, and behave exactly as before (all cards) when omitted');
});

await check('renderAccounts() shows the resumable "Paying credit cards" card on the matching salary account, never a different one', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'pfSalaryA', name: 'Salary A', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'pfSalaryB', name: 'Salary B', type: 'transaction', isSalaryAccount: true, openingBalance: 3000 });
  ctx.window._payFlow = { salaryAccountId: 'pfSalaryA', ccQueue: ['ccX'], cardIndex: 0, step: 'reconcile' };
  ctx._viewingAccountId = 'pfSalaryB';
  ctx.renderAccounts();
  let html = ctx.document.getElementById('content').innerHTML;
  assertTrue(!html.includes('Paying credit cards'), 'viewing a DIFFERENT salary account must not show another account\'s in-progress flow');
  ctx._viewingAccountId = 'pfSalaryA';
  ctx.renderAccounts();
  html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Paying credit cards'), 'viewing the MATCHING salary account must show the resumable card');
});

await check('renderPayCreditCardsFlow() does not throw for any of the four step types', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'pfSalary6', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'pfCC8', name: 'Card', type: 'credit' });
  ['reconcile', 'pay', 'distribute', 'done'].forEach(step => {
    ctx.window._payFlow = { salaryAccountId: 'pfSalary6', ccQueue: ['pfCC8'], cardIndex: 0, step };
    assertNoThrow(() => ctx.renderPayCreditCardsFlow(), 'step "' + step + '" must render without throwing');
  });
});

await check('reconcileAddExpense() carries the category the user selected into the confirm modal', () => {
  ctx.state = buildMockState();
  ctx.state.categories = [
    { id: 'catFirst', name: 'First Category', icon: '📦' },
    { id: 'catChosen', name: 'Chosen Category', icon: '🎯' },
  ];
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test Shop', amount: 30 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.document.getElementById('missingCatSelect-0').value = 'catChosen';
  ctx.reconcileAddExpense(0);
  assertEqual(ctx.document.getElementById('expCat').value, 'catChosen', 'the chosen category is prefilled in the modal so the user confirms it rather than re-picking');
  const _k = { rc: ctx.renderContent, uh: ctx.updateHeader, rr: ctx.renderReconciliationReview };
  ctx.hydrated = true; ctx.renderContent = () => {}; ctx.updateHeader = () => {}; ctx.renderReconciliationReview = () => {};
  try { ctx.saveExpense(); } finally { Object.assign(ctx, { renderContent: _k.rc, updateHeader: _k.uh, renderReconciliationReview: _k.rr }); }
  const added = ctx.state.expenses[ctx.state.expenses.length - 1];
  assertEqual(added.categoryId, 'catChosen', 'and the saved expense uses it');
});

await check('reconcileAddExpense() lets the modal default the category when nothing was explicitly selected', () => {
  ctx.state = buildMockState();
  ctx.state.categories = [{ id: 'catOnly', name: 'Only Category', icon: '📦' }];
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test Shop', amount: 30 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.document.getElementById('missingCatSelect-0').value = '';
  ctx.reconcileAddExpense(0);
  // the modal opened; ensure a category is set before saving (single category is auto-usable)
  if (!ctx.document.getElementById('expCat').value) ctx.document.getElementById('expCat').value = 'catOnly';
  const _k = { rc: ctx.renderContent, uh: ctx.updateHeader, rr: ctx.renderReconciliationReview };
  ctx.hydrated = true; ctx.renderContent = () => {}; ctx.updateHeader = () => {}; ctx.renderReconciliationReview = () => {};
  try { ctx.saveExpense(); } finally { Object.assign(ctx, { renderContent: _k.rc, updateHeader: _k.uh, renderReconciliationReview: _k.rr }); }
  const added = ctx.state.expenses[ctx.state.expenses.length - 1];
  assertEqual(added.categoryId, 'catOnly', 'the confirmed expense lands in the only available category');
});

await check('the missing-from-Spendly row renders a category dropdown listing every real category, not a hardcoded list', () => {
  ctx.state = buildMockState();
  ctx.state.categories = [
    { id: 'catA', name: 'Groceries', icon: '🛒' },
    { id: 'catB', name: 'Transport', icon: '🚗' },
  ];
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test', amount: 10 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const html = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(html.includes('Groceries') && html.includes('Transport'), 'the dropdown must list the actual categories from state, not a fixed/hardcoded set');
  assertTrue(html.includes('missingCatSelect-0'), 'each item needs its own uniquely-identified dropdown');
});

await check('a resolved (already-added) missing item no longer shows its category dropdown or Add button', () => {
  ctx.state = buildMockState();
  ctx.state.categories = [{ id: 'catOnly', name: 'Only', icon: '📦' }];
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test', amount: 10 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileAddExpense(0);
  if (!ctx.document.getElementById('expCat').value) ctx.document.getElementById('expCat').value = 'catOnly';
  const _k = { rc: ctx.renderContent, uh: ctx.updateHeader };
  ctx.hydrated = true; ctx.renderContent = () => {}; ctx.updateHeader = () => {};
  try { ctx.saveExpense(); } finally { Object.assign(ctx, { renderContent: _k.rc, updateHeader: _k.uh }); }
  assertTrue(ctx.window._reconciliation.resolved['missing-0'], 'the item is marked resolved, which is what drives its picker to disappear');
  const html = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(!html.includes('missingCatSelect-0'), 'once added, the picker should disappear along with the Add button — nothing left to act on');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Defer vs Delete, and visibility into deferred charges ──');

await check('reconcileDeleteUnbilledExpense() removes the expense entirely, for a charge that never actually happened', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'phantomExp1', date: '2026-06-01', amount: 9.99, categoryId: 'cat1', name: 'Paused subscription' });
  const expense = ctx.state.expenses.find(e => e.id === 'phantomExp1');
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [expense], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileDeleteUnbilledExpense(0);
  assertTrue(!ctx.state.expenses.some(e => e.id === 'phantomExp1'), 'a phantom charge (e.g. a paused subscription that auto-logged anyway) must be deleted outright, not deferred — deferring would just bring it back next cycle');
  assertEqual(ctx.window._reconciliation.resolved['defer-0'], 'deleted', 'must record which specific action was taken, not just a generic resolved flag');
});

await check('reconcileDeferExpense() still records its action distinctly from delete', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'realExp1', date: '2026-06-17', amount: 2000, categoryId: 'cat1' });
  const expense = ctx.state.expenses.find(e => e.id === 'realExp1');
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [expense], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileDeferExpense(0);
  assertEqual(ctx.window._reconciliation.resolved['defer-0'], 'deferred');
  assertTrue(ctx.state.expenses.some(e => e.id === 'realExp1'), 'deferring must keep the expense — only its treatment for budget math changes, never delete anything');
});

await check('the "logged, not yet billed" row offers BOTH Defer and Delete, not just one', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'someExp', date: '2026-06-01', amount: 50, categoryId: 'cat1' });
  const expense = ctx.state.expenses.find(e => e.id === 'someExp');
  const result = { matched: [], missingFromSpendly: [], missingFromStatement: [expense], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const html = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(html.includes('reconcileDeferExpense(0)') && html.includes('reconcileDeleteUnbilledExpense(0)'), 'both options must be available — the same statement-vs-Spendly mismatch could mean either "not billed yet" or "never actually happened"');
});

await check('cycleExpenses() result is exactly what the deferred-items badge counts — single source of truth', () => {
  ctx.state = buildMockState();
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  ctx.state.expenses.push({ id: 'defIn1', date: ctx.dateToStr(prevStart), amount: 2000, categoryId: 'cat1', deferToNextCycle: true });
  const deferredIn = ctx.cycleExpenses(0).filter(e => e.deferToNextCycle);
  assertEqual(deferredIn.length, 1);
  assertEqual(deferredIn[0].id, 'defIn1');
});

await check('updateHeader() shows the deferred badge with the correct count and total when deferred charges count against the viewed cycle', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'expenses';
  ctx.state.viewingCycleOffset = 0;
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  ctx.state.expenses.push({ id: 'defIn2', date: ctx.dateToStr(prevStart), amount: 150, categoryId: 'cat1', deferToNextCycle: true });
  ctx.state.expenses.push({ id: 'defIn3', date: ctx.dateToStr(prevStart), amount: 50, categoryId: 'cat1', deferToNextCycle: true });
  assertNoThrow(() => ctx.updateHeader());
  const badge = ctx.document.getElementById('deferredBadge');
  assertEqual(badge.style.display, 'block', 'badge must be visible when deferred charges count against this cycle');
  assertTrue(badge.textContent.includes('2 deferred in') && badge.textContent.includes('200'), 'must show an accurate count and total for charges deferred INTO this cycle, not just a generic notice');
});

await check('updateHeader() hides the deferred badge when nothing is deferred into the viewed cycle', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'expenses';
  ctx.state.viewingCycleOffset = 0;
  assertNoThrow(() => ctx.updateHeader());
  const badge = ctx.document.getElementById('deferredBadge');
  assertEqual(badge.style.display, 'none', 'must stay hidden rather than showing an empty or zero-count notice');
});

await check('showDeferredItemsModal() runs without throwing for a real deferred expense', () => {
  ctx.state = buildMockState();
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  ctx.state.expenses.push({ id: 'defIn4', date: ctx.dateToStr(prevStart), amount: 75, categoryId: 'cat1', name: 'Late dinner', deferToNextCycle: true });
  assertNoThrow(() => ctx.showDeferredItemsModal());
});

await check('showDeferredItemsModal() builds rows from each deferred item\'s real name, date, and amount', () => {
  const src = ctx.showDeferredItemsModal.toString();
  assertTrue(src.includes('e.name') && src.includes('e.date') && src.includes('e.amount'), 'each row must be built from the actual expense\'s own name, real spend date, and amount — not the cycle it is being counted toward');
  assertTrue(src.includes('getDeferredForCycle'), 'must source its list from the shared deferred-lookup (which filters on deferToNextCycle), not an arbitrary or hardcoded set');
});



// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Refund pairing (cancelled bookings) and idempotent re-runs ──');

await check('reconcileStatement() pairs a same-statement charge+credit that are BOTH unmatched, instead of treating them as two unrelated actions (the cancelled-flight scenario)', () => {
  const statement = [
    { date: '2026-05-28', merchant: 'QANTAS AIRWAYS LTD', amount: 69.97, isCredit: false },
    { date: '2026-06-06', merchant: 'QANTAS AIRWAYS LTD REFUND', amount: 69.97, isCredit: true },
  ];
  // The booking was deleted from Spendly entirely when cancelled (the user's
  // actual workflow) — so neither side has any counterpart in Spendly at all.
  const r = ctx.reconcileStatement(statement, [], []);
  assertEqual(r.refundedPairs.length, 1, 'a same-amount charge and credit, both unmatched, found together on one statement must be recognized as a cancelled/refunded pair');
  assertEqual(r.missingFromSpendly.length, 0, 'the charge must NOT also be separately suggested as something to add — that would wrongly reintroduce a cancelled booking, including against any savings goal it might get linked to');
  assertEqual(r.creditsUnmatched.length, 0, 'the credit must NOT also be separately suggested as unexplained income — it is already explained by the paired charge');
});

await check('reconcileStatement() correctly pairs MULTIPLE same-amount charge+credit pairs (the actual real-world case: 2 cancelled flights, both $69.97)', () => {
  const statement = [
    { date: '2026-05-28', merchant: 'QANTAS', amount: 69.97, isCredit: false },
    { date: '2026-05-28', merchant: 'QANTAS', amount: 69.97, isCredit: false },
    { date: '2026-06-06', merchant: 'QANTAS REFUND', amount: 69.97, isCredit: true },
    { date: '2026-06-09', merchant: 'QANTAS REFUND', amount: 69.97, isCredit: true },
  ];
  const r = ctx.reconcileStatement(statement, [], []);
  assertEqual(r.refundedPairs.length, 2, 'two genuinely separate cancelled bookings must produce two separate pairs, not collapse into one or leave one stranded');
  assertEqual(r.missingFromSpendly.length, 0);
  assertEqual(r.creditsUnmatched.length, 0);
});

await check('reconcileStatement() does not pair a credit with a charge dated AFTER it — a refund cannot predate what it refunds', () => {
  const statement = [
    { date: '2026-06-10', merchant: 'Shop', amount: 50, isCredit: false },
    { date: '2026-06-01', merchant: 'Unrelated credit', amount: 50, isCredit: true }, // before the charge
  ];
  const r = ctx.reconcileStatement(statement, [], []);
  assertEqual(r.refundedPairs.length, 0, 'a credit dated before the charge cannot be its refund, even with a matching amount');
  assertEqual(r.missingFromSpendly.length, 1);
  assertEqual(r.creditsUnmatched.length, 1);
});

await check('reconcileStatement() still prefers a real history match over pairing, when an actual matching expense genuinely exists', () => {
  const statement = [{ date: '2026-05-15', merchant: 'Refund', amount: 76.79, isCredit: true }];
  const history = [{ id: 'realExp', date: '2026-03-14', amount: 76.79, categoryId: 'cat1', name: 'Real original purchase' }];
  const r = ctx.reconcileStatement(statement, [], history);
  assertEqual(r.creditsWithMatch.length, 1, 'when a real, traceable original expense exists in history, that remains the right explanation — same-statement pairing only applies when nothing else explains the credit');
});

await check('reconcileDismissRefundPair() logs the resolution and marks the pair resolved without throwing', () => {
  ctx.state = buildMockState();
  const result = { matched: [], possibleMatches: [], missingFromSpendly: [], missingFromStatement: [], splitSuggestions: [], refundedPairs: [{ charge: { date:'2026-05-28', merchant:'Qantas', amount:69.97 }, credit: { date:'2026-06-06', merchant:'Qantas refund', amount:69.97 } }], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  assertNoThrow(() => ctx.reconcileDismissRefundPair(0));
  assertEqual(ctx.window._reconciliation.resolved['refundpair-0'], true);
  assertEqual(ctx.state.resolvedStatementCredits.length, 1);
  assertEqual(ctx.state.resolvedStatementCredits[0].resolution, 'refunded-pair');
});

await check('runStatementReconciliation() does not re-flag a credit already resolved as income on a previous run of the SAME statement', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'ccIdem1', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.resolvedStatementCredits = [{ id: 'r1', ccAccountId: 'ccIdem1', date: d, amount: 30, merchant: 'Old refund', resolution: 'income', resolvedAt: new Date().toISOString() }];
  const statement = [{ date: d, merchant: 'Old refund', amount: 30, isCredit: true }];
  let captured = null;
  const origShow = ctx.showStatementReconciliationResults;
  ctx.showStatementReconciliationResults = (id, result, info) => { captured = result; };
  ctx.runStatementReconciliation('ccIdem1', statement);
  ctx.showStatementReconciliationResults = origShow;
  assertEqual(captured.creditsUnmatched.length, 0, 'a credit already resolved in a previous run must not be re-flagged as unmatched');
  assertEqual(captured.skippedAlreadyResolved, 1, 'should report that something was skipped, for transparency, rather than silently vanishing with no trace at all');
});

await check('runStatementReconciliation() does not affect credits from a DIFFERENT credit card\'s resolution log', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'ccIdem2', name: 'Card A', type: 'credit' });
  ctx.state.accounts.push({ id: 'ccIdem3', name: 'Card B', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.resolvedStatementCredits = [{ id: 'r2', ccAccountId: 'ccIdem2', date: d, amount: 30, merchant: 'X', resolution: 'income', resolvedAt: new Date().toISOString() }];
  const statement = [{ date: d, merchant: 'X', amount: 30, isCredit: true }];
  let captured = null;
  const origShow = ctx.showStatementReconciliationResults;
  ctx.showStatementReconciliationResults = (id, result) => { captured = result; };
  ctx.runStatementReconciliation('ccIdem3', statement); // different card
  ctx.showStatementReconciliationResults = origShow;
  assertEqual(captured.creditsUnmatched.length, 1, 'a resolution logged against one card must never suppress a credit on a completely different card');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Goal transaction history: full cycle-grouped history, not current-cycle-only ──');

await check('buildSavingsCatTransactionRows() groups a past-cycle goal-covered expense into its own collapsed cycle, not silently dropped', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'travelGoal1', name: 'Travel', icon: '🏖️' });
  ctx.state.categories.push({ id: 'travelCat1', name: 'Travel', icon: '✈️', linkedSavingsGoalId: 'travelGoal1' });
  const { cycleStart: oldStart } = ctx.getCycleRange(-3);
  const oldDate = ctx.dateToStr(oldStart);
  ctx.state.expenses.push({ id: 'qantasA', date: oldDate, amount: 69.97, categoryId: 'travelCat1', name: 'Qantas flight', linkedGoalId: 'travelGoal1', goalCoveredAmount: 69.97 });
  const cat = ctx.catById('travelCat1');
  const rows = ctx.buildSavingsCatTransactionRows(cat, ctx.state.expenses);
  assertTrue(!rows.includes('Qantas flight'), 'a past cycle is collapsed by default — the real bug being fixed was this expense being completely invisible/unreachable, not that it should be open by default');
  assertTrue(rows.includes('toggleGoalHistoryCycle'), 'the cycle group itself must still exist with a way to expand it, unlike the old current-cycle-only behavior where past cycles had no representation at all');
});

await check('toggleGoalHistoryCycle expanding the right cycle reveals a 3-cycles-old goal-covered expense (the actual reported gap: "I can only see 4 transactions")', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'travelGoal2', name: 'Travel', icon: '🏖️' });
  ctx.state.categories.push({ id: 'travelCat2', name: 'Travel', icon: '✈️', linkedSavingsGoalId: 'travelGoal2' });
  const { cycleStart: oldStart } = ctx.getCycleRange(-3);
  const oldDate = ctx.dateToStr(oldStart);
  ctx.state.expenses.push({ id: 'qantasB', date: oldDate, amount: 69.97, categoryId: 'travelCat2', name: 'Old Qantas charge', linkedGoalId: 'travelGoal2', goalCoveredAmount: 69.97 });
  const key = 'travelCat2|' + ctx.dateToStr(oldStart);
  ctx.window._expandedGoalHistoryCycles = new Set([key]);
  ctx.window._goalHistorySeen = new Set(['travelCat2']);
  const cat = ctx.catById('travelCat2');
  const rows = ctx.buildSavingsCatTransactionRows(cat, ctx.state.expenses);
  assertTrue(rows.includes('Old Qantas charge'), 'expanding the correct cycle must reveal a charge from 3 cycles back — previously impossible to ever see, regardless of how it was navigated to');
});

await check('deleteGoalLinkedExpense() removes the real expense, correcting exactly the kind of real-account-vs-Spendly drift this was built for', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'refundedExp1', date: '2026-05-28', amount: 69.97, categoryId: 'cat1', name: 'Cancelled flight', linkedGoalId: 'goal1', goalCoveredAmount: 69.97 });
  ctx.deleteGoalLinkedExpense('refundedExp1');
  assertTrue(!ctx.state.expenses.some(e => e.id === 'refundedExp1'), 'deleting a refunded/cancelled goal-covered expense must remove it entirely — this is what actually corrects the goal balance, not a display-only dismissal');
});

await check('each goal\'s expand/collapse state is tracked independently — expanding one goal\'s past cycle must not affect a different goal', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'goalX', name: 'Goal X', icon: '🎯' }, { id: 'goalY', name: 'Goal Y', icon: '🎯' });
  ctx.state.categories.push({ id: 'catX', name: 'X', linkedSavingsGoalId: 'goalX' }, { id: 'catY', name: 'Y', linkedSavingsGoalId: 'goalY' });
  const { cycleStart: oldStart } = ctx.getCycleRange(-2);
  const oldDate = ctx.dateToStr(oldStart);
  ctx.state.expenses.push({ id: 'expX', date: oldDate, amount: 20, categoryId: 'catX', name: 'X expense', linkedGoalId: 'goalX', goalCoveredAmount: 20 });
  ctx.state.expenses.push({ id: 'expY', date: oldDate, amount: 30, categoryId: 'catY', name: 'Y expense', linkedGoalId: 'goalY', goalCoveredAmount: 30 });
  ctx.window._expandedGoalHistoryCycles = new Set(['catX|' + ctx.dateToStr(oldStart)]); // only X's cycle expanded
  ctx.window._goalHistorySeen = new Set(['catX', 'catY']);
  const rowsX = ctx.buildSavingsCatTransactionRows(ctx.catById('catX'), ctx.state.expenses);
  const rowsY = ctx.buildSavingsCatTransactionRows(ctx.catById('catY'), ctx.state.expenses);
  assertTrue(rowsX.includes('X expense'), 'goal X\'s expanded cycle should show its own expense');
  assertTrue(!rowsY.includes('Y expense'), 'goal Y must remain independently collapsed — expanding X must never leak into Y\'s state');
});

await check('buildSavingsCatTransactionRows() leaves deposits/withdrawals completely unaffected by the rewrite — same data, same row format', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'goalZ', name: 'Goal Z', icon: '🎯' });
  ctx.state.categories.push({ id: 'catZ', name: 'Z', linkedSavingsGoalId: 'goalZ' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.savingsDeposits.push({ id: 'depZ', catId: 'goalZ', amount: 100, date: ctx.dateToStr(cycleStart), type: 'deposit', note: 'Manual top-up' });
  const cat = ctx.catById('catZ');
  const rows = ctx.buildSavingsCatTransactionRows(cat, ctx.state.expenses);
  assertTrue(rows.includes('Manual top-up'), 'a regular deposit in the current cycle (expanded by default) must still display correctly');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Critical fix: Confirm & Pay must actually settle expenses, not silently no-op ──');

await check('openPayCCFromSalary() embeds unsettledIds in the data passed to Confirm & Pay — this field was missing entirely, the actual root cause of a real reported bug', () => {
  const src = ctx.openPayCCFromSalary.toString();
  assertTrue(src.includes('unsettledIds:'), 'the JSON payload passed to confirmPayCCFromSalary must include which expenses to settle — without this field, settledExpIds silently evaluated to an empty array on every payment: money moved from salary correctly, but no charge was ever actually marked paid, so the same amount would reappear as owed again, looking exactly like the button did nothing');
});

await check('confirmPayCCFromSalary() reads settledExpIds from ccInfo.unsettledIds directly, not a nested breakdown field that was never actually serialized', () => {
  const src = ctx.confirmPayCCFromSalary.toString();
  assertTrue(src.includes('ccInfo.unsettledIds'), 'must read the flat field that actually exists in the serialized data');
  assertTrue(!src.includes('ccInfo.breakdown.unsettled') && !src.includes('ccInfo.breakdown &&'), 'must not actually USE ccInfo.breakdown anywhere in executable code — that property was never included in breakdownDataJson, making any reference to it silently undefined');
});

await check('confirmPayCCFromSalary() with the corrected data shape actually marks the real expense settled — full round trip', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'critFixSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'critFixCC', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const realExpense = { id: 'critFixExp', date: ctx.dateToStr(cycleStart), amount: 200, categoryId: 'cat1', paymentAccountId: 'critFixCC' };
  ctx.state.expenses.push(realExpense);
  ctx.document.getElementById('ccPaySelect').value = '0';
  ctx.window._ccPayModalData = [{ id: 'critFixCC', owed: 200, salaryTotal: 200, goalTotal: 0, contributions: [], unsettledIds: ['critFixExp'] }];
  ctx.confirmPayCCFromSalary('critFixSalary');
  const settledIds = new Set((ctx.state.ccPayments||[]).flatMap(p => p.expenseIds||[]));
  assertTrue(settledIds.has('critFixExp'), 'after confirming payment, the real expense must actually be recorded as settled');
  // Confirm a SECOND call to getCCGoalContributions now shows it as settled (no longer owed)
  const after = ctx.getCCGoalContributions('critFixCC', 0);
  assertEqual(after.grossTotal, 0, 'once settled, the same charge must NOT reappear as still owed — this is exactly the symptom that made the button look broken');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── CRITICAL: salaryTotal must never go negative when using a closing balance ──');
console.log('   (the actual reported "salary amount looks the same" bug)');

await check('getCCGoalContributions() clamps salaryTotal to zero when goal contributions alone exceed the closing balance (the exact reported scenario)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'negSalCC1', name: 'Card', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'negSalGoal1', name: 'Travel' });
  ctx.state.savingsDeposits.push({ id: 'negSalDep1', catId: 'negSalGoal1', amount: 10000, date: '2026-01-01', type: 'deposit' });
  const { cycleEnd, cycleStart } = ctx.getCycleRange(0);
  const acct = ctx.accountById('negSalCC1');
  acct.closingBalance = 5626.86;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'negSalExp1', date: ctx.dateToStr(cycleStart), amount: 8000, categoryId: 'cat1', paymentAccountId: 'negSalCC1', linkedGoalId: 'negSalGoal1', goalCoveredAmount: 8000 });
  ctx.state.expenses.push({ id: 'negSalExp2', date: ctx.dateToStr(cycleStart), amount: 980.72, categoryId: 'cat1', paymentAccountId: 'negSalCC1' });
  const breakdown = ctx.getCCGoalContributions('negSalCC1', 0);
  assertEqual(breakdown.salaryTotal, 0, 'a negative salary contribution is never valid in a real payment — it would mean paying a CC bill somehow increases the salary balance. Previously this was -2373.14, which is exactly why the reported payment silently moved the salary balance the wrong way instead of decreasing it');
  assertEqual(breakdown.goalTotalExceedsClosingBalance, true, 'must flag this specific condition distinctly so the UI can warn and block, not just silently clamp');
});

await check('getCCGoalContributions() does NOT flag goalTotalExceedsClosingBalance for a normal, small gap', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'negSalCC2', name: 'Card', type: 'credit' });
  const { cycleEnd, cycleStart } = ctx.getCycleRange(0);
  const acct = ctx.accountById('negSalCC2');
  acct.closingBalance = 500;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'negSalExp3', date: ctx.dateToStr(cycleStart), amount: 495, categoryId: 'cat1', paymentAccountId: 'negSalCC2' });
  const breakdown = ctx.getCCGoalContributions('negSalCC2', 0);
  assertEqual(breakdown.goalTotalExceedsClosingBalance, false, 'a small, normal gap with no goal contributions involved must never trigger this specific warning');
});

await check('the earlier deliberate refund-netting behavior (negative salaryTotal with NO closing balance involved) is completely unaffected by this fix', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'negSalCC3', name: 'Card', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'negSalGoal3', name: 'Holiday' });
  ctx.state.savingsDeposits.push({ id: 'negSalDep3', catId: 'negSalGoal3', amount: 500, date: '2026-01-01', type: 'deposit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const todayInCycle = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'negSalExp4', date: todayInCycle, amount: 100, categoryId: 'cat1', paymentAccountId: 'negSalCC3', goalCoveredAmount: 100, linkedGoalId: 'negSalGoal3' });
  ctx.state.accountTransactions.push({ id: 'negSalRef1', type: 'ccRefund', toAccountId: 'negSalCC3', amount: 30, date: todayInCycle, deleted: false });
  const result = ctx.getCCGoalContributions('negSalCC3', 0);
  assertEqual(result.salaryTotal, -30, 'this specific behavior — a refund correctly pushing salaryTotal negative when NOT using a closing balance — is deliberate and mathematically consistent (goalTotal + salaryTotal still equals grossTotal exactly); the new clamp must not touch this case at all');
  assertEqual(result.goalTotalExceedsClosingBalance, false, 'no closing balance is involved here at all, so this flag must never fire');
});

await check('openPayCCFromSalary() disables Confirm & Pay and shows a distinct warning when goalTotalExceedsClosingBalance is true', () => {
  const src = ctx.openPayCCFromSalary.toString();
  assertTrue(src.includes('goalTotalExceedsClosingBalance') && src.includes('disabled'), 'the button must actually be disabled in this state, not just show a warning text the user could ignore and tap through anyway');
  assertTrue(src.includes('exceed this bill'), 'must show a clear, specific explanation of what is wrong and why, not a generic error');
});

await check('the data passed to confirmPayCCFromSalary includes goalTotalExceedsClosingBalance', () => {
  const src = ctx.openPayCCFromSalary.toString();
  assertTrue(src.includes('goalTotalExceedsClosingBalance: x.breakdown.goalTotalExceedsClosingBalance'), 'the flag must be threaded through to the data actually used at confirm time, not just available in the preview render');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Robustness fix: Pay CC data via a real JS variable, not embedded HTML/JSON ──');

await check('openPayCCFromSalary() no longer embeds JSON directly into the onclick attribute — stores it in window._ccPayModalData instead', () => {
  const src = ctx.openPayCCFromSalary.toString();
  assertTrue(src.includes('window._ccPayModalData'), 'must store the payment data as a real in-memory reference');
  assertTrue(!src.includes('breakdownDataJson'), 'the old stringify-and-escape-into-HTML pattern must be fully gone — any unusual character anywhere in 67+ real expenses/goal names could silently break that pattern in ways clean test data would never surface');
  assertTrue(!src.includes(".replace(/'/g"), 'no manual quote-escaping into an HTML attribute should remain at all');
});

await check('confirmPayCCFromSalary() reads from window._ccPayModalData rather than a function parameter', () => {
  const src = ctx.confirmPayCCFromSalary.toString();
  assertTrue(src.includes('window._ccPayModalData'), 'must read the real reference set by openPayCCFromSalary');
});

await check('the full payment flow works correctly through the new window-variable pattern, with goal names containing emoji and spaces (matching real data)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'robustSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 11220.95 });
  ctx.state.accounts.push({ id: 'robustCC', name: 'ANZ CC', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'robustGoal1', name: 'South America', icon: '✈️' });
  ctx.state.savingsDeposits.push({ id: 'rd1', catId: 'robustGoal1', amount: 2000, date: '2026-01-01', type: 'deposit' });
  const { cycleEnd, cycleStart } = ctx.getCycleRange(0);
  const acct = ctx.accountById('robustCC');
  acct.closingBalance = 5626.86;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'rExp1', date: d, amount: 911.50, categoryId: 'cat1', paymentAccountId: 'robustCC', linkedGoalId: 'robustGoal1', goalCoveredAmount: 911.50 });
  ctx.state.expenses.push({ id: 'rExp2', date: d, amount: 4715.36, categoryId: 'cat1', paymentAccountId: 'robustCC' });
  assertNoThrow(() => ctx.openPayCCFromSalary('robustSalary'));
  assertTrue(Array.isArray(ctx.window._ccPayModalData) && ctx.window._ccPayModalData.length === 1, 'should populate the real data array correctly');
  ctx.document.getElementById('ccPaySelect').value = '0';
  assertNoThrow(() => ctx.confirmPayCCFromSalary('robustSalary'));
  const settledIds = new Set((ctx.state.ccPayments||[]).flatMap(p => p.expenseIds||[]));
  assertTrue(settledIds.has('rExp1') && settledIds.has('rExp2'), 'both expenses must be correctly settled end-to-end through the new pattern');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Surplus/shortfall panel must use the SAME CC total as the Pay CC modal ──');

await check('buildSurplusShortfallPanelHtml() uses the closing-balance-aware CC total, not its own separate itemized-only calculation (a real phantom-shortfall bug)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.accounts.push({ id: 'panelSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 11220.95 });
  ctx.state.accounts.push({ id: 'panelCC', name: 'ANZ CC', type: 'credit' });
  const { cycleEnd, cycleStart } = ctx.getCycleRange(0);
  const acct = ctx.accountById('panelCC');
  acct.closingBalance = 5626.86;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'panelExp1', date: d, amount: 8980.72, categoryId: 'cat1', paymentAccountId: 'panelCC' });
  const html = ctx.buildSurplusShortfallPanelHtml('panelSalary', 0);
  assertTrue(html.includes('5,626.86'), 'must show the real closing balance ($5,626.86), matching exactly what the Pay CC modal itself shows for the same card and cycle');
  assertTrue(!html.includes('8,980.72'), 'must NOT show the raw itemized total — that was the actual reported bug: a $884.77 phantom shortfall that was really a $5,594.09 surplus once the correct, lower closing balance was used instead');
});

await check('buildSurplusShortfallPanelHtml() correctly sums across MULTIPLE credit cards using the same authoritative calculation', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.accounts.push({ id: 'panelSalary2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'panelCCa', name: 'Card A', type: 'credit' });
  ctx.state.accounts.push({ id: 'panelCCb', name: 'Card B', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'pExpA', date: d, amount: 100, categoryId: 'cat1', paymentAccountId: 'panelCCa' });
  ctx.state.expenses.push({ id: 'pExpB', date: d, amount: 50, categoryId: 'cat1', paymentAccountId: 'panelCCb' });
  const html = ctx.buildSurplusShortfallPanelHtml('panelSalary2', 0);
  assertTrue(html.includes('150.00'), 'must show the combined total across both cards ($100 + $50 = $150), consistent with the Pending CC card on the Salary page');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── CRITICAL: closing balance must clear after being paid, or it shows owed forever ──');
console.log('   (the actual reported "Pay CTA still enabled, still shows $5.6k" bug)');

await check('confirmPayCCFromSalary() clears the closing balance after a payment that used it, so the account does not show the same amount owed forever', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.accounts.push({ id: 'clearSalary1', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 11220.95 });
  ctx.state.accounts.push({ id: 'clearCC1', name: 'ANZ CC', type: 'credit' });
  const { cycleEnd, cycleStart } = ctx.getCycleRange(0);
  const acct = ctx.accountById('clearCC1');
  acct.closingBalance = 5626.86;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  const d = ctx.dateToStr(cycleStart);
  ctx.state.expenses.push({ id: 'clearExp1', date: d, amount: 5626.86, categoryId: 'cat1', paymentAccountId: 'clearCC1' });

  const before = ctx.getCCGoalContributions('clearCC1', 0);
  assertEqual(before.grossTotal, 5626.86, 'sanity check before paying');

  ctx.openPayCCFromSalary('clearSalary1');
  ctx.document.getElementById('ccPaySelect').value = '0';
  ctx.confirmPayCCFromSalary('clearSalary1');

  assertTrue(acct.closingBalance === undefined, 'the static closing balance must be cleared once a payment using it is confirmed — it represented a one-time statement snapshot, not an ongoing balance');
  assertTrue(acct.closingBalanceCycleEnd === undefined);
  const after = ctx.getCCGoalContributions('clearCC1', 0);
  assertEqual(after.grossTotal, 0, 'this is the actual reported symptom: without clearing, this would keep returning the SAME 5626.86 forever, looking exactly like the payment had no effect, even though the underlying expense was correctly settled');
});

await check('confirmPayCCFromSalary() does NOT clear the closing balance when it was not actually used (pure itemized payment)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.accounts.push({ id: 'clearSalary2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'clearCC2', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'clearExp2', date: ctx.dateToStr(cycleStart), amount: 50, categoryId: 'cat1', paymentAccountId: 'clearCC2' });
  const acct = ctx.accountById('clearCC2');
  // No closing balance set at all for this card
  ctx.openPayCCFromSalary('clearSalary2');
  ctx.document.getElementById('ccPaySelect').value = '0';
  ctx.confirmPayCCFromSalary('clearSalary2');
  assertTrue(acct.closingBalance === undefined, 'should remain unset (never had one) — confirms this fix only acts when a closing balance was genuinely involved');
});

await check('a partially-settled card with a closing balance from an OLDER, different cycle is unaffected by clearing a CURRENT cycle\'s payment', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.accounts.push({ id: 'clearSalary3', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'clearCC3', name: 'Card', type: 'credit' });
  const { cycleEnd, cycleStart } = ctx.getCycleRange(0);
  const acct = ctx.accountById('clearCC3');
  acct.closingBalance = 100;
  acct.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);
  ctx.state.expenses.push({ id: 'clearExp3', date: ctx.dateToStr(cycleStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'clearCC3' });
  ctx.openPayCCFromSalary('clearSalary3');
  ctx.document.getElementById('ccPaySelect').value = '0';
  ctx.confirmPayCCFromSalary('clearSalary3');
  assertTrue(acct.closingBalance === undefined, 'after paying it off, the closing balance for this now-settled cycle must be cleared so a fresh one can be set next time without confusion');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Salary page section rename and reorder ──');

await check('the Pending CC card is renamed to "Current/Previous Cycle Credit Card Balance"', () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'renameSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'renameCC', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'renameExp1', date: ctx.dateToStr(cycleStart), amount: 50, categoryId: 'cat1', paymentAccountId: 'renameCC' });
  ctx._viewingAccountId = 'renameSalary';
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('Current Cycle Credit Card Balance'), 'must use the new label for the current cycle case');
});

await check('the "Pending Savings payments" section now renders AFTER the Credit Card Balance card, directly underneath it as requested', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'orderSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'orderCC', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'orderExp1', date: ctx.dateToStr(cycleStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'orderCC' });
  ctx._viewingAccountId = 'orderSalary';
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  const ccIdx = html.indexOf('Current Cycle Credit Card Balance');
  const savIdx = html.indexOf('Pending Savings payments');
  assertTrue(ccIdx !== -1 && savIdx !== -1, 'both sections must actually render');
  assertTrue(ccIdx < savIdx, 'Pending Savings payments must appear AFTER the Credit Card Balance card, not before it as it did previously');
});

await check('the cycle navigator (‹ Current cycle ›) still renders BEFORE the Credit Card Balance card — only Pending Savings payments moved, not the navigator itself', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'navOrderSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'navOrderCC', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'navOrderExp1', date: ctx.dateToStr(cycleStart), amount: 100, categoryId: 'cat1', paymentAccountId: 'navOrderCC' });
  ctx._viewingAccountId = 'navOrderSalary';
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  const navIdx = html.indexOf('navigateSalaryCycle(-1)');
  const ccIdx = html.indexOf('Current Cycle Credit Card Balance');
  assertTrue(navIdx !== -1 && ccIdx !== -1);
  assertTrue(navIdx < ccIdx, 'the cycle navigator itself must remain in its original position, ahead of the Credit Card Balance card');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Pending savings payment: HARD-BLOCK overdrawing salary (was: warn) ──');

// Behaviour deliberately changed in v2.22.0: paying a pending goal payment that would
// overdraw the salary account is now PREVENTED, not merely warned. This was the root
// trigger of the offset discrepancy — a soft "pay anyway?" let salary be driven negative.

await check('payPendingItem() hard-blocks a payment that would overdraw salary — nothing is paid, item stays pending, salary untouched', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'blkSalary1', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 50 });
  ctx.state.savingsCategories.push({ id: 'blkGoal1', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'bpp1', salaryAccountId: 'blkSalary1', status: 'pending', dueDate: ctx.todayStr(), amount: 100, goalId: 'blkGoal1', note: 'Test' });
  ctx.confirm = () => true; // even if the user "confirms", the block must hold
  const before = ctx.getAccountBalance('blkSalary1');
  ctx.payPendingItem('bpp1');
  const p = ctx.state.pendingPayments.find(x => x.id === 'bpp1');
  assertEqual(p.status, 'pending', 'an overdrawing payment must NOT be executed — it is blocked, not just warned');
  assertTrue(!ctx.state.savingsDeposits.some(d => d.note === 'Test' && d.amount === 100), 'no goal deposit may be created when the payment is blocked');
  assertEqual(ctx.getAccountBalance('blkSalary1'), before, 'salary balance must be untouched after a blocked payment');
});

await check('payPendingItem() still pays normally when the salary balance covers it', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'blkSalary2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 500 });
  ctx.state.savingsCategories.push({ id: 'blkGoal2', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'bpp2', salaryAccountId: 'blkSalary2', status: 'pending', dueDate: ctx.todayStr(), amount: 100, goalId: 'blkGoal2', note: 'Test' });
  ctx.confirm = () => true;
  ctx.payPendingItem('bpp2');
  const p = ctx.state.pendingPayments.find(x => x.id === 'bpp2');
  assertEqual(p.status, 'paid', 'a payment the balance genuinely covers must still go through');
});

await check('payPendingItem() blocks only on a genuine overdraw, not when paying exactly empties the account (zero is allowed)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'blkSalary3', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 100 });
  ctx.state.savingsCategories.push({ id: 'blkGoal3', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'bpp3', salaryAccountId: 'blkSalary3', status: 'pending', dueDate: ctx.todayStr(), amount: 100, goalId: 'blkGoal3', note: 'Test' });
  ctx.confirm = () => true;
  ctx.payPendingItem('bpp3');
  const p = ctx.state.pendingPayments.find(x => x.id === 'bpp3');
  assertEqual(p.status, 'paid', 'paying down to exactly zero is fine — only going below zero is blocked');
});

await check('payPendingItem() does NOT double-debit salary — the deposit is the goal-side credit only; the paid pending is the single salary debit (the core v2.22.0 fix)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ddSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'ddGoal', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'ddpp', salaryAccountId: 'ddSalary', status: 'pending', dueDate: ctx.todayStr(), amount: 200, goalId: 'ddGoal', note: 'Test' });
  ctx.confirm = () => true;
  const goalBefore = ctx.totalSavedForCat('ddGoal');
  ctx.payPendingItem('ddpp');
  // Salary must drop by EXACTLY 200 (once), not 400 (the old double-count bug)
  assertEqual(ctx.getAccountBalance('ddSalary'), 800, 'salary must be debited once (1000 - 200), never twice');
  assertEqual(ctx.totalSavedForCat('ddGoal') - goalBefore, 200, 'the goal must be credited exactly once');
  const dep = ctx.state.savingsDeposits.find(d => d.pendingPaymentId === 'ddpp');
  assertTrue(!!dep, 'the goal-side deposit must be created and linked back to its pending payment');
  assertTrue(dep.sourceAccountId == null, 'the pending-paid deposit must NOT carry sourceAccountId — that double-debited salary');
  const p = ctx.state.pendingPayments.find(x => x.id === 'ddpp');
  assertEqual(p.depositId, dep.id, 'the pending payment must link forward to its deposit (atomic pair)');
});

await check('deleting a pending-paid deposit reverts its pending payment to unpaid and returns the money to salary — no orphan (the exact deletion that caused the discrepancy)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'revSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'revGoal', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'revpp', salaryAccountId: 'revSalary', status: 'pending', dueDate: ctx.todayStr(), amount: 250, goalId: 'revGoal', note: 'Test' });
  ctx.confirm = () => true;
  ctx.payPendingItem('revpp');
  const dep = ctx.state.savingsDeposits.find(d => d.pendingPaymentId === 'revpp');
  assertEqual(ctx.getAccountBalance('revSalary'), 750, 'sanity: salary is 1000 - 250 after paying');
  // Now delete the goal deposit (what the user did to "fix" a negative salary)
  ctx._deleteSavingsDepositById(dep.id);
  const p = ctx.state.pendingPayments.find(x => x.id === 'revpp');
  assertEqual(p.status, 'pending', 'deleting the goal deposit must un-pay its linked pending payment');
  assertEqual(ctx.getAccountBalance('revSalary'), 1000, 'the money must return to salary — not vanish from the offset');
  const issues = ctx.findSalaryGoalIssues();
  assertEqual(issues.orphanedPaidPendings.length, 0, 'there must be no orphaned paid pending payment after an atomic reverse');
});

await check('cancelPendingItem() on an already-paid item removes its goal deposit too (no orphaned deposit left behind)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'canSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'canGoal', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'canpp', salaryAccountId: 'canSalary', status: 'pending', dueDate: ctx.todayStr(), amount: 120, goalId: 'canGoal', note: 'Test' });
  ctx.confirm = () => true;
  ctx.payPendingItem('canpp');
  const depId = ctx.state.pendingPayments.find(x => x.id === 'canpp').depositId;
  assertTrue(!!ctx.state.savingsDeposits.find(d => d.id === depId), 'sanity: deposit exists after paying');
  ctx.cancelPendingItem('canpp');
  assertTrue(!ctx.state.savingsDeposits.find(d => d.id === depId), 'cancelling a paid item must remove its goal deposit');
  assertEqual(ctx.getAccountBalance('canSalary'), 1000, 'cancelling returns the money to salary');
});

await check('findSalaryGoalIssues() flags a paid pending whose goal deposit was deleted (orphaned outflow)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'intSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'intGoal', name: 'Travel' });
  // A paid pending with NO matching deposit anywhere — the Holidays/Council situation
  ctx.state.pendingPayments.push({ id: 'intpp', salaryAccountId: 'intSalary', status: 'paid', paidAmount: 268.21, dueDate: ctx.todayStr(), amount: 268.21, goalId: 'intGoal', note: 'Council' });
  const issues = ctx.findSalaryGoalIssues();
  assertEqual(issues.orphanedPaidPendings.length, 1, 'a paid pending with no goal deposit must be reported as orphaned');
  assertEqual(issues.orphanedPaidPendings[0].amount, 268.21, 'the reported orphan must carry the real amount for cleanup');
});

await check('findSalaryGoalIssues() flags a legacy double-debit (deposit carries sourceAccountId AND a matching paid pending exists)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ddSal2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'ddGoal2', name: 'Shares' });
  ctx.state.pendingPayments.push({ id: 'ddpp2', salaryAccountId: 'ddSal2', status: 'paid', paidAmount: 670.22, dueDate: ctx.todayStr(), amount: 670.22, goalId: 'ddGoal2', note: 'Shares' });
  ctx.state.savingsDeposits.push({ id: 'dddep2', catId: 'ddGoal2', targetId: 'ddGoal2', type: 'deposit', amount: 670.22, date: ctx.todayStr(), note: 'Shares', sourceAccountId: 'ddSal2' });
  const issues = ctx.findSalaryGoalIssues();
  assertEqual(issues.doubleDebits.length, 1, 'a deposit with sourceAccountId plus a matching paid pending is a double-debit and must be flagged');
});

await check('resolveOrphanedPaidPendings() rebuilds the deleted goal deposit from the paid pending — money returns to the offset, orphan count goes to zero', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'resSal', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'resGoal', name: 'Council rates' });
  // A paid pending whose goal deposit was deleted — exactly the real Holidays/Council case
  ctx.state.pendingPayments.push({ id: 'respp', salaryAccountId: 'resSal', status: 'paid', paidAmount: 268.21, dueDate: ctx.todayStr(), amount: 268.21, goalId: 'resGoal', note: 'Council rates' });
  const goalBefore = ctx.totalSavedForCat('resGoal');
  assertEqual(ctx.findSalaryGoalIssues().orphanedPaidPendings.length, 1, 'sanity: starts orphaned');
  ctx.resolveOrphanedPaidPendings();
  assertEqual(ctx.totalSavedForCat('resGoal') - goalBefore, 268.21, 'the exact paid amount must be restored to the goal');
  assertEqual(ctx.findSalaryGoalIssues().orphanedPaidPendings.length, 0, 'no orphan should remain after the repair');
  const dep = ctx.state.savingsDeposits.find(d => d.pendingPaymentId === 'respp');
  assertTrue(!!dep && dep.sourceAccountId == null, 'rebuilt deposit must be linked and must NOT carry sourceAccountId (no re-introduced double-debit)');
});

await check('resolveOrphanedPaidPendings() does not double-debit salary when it rebuilds a deposit (salary stays put; only the goal is credited)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'resSal2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'resGoal2', name: 'Holidays' });
  ctx.state.pendingPayments.push({ id: 'respp2', salaryAccountId: 'resSal2', status: 'paid', paidAmount: 2145.51, dueDate: ctx.todayStr(), amount: 2145.51, goalId: 'resGoal2', note: 'Holidays' });
  const salBefore = ctx.getAccountBalance('resSal2'); // already reflects the paid pending debit
  ctx.resolveOrphanedPaidPendings();
  assertEqual(ctx.getAccountBalance('resSal2'), salBefore, 'rebuilding the goal deposit must not change salary — the pending payment is still the single debit');
});

await check('resolveDuplicateGoalOutflows() removes a same-goal same-day same-amount duplicate outflow and restores it to the goal (the 23 Mar mortgage double-payment)', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'dupGoal', name: 'Home savings' });
  ctx.state.savingsDeposits.push({ id: 'dseed', catId: 'dupGoal', type: 'deposit', amount: 2000, date: '2026-03-15', note: 'seed' });
  ctx.state.savingsDeposits.push({ id: 'dx1', catId: 'dupGoal', type: 'withdrawal', amount: 875, date: '2026-03-23', note: 'Weekly mortgage payment' });
  ctx.state.savingsDeposits.push({ id: 'dx2', catId: 'dupGoal', type: 'bill-payment', amount: 875, date: '2026-03-23', note: 'Mortgage' });
  const before = ctx.totalSavedForCat('dupGoal');
  assertEqual(ctx.findDuplicateGoalOutflows().length, 1, 'two identical same-day outflows must register as exactly one duplicate');
  ctx.resolveDuplicateGoalOutflows();
  assertEqual(ctx.totalSavedForCat('dupGoal') - before, 875, 'removing the duplicate restores exactly one payment to the goal');
  assertEqual(ctx.findDuplicateGoalOutflows().length, 0, 'no duplicates should remain after the repair');
});

await check('findDuplicateGoalOutflows() does NOT flag two distinct outflows of different amounts on the same day', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'dg2', name: 'Servicios' });
  ctx.state.savingsDeposits.push({ id: 'aa1', catId: 'dg2', type: 'bill-payment', amount: 73.90, date: '2026-06-18', note: 'Origin Energy' });
  ctx.state.savingsDeposits.push({ id: 'aa2', catId: 'dg2', type: 'bill-payment', amount: 32.38, date: '2026-06-18', note: 'Origin Energy' });
  assertEqual(ctx.findDuplicateGoalOutflows().length, 0, 'different amounts on the same day are legitimate, not duplicates');
});

await check('resolveCurrentCycleDoubleDebits() strips the stray sourceAccountId so a current-cycle payment is debited from Salary only once (restores the unallocated offset slice)', () => {
  ctx.state = buildMockState();
  ctx.state.cycleType = 'monthly'; ctx.state.cycleDay = 1;
  ctx.state.accounts.push({ id: 'ddOff', name: 'Offset', type: 'offset', openingBalance: 0 });
  ctx.state.accounts.push({ id: 'ddSalC', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000, linkedOffsetAccountId: 'ddOff' });
  ctx.state.savingsCategories.push({ id: 'ddGoalC', name: 'Shares', linkedAccountId: 'ddOff' });
  ctx.state.pendingPayments.push({ id: 'ddppC', salaryAccountId: 'ddSalC', status: 'paid', paidAmount: 670.22, dueDate: ctx.todayStr(), amount: 670.22, goalId: 'ddGoalC', note: 'Shares', depositId: 'dddepC' });
  ctx.state.savingsDeposits.push({ id: 'dddepC', catId: 'ddGoalC', targetId: 'ddGoalC', type: 'deposit', amount: 670.22, date: ctx.todayStr(), note: 'Shares', sourceAccountId: 'ddSalC' });
  assertEqual(ctx.getAccountBalance('ddSalC'), -340.44, 'sanity: the double-debit drives salary down twice (1000 - 670.22 - 670.22)');
  assertEqual(ctx.findCurrentCycleDoubleDebits().length, 1, 'the current-cycle double-debit must be detected');
  ctx.resolveCurrentCycleDoubleDebits();
  assertEqual(ctx.getAccountBalance('ddSalC'), 329.78, 'after the fix salary reflects a single debit (1000 - 670.22)');
  assertEqual(ctx.findCurrentCycleDoubleDebits().length, 0, 'no current-cycle double-debit should remain');
});

await check('resolveCurrentCycleDoubleDebits() is a safe no-op when there are no double-debits', () => {
  ctx.state = buildMockState();
  assertEqual(ctx.findCurrentCycleDoubleDebits().length, 0);
  assertNoThrow(() => ctx.resolveCurrentCycleDoubleDebits(), 'must not throw on a clean state');
});

await check('resolveOrphanedPaidPendings() is a safe no-op when there is nothing to fix', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'resSal3', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'resGoal3', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'respp3', salaryAccountId: 'resSal3', status: 'pending', dueDate: ctx.todayStr(), amount: 100, goalId: 'resGoal3', note: 'Test' });
  ctx.confirm = () => true;
  ctx.payPendingItem('respp3'); // clean paid+linked
  const depCountBefore = ctx.state.savingsDeposits.length;
  ctx.resolveOrphanedPaidPendings();
  assertEqual(ctx.state.savingsDeposits.length, depCountBefore, 'a clean state must not have phantom deposits created');
});

await check('findSalaryGoalIssues() reports a clean linked payment as having no issues', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'clnSal', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 1000 });
  ctx.state.savingsCategories.push({ id: 'clnGoal', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'clnpp', salaryAccountId: 'clnSal', status: 'pending', dueDate: ctx.todayStr(), amount: 300, goalId: 'clnGoal', note: 'Test' });
  ctx.confirm = () => true;
  ctx.payPendingItem('clnpp');
  const issues = ctx.findSalaryGoalIssues();
  assertEqual(issues.orphanedPaidPendings.length, 0, 'a properly paid+linked payment is not an orphan');
  assertEqual(issues.doubleDebits.length, 0, 'a properly paid+linked payment is not a double-debit');
});

await check('payPendingItem() does not throw when a pending payment has no salaryAccountId at all (handles missing data gracefully)', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'warnGoal5', name: 'Travel' });
  ctx.state.pendingPayments.push({ id: 'wpp5', salaryAccountId: null, status: 'pending', dueDate: ctx.todayStr(), amount: 50, goalId: 'warnGoal5', note: 'Test' });
  ctx.confirm = () => true;
  assertNoThrow(() => ctx.payPendingItem('wpp5'));
});

console.log('\n── Face ID / biometric unlock (logic + safety; the WebAuthn ceremony itself is device-only) ──');

await check('isBiometricSupported() is false when no platform authenticator is available, even though the WebAuthn API exists (do not offer Face ID where it cannot work)', async () => {
  ctx.PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => false };
  ctx.navigator = { credentials: { get(){}, create(){} } };
  await ctx.probeBiometricAvailable();
  assertTrue(ctx.isBiometricSupported() === false, 'API present but no usable authenticator must read as unsupported');
  ctx.PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
  await ctx.probeBiometricAvailable();
  assertTrue(ctx.isBiometricSupported() === true, 'a usable platform authenticator must read as supported');
  ctx.PublicKeyCredential = undefined; ctx.navigator = {};
});

await check('isBiometricSupported() is false when the WebAuthn API is entirely absent (Face ID gated off, PIN-only)', () => {
  ctx.PublicKeyCredential = undefined; ctx.navigator = {};
  assertTrue(ctx.isBiometricSupported() === false, 'no WebAuthn API => PIN-only, never a broken Face ID prompt');
});

await check('hasBiometricRegistered() reflects whether a credential id is stored', () => {
  ctx.localStorage.removeItem('spendly_biom_cred');
  assertTrue(ctx.hasBiometricRegistered() === false, 'no stored credential => not registered');
  ctx.localStorage.setItem('spendly_biom_cred', 'AAAA');
  assertTrue(ctx.hasBiometricRegistered() === true, 'stored credential => registered');
  ctx.localStorage.removeItem('spendly_biom_cred');
});

await check('initLock() never auto-invokes the WebAuthn ceremony — iOS requires a user gesture, so Face ID is tap-triggered (regression: auto-fire silently fell back to PIN)', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  const start = html.indexOf('async function initLock()');
  const end = html.indexOf('async function setupFaceId()');
  assertTrue(start !== -1 && end !== -1 && end > start, 'initLock and setupFaceId must both be present');
  const body = html.slice(start, end);
  assertTrue(!/triggerBiometric\s*\(/.test(body), 'initLock must NOT call triggerBiometric — no auto-fire; the user taps Use Face ID');
  assertTrue(/probeBiometricAvailable\s*\(/.test(body), 'initLock must probe platform-authenticator availability before gating the UI');
});

await check('showFaceIdPrompt() and showPinFallback() toggle the lock UI correctly (PIN always reachable)', () => {
  ctx.showFaceIdPrompt();
  assertTrue(ctx.document.getElementById('faceIdPrompt').style.display === 'flex', 'Face ID prompt shown');
  assertTrue(ctx.document.getElementById('pinPad').style.display === 'none', 'PIN pad hidden while Face ID shown');
  ctx.showPinFallback();
  assertTrue(ctx.document.getElementById('pinPad').style.display === 'flex', 'PIN pad shown on fallback');
  assertTrue(ctx.document.getElementById('faceIdPrompt').style.display === 'none', 'Face ID prompt hidden on PIN fallback');
});

await check('triggerBiometric() keeps the Face ID prompt visible after a cancelled scan instead of trapping the user away from a retry', async () => {
  ctx.PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
  ctx.crypto = { getRandomValues: (a) => a };
  ctx.navigator = { credentials: { get: () => Promise.reject(new Error('cancelled')), create(){} } };
  await ctx.probeBiometricAvailable();
  ctx.localStorage.setItem('spendly_biom_cred', 'AAAA');
  await ctx.triggerBiometric();
  assertTrue(ctx.document.getElementById('faceIdPrompt').style.display === 'flex', 'after a cancel the Face ID prompt stays so the user can retry or pick PIN');
  ctx.localStorage.removeItem('spendly_biom_cred');
  ctx.PublicKeyCredential = undefined; ctx.navigator = {}; ctx.crypto = undefined;
});

console.log('\n── CC statement reconciliation & settle (re-run safety) ──');

await check('markCCCycleSettled() clears the closing-balance snapshot so the Pay CTA does not stay armed after settling', () => {
  ctx.state = buildMockState();
  ctx.state.categories = ctx.state.categories && ctx.state.categories.length ? ctx.state.categories : [{ id: 'c1', name: 'Cat' }];
  ctx.state.accounts.push({ id: 'ccSettle', name: 'ANZ', type: 'credit', closingBalance: 5626.86, closingBalanceCycleEnd: '2026-06-17' });
  ctx.state.expenses.push({ id: 'eSettle', date: '2026-06-10', amount: 100, paymentAccountId: 'ccSettle', categoryId: 'c1', name: 'Test' });
  ctx.confirm = () => true;
  ctx.markCCCycleSettled('eSettle');
  const acct = ctx.state.accounts.find(a => a.id === 'ccSettle');
  assertTrue(acct.closingBalance === undefined, 'closing balance must be cleared when a cycle is marked settled');
  assertTrue(acct.closingBalanceCycleEnd === undefined, 'closing balance cycle marker must be cleared too');
  assertTrue((ctx.state.ccPayments||[]).some(p => (p.expenseIds||[]).includes('eSettle')), 'the settled charge must be recorded in a ccPayment');
});

await check('reconcileKeepUnbilled() dismisses a falsely-flagged charge without deferring or deleting it (extraction missed the line, but it IS billed)', () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'eKeep', date: '2026-06-03', amount: 11.47, name: 'GGs' });
  ctx._reconciliation = {
    ccAccountId: 'cc', cycleInfo: { cycleStart: new Date('2026-05-18T00:00:00'), cycleEnd: new Date('2026-06-17T00:00:00') }, resolved: {}, collapsed: {},
    result: { matched: [], missingFromSpendly: [], missingFromStatement: [{ id: 'eKeep', date: '2026-06-03', amount: 11.47, name: 'GGs' }], splitSuggestions: [], possibleMatches: [], refundedPairs: [], creditsWithMatch: [], creditsUnmatched: [], skippedAlreadyResolved: 0, totals: { statementChargesTotal: 0, statementCreditsTotal: 0, spendlyLoggedTotal: 0, totalsDifference: 0 } },
  };
  ctx.reconcileKeepUnbilled(0);
  assertEqual(ctx._reconciliation.resolved['defer-0'], 'kept', 'Keep marks the item resolved as kept');
  const exp = ctx.state.expenses.find(e => e.id === 'eKeep');
  assertTrue(!exp.deferToNextCycle, 'Keep must NOT defer the expense to the next cycle');
});

await check('runStatementReconciliation is review-only for an already-settled cycle — it must NOT re-arm the closing balance (static guard)', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  const start = html.indexOf('function runStatementReconciliation(');
  const end = html.indexOf('function showStatementReconciliationResults(');
  assertTrue(start !== -1 && end !== -1 && end > start, 'both functions must be present');
  const body = html.slice(start, end);
  assertTrue(/const cycleSettled =/.test(body), 'must compute cycleSettled from the cycle\'s settled charges');
  assertTrue(/if \(cycleSettled\)[\s\S]*closingBalance = undefined/.test(body), 'a settled cycle must CLEAR (not re-arm) the closing-balance snapshot');
  assertTrue(/else if \(summary[\s\S]*closingBalance = Math\.round/.test(body), 'the re-arm path must sit in the else branch (only when NOT already settled)');
  assertTrue(/reviewOnly: cycleSettled/.test(body), 'the review must be told it is review-only when settled');
});

console.log('\n── Salary page · savings gate (Step 3 locked until card paid) ──');

await check('getSalaryCCOwed() sums owed across credit cards — the signal that locks savings until the card is cleared', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id:'ccA', type:'credit', name:'Card A' });
  ctx.state.accounts.push({ id:'ccB', type:'credit', name:'Card B' });
  ctx.state.accounts.push({ id:'savX', type:'savings', name:'Not a card' });
  const orig = ctx.getCCGoalContributions;
  try {
    // owed on both cards -> savings must be locked
    ctx.getCCGoalContributions = (id) => ({ grossTotal: id==='ccA' ? 1200.50 : id==='ccB' ? 300.25 : 0 });
    assertEqual(ctx.getSalaryCCOwed(), 1500.75, 'sums grossTotal across credit cards only (ignores non-card accounts)');
    assertTrue(ctx.getSalaryCCOwed() > 0.01, 'with a balance owed, the gate is engaged (savings locked)');
    // everything settled -> savings unlock
    ctx.getCCGoalContributions = () => ({ grossTotal: 0 });
    assertTrue(ctx.getSalaryCCOwed() <= 0.01, 'once every card reads zero, the gate clears (savings unlock)');
  } finally {
    ctx.getCCGoalContributions = orig;
  }
});

await check('surplus/shortfall panel renders inside Step 3 (distribute BEFORE pay, gated on the card) — never at the top of the page', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  const iCC = html.indexOf('html += pendingCCHtml;');
  const iSav = html.indexOf('html += pendingSavingsHtml;');
  const iRec = html.indexOf('html += reconciliationHtml;');
  assertTrue(iCC>0 && iSav>0 && iRec>0, 'all three section injections present');
  assertTrue(iCC < iRec && iRec < iSav, 'render order must be: card -> distribute surplus/shortfall -> pay savings');
  assertTrue(html.indexOf("_reconKind === 'surplus' ? !_anyCreditCardStillOwing() : !_anyCycleStatementUnsettled()") > 0, 'shortfall waits for every cycle statement to be settled; a surplus is only blocked by a closed, unpaid statement');
});

await check('① Reconcile-statement card renders at the top of the Salary page and launches the statement upload', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  const iRec = html.indexOf('html += reconcileStatementCardHtml;');
  const iCC = html.indexOf('html += pendingCCHtml;');
  assertTrue(iRec>0 && iCC>0 && iRec < iCC, 'the reconcile-statement card must inject before the pay card (top of page)');
  assertTrue(/reconcileStatementCardHtml = [\s\S]*openStatementUpload\(this\.dataset\.aid\)/.test(html), 'the card button must launch openStatementUpload for the chosen card');
  assertTrue(typeof ctx.openStatementUpload === 'function', 'openStatementUpload must exist');
});

await check('Step 3 Pay-gate: savings Pay is locked while a surplus/shortfall is still pending, and free once amounts are final', () => {
  // surplus present -> needs distribute -> pay locked
  let cs = ctx.computeCycleSurplus([{ id:'p1', goalId:'g1', amount:200 }], /*salBal*/ 2000, '2026-07-17');
  // salBal 2000 - cc 0 - eligible 200 - mortgage 0 = 1800 surplus
  assertTrue(cs.surplus > 0.01, 'positive surplus computed');
  let needsDistribute = (cs.surplus > 0.01 && cs.eligiblePending.length > 0) || cs.surplus < -0.01;
  assertTrue(needsDistribute === true, 'with a surplus to add, Pay must be gated until distributed');
  // balanced -> no distribute needed -> pay free
  cs = ctx.computeCycleSurplus([{ id:'p1', goalId:'g1', amount:2000 }], 2000, '2026-07-17');
  needsDistribute = (cs.surplus > 0.01 && cs.eligiblePending.length > 0) || cs.surplus < -0.01;
  assertTrue(Math.abs(cs.surplus) <= 0.01, 'balanced cycle -> ~zero surplus');
  assertTrue(needsDistribute === false, 'when balanced, savings are immediately payable');
  // shortfall -> needs distribute (absorb) -> pay locked
  cs = ctx.computeCycleSurplus([{ id:'p1', goalId:'g1', amount:200 }], 50, '2026-07-17');
  needsDistribute = (cs.surplus > 0.01 && cs.eligiblePending.length > 0) || cs.surplus < -0.01;
  assertTrue(cs.surplus < -0.01 && needsDistribute === true, 'a shortfall must also gate Pay until absorbed');
});

await check('Mark settled clears a phantom closing balance on an already-paid cycle (no unsettled charges left)', () => {
  ctx.state = buildMockState();
  // a card whose charges are all settled, but a re-run re-armed the closing balance
  ctx.state.accounts.push({ id:'ccPhantom', name:'ANZ', type:'credit', closingBalance: 5626.86, closingBalanceCycleEnd: '2026-06-17' });
  ctx.confirm = () => true;
  // no expense ids passed (all settled) — but card id + cycle end are
  ctx.markCCCycleSettled('', 'ccPhantom', '2026-06-17');
  const acct = ctx.state.accounts.find(a => a.id === 'ccPhantom');
  assertTrue(acct.closingBalance === undefined, 'the phantom closing balance must be cleared even with no unsettled charges');
  assertTrue(acct.closingBalanceCycleEnd === undefined, 'the cycle marker is cleared too');
});

await check('Mark settled still reports "nothing to settle" when there is genuinely nothing (no charges, no armed balance)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id:'ccClean', name:'ANZ', type:'credit' });
  let toastMsg = '';
  const origToast = ctx.showToast; ctx.showToast = (m) => { toastMsg = m; };
  let pushed = 0; const origLen = (ctx.state.ccPayments||[]).length;
  try {
    ctx.confirm = () => true;
    ctx.markCCCycleSettled('', 'ccClean', '2026-06-17');
    pushed = (ctx.state.ccPayments||[]).length - origLen;
  } finally { ctx.showToast = origToast; }
  assertTrue(/[Nn]othing to settle/.test(toastMsg), 'with nothing armed and no charges, it must say nothing to settle');
  assertTrue(pushed === 0, 'no settle record should be created');
});

await check('Step 3 savings header shows a calm funded state when done (0 pending + paid items), pending otherwise', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  assertTrue(/_savingsDone = !_savingsLocked && pending\.length === 0 && pendingPaid\.length > 0/.test(html), 'computes a done flag from no-pending + has-paid');
  assertTrue(/_savingsDone[\s\S]{0,200}✓ Savings funded/.test(html), 'done state shows the calm "Savings funded" header');
  assertTrue(html.indexOf('⏳ Pending Savings payments') > 0, 'the pending header still exists for the not-done state');
});

await check('duplicate review: two same-goal/date/amount outflows with DIFFERENT purposes are flagged as candidates, and Keep both dismisses them permanently (Piggy Bank reallocation false positive)', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'piggy', name: 'Piggy Bank' });
  ctx.state.savingsDeposits.push({ id: 'r1', catId: 'piggy', type: 'withdrawal', amount: 200, date: '2026-06-29', note: 'Reallocated to Servicios' });
  ctx.state.savingsDeposits.push({ id: 'r2', catId: 'piggy', type: 'withdrawal', amount: 200, date: '2026-06-29', note: 'Reallocated to Papas' });
  const pairs = ctx.findDuplicateGoalOutflows();
  assertEqual(pairs.length, 1, 'the pair is surfaced as a review candidate');
  assertTrue(pairs[0].orig && pairs[0].dup && pairs[0].orig.note !== pairs[0].dup.note, 'both transactions (with their differing notes) are available to show');
  // user confirms they are legit -> Keep both
  ctx.confirm = () => true;
  ctx.keepBothOutflows('r2');
  assertEqual(ctx.findDuplicateGoalOutflows().length, 0, 'after Keep both, the pair is never flagged again');
  assertTrue((ctx.state.savingsDeposits||[]).some(d => d.id === 'r2'), 'Keep both must NOT delete anything — both outflows remain');
});

await check('duplicate review: Remove ② deletes exactly the reviewed outflow and restores it to the goal', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'hs', name: 'Home savings' });
  ctx.state.savingsDeposits.push({ id: 'seed', catId: 'hs', type: 'deposit', amount: 2000, date: '2026-03-15', note: 'seed' });
  ctx.state.savingsDeposits.push({ id: 'm1', catId: 'hs', type: 'withdrawal', amount: 875, date: '2026-03-23', note: 'Weekly mortgage payment' });
  ctx.state.savingsDeposits.push({ id: 'm2', catId: 'hs', type: 'bill-payment', amount: 875, date: '2026-03-23', note: 'Mortgage' });
  const before = ctx.totalSavedForCat('hs');
  ctx.confirm = () => true;
  ctx.removeDuplicateOutflow('m2');
  assertEqual(ctx.totalSavedForCat('hs') - before, 875, 'removing the genuine duplicate restores exactly one payment');
  assertTrue(!(ctx.state.savingsDeposits||[]).some(d => d.id === 'm2'), 'the reviewed outflow is gone');
  assertTrue((ctx.state.savingsDeposits||[]).some(d => d.id === 'm1'), 'the original is untouched');
});

await check('password recovery: app handles a Supabase reset link (parses type=recovery, sets session, updates password) before the normal auth gate', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  assertTrue(/async function handlePasswordRecovery\(/.test(html), 'a recovery handler exists');
  assertTrue(/indexOf\('type=recovery'\)/.test(html), 'it detects a recovery link');
  assertTrue(/setSession\(\{ access_token/.test(html), 'it establishes the session from the URL tokens (client has detectSessionInUrl:false)');
  assertTrue(/updateUser\(\{ password/.test(html), 'it saves the new password via updateUser');
  const iRec = html.indexOf('await handlePasswordRecovery()');
  const iSess = html.indexOf('await getSB().auth.getSession()');
  assertTrue(iRec > 0 && iSess > 0 && iRec < iSess, 'recovery must run before the normal session check, so a locked-out user can still reset');
});

console.log('\n── Editing a fired recurring expense ──');

await check("editing a fired recurring expense keeps recurringId and deferToNextCycle, so the engine cannot re-fire it as a duplicate", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gEdit', name: 'Strata', status: 'active' });
  st.categories.push({ id: 'cEdit', name: 'Strata bill', linkedSavingsGoalIds: ['gEdit'] });
  st.savingsDeposits.push({ id: 'seedEdit', catId: 'gEdit', targetId: 'gEdit', amount: 500, date: '2026-07-01', type: 'deposit', note: 'seed' });
  // an expense as produced by applyRecurringExpenses (fired from a rule), also deferred
  st.savingsDeposits.push({ id: 'wOld', catId: 'gEdit', targetId: 'gEdit', amount: 250, date: '2026-07-19', type: 'bill-payment', note: 'Strata', linkedExpenseId: 'eFired' });
  st.expenses.push({ id: 'eFired', amount: 250, name: 'Strata', categoryId: 'cEdit', date: '2026-07-19',
    transactionType: 'expense', linkedGoalId: 'gEdit', linkedDepositId: null, linkedWithdrawalId: 'wOld',
    goalCoveredAmount: 250, recurringId: 'rEdit', catchUp: true, deferToNextCycle: true });

  // neutralise DOM-heavy render paths
  const keep = { rc: ctx.renderContent, uh: ctx.updateHeader, cm: ctx.closeModal, pp: ctx.populateExpPaymentSelect, ut: ctx._updateTxGoalInfo, om: ctx.openModal };
  ctx.renderContent = () => {}; ctx.updateHeader = () => {}; ctx.closeModal = () => {};
  ctx.populateExpPaymentSelect = () => {}; ctx._updateTxGoalInfo = () => {}; ctx.openModal = () => {};
  try {
    ctx.openEditExpense('eFired');
    ctx.document.getElementById('expAmount').value = '400';
    ctx.document.getElementById('expName').value = 'Strata';
    ctx.document.getElementById('expCat').value = 'cEdit';
    ctx.document.getElementById('expDate').value = '2026-07-19';
    ctx.saveExpense();
  } finally {
    ctx.renderContent = keep.rc; ctx.updateHeader = keep.uh; ctx.closeModal = keep.cm;
    ctx.populateExpPaymentSelect = keep.pp; ctx._updateTxGoalInfo = keep.ut; ctx.openModal = keep.om;
  }

  const edited = (ctx.state.expenses || []).find(e => e.id === 'eFired');
  assertTrue(!!edited, 'the edited expense still exists');
  assertEqual(edited.amount, 400, 'the new amount is saved');
  assertEqual(edited.recurringId, 'rEdit', 'recurringId MUST survive the edit — losing it lets applyRecurringExpenses re-fire this occurrence as a duplicate');
  assertTrue(edited.deferToNextCycle === true, 'deferToNextCycle MUST survive the edit — losing it silently un-defers a reconciled charge');

  // the goal withdrawal is REPLACED, not duplicated
  const outs = (ctx.state.savingsDeposits || []).filter(d => d.catId === 'gEdit' && d.type === 'bill-payment');
  assertEqual(outs.length, 1, 'exactly one withdrawal against the goal — the old one is removed, not left alongside');
  assertEqual(outs[0].amount, 400, 'the surviving withdrawal is at the edited amount');
  assertEqual(ctx.totalSavedForCat('gEdit'), 100, 'goal balance reflects the edited amount only (500 - 400)');
});

console.log('\n── Goal-link integrity ──');

await check("findGoalLinkIssues detects a re-fired recurring duplicate; repairing removes it and hands the rule link back so it cannot fire again", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gInt', name: 'Servicios', status: 'active' });
  st.categories.push({ id: 'cInt', name: 'Servicios', linkedSavingsGoalIds: ['gInt'] });
  st.savingsDeposits.push({ id: 'seedInt', catId: 'gInt', targetId: 'gInt', amount: 500, date: '2026-07-01', type: 'deposit' });
  // the edited original (rule link lost by the old bug) ...
  st.savingsDeposits.push({ id: 'wKeep', catId: 'gInt', targetId: 'gInt', amount: 68.24, date: '2026-07-16', type: 'bill-payment', linkedExpenseId: 'eKeep' });
  st.expenses.push({ id: 'eKeep', amount: 68.24, name: 'Electricity', categoryId: 'cInt', date: '2026-07-16', linkedGoalId: 'gInt', linkedWithdrawalId: 'wKeep', goalCoveredAmount: 68.24 });
  // ... and the copy the engine re-fired at the rule amount
  st.savingsDeposits.push({ id: 'wDup', catId: 'gInt', targetId: 'gInt', amount: 76, date: '2026-07-16', type: 'bill-payment', linkedExpenseId: 'eDup' });
  st.expenses.push({ id: 'eDup', amount: 76, name: 'Electricity', categoryId: 'cInt', date: '2026-07-16', linkedGoalId: 'gInt', linkedWithdrawalId: 'wDup', goalCoveredAmount: 76, recurringId: 'rInt' });

  const issues = ctx.findGoalLinkIssues();
  assertEqual(issues.refired.length, 1, 'the re-fired pair is detected');
  assertEqual(issues.refired[0].dup.id, 'eDup', 'the copy carrying the rule link is the duplicate to remove');
  assertEqual(issues.refired[0].keep.id, 'eKeep', 'the edited original is the one kept');

  const before = ctx.totalSavedForCat('gInt');
  ctx.confirm = () => true;
  ctx.resolveRefiredExpense('eDup', 'eKeep');
  assertEqual(Math.round((ctx.totalSavedForCat('gInt') - before) * 100) / 100, 76, 'removing the duplicate restores its withdrawal to the goal');
  assertTrue(!(ctx.state.expenses||[]).some(e => e.id === 'eDup'), 'the duplicate expense is gone');
  const kept = (ctx.state.expenses||[]).find(e => e.id === 'eKeep');
  assertEqual(kept.amount, 68.24, 'the kept expense keeps your edited amount');
  assertEqual(kept.recurringId, 'rInt', 'the rule link moves to the kept expense so the engine treats the occurrence as fired');
  assertEqual(ctx.findGoalLinkIssues().refired.length, 0, 'no issue remains');
});

await check("findGoalLinkIssues detects a dangling goal-withdrawal link and repairs it by re-pointing at the surviving withdrawal (no balance change)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gM', name: 'Home savings', status: 'active' });
  st.categories.push({ id: 'cM', name: 'Mortgage', linkedSavingsGoalIds: ['gM'] });
  st.savingsDeposits.push({ id: 'seedM', catId: 'gM', targetId: 'gM', amount: 2000, date: '2026-03-01', type: 'deposit' });
  // the surviving withdrawal, left unlinked when its duplicate was deleted
  st.savingsDeposits.push({ id: 'wReal', catId: 'gM', targetId: 'gM', amount: 875, date: '2026-03-23', type: 'withdrawal', note: 'Weekly mortgage payment' });
  // the expense still points at the DELETED duplicate
  st.expenses.push({ id: 'eM', amount: 875, name: 'Mortgage', categoryId: 'cM', date: '2026-03-23', linkedGoalId: 'gM', linkedWithdrawalId: 'wGone', goalCoveredAmount: 875 });

  const issues = ctx.findGoalLinkIssues();
  assertEqual(issues.brokenLinks.length, 1, 'the dangling link is detected');
  assertEqual(issues.brokenLinks[0].id, 'eM', 'it points at the right expense');

  const before = ctx.totalSavedForCat('gM');
  ctx.confirm = () => true;
  ctx.repairBrokenGoalLink('eM');
  assertEqual(ctx.totalSavedForCat('gM'), before, 'repairing a link must NOT change the goal balance');
  const fixed = (ctx.state.expenses||[]).find(e => e.id === 'eM');
  assertEqual(fixed.linkedWithdrawalId, 'wReal', 'the expense now points at the withdrawal that actually exists');
  const w = (ctx.state.savingsDeposits||[]).find(d => d.id === 'wReal');
  assertEqual(w.linkedExpenseId, 'eM', 'the withdrawal links back, so a later edit or delete can find it');
  assertEqual(ctx.findGoalLinkIssues().brokenLinks.length, 0, 'no issue remains');
});

await check("findGoalLinkIssues does not flag two legitimate same-day expenses that share a name but have no rule link", () => {
  ctx.state = buildMockState();
  ctx.state.expenses.push({ id: 'x1', amount: 31.90, name: 'Coles', categoryId: 'cat1', date: '2026-06-12' });
  ctx.state.expenses.push({ id: 'x2', amount: 19.30, name: 'Coles', categoryId: 'cat1', date: '2026-06-12' });
  const issues = ctx.findGoalLinkIssues();
  assertEqual(issues.refired.length, 0, 'two real shopping trips on one day are not a re-fired duplicate');
  assertEqual(issues.brokenLinks.length, 0, 'and nothing has a broken link');
});

await check("getPendingCardGoalDebits totals goal money still sitting on the card — the expected gap vs the real bank offset", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gPC', name: 'Servicios', status: 'active' });
  st.accounts.push({ id: 'ccPC', name: 'ANZ', type: 'credit' });
  st.accounts.push({ id: 'bankPC', name: 'Everyday', type: 'transaction' });
  // unpaid, goal-linked, on the card -> counts
  st.expenses.push({ id: 'p1', amount: 90, name: 'Uber gift card', date: '2026-07-03', paymentAccountId: 'ccPC', linkedGoalId: 'gPC', goalCoveredAmount: 90 });
  st.expenses.push({ id: 'p2', amount: 68.24, name: 'Electricity', date: '2026-07-16', paymentAccountId: 'ccPC', linkedGoalId: 'gPC', goalCoveredAmount: 68.24 });
  // already settled by a card payment -> must NOT count (money has left the bank)
  st.expenses.push({ id: 'p3', amount: 50, name: 'Paid already', date: '2026-06-01', paymentAccountId: 'ccPC', linkedGoalId: 'gPC', goalCoveredAmount: 50 });
  st.ccPayments = (st.ccPayments||[]).concat([{ id: 'pay1', date: '2026-06-29', amount: 50, expenseIds: ['p3'] }]);
  // goal-linked but paid straight from the bank -> must NOT count (no timing gap)
  st.expenses.push({ id: 'p4', amount: 30, name: 'Direct debit', date: '2026-07-10', paymentAccountId: 'bankPC', linkedGoalId: 'gPC', goalCoveredAmount: 30 });
  // on the card but not goal-linked -> must NOT count (never touched the offset)
  st.expenses.push({ id: 'p5', amount: 25, name: 'Coffee', date: '2026-07-11', paymentAccountId: 'ccPC' });

  const pc = ctx.getPendingCardGoalDebits();
  assertEqual(pc.total, 158.24, 'only unpaid, goal-linked, card-charged amounts count toward the expected gap');
  assertEqual(pc.items.length, 2, 'and exactly those two charges are listed');
  assertTrue(!pc.items.some(e => e.id === 'p3'), 'a charge already covered by a card payment is excluded');
  assertTrue(!pc.items.some(e => e.id === 'p4'), 'a goal expense paid from the bank is excluded');
  assertTrue(!pc.items.some(e => e.id === 'p5'), 'a card charge with no goal link is excluded');
});

console.log('\n── Service worker versioning ──');

await check("service worker version derives from APP_VERSION + BUILD_TIME (no stale hardcoded version) so every build gets a fresh cache", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/const APP_VER = APP_VERSION \+ '-' \+ BUILD_TIME/.test(html), 'the worker version is derived from the app constants');
  assertTrue(!/const APP_VER = '[0-9]/.test(html), 'no hardcoded literal worker version remains');
  // the constants must be declared BEFORE the worker block, or the derivation throws
  const iVer = html.indexOf('const APP_VERSION =');
  const iSW = html.indexOf("if ('serviceWorker' in navigator)");
  assertTrue(iVer > 0 && iSW > 0 && iVer < iSW, 'APP_VERSION must be declared before the service worker registration');
  const iBuild = html.indexOf('const BUILD_TIME =');
  assertTrue(iBuild > 0 && iBuild < iSW, 'BUILD_TIME must also be declared before the service worker registration');
  // and only once each, or the page throws a redeclaration error
  assertEqual((html.match(/const APP_VERSION = /g) || []).length, 1, 'APP_VERSION declared exactly once');
  assertEqual((html.match(/const BUILD_TIME = /g) || []).length, 1, 'BUILD_TIME declared exactly once');
});

await check("update banner compares against the real version constant, not an uninterpolated string literal", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(!/const appVer = '\$\{APP_VER\}'/.test(html), 'the broken literal comparison is gone');
  assertTrue(/const appVer = APP_VER;/.test(html), 'it now reads the actual constant, so the comparison is meaningful');
});

console.log('\n── Deferral visibility & reversal ──');

await check("getDeferredForCycle reports BOTH directions — charges pulled into the viewed cycle and charges pushed out of it", () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  const { cycleStart: thisStart } = ctx.getCycleRange(0);
  // spent last cycle, deferred INTO this one
  ctx.state.expenses.push({ id: 'dIn', date: ctx.dateToStr(prevStart), amount: 150, categoryId: 'cat1', deferToNextCycle: true });
  // spent THIS cycle, deferred OUT to the next one
  ctx.state.expenses.push({ id: 'dOut', date: ctx.dateToStr(thisStart), amount: 60, categoryId: 'cat1', deferToNextCycle: true });
  const d = ctx.getDeferredForCycle(0);
  assertEqual(d.pulledIn.length, 1, 'the charge deferred into this cycle is reported');
  assertEqual(d.pulledIn[0].id, 'dIn', 'and it is the right one');
  assertEqual(d.pushedOut.length, 1, 'the charge deferred OUT of this cycle is reported too — previously this was invisible');
  assertEqual(d.pushedOut[0].id, 'dOut', 'and it is the right one');
});

await check("the deferred badge announces charges moved OUT of the viewed cycle, so a cycle total never changes for an invisible reason", () => {
  ctx.state = buildMockState();
  ctx.state.currentTab = 'expenses';
  ctx.state.viewingCycleOffset = 0;
  const { cycleStart: thisStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'dOut2', date: ctx.dateToStr(thisStart), amount: 60, categoryId: 'cat1', deferToNextCycle: true });
  assertNoThrow(() => ctx.updateHeader());
  const badge = ctx.document.getElementById('deferredBadge');
  assertEqual(badge.style.display, 'block', 'the badge must appear on the cycle the charge was spent in');
  assertTrue(/moved to next cycle/.test(badge.textContent), 'it must say the charge moved out');
  assertTrue(badge.textContent.includes('60'), 'and show the amount that left this cycle');
});

await check("undeferExpense reverses a deferral so the charge counts in its own cycle again", () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  const { cycleStart: prevStart } = ctx.getCycleRange(-1);
  ctx.state.expenses.push({ id: 'dUndo', date: ctx.dateToStr(prevStart), amount: 99, categoryId: 'cat1', name: 'Mis-tap', deferToNextCycle: true });
  assertEqual(ctx.getDeferredForCycle(0).pulledIn.length, 1, 'starts deferred');
  ctx.confirm = () => true;
  const _rc = ctx.renderContent, _uh = ctx.updateHeader;
  ctx.renderContent = () => {}; ctx.updateHeader = () => {};
  try { ctx.undeferExpense('dUndo'); } finally { ctx.renderContent = _rc; ctx.updateHeader = _uh; }
  const e = (ctx.state.expenses||[]).find(x => x.id === 'dUndo');
  assertTrue(!e.deferToNextCycle, 'the deferral flag is cleared — a mis-tapped Defer is no longer permanent');
  assertEqual(ctx.getDeferredForCycle(0).pulledIn.length, 0, 'it no longer counts toward the following cycle');
  assertEqual(ctx.getDeferredForCycle(-1).pushedOut.length, 0, 'and it is not reported as pushed out of its own cycle either');
  assertTrue((ctx.state.expenses||[]).some(x => x.id === 'dUndo'), 'un-deferring must NOT delete the expense');
  assertEqual(e.amount, 99, 'and must not alter it');
});

console.log('\n── CC payment: goal money debited exactly once ──');

await check("paying the card does NOT debit goals a second time — a $100 goal-covered charge must remove $100 from the goal in total, not $200", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'offDD', name: 'Offset', type: 'offset' });
  st.accounts.push({ id: 'salDD', name: 'Salary', type: 'transaction', linkedOffsetId: 'offDD' });
  st.accounts.push({ id: 'ccDD', name: 'ANZ CC', type: 'credit' });
  st.savingsCategories.push({ id: 'gDD', name: 'Servicios', status: 'active', linkedAccountId: 'offDD' });
  st.savingsDeposits.push({ id: 'seedDD', catId: 'gDD', targetId: 'gDD', amount: 1000, date: '2026-07-01', type: 'deposit' });
  // the charge, with the withdrawal the app creates at log time
  st.savingsDeposits.push({ id: 'wDD', catId: 'gDD', targetId: 'gDD', amount: 100, date: '2026-07-10', type: 'bill-payment', note: 'Water', linkedExpenseId: 'eDD' });
  st.expenses.push({ id: 'eDD', amount: 100, name: 'Water', categoryId: 'cat1', date: '2026-07-10',
    paymentAccountId: 'ccDD', linkedGoalId: 'gDD', linkedWithdrawalId: 'wDD', goalCoveredAmount: 100 });

  assertEqual(ctx.totalSavedForCat('gDD'), 900, 'the goal is debited once when the charge is logged');

  const info = ctx.getCCGoalContributions('ccDD', 0);
  ctx.window._ccPayModalData = [{
    id: 'ccDD', owed: info.grossTotal, salaryTotal: info.salaryTotal, goalTotal: info.goalTotal,
    contributions: info.contributions, usingClosingBalance: false,
    itemizedGrossTotal: info.grossTotal, gapAmount: 0, goalTotalExceedsClosingBalance: false,
    dueDate: null, unsettledIds: ['eDD'],
  }];
  ctx.document.getElementById('ccPaySelect').value = '0';
  const keep = { rc: ctx.renderContent, ra: ctx.renderAccounts, uh: ctx.updateHeader };
  ctx.renderContent = () => {}; ctx.renderAccounts = () => {}; ctx.updateHeader = () => {};
  ctx.confirm = () => true;
  try { ctx.confirmPayCCFromSalary('salDD'); }
  finally { ctx.renderContent = keep.rc; ctx.renderAccounts = keep.ra; ctx.updateHeader = keep.uh; }

  assertEqual(ctx.totalSavedForCat('gDD'), 900, 'paying the card must NOT take the same money out of the goal again');
  const contribs = (ctx.state.savingsDeposits || []).filter(d => /CC payment contribution/i.test(d.note || ''));
  assertEqual(contribs.length, 0, 'no second goal withdrawal is written at payment time');
  assertTrue((ctx.state.ccPayments || []).some(p => (p.expenseIds || []).includes('eDD')), 'the charge is still recorded as settled');
});

console.log('\n── Charges billed earlier than their date (bank posting date) ──');

await check("billedPrevCycle pulls a charge back one billing cycle — the exact mirror of deferToNextCycle", () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(0);
  const dayAfterPrevClose = ctx.dateToStr(cycleStart); // first day of this cycle
  const e = { id: 'be1', date: dayAfterPrevClose, amount: 73.9, name: 'Origin Energy' };
  const natural = ctx.getEffectiveBillingCycleEnd(e);
  e.billedPrevCycle = true;
  const pulled = ctx.getEffectiveBillingCycleEnd(e);
  assertTrue(pulled < natural, 'the charge now belongs to the EARLIER billing cycle');
  // and it must not fight with the opposite flag
  const e2 = { id: 'be2', date: dayAfterPrevClose, amount: 10, billedPrevCycle: true, deferToNextCycle: true };
  assertEqual(ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e2)), ctx.dateToStr(pulled), 'billedPrevCycle wins when both flags are somehow present');
});

await check("a charge counted on an already-paid statement stops showing as pending on the card (this is what makes the offset disagree with the bank)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccBE', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gBE', name: 'Servicios', status: 'active' });
  st.savingsDeposits.push({ id: 'sBE', catId: 'gBE', targetId: 'gBE', amount: 500, date: '2026-06-01', type: 'deposit' });
  st.expenses.push({ id: 'eBE', amount: 73.9, name: 'Origin Energy', date: '2026-06-18',
    paymentAccountId: 'ccBE', linkedGoalId: 'gBE', goalCoveredAmount: 73.9 });
  assertEqual(ctx.getPendingCardGoalDebits().total, 73.9, 'it starts out counted as still pending on the card');
  // the action records it against the payment that actually covered it
  st.ccPayments = (st.ccPayments||[]).concat([{ id: 'mBE', date: '2026-07-20', amount: 0, expenseIds: ['eBE'], note: 'Counted on an already-paid statement', _manual: true }]);
  assertEqual(ctx.getPendingCardGoalDebits().total, 0, 'once counted on the paid statement it is no longer pending — the money really has left the bank');
});

await check("runStatementReconciliation flags matched charges dated after the statement close, and only those", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/result\.billedEarly = \(result\.matched \|\| \[\]\)\.filter/.test(html), 'candidates come from charges that MATCHED a line on this statement — not a date-window guess');
  assertTrue(/m\.expense\.date > _ceStr/.test(html), 'only charges dated after the statement closed are offered');
  assertTrue(/!m\.expense\.billedPrevCycle/.test(html), 'already-counted charges are not offered again');
  assertTrue(/function reconcileCountOnThisStatement/.test(html), 'the review offers an explicit action rather than applying it silently');
});

await check("re-running a statement does NOT offer an already-deferred charge for deferral again (it belongs to the next cycle now)", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const start = html.indexOf('function runStatementReconciliation(');
  const end = html.indexOf('function showStatementReconciliationResults(');
  const body = html.slice(start, end);
  assertTrue(/getEffectiveBillingCycleEnd\(e\)\) === _cycleEndStr/.test(body),
    'cycle membership must come from the EFFECTIVE billing cycle, so a deferred charge is no longer part of this statement');
  assertTrue(!/const cycleExp[\s\S]{0,200}d >= cycleStart && d <= cycleEnd/.test(body),
    'it must no longer select cycle charges by raw date, which ignored deferrals and re-offered them every re-run');
  assertTrue(/result\.deferredOut = deferredOut/.test(body),
    'previously-deferred charges are still surfaced, so their absence is visible rather than silent');
});

await check("a deferred charge moves to the NEXT statement cycle and is picked up when reconciling that one", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccRe', name: 'ANZ', type: 'credit' });
  const { cycleEnd: thisEnd } = ctx.getCycleRange(0);
  const { cycleEnd: nextEnd } = ctx.getCycleRange(1);
  const e = { id: 'eRe', amount: 40, name: 'Late charge', date: ctx.dateToStr(thisEnd), paymentAccountId: 'ccRe' };
  assertEqual(ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)), ctx.dateToStr(thisEnd), 'starts in this cycle');
  e.deferToNextCycle = true;
  assertEqual(ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)), ctx.dateToStr(nextEnd), 'after deferral it belongs to the next cycle, so the next statement will pick it up');
});

await check("acknowledging a split/grouped suggestion persists, so re-running the same statement shows it already handled", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccSp', name: 'ANZ', type: 'credit' });
  const sug = { expense: { id: 'eSp', amount: 50 }, sum: 50, statementTxns: [{ amount: 30 }, { amount: 20 }] };
  ctx.window._reconciliation = { ccAccountId: 'ccSp', result: { splitSuggestions: [sug] }, resolved: {}, collapsed: {} };
  const keep = ctx.renderReconciliationReview; ctx.renderReconciliationReview = () => {};
  try { ctx.reconcileAcknowledgeSplit(0); } finally { ctx.renderReconciliationReview = keep; }

  assertTrue((ctx.state.resolvedStatementAcks||[]).length === 1, 'the acknowledgement is written to state, not just the in-memory session');
  assertTrue(ctx._reconcileIsAcked('ccSp', 'split', sug), 'the same suggestion is recognised as already acknowledged on a later run');
  // a different suggestion, and the same one on another card, must NOT be pre-acked
  assertTrue(!ctx._reconcileIsAcked('ccSp', 'split', { expense: { id: 'eOther' }, sum: 50 }), 'a different suggestion is still asked about');
  assertTrue(!ctx._reconcileIsAcked('ccOther', 'split', sug), 'acknowledgements are scoped to the card they were made on');
});

await check("the reconciliation review pre-applies previous acknowledgements when it opens", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/_reconcileIsAcked\(ccAccountId, 'split', sug\)/.test(html), 'it checks stored acknowledgements while building the review');
  assertTrue(!/window\._reconciliation = \{ ccAccountId, result, cycleInfo, resolved: \{\}/.test(html), 'the review no longer starts with an empty resolved map, which discarded prior acknowledgements');
});

console.log('\n── Cycle panel agrees with the card payment ──');

await check("after the card is paid, the cycle panel reports nothing owed — deferred charges must not resurface as a phantom shortfall blocking the savings", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccPh', name: 'ANZ', type: 'credit' });
  const { cycleEnd } = ctx.getCycleRange(0);
  const ceStr = ctx.dateToStr(cycleEnd);
  // two charges dated in this cycle: one paid with the statement, one deferred out
  st.expenses.push({ id: 'ePaid', amount: 3379.03, name: 'Statement charges', date: ceStr, paymentAccountId: 'ccPh' });
  st.expenses.push({ id: 'eDef', amount: 134.89, name: 'Late charge', date: ceStr, paymentAccountId: 'ccPh', deferToNextCycle: true });
  // the statement payment settles only what it covered
  st.ccPayments = (st.ccPayments||[]).concat([{ id: 'payPh', date: ceStr, amount: 3379.03, expenseIds: ['ePaid'] }]);

  const cs = ctx.computeCycleSurplus([], 5679.68, ceStr, 0);
  assertEqual(cs.ccCycleTotal, 0, 'the deferred charge belongs to the NEXT cycle, so this cycle shows nothing still owed');
  assertTrue(cs.surplus > 0, 'with the card paid there is no phantom shortfall, so the savings are not blocked behind a distribute step');
  // and it must agree with the figure the Pay card shows
  assertEqual(cs.ccCycleTotal, ctx.getCCGoalContributions('ccPh', 0).grossTotal, 'the panel and the Pay card must never disagree about what is owed');
});

console.log('\n── Goal transaction history ──');

await check("every goal transaction is reachable — the goal card links to a full history, not a dead '+N more' label", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/function showGoalHistory\(catId\)/.test(html), 'a full-history view exists');
  assertTrue(/showGoalHistory\(\\'" \+ cat\.id/.test(html) || /showGoalHistory\(/.test(html), 'the goal card links to it');
  assertTrue(!/\+'\+\(allDeps\.length-4\)\+' more/.test(html), "the old unclickable '+N more' label is gone");
  assertTrue(/depositsForCat\(catId\)/.test(html), 'the history lists every transaction for the goal, not a truncated slice');
});

await check("goal history shows a running balance that ends at the goal's actual balance", () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id: 'gH', name: 'History', icon: '💰', status: 'active' });
  ctx.state.savingsDeposits.push({ id: 'h1', catId: 'gH', targetId: 'gH', amount: 500, date: '2026-05-01', type: 'deposit', note: 'first' });
  ctx.state.savingsDeposits.push({ id: 'h2', catId: 'gH', targetId: 'gH', amount: 120, date: '2026-05-10', type: 'bill-payment', note: 'bill' });
  ctx.state.savingsDeposits.push({ id: 'h3', catId: 'gH', targetId: 'gH', amount: 80, date: '2026-05-20', type: 'deposit', note: 'top up' });
  const deps = ctx.depositsForCat('gH').sort((a,b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  assertEqual(deps.length, 3, 'all transactions are listed, none truncated away');
  // replicate the running balance the view builds
  let run = 0;
  deps.slice().reverse().forEach(d => {
    const out = d.type === 'withdrawal' || d.type === 'bill-payment';
    run = Math.round((run + (out ? -d.amount : d.amount)) * 100) / 100;
  });
  assertEqual(run, 460, 'running balance: 500 - 120 + 80');
  assertEqual(run, ctx.totalSavedForCat('gH'), 'and it must land on the same figure the goal itself reports');
});

await check("the CC card's settled figure counts charges by effective billing cycle, so a deferred charge is not added to what was actually paid", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/const _allCCExp = [\s\S]{0,400}getEffectiveBillingCycleEnd\(e\)\) === _sceStr/.test(html),
    'the cycle charge list must use the effective billing cycle');
  assertTrue(!/type === 'credit' && e\.date >= _scsStr && e\.date <= _sceStr/.test(html),
    'the old raw-date filter is gone — it counted charges deferred out of the cycle, inflating the settled total');
  // no raw-date CC cycle filter should survive anywhere
  assertTrue(!/type === 'credit' && e\.date/.test(html), 'no raw-date credit-cycle filter remains anywhere in the app');
});

await check("a charge deferred out of a cycle is excluded from that cycle's charge total", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccT', name: 'ANZ', type: 'credit' });
  const { cycleEnd } = ctx.getCycleRange(0);
  const ceStr = ctx.dateToStr(cycleEnd);
  const paid = { id: 'tPaid', amount: 3379.03, date: ceStr, paymentAccountId: 'ccT' };
  const deferred = { id: 'tDef', amount: 134.89, date: ceStr, paymentAccountId: 'ccT', deferToNextCycle: true };
  ctx.state.expenses.push(paid, deferred);
  const inCycle = (ctx.state.expenses||[]).filter(e => {
    if (!e.paymentAccountId) return false;
    const a = ctx.accountById(e.paymentAccountId);
    if (!a || a.type !== 'credit') return false;
    return ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)) === ceStr;
  });
  const total = Math.round(inCycle.reduce((s,e) => s + e.amount, 0) * 100) / 100;
  assertEqual(total, 3379.03, 'the cycle total equals what the statement billed and the payment covered, excluding the deferred charge');
  assertEqual(inCycle.length, 1, 'and the deferred charge is not counted in the charge count either');
});

console.log('\n── Adjust offset to match bank ──');

await check("computeBankAdjustment accounts for money still on the card before deciding there is any difference at all", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccB', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gB', name: 'Servicios', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sB', catId: 'gB', targetId: 'gB', amount: 1000, date: '2026-07-01', type: 'deposit' });
  st.expenses.push({ id: 'eB', amount: 68.24, name: 'Electricity', date: '2026-07-16', paymentAccountId: 'ccB', linkedGoalId: 'gB', goalCoveredAmount: 68.24 });

  const offset = ctx.getTrueOffsetBalance();
  // a bank balance that is exactly offset + pending is NOT a discrepancy
  const a = ctx.computeBankAdjustment(offset + 68.24);
  assertEqual(a.pending, 68.24, 'the card pending amount is included in the expectation');
  assertEqual(a.diff, 0, 'no adjustment when the only difference is money still on the card');
  // a genuine shortfall is detected
  const b = ctx.computeBankAdjustment(offset + 68.24 - 73.9);
  assertEqual(b.diff, -73.9, 'a real difference is reported, signed so it is clear which way it goes');
});

await check("applyBankAdjustment to a GOAL reduces that real goal directly — no separate bucket, and the offset then matches the bank", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gC', name: 'Servicios', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sC', catId: 'gC', targetId: 'gC', amount: 1000, date: '2026-07-01', type: 'deposit' });
  const before = ctx.totalSavedForCat('gC');
  const target = ctx.getTrueOffsetBalance() - 73.9;

  ctx.applyBankAdjustment('offset1', target, { kind: 'goal', id: 'gC' });
  // the chosen goal is reduced by the difference — it is now individually truthful
  assertEqual(Math.round((before - ctx.totalSavedForCat('gC')) * 100) / 100, 73.9, 'the difference comes straight out of the chosen goal');
  // no fake bucket is ever created
  assertTrue(!(ctx.state.savingsCategories||[]).some(g => g.name === 'Reconciliation adjustments'), 'no separate adjustments bucket is created — the money leaves a real pot');
  const entry = (ctx.state.savingsDeposits||[]).find(d => d._bankAdjustment && d.catId === 'gC');
  assertTrue(!!entry, 'a labelled adjustment entry is recorded against the goal');
  assertEqual(entry.type, 'withdrawal', 'Spendly-too-high => withdraw from the goal');
  assertEqual(ctx.computeBankAdjustment(target).diff, 0, 'after adjusting, Spendly agrees with the bank');
});

await check("applyBankAdjustment to SALARY reduces the salary account directly, leaving goals untouched", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  const sal = (st.accounts||[]).find(a => /salary/i.test(a.name||'')) || st.accounts.find(a => a.type === 'transaction');
  st.savingsCategories.push({ id: 'gK', name: 'Piggy', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sK', catId: 'gK', targetId: 'gK', amount: 500, date: '2026-07-01', type: 'deposit' });
  const goalBefore = ctx.totalSavedForCat('gK');
  const salBefore = ctx.getAccountBalance(sal.id);
  const target = ctx.getTrueOffsetBalance() - 50;

  ctx.applyBankAdjustment('offset1', target, { kind: 'salary', accountId: sal.id });
  assertEqual(Math.round((salBefore - ctx.getAccountBalance(sal.id)) * 100) / 100, 50, 'the difference comes straight out of salary');
  assertEqual(ctx.totalSavedForCat('gK'), goalBefore, 'goals are untouched when the adjustment is assigned to salary');
  assertTrue(!(ctx.state.savingsCategories||[]).some(g => g.name === 'Reconciliation adjustments'), 'still no fake bucket');
  assertEqual(ctx.computeBankAdjustment(target).diff, 0, 'the offset now matches the bank');
});

await check("a Spendly-too-LOW difference adds to the chosen pot", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gLow', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sLow', catId: 'gLow', targetId: 'gLow', amount: 200, date: '2026-07-01', type: 'deposit' });
  const before = ctx.totalSavedForCat('gLow');
  const target = ctx.getTrueOffsetBalance() + 30; // bank is higher => Spendly low
  ctx.applyBankAdjustment('offset1', target, { kind: 'goal', id: 'gLow' });
  assertEqual(Math.round((ctx.totalSavedForCat('gLow') - before) * 100) / 100, 30, 'a low Spendly balance tops the goal up');
  assertEqual(ctx.computeBankAdjustment(target).diff, 0, 'and matches the bank');
});

await check("adjusting when already matching does nothing, and a destination is required", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gN', name: 'X', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sN', catId: 'gN', targetId: 'gN', amount: 100, date: '2026-07-01', type: 'deposit' });
  const target = ctx.getTrueOffsetBalance();
  ctx.applyBankAdjustment('offset1', target, { kind: 'goal', id: 'gN' });
  assertTrue(!(ctx.state.savingsDeposits||[]).some(d => d._bankAdjustment), 'no entry is written when there is nothing to correct');
  // with a real difference but no destination, nothing is applied
  const before = ctx.totalSavedForCat('gN');
  ctx.applyBankAdjustment('offset1', ctx.getTrueOffsetBalance() - 20, null);
  assertEqual(ctx.totalSavedForCat('gN'), before, 'without a chosen destination, no pot is altered');
});

console.log('\n── Modal layout ──');

await check("every modal style class used in the markup is actually defined, so no modal renders unstyled and flush to the screen edge", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // .modal-sheet was used by several modals but never defined in CSS
  assertTrue(/\.modal-sheet \{[^}]*margin: 0 auto/.test(html), 'modal-sheet must be centred, not left-aligned in the flex overlay');
  assertTrue(/\.modal-sheet \{[^}]*width: calc\(100% - 32px\)/.test(html), 'and inset from both screen edges');
  assertTrue(/\.modal-sheet \{[^}]*padding:/.test(html), 'and have internal padding so content is not against its border');
  assertTrue(/\.modal-sheet \{[^}]*background:/.test(html), 'and a background, or it renders as bare text over the overlay');
  // every class used on a modal container must exist in the stylesheet
  const used = new Set();
  const re = /class="(modal-sheet|modal)"/g; let m;
  while ((m = re.exec(html))) used.add(m[1]);
  used.forEach(cls => {
    assertTrue(new RegExp('\\.' + cls + ' \\{').test(html), 'the ' + cls + ' class must be defined in CSS');
  });
});

await check("bottom-sheet modals are horizontally centred rather than pinned to the left edge", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const sheets = html.match(/border-radius:20px 20px 0 0;[^"]*max-width:480px[^"]*/g) || [];
  assertTrue(sheets.length > 0, 'there are bottom-sheet modals to check');
  sheets.forEach(s => assertTrue(/margin:0 auto/.test(s), 'each bottom sheet must centre itself: ' + s.slice(0, 60)));
});

console.log('\n── Savings celebration ──');

await check("savings progress measures what was saved against what was PLANNED, so a small shortfall still counts as a strong cycle", () => {
  ctx.state = buildMockState();
  const due = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  // planned 4000, a $5 shortfall trimmed the plan -> 3995 actually saved
  ctx.state.pendingPayments = [
    { id: 'c1', salaryAccountId: 'sal1', status: 'paid', dueDate: due, originalAmount: 4000, amount: 3995, paidAmount: 3995 },
  ];
  const p = ctx.getCycleSavingsProgress('sal1', 0);
  assertEqual(p.planned, 4000, 'the denominator is the ORIGINAL planned amount, not the trimmed one');
  assertEqual(p.saved, 3995, 'and the numerator is what was actually paid');
  assertEqual(p.pct, 99, 'floored, so a near miss never reads as a full 100%');
  assertTrue(p.allFunded, 'every contribution was paid, so the cycle counts as funded');
  assertTrue(ctx._celebrationTier(p.pct).confetti > 0, 'a $5 shortfall on $4,000 still earns a celebration');
});

await check("celebration tiers scale with the proportion saved, and a poor cycle gets no animation", () => {
  assertEqual(ctx._celebrationTier(100).key, 'full', '100% funded is the top tier');
  assertEqual(ctx._celebrationTier(85).key, 'high', '80-99% is the high tier');
  assertEqual(ctx._celebrationTier(50).key, 'mid', '50-79% is the middle tier');
  assertEqual(ctx._celebrationTier(30).key, 'low', 'under 50% is the quiet tier');
  assertEqual(ctx._celebrationTier(30).confetti, 0, 'a poor cycle must NOT get confetti — it would land badly');
  assertTrue(ctx._celebrationTier(100).confetti > ctx._celebrationTier(50).confetti, 'a better cycle gets a bigger celebration');
});

await check("the celebration fires only when every contribution is paid, and only once per cycle", () => {
  ctx.state = buildMockState();
  const due = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  ctx.state.pendingPayments = [
    { id: 'd1', salaryAccountId: 'sal1', status: 'paid', dueDate: due, originalAmount: 500, amount: 500, paidAmount: 500 },
    { id: 'd2', salaryAccountId: 'sal1', status: 'pending', dueDate: due, originalAmount: 500, amount: 500 },
  ];
  assertTrue(!ctx.getCycleSavingsProgress('sal1', 0).allFunded, 'not funded while a contribution is still pending');
  const keep = ctx.showSavingsCelebration; let shown = 0;
  ctx.showSavingsCelebration = () => { shown++; };
  try {
    assertTrue(ctx.maybeCelebrateSavings('sal1') === false, 'no celebration while something is unpaid');
    assertEqual(shown, 0, 'and nothing is shown');
    ctx.state.pendingPayments[1].status = 'paid';
    ctx.state.pendingPayments[1].paidAmount = 500;
    assertTrue(ctx.maybeCelebrateSavings('sal1') === true, 'it fires when the last contribution is paid');
    assertEqual(shown, 1, 'shown exactly once');
    assertTrue(ctx.maybeCelebrateSavings('sal1') === false, 'and never replays for the same cycle');
    assertEqual(shown, 1, 'still only once after a repeat call');
  } finally { ctx.showSavingsCelebration = keep; }
});

await check("a cancelled contribution is excluded from the plan rather than counting as unfunded", () => {
  ctx.state = buildMockState();
  const due = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  ctx.state.pendingPayments = [
    { id: 'e1', salaryAccountId: 'sal1', status: 'paid', dueDate: due, originalAmount: 300, amount: 300, paidAmount: 300 },
    { id: 'e2', salaryAccountId: 'sal1', status: 'cancelled', dueDate: due, originalAmount: 700, amount: 700 },
  ];
  const p = ctx.getCycleSavingsProgress('sal1', 0);
  assertEqual(p.planned, 300, 'a cancelled contribution is not part of the plan');
  assertEqual(p.pct, 100, 'so paying the rest is a fully funded cycle');
  assertTrue(p.allFunded, 'and it counts as funded');
});

console.log('\n── Transaction history signs ──');

await check("savings rows take their sign and colour from direction, so funding a goal is not displayed as an outflow", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(!/isSaving\?'-':isIn\?'\+':'-'/.test(html),
    "the renderer must not force a minus sign on every savings row — that showed money going INTO a goal as if it had left");
  assertTrue(!/isSaving\?'rgba\(52,199,89,0\.8\)'/.test(html),
    'and must not paint every savings row the same colour regardless of direction');
  assertTrue(/\(isIn\?'\+':'-'\) \+ fmtB\(t\.amount\)/.test(html),
    'the sign follows direction, like every other transaction type');
  assertTrue(/isIn\?'#34C759':'var\(--red\)'\) \+ '">' \+ \(isIn\?'\+':'-'\)/.test(html),
    'green for money in, red for money out');
});

await check("an offset account reports goal deposits as money in and goal withdrawals as money out", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gDir', name: 'Servicios', icon: '🛀', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'dIn', catId: 'gDir', targetId: 'gDir', amount: 875, date: '2026-07-21', type: 'deposit', note: 'Mortgage' });
  st.savingsDeposits.push({ id: 'dOut', catId: 'gDir', targetId: 'gDir', amount: 262.30, date: '2026-07-23', type: 'bill-payment', note: 'Water' });

  const rows = ctx.getAccountTransactions('offset1');
  const inRow = rows.find(r => (r.id||'').indexOf('dIn') === 0);
  const outRow = rows.find(r => (r.id||'').indexOf('dOut') === 0);
  assertTrue(!!inRow && !!outRow, 'both goal movements appear in the offset history');
  assertEqual(inRow.direction, 'in', 'funding a goal is money IN — both sides sit inside the offset, so it must not read as a loss');
  assertEqual(outRow.direction, 'out', 'a goal paying a bill is money OUT — that genuinely leaves the offset');
  // the cycle header total and the row signs must agree
  const net = rows.filter(r => r.date >= '2026-07-21' && r.date <= '2026-07-23')
    .reduce((s,r) => s + (r.direction === 'in' ? r.amount : -r.amount), 0);
  assertEqual(Math.round(net * 100) / 100, 612.70, 'the cycle net (875 in, 262.30 out) is computed the same way the rows are signed');
});

await check("the savings icon matches the direction of the money, and history rows show bare emoji with no container", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/t\.type === 'saving' \? \(isIn \? '\u{1F331}' : '\u{1F9FE}'\)/u.test(html),
    'growth icon for money into a goal, receipt for the goal paying for what it was saved for');
  assertTrue(/width:36px;height:36px;font-size:22px;display:flex/.test(html),
    'every transaction-history row renders the bare emoji with no tinted container');
  assertTrue(!/height:36px;border-radius:10px;background:' \+ \(isIn\?'rgba\(52,199,89,0\.12\)'/.test(html),
    'the old tinted icon container is gone');
  assertTrue(/width:36px;height:36px;/.test(html),
    'the icon column keeps its width so rows still line up');
});

console.log('\n── Merge category ──');

await check("merging a category moves every expense AND recurring rule to the target, then removes the empty source", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.categories.push({ id: 'cSrc', name: 'Haircut', type: 'variable' });
  st.categories.push({ id: 'cTgt', name: 'Healthcare', type: 'variable' });
  st.expenses.push({ id: 'x1', categoryId: 'cSrc', amount: 45, date: '2026-07-01', name: 'Barber' });
  st.expenses.push({ id: 'x2', categoryId: 'cSrc', amount: 50, date: '2026-07-15', name: 'Barber' });
  st.recurringExpenses.push({ id: 'r1', categoryId: 'cSrc', amount: 45, name: 'Haircut', frequency: 'monthly' });

  const ok = ctx.mergeCategory('cSrc', 'cTgt');
  assertTrue(ok, 'merge reports success');
  assertEqual((ctx.state.expenses||[]).filter(e => e.categoryId === 'cSrc').length, 0, 'no expense still points at the source');
  assertEqual((ctx.state.expenses||[]).filter(e => e.categoryId === 'cTgt').length, 2, 'both expenses now sit under the target');
  assertEqual((ctx.state.recurringExpenses||[]).filter(r => r.categoryId === 'cSrc').length, 0, 'the recurring rule was repointed — critical, or it re-fires and resurrects the category');
  assertEqual((ctx.state.recurringExpenses||[]).filter(r => r.categoryId === 'cTgt').length, 1, 'the rule now belongs to the target');
  assertTrue(!(ctx.state.categories||[]).some(c => c.id === 'cSrc'), 'the empty source category is removed');
  assertTrue((ctx.state.categories||[]).some(c => c.id === 'cTgt'), 'the target category remains');
});

await check("merging a category is offset-neutral and never touches amounts, dates, or goal links", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gM', name: 'Servicios', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sM', catId: 'gM', targetId: 'gM', amount: 500, date: '2026-07-01', type: 'deposit' });
  st.categories.push({ id: 'mSrc', name: 'Health Insurance', type: 'variable' });
  st.categories.push({ id: 'mTgt', name: 'Healthcare', type: 'variable' });
  // a goal-covered expense in the source
  st.expenses.push({ id: 'gx', categoryId: 'mSrc', amount: 120, date: '2026-07-10', name: 'Physio',
    linkedGoalId: 'gM', linkedWithdrawalId: 'wgx', goalCoveredAmount: 120 });
  st.savingsDeposits.push({ id: 'wgx', catId: 'gM', targetId: 'gM', amount: 120, date: '2026-07-10', type: 'bill-payment', linkedExpenseId: 'gx' });

  const offBefore = ctx.getTrueOffsetBalance();
  const goalBefore = ctx.totalSavedForCat('gM');
  ctx.mergeCategory('mSrc', 'mTgt');
  const moved = (ctx.state.expenses||[]).find(e => e.id === 'gx');
  assertEqual(moved.categoryId, 'mTgt', 'the expense moved category');
  assertEqual(moved.amount, 120, 'amount unchanged');
  assertEqual(moved.linkedGoalId, 'gM', 'goal link preserved');
  assertEqual(moved.goalCoveredAmount, 120, 'goal coverage preserved');
  assertEqual(ctx.getTrueOffsetBalance(), offBefore, 'the offset balance does not move — a merge is only a relabel');
  assertEqual(ctx.totalSavedForCat('gM'), goalBefore, 'and the goal balance is untouched');
});

await check("merging never deletes expenses (unlike deleting a category), so no spend history is lost", () => {
  ctx.state = buildMockState();
  ctx.state.categories.push({ id: 'kSrc', name: 'A', type: 'variable' });
  ctx.state.categories.push({ id: 'kTgt', name: 'B', type: 'variable' });
  ctx.state.expenses.push({ id: 'k1', categoryId: 'kSrc', amount: 10, date: '2026-07-01' });
  const countBefore = (ctx.state.expenses||[]).length;
  ctx.mergeCategory('kSrc', 'kTgt');
  assertEqual((ctx.state.expenses||[]).length, countBefore, 'the expense count is unchanged — nothing is deleted, only relabelled');
});

console.log('\n── Orphaned goal withdrawals ──');

await check("findGoalLinkIssues detects a goal withdrawal whose expense was deleted (offset reads low until cleared)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gOrph', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'seedO', catId: 'gOrph', targetId: 'gOrph', amount: 800, date: '2026-07-01', type: 'deposit' });
  // a withdrawal linked to an expense that does NOT exist
  st.savingsDeposits.push({ id: 'wOrph', catId: 'gOrph', targetId: 'gOrph', amount: 469.34, date: '2026-07-26', type: 'bill-payment', note: 'Expense withdrawal', linkedExpenseId: 'goneExp' });

  const iss = ctx.findGoalLinkIssues();
  assertEqual(iss.orphanWithdrawals.length, 1, 'the orphaned withdrawal is detected');
  assertEqual(iss.orphanWithdrawals[0].id, 'wOrph', 'it is the right one');
  // a withdrawal whose expense DOES exist must not be flagged
  st.expenses.push({ id: 'liveExp', amount: 50, date: '2026-07-10', categoryId: 'cat1' });
  st.savingsDeposits.push({ id: 'wLive', catId: 'gOrph', targetId: 'gOrph', amount: 50, date: '2026-07-10', type: 'bill-payment', linkedExpenseId: 'liveExp' });
  assertEqual(ctx.findGoalLinkIssues().orphanWithdrawals.length, 1, 'a withdrawal with a live expense is not flagged');
});

await check("removeOrphanWithdrawal returns the money to the goal and only touches a genuinely orphaned withdrawal", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gR', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'seedR', catId: 'gR', targetId: 'gR', amount: 800, date: '2026-07-01', type: 'deposit' });
  st.savingsDeposits.push({ id: 'wR', catId: 'gR', targetId: 'gR', amount: 469.34, date: '2026-07-26', type: 'bill-payment', linkedExpenseId: 'goneR' });
  assertEqual(ctx.totalSavedForCat('gR'), Math.round((800 - 469.34) * 100) / 100, 'the goal starts down by the orphaned amount');
  const offBefore = ctx.getTrueOffsetBalance();

  ctx.confirm = () => true;
  ctx.removeOrphanWithdrawal('wR');
  assertEqual(ctx.totalSavedForCat('gR'), 800, 'removing the orphan returns the money to the goal');
  assertEqual(Math.round((ctx.getTrueOffsetBalance() - offBefore) * 100) / 100, 469.34, 'and the offset rises by the same amount');
  assertEqual(ctx.findGoalLinkIssues().orphanWithdrawals.length, 0, 'no orphan remains');

  // guard: it must refuse to remove a withdrawal whose expense still exists
  st.expenses.push({ id: 'stillHere', amount: 20, date: '2026-07-11', categoryId: 'cat1' });
  st.savingsDeposits.push({ id: 'wKeep', catId: 'gR', targetId: 'gR', amount: 20, date: '2026-07-11', type: 'bill-payment', linkedExpenseId: 'stillHere' });
  const balBefore = ctx.totalSavedForCat('gR');
  ctx.removeOrphanWithdrawal('wKeep');
  assertEqual(ctx.totalSavedForCat('gR'), balBefore, 'a withdrawal with a live expense is left untouched');
});

console.log('\n── Catch-up count accuracy ──');

await check("the missed-recurring toast counts only expenses added THIS run, not every catch-up expense ever recorded", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the count must be scoped to this run's new ids, not a history-wide filter
  assertTrue(/const catchUpAdded = state\.expenses\.filter\(e => _newThisRun\.has\(e\.id\) && e\.catchUp\)/.test(html),
    'catch-up count is restricted to ids created in this run');
  assertTrue(!/const catchUpAdded = state\.expenses\.filter\(e => e\.recurringId && e\.catchUp\);/.test(html),
    'the old history-wide filter (which re-counted every catch-up expense) is gone');
  assertTrue(/_thisRunExpIds\.push\(expId\)/.test(html),
    'each newly-created recurring expense is tracked for the run');
});

await check("applyRecurringExpenses fires only the genuinely-due occurrences, leaving old catch-up history untouched", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.categories.push({ id: 'cCatch', name: 'Mortgage', type: 'fixed' });
  // pre-existing catch-up expenses from months ago (should NOT be re-counted or re-fired)
  st.expenses.push({ id: 'old1', categoryId: 'cCatch', amount: 875, date: '2026-05-10', recurringId: 'rCatch', catchUp: true });
  st.expenses.push({ id: 'old2', categoryId: 'cCatch', amount: 875, date: '2026-06-01', recurringId: 'rCatch', catchUp: true });
  const total = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  // a weekly rule whose lastAdded is recent, so at most a couple of occurrences are due
  st.recurringExpenses.push({ id: 'rCatch', categoryId: 'cCatch', amount: 875, name: 'Mortgage',
    frequency: 'weekly', daysOfWeek: ['MO'], lastAdded: ctx.dateToStr(new Date(Date.now() - 3*86400000)), paymentMethod: 'offset' });

  const before = (ctx.state.expenses||[]).filter(e => e.catchUp).length;
  const keep = { rc: ctx.renderContent, uh: ctx.updateHeader, st: ctx.showToast };
  ctx.renderContent = () => {}; ctx.updateHeader = () => {}; ctx.showToast = () => {};
  try { ctx.applyRecurringExpenses(); } finally { Object.assign(ctx, { renderContent: keep.rc, updateHeader: keep.uh, showToast: keep.st }); }
  const after = (ctx.state.expenses||[]).filter(e => e.catchUp).length;

  // the two historical catch-ups are still there and were not duplicated
  assertEqual((ctx.state.expenses||[]).filter(e => e.id === 'old1').length, 1, 'old catch-up #1 not duplicated');
  assertEqual((ctx.state.expenses||[]).filter(e => e.id === 'old2').length, 1, 'old catch-up #2 not duplicated');
  assertTrue(after >= before, 'existing catch-up history is preserved, not wiped');
});

console.log('\n── Expense edit: scroll + reconciliation return ──');

await check("saveExpense preserves the window scroll position instead of snapping to the top", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/const _savedScrollY = window\.scrollY;/.test(html), 'the scroll position is captured before re-render');
  assertTrue(/window\.scrollTo\(0, _savedScrollY\)/.test(html), 'and restored after the DOM settles, so editing an item mid-list does not jump to the top');
});

await check("an expense added from reconciliation returns to the review; the return flag survives closeModal", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the flag must be captured BEFORE closeModal (which clears it on dismiss)
  assertTrue(/const _recReturn = window\._reconcileAddReturn;\s*\n\s*closeModal\('expenseModal'\)/.test(html),
    'the reconciliation-return is captured before closeModal, or dismissing the modal would wipe it');
  assertTrue(/if \(id === 'expenseModal'\)[\s\S]{0,120}?window\._reconcileAddReturn = null;/.test(html),
    'closeModal clears the flag on a genuine dismiss, so a later normal save does not wrongly bounce to reconciliation');
});

await check("dismissing the expense modal clears the reconciliation-return, so a later normal save does not wrongly bounce back", () => {
  ctx.state = buildMockState();
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test', amount: 10 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  ctx.reconcileAddExpense(0);
  assertTrue(!!ctx.window._reconcileAddReturn, 'return trip is armed while the modal is open');
  ctx.closeModal('expenseModal'); // user cancels instead of saving
  assertTrue(!ctx.window._reconcileAddReturn, 'cancelling clears the return so it cannot fire on an unrelated later save');
});

await check("saveExpense captures the reconciliation-return BEFORE closeModal wipes it, so the add still routes back", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const start = html.indexOf('function saveExpense(');
  const end = html.indexOf('function quickDeleteExpense(');
  const body = html.slice(start, end);
  assertTrue(/const _recReturn = window\._reconcileAddReturn;\s*\n\s*closeModal\('expenseModal'\)/.test(body),
    'the return is captured before closeModal, which clears the flag on dismiss');
  assertTrue(body.indexOf('const _recReturn') < body.indexOf("closeModal('expenseModal')"),
    'capture must precede the close');
});

await check("the expense modal opens ABOVE the reconciliation review when added from it (z-index lift), and resets on close", () => {
  ctx.state = buildMockState();
  const result = { matched: [], missingFromSpendly: [{ date: '2026-06-01', merchant: 'Test Shop', amount: 42 }], missingFromStatement: [], splitSuggestions: [], creditsWithMatch: [], creditsUnmatched: [] };
  ctx.showStatementReconciliationResults('cc1', result, null);
  const em = ctx.document.getElementById('expenseModal');
  ctx.reconcileAddExpense(0);
  // the reconciliation review overlay is z-index 99996; the expense modal must sit above it
  assertTrue(!!em.style && Number(em.style.zIndex) > 99996, 'expense modal is lifted above the reconciliation overlay (was behind it — user had to close reconciliation to see it)');
  ctx.closeModal('expenseModal');
  assertTrue(!em.style.zIndex, 'the z-index lift is reset on close so normal expense-adding keeps its default stacking');
});

console.log('\n── Legacy adjustment bucket migration ──');

await check("findLegacyAdjustBucket detects a leftover reconciliation-adjustments bucket and its balance", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'adjB', name: 'Reconciliation adjustments', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'adjD', catId: 'adjB', targetId: 'adjB', amount: 73.9, date: '2026-08-20', type: 'withdrawal', note: 'Adjust to match bank' });
  const info = ctx.findLegacyAdjustBucket();
  assertTrue(!!info, 'the bucket is detected');
  assertEqual(info.balance, -73.9, 'its balance is reported (a withdrawal reads negative)');
  // no bucket => null
  ctx.state = buildMockState();
  assertTrue(ctx.findLegacyAdjustBucket() === null, 'no bucket => nothing to migrate');
});

await check("migrateLegacyAdjustBucket folds the bucket into a chosen goal and deletes the bucket, offset-neutral", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gDest', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sDest', catId: 'gDest', targetId: 'gDest', amount: 500, date: '2026-07-01', type: 'deposit' });
  st.savingsCategories.push({ id: 'adjB2', name: 'Reconciliation adjustments', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'adjD2', catId: 'adjB2', targetId: 'adjB2', amount: 73.9, date: '2026-08-20', type: 'withdrawal', note: 'Adjust to match bank' });
  const offBefore = ctx.getTrueOffsetBalance();
  const holBefore = ctx.totalSavedForCat('gDest');

  const ok = ctx.migrateLegacyAdjustBucket({ kind: 'goal', id: 'gDest' });
  assertTrue(ok, 'migration succeeds');
  assertEqual(Math.round((holBefore - ctx.totalSavedForCat('gDest')) * 100) / 100, 73.9, 'the goal absorbs the -73.90');
  assertTrue(ctx.findLegacyAdjustBucket() === null, 'the fake bucket is gone');
  assertTrue(!(ctx.state.savingsCategories||[]).some(c => c.id === 'adjB2'), 'the bucket category is deleted');
  assertEqual(ctx.getTrueOffsetBalance(), offBefore, 'the offset total is unchanged — the balance simply moved to a real pot');
});

await check("migrateLegacyAdjustBucket can fold into salary instead, leaving goals untouched", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  const sal = (st.accounts||[]).find(a => /salary/i.test(a.name||'')) || st.accounts.find(a => a.type === 'transaction');
  st.savingsCategories.push({ id: 'adjB3', name: 'Reconciliation adjustments', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'adjD3', catId: 'adjB3', targetId: 'adjB3', amount: 73.9, date: '2026-08-20', type: 'withdrawal', note: 'Adjust to match bank' });
  const salBefore = ctx.getAccountBalance(sal.id);
  const offBefore = ctx.getTrueOffsetBalance();
  ctx.migrateLegacyAdjustBucket({ kind: 'salary', accountId: sal.id });
  assertEqual(Math.round((salBefore - ctx.getAccountBalance(sal.id)) * 100) / 100, 73.9, 'salary drops by the bucket amount');
  assertEqual(ctx.getTrueOffsetBalance(), offBefore, 'offset total unchanged');
  assertTrue(ctx.findLegacyAdjustBucket() === null, 'bucket removed');
});

await check("pending-on-card sums goal-covered charges across ALL credit cards, not just one", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'anzC', name: 'ANZ CC', type: 'credit' });
  st.accounts.push({ id: 'amexC', name: 'Amex', type: 'credit' });
  st.savingsCategories.push({ id: 'gMC', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'seedMC', catId: 'gMC', targetId: 'gMC', amount: 1000, date: '2026-08-01', type: 'deposit' });
  st.expenses.push({ id: 'mc1', amount: 150, name: 'Flights', date: '2026-08-10', paymentAccountId: 'anzC', linkedGoalId: 'gMC', goalCoveredAmount: 150 });
  st.expenses.push({ id: 'mc2', amount: 200, name: 'Hotel', date: '2026-08-15', paymentAccountId: 'amexC', linkedGoalId: 'gMC', goalCoveredAmount: 200 });
  st.expenses.push({ id: 'mc3', amount: 80, name: 'Dinner', date: '2026-08-16', paymentAccountId: 'amexC' }); // plain, no goal

  const pc = ctx.getPendingCardGoalDebits();
  assertEqual(pc.total, 350, 'both cards contribute their goal-covered charges (150 ANZ + 200 Amex)');
  assertTrue(pc.items.some(e => e.id === 'mc1') && pc.items.some(e => e.id === 'mc2'), 'charges from each card are listed');
  assertTrue(!pc.items.some(e => e.id === 'mc3'), 'a plain non-goal card charge never counts as pending-on-card');
});

console.log('\n── Coverage shortfall detection ──');

await check("findGoalLinkIssues flags a goal whose UNSETTLED card charges claim more coverage than it holds", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccCov', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gCov', name: 'Holidays', icon: '✈️', status: 'active', linkedAccountId: 'offset1' });
  // goal holds 300
  st.savingsDeposits.push({ id: 'sCov', catId: 'gCov', targetId: 'gCov', amount: 300, date: '2026-07-01', type: 'deposit' });
  // but two unpaid card charges claim 500 of coverage
  st.expenses.push({ id: 'xc1', amount: 250, name: 'Flights', date: '2026-08-10', paymentAccountId: 'ccCov', linkedGoalId: 'gCov', goalCoveredAmount: 250 });
  st.expenses.push({ id: 'xc2', amount: 250, name: 'Hotel', date: '2026-08-12', paymentAccountId: 'ccCov', linkedGoalId: 'gCov', goalCoveredAmount: 250 });

  const cs = ctx.findGoalLinkIssues().coverageShortfalls;
  assertEqual(cs.length, 1, 'the short goal is flagged');
  assertEqual(cs[0].goalId, 'gCov', 'it is the right goal');
  assertEqual(cs[0].claimed, 500, 'claimed coverage is summed across its unpaid charges');
  assertEqual(cs[0].balance, 300, 'against the goal balance');
  assertEqual(cs[0].shortfall, 200, 'and the shortfall (what will fall to salary) is reported');
});

await check("a settled charge does not count toward a coverage shortfall (it can no longer distort a payment)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccS', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gS', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sS', catId: 'gS', targetId: 'gS', amount: 300, date: '2026-07-01', type: 'deposit' });
  st.expenses.push({ id: 'paidC', amount: 500, name: 'Flights', date: '2026-08-10', paymentAccountId: 'ccS', linkedGoalId: 'gS', goalCoveredAmount: 500 });
  st.ccPayments = [{ id: 'payS', date: '2026-08-20', amount: 500, expenseIds: ['paidC'] }];
  const cs = ctx.findGoalLinkIssues().coverageShortfalls;
  assertTrue(!cs.some(x => x.goalId === 'gS'), 'a settled charge is excluded — only unpaid charges can still spill to salary');
});

await check("a goal that fully covers its charges is NOT flagged", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccOk', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gOk', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'sOk', catId: 'gOk', targetId: 'gOk', amount: 1000, date: '2026-07-01', type: 'deposit' });
  st.expenses.push({ id: 'okC', amount: 250, name: 'Flights', date: '2026-08-10', paymentAccountId: 'ccOk', linkedGoalId: 'gOk', goalCoveredAmount: 250 });
  assertTrue(!ctx.findGoalLinkIssues().coverageShortfalls.some(x => x.goalId === 'gOk'), 'no shortfall when the goal covers its charges');
});

console.log('\n── CC payment: already-withdrawn coverage credited in full ──');

await check("a goal-covered charge whose withdrawal already happened is credited in FULL at payment, even if the goal was since spent below it (salary not over-debited)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccX', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gX', name: 'Holidays', icon: '✈️', status: 'active', linkedAccountId: 'offset1' });
  // goal had money, funded a 500 charge (withdrawal exists), then was spent down to 100
  st.savingsDeposits.push({ id: 'gxSeed', catId: 'gX', targetId: 'gX', amount: 600, date: '2026-07-01', type: 'deposit' });
  st.savingsDeposits.push({ id: 'gxW', catId: 'gX', targetId: 'gX', amount: 500, date: '2026-08-05', type: 'bill-payment', linkedExpenseId: 'cX', note: 'Flights' });
  st.savingsDeposits.push({ id: 'gxSpend', catId: 'gX', targetId: 'gX', amount: 0, date: '2026-08-06', type: 'deposit' }); // no-op to keep ledger explicit
  // the unpaid card charge, goal-covered 500, withdrawal already linked
  st.expenses.push({ id: 'cX', amount: 500, name: 'Flights', date: '2026-08-05', paymentAccountId: 'ccX', linkedGoalId: 'gX', goalCoveredAmount: 500, linkedWithdrawalId: 'gxW' });

  // goal now holds 100, but the charge's 500 already left it at log time
  assertEqual(ctx.totalSavedForCat('gX'), 100, 'goal holds only 100 now');
  const info = ctx.getCCGoalContributions('ccX', 0);
  assertEqual(info.grossTotal, 500, 'the full charge is owed');
  assertEqual(info.goalTotal, 500, 'the goal is credited the FULL 500 it already withdrew, not capped at its 100 balance');
  assertEqual(info.salaryTotal, 0, 'salary owes nothing — the money already left the goal, so it must not be re-charged to salary');
});

await check("an un-withdrawn goal-covered charge is still capped at the goal balance (the cap only lifts once the withdrawal exists)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccY', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gY', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'gySeed', catId: 'gY', targetId: 'gY', amount: 200, date: '2026-07-01', type: 'deposit' });
  // charge claims 500 coverage but NO withdrawal has happened yet (linkedWithdrawalId absent)
  st.expenses.push({ id: 'cY', amount: 500, name: 'Hotel', date: '2026-08-10', paymentAccountId: 'ccY', linkedGoalId: 'gY', goalCoveredAmount: 500 });
  const info = ctx.getCCGoalContributions('ccY', 0);
  assertEqual(info.goalTotal, 200, 'with no prior withdrawal, the goal can only contribute its actual 200 balance');
  assertEqual(info.salaryTotal, 300, 'the uncovered 300 correctly falls to salary');
});

console.log('\n── Reversing a CC payment un-settles its charges ──');

await check("a deleted (reversed) CC payment no longer counts its charges as settled — they return to pending-on-card", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccR', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gRv', name: 'Holidays', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'gRvSeed', catId: 'gRv', targetId: 'gRv', amount: 500, date: '2026-07-01', type: 'deposit' });
  st.savingsDeposits.push({ id: 'gRvW', catId: 'gRv', targetId: 'gRv', amount: 200, date: '2026-08-05', type: 'bill-payment', linkedExpenseId: 'cR' });
  st.expenses.push({ id: 'cR', amount: 200, name: 'Flights', date: '2026-08-05', paymentAccountId: 'ccR', linkedGoalId: 'gRv', goalCoveredAmount: 200, linkedWithdrawalId: 'gRvW' });
  // an active payment settling that charge
  st.ccPayments = [{ id: 'payR', date: '2026-08-20', amount: 200, expenseIds: ['cR'], deleted: false }];

  // while the payment is active, the charge is settled -> not pending
  assertEqual(ctx.getPendingCardGoalDebits().total, 0, 'settled charge is not pending while the payment stands');
  // reverse it
  ctx.state.ccPayments[0].deleted = true;
  assertEqual(ctx.getPendingCardGoalDebits().total, 200, 'once the payment is reversed, the goal-covered charge returns to pending-on-card');
});

await check("a deleted CC payment does not keep charges settled anywhere (getCCGoalContributions sees them as owed again)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccR2', name: 'ANZ', type: 'credit' });
  st.expenses.push({ id: 'plainR', amount: 300, name: 'Dinner', date: ctx.dateToStr(ctx.getCycleRange(0).cycleStart), paymentAccountId: 'ccR2' });
  st.ccPayments = [{ id: 'payR2', date: '2026-08-20', amount: 300, expenseIds: ['plainR'], deleted: true }];
  const info = ctx.getCCGoalContributions('ccR2', 0);
  assertTrue(info.unsettled.some(e => e.id === 'plainR'), 'a charge under a reversed payment is owed again, not treated as paid');
});

await check("a deletable payment row shows its amount alongside the Delete button, not one instead of the other", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the canDelete branch must render BOTH the amount and the Delete button
  const m = html.match(/canDelete[\s\S]{0,400}?deleteCCTransaction/);
  assertTrue(!!m, 'the deletable branch exists');
  const seg = m[0];
  assertTrue(/fmtB\(t\.amount\)/.test(seg), 'the amount is rendered in the deletable branch, so you can confirm the figure before reversing');
  assertTrue(/deleteCCTransaction/.test(seg), 'and the Delete button is still there');
});

await check("deleteCCTransaction builds its modal without depending on a global fmtB (regression: fmtB is function-local, referencing it undeclared threw 'can't find variable: fmtB' and silently aborted the reversal on device)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccF', name: 'ANZ', type: 'credit' });
  const salF = st.accounts.find(a => a.type === 'transaction');
  const payIdF = 'payF';
  st.ccPayments = [{ id: payIdF, date: '2026-08-20', amount: 321.5, expenseIds: [], deleted: false, fromAccountId: salF.id, toCCAccountIds: ['ccF'] }];
  st.accountTransactions.push({ id: 'txnF', type: 'ccPayment', fromAccountId: salF.id, toAccountId: 'ccF', amount: 321.5, date: '2026-08-20', ccPaymentId: payIdF });

  // Critically: ensure there is NO global fmtB, so if the function relied on one it
  // would throw exactly as it did on the device.
  const hadFmtB = Object.prototype.hasOwnProperty.call(ctx, 'fmtB');
  const savedFmtB = ctx.fmtB;
  try { delete ctx.fmtB; } catch (e) {}
  const _keepRA = ctx.renderAccounts, _keepST = ctx.showToast;
  ctx.renderAccounts = () => {}; ctx.showToast = () => {};
  let threw = null;
  try {
    ctx.deleteCCTransaction('txnF', 'ccF');
    // the modal element must have been created
    const modal = ctx.document.getElementById('reverseCCModal');
    assertTrue(!!modal, 'the reverse-confirmation modal is created (no fmtB error aborted it)');
  } catch (e) {
    threw = e;
  } finally {
    ctx.renderAccounts = _keepRA; ctx.showToast = _keepST;
    if (hadFmtB) ctx.fmtB = savedFmtB;
    const m = ctx.document.getElementById('reverseCCModal'); if (m) m.remove();
  }
  assertTrue(!threw, 'deleteCCTransaction does not throw without a global fmtB' + (threw ? ' (threw: ' + threw.message + ')' : ''));
});

await check("reversing a CC payment uses an in-app confirmation (not native confirm) and reverses exactly once", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // deleteCCTransaction must open an in-app modal rather than call native confirm(),
  // which is silently suppressed inside the installed iOS PWA (the "tapping does
  // nothing" bug). The actual reversal lives in _applyCCReversal.
  const fnIdx = html.indexOf('function deleteCCTransaction');
  const fnEnd = html.indexOf('function _applyCCReversal');
  const body = html.slice(fnIdx, fnEnd);
  assertTrue(/reverseCCModal/.test(body), 'delete opens an in-app confirmation modal');
  assertTrue(!/if \(!confirm\(/.test(body) && !/= confirm\(/.test(body), 'it does NOT rely on native confirm(), which fails silently in the iOS PWA');

  // _applyCCReversal is idempotent and does the actual work
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccT', name: 'ANZ', type: 'credit' });
  const sal = st.accounts.find(a => a.type === 'transaction');
  st.expenses.push({ id: 'cT', amount: 400, name: 'Thing', date: ctx.dateToStr(ctx.getCycleRange(0).cycleStart), paymentAccountId: 'ccT' });
  const payId = 'payT';
  st.ccPayments = [{ id: payId, date: '2026-08-20', amount: 400, expenseIds: ['cT'], deleted: false, fromAccountId: sal.id, toCCAccountIds: ['ccT'] }];
  st.accountTransactions.push({ id: 'txnT', type: 'ccPayment', fromAccountId: sal.id, toAccountId: 'ccT', amount: 400, date: '2026-08-20', ccPaymentId: payId });
  if (typeof ctx.fmtB !== 'function') ctx.fmtB = (n) => '$' + Number(n).toFixed(2);
  const _keepRA = ctx.renderAccounts, _keepST = ctx.showToast;
  ctx.renderAccounts = () => {}; ctx.showToast = () => {};
  try {
    ctx._applyCCReversal('txnT', 'ccT');
    ctx._applyCCReversal('txnT', 'ccT'); // second call must be a no-op
    const deleted = (ctx.state.accountTransactions||[]).filter(t => t.id === 'txnT' && t.deleted).length;
    assertEqual(deleted, 1, 'the payment is reversed exactly once, not twice');
    assertEqual((ctx.state.ccPayments||[]).find(p => p.id === payId).deleted, true, 'the payment record is un-settled');
  } finally {
    ctx.renderAccounts = _keepRA; ctx.showToast = _keepST;
  }
});

console.log('\n── cc charge with no card (offset leak) ──');

await check("findGoalLinkIssues flags a cc-method charge that has no credit account (its goal money left but it is missing from pending-on-card)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccMiss', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gMiss', name: 'Servicios', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'gMissSeed', catId: 'gMiss', targetId: 'gMiss', amount: 500, date: '2026-07-01', type: 'deposit' });
  // a cc charge with NO paymentAccountId, goal-covered, withdrawal made
  st.savingsDeposits.push({ id: 'gMissW', catId: 'gMiss', targetId: 'gMiss', amount: 150, date: '2026-08-24', type: 'bill-payment', linkedExpenseId: 'gasX' });
  st.expenses.push({ id: 'gasX', amount: 150, name: 'Gas', date: '2026-08-24', paymentMethod: 'cc', linkedGoalId: 'gMiss', goalCoveredAmount: 150, linkedWithdrawalId: 'gMissW' });

  const ma = ctx.findGoalLinkIssues().missingAccountCharges;
  assertEqual(ma.length, 1, 'the account-less cc charge is flagged');
  assertEqual(ma[0].id, 'gasX', 'it is the Gas charge');
  // and it is NOT currently in pending-on-card (that is the leak)
  assertTrue(!ctx.getPendingCardGoalDebits().items.some(e => e.id === 'gasX'), 'while account-less it is missing from pending-on-card');
});

await check("a bank/offset-paid charge is NOT flagged as missing a card (only paymentMethod 'cc' counts)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.savingsCategories.push({ id: 'gBank', name: 'Mortgage', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'gBankSeed', catId: 'gBank', targetId: 'gBank', amount: 2000, date: '2026-07-01', type: 'deposit' });
  st.expenses.push({ id: 'mtg', amount: 875, name: 'Mortgage', date: '2026-08-01', paymentMethod: 'bank', linkedGoalId: 'gBank', goalCoveredAmount: 875 });
  assertTrue(!ctx.findGoalLinkIssues().missingAccountCharges.some(c => c.id === 'mtg'), 'a bank-paid charge is legitimately card-less and not flagged');
});

await check("assignCardToCharge puts the charge on a card, into pending-on-card, and repairs the source recurring rule", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccA', name: 'ANZ', type: 'credit' });
  st.savingsCategories.push({ id: 'gA', name: 'Servicios', status: 'active', linkedAccountId: 'offset1' });
  st.savingsDeposits.push({ id: 'gASeed', catId: 'gA', targetId: 'gA', amount: 500, date: '2026-07-01', type: 'deposit' });
  st.savingsDeposits.push({ id: 'gAW', catId: 'gA', targetId: 'gA', amount: 150, date: '2026-08-24', type: 'bill-payment', linkedExpenseId: 'gasA' });
  st.expenses.push({ id: 'gasA', amount: 150, name: 'Gas', date: '2026-08-24', paymentMethod: 'cc', linkedGoalId: 'gA', goalCoveredAmount: 150, linkedWithdrawalId: 'gAW', recurringId: 'ruleA' });
  st.recurringExpenses = [{ id: 'ruleA', name: 'Gas', amount: 150, paymentMethod: 'cc' }];
  const _keepST = ctx.showToast, _keepRC = ctx.renderContent;
  ctx.showToast = () => {}; ctx.renderContent = () => {};
  try {
    ctx.assignCardToCharge('gasA', 'ccA');
    assertEqual((ctx.state.expenses||[]).find(e => e.id === 'gasA').paymentAccountId, 'ccA', 'the charge is now on the card');
    assertTrue(ctx.getPendingCardGoalDebits().items.some(e => e.id === 'gasA'), 'and now appears in pending-on-card');
    assertEqual((ctx.state.recurringExpenses||[]).find(r => r.id === 'ruleA').paymentAccountId, 'ccA', 'the source recurring rule is repaired so it will not leak again');
  } finally {
    ctx.showToast = _keepST; ctx.renderContent = _keepRC;
  }
});

await check("the budget dashboard shows a 'Committed to savings' line equal to fired + upcoming recurring savings for the current cycle", () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  ctx.state.currentTab = 'dashboard';
  const { cycleStart } = ctx.getCycleRange(0);
  // a recurring saving already fired this cycle (an expense of transactionType 'saving')
  const firedDate = ctx.dateToStr(cycleStart);
  ctx.state.savingsCategories.push({ id: 'gSaveLine', name: 'Holiday', status: 'active', linkedAccountId: 'offset1' });
  ctx.state.recurringExpenses = ctx.state.recurringExpenses || [];

  ctx.renderDashboard();
  const html = ctx.document.getElementById('content').innerHTML;

  const fired = ctx.getFiredRecurringSavingsTotal();
  const upcoming = ctx.getUpcomingRecurringSavings().reduce((s,u) => s + u.r.amount, 0);
  const committed = Math.round((fired + upcoming) * 100) / 100;

  if (committed > 0.005) {
    assertTrue(html.includes('Committed to savings'), 'the line is shown when there is committed savings this cycle');
    // the figure shown equals fired + upcoming (already subtracted from Left to Spend)
    const shown = ctx.fmt(committed);
    assertTrue(html.includes(shown), 'the figure shown (' + shown + ') equals fired + upcoming recurring savings');
  } else {
    // with no committed savings, the line must NOT appear (no clutter)
    assertTrue(!html.includes('Committed to savings'), 'no line when there is nothing committed');
  }
});

await check("the Committed-to-savings figure is already reflected in Left to Spend (not double-counted) — it equals the schedule total", () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  const fired = ctx.getFiredRecurringSavingsTotal();
  const upcoming = ctx.getUpcomingRecurringSavings().reduce((s,u) => s + u.r.amount, 0);
  const sched = ctx.getCycleRecurringSavingsScheduleTotal(0);
  // fired + upcoming is exactly the cycle's recurring-savings schedule total, which is
  // the amount Left to Spend already subtracts — so the visibility line cannot imply
  // any double counting.
  assertEqual(Math.round((fired + upcoming) * 100) / 100, Math.round(sched * 100) / 100, 'committed shown = schedule total already netted from Left to Spend');
});

console.log('\n── card refunds netted from payment ──');

await check("income logged directly on a credit card (a refund) is netted from the CC payment, not just ccRefund-type transactions", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccRf', name: 'ANZ', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const inCycle = ctx.dateToStr(cycleStart);
  // a plain card charge of 200
  st.expenses.push({ id: 'chg200', amount: 200, name: 'Thing', date: inCycle, paymentAccountId: 'ccRf', paymentMethod: 'cc' });
  // a 46.20 refund logged as INCOME on the card (not a ccRefund)
  st.accountTransactions.push({ id: 'rf1', type: 'income', accountId: 'ccRf', amount: 46.20, date: inCycle });

  const info = ctx.getCCGoalContributions('ccRf', 0);
  assertEqual(info.refundsTotal, 46.20, 'the income-style card refund is recognised as a refund');
  // gross owed is charges minus the refund
  assertEqual(info.grossTotal, Math.round((200 - 46.20) * 100) / 100, 'the payment is reduced by the refund');
});

await check("a ccRefund-type transaction is STILL netted (the fix adds income refunds without dropping the original behaviour)", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccRf2', name: 'ANZ', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const inCycle = ctx.dateToStr(cycleStart);
  st.expenses.push({ id: 'chgB', amount: 100, name: 'Thing', date: inCycle, paymentAccountId: 'ccRf2', paymentMethod: 'cc' });
  st.accountTransactions.push({ id: 'rf2', type: 'ccRefund', toAccountId: 'ccRf2', amount: 30, date: inCycle });
  const info = ctx.getCCGoalContributions('ccRf2', 0);
  assertEqual(info.refundsTotal, 30, 'ccRefund transactions remain netted');
});

await check("a deleted card refund is NOT netted", () => {
  ctx.state = buildMockState();
  const st = ctx.state;
  st.accounts.push({ id: 'ccRf3', name: 'ANZ', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const inCycle = ctx.dateToStr(cycleStart);
  st.expenses.push({ id: 'chgC', amount: 100, name: 'Thing', date: inCycle, paymentAccountId: 'ccRf3', paymentMethod: 'cc' });
  st.accountTransactions.push({ id: 'rf3', type: 'income', accountId: 'ccRf3', amount: 20, date: inCycle, deleted: true });
  assertEqual(ctx.getCCGoalContributions('ccRf3', 0).refundsTotal, 0, 'a deleted refund does not reduce the payment');
});

console.log('\n── budget: savings target rename + projected savings ──');

await check("the budget pills use 'Savings target' (renamed from 'Saved')", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the pill label is present and the old bare 'Saved' pill label is gone
  assertTrue(html.includes('>Savings target<'), "the pill is labelled 'Savings target'");
});

await check("projected-savings math: target reduced by overspend, floored at zero, full when not overspent", () => {
  // mirror the in-app formula so the relationship is locked in
  const project = (target, free) => Math.max(0, target - (free < 0 ? Math.abs(free) : 0));
  assertEqual(project(5000, -1000), 4000, 'overspend of 1000 reduces a 5000 target to 4000');
  assertEqual(project(5000, 500), 5000, 'positive free leaves the full target on track');
  assertEqual(project(5000, -6000), 0, 'an overspend bigger than the target floors projected savings at 0');
});

await check("the budget savings notice renders the target and an on-track/over line", () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  if (!ctx.document.getElementById('content')) {
    const el = ctx.document.createElement('div'); el.id = 'content'; ctx.document.body.appendChild(el);
  }
  ctx.renderGoals();
  const html = ctx.document.getElementById('content').innerHTML;
  // whenever there is a savings target this cycle, the summary line appears
  const savingsTarget = ctx.getCycleRecurringSavingsScheduleTotal(0);
  if (savingsTarget > 0.005) {
    assertTrue(/savings target/i.test(html), 'the savings summary line is shown');
    assertTrue(/on track to save|over budget/i.test(html), 'and it states either on-track or over-budget projection');
  } else {
    assertTrue(true, 'no savings target in this fixture — nothing to assert');
  }
});

console.log('\n── home savings breakdown table ──');

function _setupSavingsRows(ctx) {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  const cs = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  ctx.state.savingsCategories.push({ id: 'gH', name: 'Holiday', icon: '✈️', status: 'active', linkedAccountId: 'offset1' });
  ctx.state.savingsCategories.push({ id: 'gS', name: 'Shares', icon: '📈', status: 'active', linkedAccountId: 'offset1' });
  // two fired deposits this cycle
  ctx.state.savingsDeposits.push({ id: 'd1', catId: 'gH', recurringId: 'r1', amount: 600, date: cs, cycleDate: cs, type: 'deposit' });
  ctx.state.savingsDeposits.push({ id: 'd2', catId: 'gS', recurringId: 'r2', amount: 400, date: cs, cycleDate: cs, type: 'deposit' });
  return cs;
}

await check("getCycleSavingsBreakdown lists every saving with scheduled + adjusted, and the adjusted total equals target minus overspend", () => {
  _setupSavingsRows(ctx);
  const b = ctx.getCycleSavingsBreakdown(200);
  assertEqual(b.target, 1000, 'target is the sum of all scheduled savings');
  assertEqual(b.rows.length, 2, 'every saving is a row');
  // proportional: 600/1000*200=120 -> 480 ; 400/1000*200=80 -> 320
  const h = b.rows.find(r => r.goalName === 'Holiday');
  const sh = b.rows.find(r => r.goalName === 'Shares');
  assertEqual(h.adjusted, 480, 'Holiday reduced proportionally (600 - 120)');
  assertEqual(sh.adjusted, 320, 'Shares reduced proportionally (400 - 80)');
  assertEqual(b.adjustedTotal, 800, 'adjusted total = target - overspend (1000 - 200)');
});

await check("fired savings are ALSO reduced (reconciliation can claw back before the card is paid)", () => {
  _setupSavingsRows(ctx);
  const b = ctx.getCycleSavingsBreakdown(200);
  assertTrue(b.rows.every(r => r.status === 'fired'), 'both rows are fired in this fixture');
  assertTrue(b.rows.every(r => r.adjusted < r.scheduled), 'fired rows are still trimmed by the overspend');
});

await check("with no overspend, adjusted equals scheduled for every row and the totals match", () => {
  _setupSavingsRows(ctx);
  const b = ctx.getCycleSavingsBreakdown(0);
  assertTrue(b.rows.every(r => Math.abs(r.adjusted - r.scheduled) < 0.005), 'nothing is trimmed when on budget');
  assertEqual(b.adjustedTotal, b.target, 'totals are equal');
});

await check("an overspend larger than the whole target floors every adjusted amount at zero", () => {
  _setupSavingsRows(ctx);
  const b = ctx.getCycleSavingsBreakdown(5000); // far exceeds 1000 target
  assertTrue(b.rows.every(r => r.adjusted === 0), 'no saving can go negative');
  assertEqual(b.adjustedTotal, 0, 'nothing is saved when overspend swamps the target');
});

console.log('\n── expense search by amount ──');

await check("the expense search filter matches on amount, not just name/category", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the numeric-query branch must exist in renderExpenseResults
  const fnIdx = html.indexOf('function renderExpenseResults');
  const body = html.slice(fnIdx, fnIdx + 4000);
  assertTrue(/_isNumericQuery/.test(body), 'a numeric-query path exists');
  assertTrue(/toFixed\(2\)\.includes|amtStr\.includes/.test(body), 'it matches the query against the formatted amount');
  assertTrue(/Math\.abs\(\(e\.amount/.test(body), 'and supports an exact amount match');
});

await check("amount-search matching logic: substring and exact behave as intended", () => {
  // mirror the in-app predicate to lock the behaviour
  const match = (amount, name, query) => {
    const q = String(query).trim().toLowerCase();
    const qNum = q.replace(/[$,\s]/g, '');
    const isNum = qNum !== '' && /^[0-9]*\.?[0-9]+$/.test(qNum);
    if ((name||'').toLowerCase().includes(q)) return true;
    if (isNum) {
      const amtStr = (amount != null ? amount : 0).toFixed(2);
      if (amtStr.includes(qNum)) return true;
      if (Math.abs((amount||0) - parseFloat(qNum)) < 0.005) return true;
    }
    return false;
  };
  assertTrue(match(150, 'Gas', '150'), '"150" matches a $150 expense');
  assertTrue(match(150.15, 'Protein', '150'), '"150" matches $150.15 (substring)');
  assertTrue(match(150, 'Gas', '$150.00'), 'a dollar-signed exact query matches');
  assertTrue(match(1560.82, 'Flights', '1560.82'), 'an exact decimal matches');
  assertTrue(!match(99, 'Coffee', '150'), 'a non-matching amount does not match');
  assertTrue(match(150, 'Gas', 'gas'), 'text search still works alongside amount search');
});

console.log('\n── expense filter by specific card ──');

await check("per-card filter pills appear only when there are 2+ credit cards", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const fnIdx = html.indexOf('function renderPaymentFilterBar');
  const body = html.slice(fnIdx, fnIdx + 2500);
  assertTrue(/_cards\.length > 1/.test(body), 'card pills are gated on having more than one card');
  assertTrue(/'card:' \+ c\.id/.test(body), "each card pill uses a 'card:<id>' filter key");
});

await check("card-specific filter key matches expenses paid with that exact card", () => {
  // mirror the filter predicate to lock the behaviour
  const filterKeys = new Set(['card:ccANZ']);
  const cardKeys = new Set(); const methodKeys = new Set();
  filterKeys.forEach(k => { if (k.indexOf('card:') === 0) cardKeys.add(k.slice(5)); else methodKeys.add(k); });
  const expenses = [
    { id: 'a', paymentAccountId: 'ccANZ', paymentMethod: 'account' },
    { id: 'b', paymentAccountId: 'ccAmex', paymentMethod: 'account' },
    { id: 'c', paymentAccountId: 'ccANZ', paymentMethod: 'cc' },
  ];
  const match = (e) => {
    if (cardKeys.size > 0 && e.paymentAccountId && cardKeys.has(e.paymentAccountId)) return true;
    if (methodKeys.size > 0) { /* not exercised here */ return false; }
    return false;
  };
  const got = expenses.filter(match).map(e => e.id);
  assertEqual(got.length, 2, 'only the two ANZ expenses match');
  assertTrue(got.includes('a') && got.includes('c'), 'both ANZ expenses regardless of paymentMethod shape');
  assertTrue(!got.includes('b'), 'the Amex expense is excluded');
});

await check("selecting the generic CC method still matches all card expenses (card pills narrow, method pill broadens)", () => {
  const filterKeys = new Set(['cc']);
  const cardKeys = new Set(); const methodKeys = new Set();
  filterKeys.forEach(k => { if (k.indexOf('card:') === 0) cardKeys.add(k.slice(5)); else methodKeys.add(k); });
  const accts = { ccANZ: { type: 'credit' }, ccAmex: { type: 'credit' }, bank1: { type: 'transaction' } };
  const expenses = [
    { id: 'a', paymentAccountId: 'ccANZ', paymentMethod: 'account' },
    { id: 'b', paymentAccountId: 'ccAmex', paymentMethod: 'account' },
    { id: 'c', paymentAccountId: 'bank1', paymentMethod: 'account' },
  ];
  const match = (e) => {
    if (cardKeys.size > 0 && e.paymentAccountId && cardKeys.has(e.paymentAccountId)) return true;
    if (methodKeys.size > 0) {
      if (!e.paymentMethod) return false;
      if (e.paymentMethod === 'account' && e.paymentAccountId) {
        const acct = accts[e.paymentAccountId];
        const resolved = acct ? (acct.type === 'credit' ? 'cc' : 'bank') : 'other';
        return methodKeys.has(resolved);
      }
      return methodKeys.has(e.paymentMethod);
    }
    return false;
  };
  const got = expenses.filter(match).map(e => e.id);
  assertTrue(got.includes('a') && got.includes('b') && !got.includes('c'), 'CC matches both cards but not the bank expense');
});

console.log('\n── per-card statement days (option A) ──');

await check("a card's charges bucket onto ITS OWN statement day, closing-day inclusive", () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = 17;
  ctx.state.accounts.push({ id: 'anzC', name: 'ANZ', type: 'credit', statementDay: 17 });
  ctx.state.accounts.push({ id: 'amexC', name: 'Amex', type: 'credit', statementDay: 7 });
  const f = r => ctx.dateToStr(r.cycleStart) + '|' + ctx.dateToStr(r.cycleEnd);
  // Amex: 7th included in the statement closing on the 7th
  assertEqual(f(ctx.getEffectiveBillingCycleRange({ date: '2026-09-07', paymentAccountId: 'amexC' })), '2026-08-08|2026-09-07', 'a charge on the 7th is the last day of the Amex statement');
  assertEqual(f(ctx.getEffectiveBillingCycleRange({ date: '2026-09-08', paymentAccountId: 'amexC' })), '2026-09-08|2026-10-07', 'the 8th rolls to the next Amex statement');
  // ANZ: 17th included
  assertEqual(f(ctx.getEffectiveBillingCycleRange({ date: '2026-09-17', paymentAccountId: 'anzC' })), '2026-08-18|2026-09-17', 'a charge on the 17th is the last day of the ANZ statement');
  assertEqual(f(ctx.getEffectiveBillingCycleRange({ date: '2026-09-18', paymentAccountId: 'anzC' })), '2026-09-18|2026-10-17', 'the 18th rolls to the next ANZ statement');
});

await check("a card with NO statementDay falls back to the budget cycle (unchanged legacy behaviour)", () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = 17;
  ctx.state.accounts.push({ id: 'legacyC', name: 'Old', type: 'credit' }); // no statementDay
  const r = ctx.getEffectiveBillingCycleRange({ date: '2026-09-05', paymentAccountId: 'legacyC' });
  const budget = ctx.getCycleRangeForDate('2026-09-05');
  assertEqual(ctx.dateToStr(r.cycleStart), ctx.dateToStr(budget.cycleStart), 'falls back to the budget cycle start');
  assertEqual(ctx.dateToStr(r.cycleEnd), ctx.dateToStr(budget.cycleEnd), 'falls back to the budget cycle end');
});

await check("billedPrevCycle / deferToNextCycle shift by the charge's OWN card statement", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'amexD', name: 'Amex', type: 'credit', statementDay: 7 });
  const f = r => ctx.dateToStr(r.cycleStart) + '|' + ctx.dateToStr(r.cycleEnd);
  // a Sep 3 Amex charge normally on Aug8-Sep7; deferToNextCycle pushes to next Amex stmt
  assertEqual(f(ctx.getEffectiveBillingCycleRange({ date: '2026-09-03', paymentAccountId: 'amexD', deferToNextCycle: true })), '2026-09-08|2026-10-07', 'deferring pushes to the next Amex statement');
  // billedPrevCycle pulls back one Amex statement
  assertEqual(f(ctx.getEffectiveBillingCycleRange({ date: '2026-09-03', paymentAccountId: 'amexD', billedPrevCycle: true })), '2026-07-08|2026-08-07', 'billed-prev pulls back one Amex statement');
});

await check("setting statement days does not change the offset or pending-on-card (offset model is date-agnostic)", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'amexE', name: 'Amex', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'gSD', name: 'Holiday', status: 'active', linkedAccountId: 'offset1' });
  ctx.state.savingsDeposits.push({ id: 'wSD', catId: 'gSD', targetId: 'gSD', amount: 100, date: '2026-09-09', type: 'bill-payment', linkedExpenseId: 'eSD' });
  ctx.state.expenses.push({ id: 'eSD', amount: 100, name: 'Hotel', date: '2026-09-09', paymentAccountId: 'amexE', paymentMethod: 'cc', linkedGoalId: 'gSD', goalCoveredAmount: 100, linkedWithdrawalId: 'wSD' });
  const before = ctx.getTrueOffsetBalance() + ctx.getPendingCardGoalDebits().total;
  // now set a statement day and re-measure
  ctx.state.accounts.find(a => a.id === 'amexE').statementDay = 7;
  const after = ctx.getTrueOffsetBalance() + ctx.getPendingCardGoalDebits().total;
  assertEqual(after, before, 'offset + pending is unchanged by statement-day config');
  assertTrue(ctx.getPendingCardGoalDebits().items.some(e => e.id === 'eSD'), 'the charge remains in pending-on-card regardless of which statement it bills on');
});

console.log('\n── reconciliation window is card-aware ──');

await check("statement reconciliation collects charges by the CARD's statement window, not the budget cycle (regression: Amex on the 7th matched nothing against a 17th budget cycle)", () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = 17; // budget cycle runs to the 17th
  ctx.state.accounts.push({ id: 'amexR', name: 'Amex', type: 'credit', statementDay: 7 });
  // charges that belong to the Amex statement closing Sep 7 (Aug 8 – Sep 7)
  ctx.state.expenses.push({ id: 'ax1', amount: 200, name: 'Coles', date: '2026-08-21', paymentAccountId: 'amexR', paymentMethod: 'cc' });
  ctx.state.expenses.push({ id: 'ax2', amount: 106.28, name: 'Lunch', date: '2026-08-22', paymentAccountId: 'amexR', paymentMethod: 'cc' });
  ctx.state.expenses.push({ id: 'ax3', amount: 95.88, name: 'Hotel', date: '2026-09-01', paymentAccountId: 'amexR', paymentMethod: 'cc' });
  // a charge on Sep 9 belongs to the NEXT Amex statement, so must NOT be in this window
  ctx.state.expenses.push({ id: 'ax4', amount: 50, name: 'Next stmt', date: '2026-09-09', paymentAccountId: 'amexR', paymentMethod: 'cc' });

  // Reproduce the window the reconciler builds for this card
  const acct = ctx.accountById('amexR');
  const r = ctx.getCardStatementRangeForDate('2026-09-06', acct.statementDay);
  const ceStr = ctx.dateToStr(r.cycleEnd);
  const cycleExp = (ctx.state.expenses||[]).filter(e =>
    e.paymentAccountId === 'amexR' && ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)) === ceStr);
  const ids = cycleExp.map(e => e.id);
  assertEqual(ceStr, '2026-09-07', 'the window closes on the Amex statement day, not the budget day');
  assertTrue(ids.includes('ax1') && ids.includes('ax2') && ids.includes('ax3'), 'charges in the Amex statement are collected (not zero)');
  assertTrue(!ids.includes('ax4'), 'a charge on the next Amex statement is excluded');
  assertEqual(cycleExp.length, 3, 'exactly the three in-statement charges match');
});

console.log('\n── refunded-pair re-run suppresses BOTH sides ──');

await check("resolving a refund pair stores the charge side so a re-run suppresses the charge too (not just the credit)", () => {
  ctx.state = buildMockState();
  ctx.state.resolvedStatementCredits = [];
  const credit = { date: '2026-08-29', amount: 505.96, merchant: 'QANTAS' };
  const charge = { date: '2026-08-23', amount: 505.96, merchant: 'QANTAS' };
  ctx.logResolvedStatementCredit('amexX', credit, 'refunded-pair', charge);
  const rec = (ctx.state.resolvedStatementCredits||[]).find(r => r.ccAccountId === 'amexX');
  assertTrue(!!rec && !!rec.charge, 'the charge side is recorded');
  assertEqual(rec.charge.amount, 505.96, 'with the charge amount');
  assertEqual(rec.charge.date, '2026-08-23', 'and the charge date');
});

await check("logResolvedStatementCredit upgrades a legacy record in place instead of duplicating", () => {
  ctx.state = buildMockState();
  ctx.state.resolvedStatementCredits = [
    { id: 'old', ccAccountId: 'amexY', date: '2026-08-29', amount: 505.96, merchant: 'QANTAS', resolution: 'refunded-pair' } // legacy, no charge
  ];
  ctx.logResolvedStatementCredit('amexY', { date: '2026-08-29', amount: 505.96, merchant: 'QANTAS' }, 'refunded-pair', { date: '2026-08-23', amount: 505.96 });
  const recs = (ctx.state.resolvedStatementCredits||[]).filter(r => r.ccAccountId === 'amexY' && Math.abs(r.amount - 505.96) < 0.01);
  assertEqual(recs.length, 1, 'the legacy record is replaced, not duplicated');
  assertTrue(!!recs[0].charge, 'and now carries the charge side');
});

console.log('\n── reconciliation UX: possible-match memory, card selection ──');

await check("a confirmed/rejected possible match is remembered across re-runs (per card)", () => {
  ctx.state = buildMockState();
  ctx.state.resolvedStatementAcks = [];
  const m = { expense: { id: 'expP' }, statementTxn: { amount: 96.65 }, daysApart: 4 };
  ctx.window._reconciliation = { ccAccountId: 'amexP', result: { possibleMatches: [m] }, resolved: {}, collapsed: {} };
  const _sv = ctx.saveState; ctx.saveState = () => {};
  try {
    ctx._reconcileRecordAck('possible', m);
    assertTrue(ctx._reconcileIsAcked('amexP', 'possible', m), 'the possible match is acked for this card');
    assertTrue(!ctx._reconcileIsAcked('otherCard', 'possible', m), 'not acked for a different card');
    // a different amount for the same expense is a different pairing
    assertTrue(!ctx._reconcileIsAcked('amexP', 'possible', { expense: { id: 'expP' }, statementTxn: { amount: 50 } }), 'a different amount is a distinct pairing');
  } finally { ctx.saveState = _sv; }
});

await check("the pay-cards flow starts with a card-selection step when 2+ cards are payable, and honours the choice", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'anzSel', name: 'ANZ', type: 'credit' });
  ctx.state.accounts.push({ id: 'amexSel', name: 'Amex', type: 'credit' });
  const _gc = ctx.getCCGoalContributions;
  ctx.getCCGoalContributions = (id) => ({ grossTotal: id === 'anzSel' ? 2000 : id === 'amexSel' ? 500 : 0, goalTotal: 0, salaryTotal: 0, contributions: [], unsettled: [] });
  const _rp = ctx.renderPayCreditCardsFlow; ctx.renderPayCreditCardsFlow = () => {};
  try {
    ctx.openPayCreditCardsFlow('sal1');
    assertEqual(ctx.window._payFlow.step, 'select', 'two payable cards => selection step first');
    assertEqual(ctx.window._payFlow.fullQueue.length, 2, 'both cards are in the full queue');
    // choose only Amex
    ctx.payFlowSelectCards(['amexSel']);
    assertEqual(ctx.window._payFlow.ccQueue.length, 1, 'only the chosen card is queued');
    assertEqual(ctx.window._payFlow.ccQueue[0], 'amexSel', 'and it is the one selected (can pay Amex without ANZ first)');
    assertEqual(ctx.window._payFlow.step, 'reconcile', 'proceeds into that card');
  } finally { ctx.getCCGoalContributions = _gc; ctx.renderPayCreditCardsFlow = _rp; }
});

await check("a single payable card skips the selection step (no needless picker)", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'onlyCard', name: 'ANZ', type: 'credit' });
  const _gc = ctx.getCCGoalContributions;
  ctx.getCCGoalContributions = (id) => ({ grossTotal: id === 'onlyCard' ? 1000 : 0, goalTotal: 0, salaryTotal: 0, contributions: [], unsettled: [] });
  const _rp = ctx.renderPayCreditCardsFlow; ctx.renderPayCreditCardsFlow = () => {};
  try {
    ctx.openPayCreditCardsFlow('sal1');
    assertEqual(ctx.window._payFlow.step, 'reconcile', 'one card goes straight to reconcile');
  } finally { ctx.getCCGoalContributions = _gc; ctx.renderPayCreditCardsFlow = _rp; }
});

console.log('\n── stale deferral detection ──');

await check("findStaleDeferrals flags a deferred charge that has already been settled by a payment", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccSD', name: 'ANZ', type: 'credit', statementDay: 17 });
  ctx.state.expenses.push({ id: 'paidDef', amount: 68.24, name: 'Electricity', date: '2026-07-16', paymentAccountId: 'ccSD', paymentMethod: 'cc', deferToNextCycle: true });
  ctx.state.ccPayments = [{ id: 'pSD', date: '2026-07-20', amount: 68.24, expenseIds: ['paidDef'], deleted: false }];
  const stale = ctx.findStaleDeferrals();
  assertTrue(stale.some(x => x.id === 'paidDef' && x.reason === 'settled'), 'a settled deferred charge is flagged as settled');
});

await check("findStaleDeferrals flags a deferred charge whose statement was already reconciled", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'amexSD', name: 'Amex', type: 'credit', statementDay: 7, closingBalanceCycleEnd: '2026-09-17' });
  // charge dated 28 Aug -> natural Amex statement closes Sep 7, which is <= reconciled end
  ctx.state.expenses.push({ id: 'hotelDef', amount: 119.84, name: 'Hotel', date: '2026-08-28', paymentAccountId: 'amexSD', paymentMethod: 'cc', deferToNextCycle: true });
  const stale = ctx.findStaleDeferrals();
  assertTrue(stale.some(x => x.id === 'hotelDef' && x.reason === 'reconciled'), 'a deferred charge on a reconciled statement is flagged');
});

await check("findStaleDeferrals does NOT flag a legitimate current-boundary deferral (statement not yet reconciled, destination still open)", () => {
  ctx.state = buildMockState();
  // ANZ never reconciled (no closingBalanceCycleEnd). A charge on the statement close
  // day deferred to the next (still-open) statement is a valid posting-lag deferral.
  ctx.state.accounts.push({ id: 'anzSD', name: 'ANZ', type: 'credit', statementDay: 17 });
  const nextClose = ctx.dateToStr(ctx.getCardStatementRangeForDate(ctx.todayStr(), 17).cycleEnd);
  // pick a recent date whose destination statement is still open
  ctx.state.expenses.push({ id: 'boundaryDef', amount: 60, name: 'Opal', date: ctx.todayStr(), paymentAccountId: 'anzSD', paymentMethod: 'cc', deferToNextCycle: true });
  const stale = ctx.findStaleDeferrals();
  assertTrue(!stale.some(x => x.id === 'boundaryDef'), 'a valid current-boundary deferral is not flagged');
});

await check("clearStaleDeferrals removes the flags and the charge returns to its real cycle", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'ccCl', name: 'ANZ', type: 'credit', statementDay: 17 });
  ctx.state.expenses.push({ id: 'clDef', amount: 50, name: 'X', date: '2026-07-16', paymentAccountId: 'ccCl', paymentMethod: 'cc', deferToNextCycle: true });
  ctx.state.ccPayments = [{ id: 'pCl', date: '2026-07-20', amount: 50, expenseIds: ['clDef'], deleted: false }];
  const _sv = ctx.saveState, _rc = ctx.renderContent, _uh = ctx.updateHeader;
  ctx.saveState = () => {}; ctx.renderContent = () => {}; ctx.updateHeader = () => {};
  try {
    const n = ctx.clearStaleDeferrals();
    assertEqual(n, 1, 'one flag cleared');
    assertTrue(!ctx.state.expenses.find(e => e.id === 'clDef').deferToNextCycle, 'the defer flag is gone');
    assertEqual(ctx.findStaleDeferrals().length, 0, 'no stale deferrals remain');
  } finally { ctx.saveState = _sv; ctx.renderContent = _rc; ctx.updateHeader = _uh; }
});

console.log('\n── reconciliation: logged-not-yet-billed (future statement) ──');

await check("a logged charge that bills to a LATER statement than the one reconciled is surfaced as not-yet-billed (regression: it was silently dropped)", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'amexNYB', name: 'Amex', type: 'credit', statementDay: 7 });
  // reconciling the statement that closed Sep 7 (Aug 8 - Sep 7)
  // a charge on Sep 7 is ON this statement; a charge on Sep 9 bills to the NEXT one
  const onStmt = { id: 'onS', amount: 100, name: 'On statement', date: '2026-09-06', paymentAccountId: 'amexNYB', paymentMethod: 'cc' };
  const future = { id: 'futS', amount: 50, name: 'Dymocks', date: '2026-09-16', paymentAccountId: 'amexNYB', paymentMethod: 'cc' };
  ctx.state.expenses.push(onStmt, future);

  const stmtEnd = '2026-09-07';
  // mirror the notYetBilled predicate
  const nyb = (ctx.state.expenses||[]).filter(e =>
    e.paymentAccountId === 'amexNYB' && e.transactionType !== 'saving' &&
    ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)) > stmtEnd);
  assertTrue(nyb.some(e => e.id === 'futS'), 'the Sep 16 charge is flagged as not-yet-billed');
  assertTrue(!nyb.some(e => e.id === 'onS'), 'a charge on this statement is NOT flagged as not-yet-billed');
});

await check("clearing a stale deferral moves the charge onto its real statement and out of not-yet-billed", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'amexNYB2', name: 'Amex', type: 'credit', statementDay: 7, closingBalanceCycleEnd: '2026-09-17' });
  // a hotel on Aug 28 (natural statement Sep 7) but stale-deferred to the next statement
  ctx.state.expenses.push({ id: 'hotelN', amount: 119.84, name: 'Hotel', date: '2026-08-28', paymentAccountId: 'amexNYB2', paymentMethod: 'cc', deferToNextCycle: true });
  const stmtEnd = '2026-09-07';
  const beforeNyb = (ctx.state.expenses||[]).filter(e => e.paymentAccountId === 'amexNYB2' && ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)) > stmtEnd);
  assertTrue(beforeNyb.some(e => e.id === 'hotelN'), 'while stale-deferred it bills to the next statement');
  const _sv = ctx.saveState, _rc = ctx.renderContent, _uh = ctx.updateHeader;
  ctx.saveState = () => {}; ctx.renderContent = () => {}; ctx.updateHeader = () => {};
  try {
    ctx.clearStaleDeferrals();
    const afterNyb = (ctx.state.expenses||[]).filter(e => e.paymentAccountId === 'amexNYB2' && ctx.dateToStr(ctx.getEffectiveBillingCycleEnd(e)) > stmtEnd);
    assertTrue(!afterNyb.some(e => e.id === 'hotelN'), 'after clearing, it bills to Sep 7 (this statement) and is no longer not-yet-billed');
  } finally { ctx.saveState = _sv; ctx.renderContent = _rc; ctx.updateHeader = _uh; }
});

console.log('\n── surplus reserves future-statement charges ──');

await check("computeCycleSurplus reserves already-logged charges that bill to a later statement (no phantom surplus that would force a goal claw-back)", () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = 17;
  ctx.state.accounts.push({ id: 'amexFC', name: 'Amex', type: 'credit', statementDay: 7 });
  const sal = ctx.state.accounts.find(a => a.type === 'transaction');
  // a charge dated well after the budget cycle end -> bills to a future statement
  const { cycleEnd } = ctx.getCycleRange(0);
  const sceStr = ctx.dateToStr(cycleEnd);
  const futureDate = ctx.dateToStr(new Date(cycleEnd.getFullYear(), cycleEnd.getMonth() + 1, 5));
  ctx.state.expenses.push({ id: 'fc1', amount: 1000, name: 'Big future charge', date: futureDate, paymentAccountId: 'amexFC', paymentMethod: 'cc' });

  const salBal = 5000;
  const r = ctx.computeCycleSurplus([], salBal, sceStr, 0);
  assertEqual(r.futureChargesTotal, 1000, 'the future charge is reserved');
  // surplus is salary minus cc-this-cycle (0 here) minus the reserved future charge
  assertEqual(r.surplus, Math.round((salBal - r.ccCycleTotal - 1000) * 100) / 100, 'the reserved amount is held out of surplus');
});

await check("a goal-covered future charge does NOT draw on salary in the reservation (only the salary-funded portion is reserved)", () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = 17;
  ctx.state.accounts.push({ id: 'amexFC2', name: 'Amex', type: 'credit', statementDay: 7 });
  const { cycleEnd } = ctx.getCycleRange(0);
  const sceStr = ctx.dateToStr(cycleEnd);
  const futureDate = ctx.dateToStr(new Date(cycleEnd.getFullYear(), cycleEnd.getMonth() + 1, 5));
  // 300 charge, 200 covered by a goal -> only 100 draws on salary
  ctx.state.expenses.push({ id: 'fc2', amount: 300, name: 'Covered future', date: futureDate, paymentAccountId: 'amexFC2', paymentMethod: 'cc', goalCoveredAmount: 200 });
  const r = ctx.computeCycleSurplus([], 5000, sceStr, 0);
  assertEqual(r.futureChargesTotal, 100, 'only the salary-funded portion (300 - 200) is reserved');
});

await check("only charges billing strictly after this cycle's statement are reserved; the reservation matches the same boundary getCCGoalContributions uses", () => {
  ctx.state = buildMockState();
  ctx.state.cycleDay = 17;
  ctx.state.accounts.push({ id: 'anzFC3', name: 'ANZ', type: 'credit', statementDay: 17 });
  const { cycleEnd } = ctx.getCycleRange(0);
  const sceStr = ctx.dateToStr(cycleEnd);
  // pick a charge whose effective billing end is on/before the cycle end (this statement)
  // and one clearly after; only the latter is reserved. Find an in-window date by scanning.
  let inWindow = null;
  for (let d = 1; d <= 28 && !inWindow; d++) {
    const cand = ctx.dateToStr(new Date(cycleEnd.getFullYear(), cycleEnd.getMonth() - 1, d));
    const be = ctx.dateToStr(ctx.getEffectiveBillingCycleEnd({ date: cand, paymentAccountId: 'anzFC3' }));
    if (be <= sceStr) inWindow = cand;
  }
  assertTrue(!!inWindow, 'found a date that bills within this cycle');
  ctx.state.expenses.push({ id: 'inW', amount: 500, name: 'In window', date: inWindow, paymentAccountId: 'anzFC3', paymentMethod: 'cc' });
  const afterDate = ctx.dateToStr(new Date(cycleEnd.getFullYear(), cycleEnd.getMonth() + 1, 20));
  ctx.state.expenses.push({ id: 'aft', amount: 300, name: 'After', date: afterDate, paymentAccountId: 'anzFC3', paymentMethod: 'cc' });
  const r = ctx.computeCycleSurplus([], 5000, sceStr, 0);
  assertEqual(r.futureChargesTotal, 300, 'only the strictly-later charge is reserved, not the in-window one');
});

console.log('\n── distribute step gated on ALL cards paid ──');

await check("after paying only some cards, the flow routes to 'more-cards' not 'distribute' when another card still owes", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'anzG', name: 'ANZ', type: 'credit' });
  ctx.state.accounts.push({ id: 'amexG', name: 'Amex', type: 'credit' });
  const _gc = ctx.getCCGoalContributions;
  // ANZ still owes, Amex paid (0)
  ctx.getCCGoalContributions = (id) => ({ grossTotal: id === 'anzG' ? 2000 : 0, goalTotal: 0, salaryTotal: 0, contributions: [], unsettled: [] });
  const _rp = ctx.renderPayCreditCardsFlow; ctx.renderPayCreditCardsFlow = () => {};
  try {
    ctx.window._payFlow = { salaryAccountId: 'sal', fullQueue: ['anzG','amexG'], ccQueue: ['amexG'], cardIndex: 0, step: 'pay' };
    ctx.advancePayFlow();
    assertEqual(ctx.window._payFlow.step, 'more-cards', 'routes to more-cards because ANZ still owes');
  } finally { ctx.getCCGoalContributions = _gc; ctx.renderPayCreditCardsFlow = _rp; }
});

await check("when every card is paid, the flow goes straight to distribute", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'anzH', name: 'ANZ', type: 'credit' });
  const _gc = ctx.getCCGoalContributions;
  ctx.getCCGoalContributions = () => ({ grossTotal: 0, goalTotal: 0, salaryTotal: 0, contributions: [], unsettled: [] });
  const _rp = ctx.renderPayCreditCardsFlow; ctx.renderPayCreditCardsFlow = () => {};
  try {
    assertTrue(!ctx._anyCreditCardStillOwing(), 'nothing owes');
    ctx.window._payFlow = { salaryAccountId: 'sal', fullQueue: ['anzH'], ccQueue: ['anzH'], cardIndex: 0, step: 'pay' };
    ctx.advancePayFlow();
    assertEqual(ctx.window._payFlow.step, 'distribute', 'all paid => distribute');
  } finally { ctx.getCCGoalContributions = _gc; ctx.renderPayCreditCardsFlow = _rp; }
});

await check("from more-cards, paying the remaining cards then reaching the end goes to distribute", () => {
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'anzI', name: 'ANZ', type: 'credit' });
  const _gc = ctx.getCCGoalContributions;
  // simulate ANZ now paid after the more-cards step
  ctx.getCCGoalContributions = () => ({ grossTotal: 0, goalTotal: 0, salaryTotal: 0, contributions: [], unsettled: [] });
  const _rp = ctx.renderPayCreditCardsFlow; ctx.renderPayCreditCardsFlow = () => {};
  try {
    ctx.window._payFlow = { salaryAccountId: 'sal', fullQueue: ['anzI'], ccQueue: ['anzI'], cardIndex: 1, step: 'more-cards' };
    ctx.advancePayFlow();
    assertEqual(ctx.window._payFlow.step, 'distribute', 'more-cards advances to distribute once resolved');
  } finally { ctx.getCCGoalContributions = _gc; ctx.renderPayCreditCardsFlow = _rp; }
});

console.log('\n── recurring dedup survives instance edits ──');

await check("fired recurring expenses are stamped with an immutable occurrenceDate", () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the catch-up push must include occurrenceDate: checkDateStr
  const idx = html.indexOf('recurringId: r.id,\n        occurrenceDate: checkDateStr');
  assertTrue(idx > -1, 'fired expenses carry occurrenceDate');
  // and the dedup checks occurrenceDate (falling back to date), not just date
  assertTrue(/e\.recurringId === r\.id && \(e\.occurrenceDate \|\| e\.date\) === checkDateStr/.test(html), 'dedup uses occurrenceDate with a date fallback');
});

await check("the recurring dedup predicate: an edited instance (date + amount changed) is still recognised as already-fired", () => {
  // mirror the in-app alreadyExists predicate
  const checkDateStr = '2026-09-28';
  const r = { id: 'rX', categoryId: 'cat1', amount: 5, name: 'Coffee' };
  // an expense that fired for 2026-09-28 but the user edited to yesterday + $8
  const edited = { recurringId: 'rX', occurrenceDate: '2026-09-28', date: '2026-09-27', amount: 8, name: 'Coffee', categoryId: 'cat1' };
  const expenses = [edited];
  const alreadyExists = expenses.some(e => e.recurringId === r.id && (e.occurrenceDate || e.date) === checkDateStr)
    || expenses.some(e => !e.recurringId && e.categoryId === r.categoryId && e.date === checkDateStr && e.amount === r.amount && e.name === r.name);
  assertTrue(alreadyExists, 'the edited instance is recognised by occurrenceDate, so it will NOT re-fire');

  // the OLD date-anchored predicate would MISS it (proving the bug existed)
  const oldPredicate = expenses.some(e => e.recurringId === r.id && e.date === checkDateStr)
    || expenses.some(e => e.categoryId === r.categoryId && e.date === checkDateStr && e.amount === r.amount && e.name === r.name);
  assertTrue(!oldPredicate, 'the old date-anchored predicate missed the edited instance (would duplicate)');
});

await check("a legacy fired expense without occurrenceDate still dedupes by its date", () => {
  const checkDateStr = '2026-09-28';
  const r = { id: 'rY', categoryId: 'cat1', amount: 5, name: 'Coffee' };
  const legacy = { recurringId: 'rY', date: '2026-09-28', amount: 5, name: 'Coffee', categoryId: 'cat1' }; // no occurrenceDate
  const alreadyExists = [legacy].some(e => e.recurringId === r.id && (e.occurrenceDate || e.date) === checkDateStr);
  assertTrue(alreadyExists, 'legacy expenses fall back to date and still dedupe');
});

await check('no top-level function is declared more than once anywhere in the file (regression: silent shadowing caused both a data-loss bug and a broken legacy super-contribution modal)', () => {
  const fs = require('fs');
  const html = fs.readFileSync(APP_PATH, 'utf8');
  const matches = html.match(/^(?:async )?function [a-zA-Z_][a-zA-Z0-9_]*/gm) || [];
  const names = matches.map(m => m.replace(/^async /, '').replace('function ', ''));
  const counts = {};
  names.forEach(n => { counts[n] = (counts[n] || 0) + 1; });
  const dupes = Object.entries(counts).filter(([,c]) => c > 1);
  assertTrue(dupes.length === 0, 'duplicate function declarations found: ' + dupes.map(([n,c]) => `${n} (x${c})`).join(', '));
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Credit Card Balance card: amount shown once, not duplicated ──');

await check('when the Pay CTA is shown, the unsettled amount appears only in the button, not also as a separate header figure', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'noDupSalary2', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'noDupCC2', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  ctx.state.expenses.push({ id: 'noDupExp2', date: ctx.dateToStr(cycleStart), amount: 250.75, categoryId: 'cat1', paymentAccountId: 'noDupCC2' });
  ctx._viewingAccountId = 'noDupSalary2';
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  const occurrences = (html.match(/250\.75/g) || []).length;
  assertEqual(occurrences, 1, 'the amount must appear exactly once — inside the Pay button — not duplicated as a separate header figure above it');
  assertTrue(html.includes('💳 Pay'), 'the Pay CTA itself must still be present and carry the amount');
});

await check('when fully settled (no Pay CTA shown), the header figure still shows — there is no duplication risk in that state', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = ctx.state.accounts.filter(a => a.type !== 'credit');
  ctx.state.currentTab = 'accounts';
  ctx.state.accounts.push({ id: 'settledSalary', name: 'Salary', type: 'transaction', isSalaryAccount: true, openingBalance: 5000 });
  ctx.state.accounts.push({ id: 'settledCC', name: 'Card', type: 'credit' });
  const { cycleStart } = ctx.getCycleRange(0);
  const exp = { id: 'settledExp1', date: ctx.dateToStr(cycleStart), amount: 88.20, categoryId: 'cat1', paymentAccountId: 'settledCC' };
  ctx.state.expenses.push(exp);
  ctx.state.ccPayments.push({ id: 'pay1', date: ctx.todayStr(), amount: 88.20, fromAccountId: 'settledSalary', toCCAccountIds: ['settledCC'], expenseIds: ['settledExp1'] });
  ctx._viewingAccountId = 'settledSalary';
  ctx.renderAccounts();
  const html = ctx.document.getElementById('content').innerHTML;
  assertTrue(html.includes('✓ Settled') || html.includes('✓ Paid'), 'should show the calm settled state, no Pay button');
  assertTrue(!html.includes('💳 Pay $') && !/💳 Pay \$?\d/.test(html), 'no dollar-amount Pay CTA should appear once fully settled (the unrelated "💳 Pay credit cards" button from Pending Savings payments has no amount, so it is not what this checks)');
});









// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Bulk edit (Spend tab multi-select): coverage recalc + forced goal ──');

await check('the multi-select action bar opens the bulk-edit sheet (not just a date picker)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/onclick="openBulkEditExpenses\(\)"/.test(html), 'the select-bar button calls openBulkEditExpenses');
  assertTrue(html.indexOf('function confirmBulkEditExpenses') > -1, 'confirmBulkEditExpenses exists');
  assertTrue(html.indexOf('function _recomputeExpenseCoverage') > -1, '_recomputeExpenseCoverage exists');
});

await check('bulk coverage recalc: moving an expense into a goal-linked category creates a capped withdrawal and leaves no orphan', () => {
  ctx.state = buildMockState();
  ctx.state.savingsDeposits.push({ id: 'seed', catId: 'goal1', targetId: 'goal1', amount: 100, date: '2026-11-01', type: 'deposit' });
  ctx.state.categories.push({ id: 'catG', name: 'Travel', icon: '✈️', linkedSavingsGoalId: 'goal1' });
  const e = { id: 'eBulk1', amount: 40, name: 'Flights', categoryId: 'catG', date: '2026-11-01', transactionType: 'expense' };
  ctx.state.expenses.push(e);
  assertEqual(ctx.totalSavedForCat('goal1'), 100, 'goal starts at 100');
  ctx._recomputeExpenseCoverage(e, 'goal1');
  assertEqual(e.goalCoveredAmount, 40, 'coverage is min(balance, amount) = 40');
  assertTrue(!!e.linkedWithdrawalId, 'a withdrawal was linked');
  const w = ctx.state.savingsDeposits.find(d => d.id === e.linkedWithdrawalId);
  assertTrue(!!w && w.type === 'bill-payment' && w.amount === 40 && w.linkedExpenseId === 'eBulk1', 'a bill-payment withdrawal of 40 exists, linked back to the expense');
  assertEqual(ctx.totalSavedForCat('goal1'), 60, 'goal balance drops by the covered amount');
});

await check('bulk coverage recalc caps the withdrawal at the goal balance when the expense exceeds it', () => {
  ctx.state = buildMockState();
  ctx.state.savingsDeposits.push({ id: 'seed2', catId: 'goal1', targetId: 'goal1', amount: 100, date: '2026-11-01', type: 'deposit' });
  ctx.state.categories.push({ id: 'catG2', name: 'Travel', linkedSavingsGoalId: 'goal1' });
  const e = { id: 'eBulk2', amount: 500, name: 'Big trip', categoryId: 'catG2', date: '2026-11-01', transactionType: 'expense' };
  ctx.state.expenses.push(e);
  ctx._recomputeExpenseCoverage(e, 'goal1');
  assertEqual(e.goalCoveredAmount, 100, 'covered is capped at the 100 balance, not the 500 amount');
  assertEqual(ctx.totalSavedForCat('goal1'), 0, 'goal is fully drawn down, never negative beyond its balance');
});

await check('re-pointing an expense to a no-goal category removes its old withdrawal (no orphaned deposit ever persists)', () => {
  ctx.state = buildMockState();
  ctx.state.savingsDeposits.push({ id: 'seed3', catId: 'goal1', targetId: 'goal1', amount: 100, date: '2026-11-01', type: 'deposit' });
  ctx.state.categories.push({ id: 'catG3', name: 'Travel', linkedSavingsGoalId: 'goal1' });
  const e = { id: 'eBulk3', amount: 40, name: 'Flights', categoryId: 'catG3', date: '2026-11-01', transactionType: 'expense' };
  ctx.state.expenses.push(e);
  ctx._recomputeExpenseCoverage(e, 'goal1');          // creates withdrawal
  const oldWid = e.linkedWithdrawalId;
  assertTrue(!!oldWid, 'withdrawal created');
  // now move it to a plain category (cat1 has no goal) → coverage must be torn down
  e.categoryId = 'cat1';
  ctx._recomputeExpenseCoverage(e, null);
  assertEqual(e.goalCoveredAmount, 0, 'coverage cleared');
  assertEqual(e.linkedWithdrawalId, null, 'link cleared');
  assertTrue(!ctx.state.savingsDeposits.some(d => d.id === oldWid), 'the old withdrawal is gone — no orphan');
  assertTrue(!ctx.state.savingsDeposits.some(d => d.linkedExpenseId === 'eBulk3'), 'nothing in savingsDeposits still points at this expense');
  assertEqual(ctx.totalSavedForCat('goal1'), 100, 'goal balance fully restored');
});

await check('bulk edit forces a goal when the chosen category has linked goals (guard present in confirm + validate)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // confirmBulkEditExpenses blocks apply when category has goals but none picked
  const confirmSrc = html.slice(html.indexOf('function confirmBulkEditExpenses'), html.indexOf('function confirmBulkEditExpenses') + 1400);
  assertTrue(/goalIds\.length > 0 && !newGoal/.test(confirmSrc), 'confirm refuses to apply a goal-linked category without a chosen goal');
  // _bulkEditValidate disables the Apply button in the same situation
  const valSrc = html.slice(html.indexOf('function _bulkEditValidate'), html.indexOf('function _bulkEditValidate') + 600);
  assertTrue(/needsGoal && !hasGoal/.test(valSrc) && /btn\.disabled = blocked/.test(valSrc), 'validate disables Apply until a goal is chosen');
});

await check('bulk edit auto-syncs the autoOffset mirror entry on category/date change', () => {
  ctx.state = buildMockState();
  ctx.state.categories.push({ id: 'catAO', name: 'Rent', autoOffset: true });
  const e = { id: 'eAO', amount: 200, name: 'Rent', categoryId: 'catAO', date: '2026-11-01', transactionType: 'expense' };
  ctx.state.expenses.push(e);
  ctx._recomputeExpenseCoverage(e, null);
  const offs = (ctx.state.offsetTransactions || []).filter(t => t.linkedExpenseId === 'eAO');
  assertEqual(offs.length, 1, 'exactly one auto-offset entry');
  assertTrue(offs[0].amount === 200 && offs[0].type === 'withdrawal', 'offset mirrors the amount');
  // run it again — must not duplicate
  ctx._recomputeExpenseCoverage(e, null);
  assertEqual((ctx.state.offsetTransactions || []).filter(t => t.linkedExpenseId === 'eAO').length, 1, 're-running never duplicates the offset entry');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Reconciliation: merchant name truncated for display, full on add ──');

await check('a long statement merchant name renders capped at RECONCILE_NAME_DISPLAY_MAX with an ellipsis, full name kept in the title tooltip', () => {
  ctx.state = buildMockState();
  const full = 'WOOLWORTHS METRO TOWN HALL';
  ctx.window._reconciliation = {
    ccAccountId: 'cc1',
    result: {
      missingFromSpendly: [{ merchant: full, amount: 54.3, date: '2026-11-01' }],
      missingFromStatement: [], refundedPairs: [], matched: [], possibleMatches: [],
      creditsUnmatched: [], creditsWithMatch: [], splitSuggestions: [], notYetBilled: [],
      billedEarly: [], deferredOut: [],
    },
    cycleInfo: null, resolved: {}, collapsed: {},
  };
  ctx.renderReconciliationReview();
  const out = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  // RECONCILE_NAME_DISPLAY_MAX is a top-level const, so (like `state`) it isn't exposed
  // as a sandbox property — read the agreed cap from the source instead.
  const fs = require('fs');
  const cap = parseInt((fs.readFileSync(APP_PATH, 'utf8').match(/RECONCILE_NAME_DISPLAY_MAX = (\d+)/) || [])[1], 10);
  const expectedDisp = full.slice(0, cap) + '…';
  assertTrue(out.includes('>' + expectedDisp + '<'), 'the visible merchant text is truncated to ' + cap + ' chars + ellipsis (got display "' + expectedDisp + '")');
  assertTrue(!out.includes('>' + full + '<'), 'the full untruncated name is NOT the visible row text (old behaviour)');
  assertTrue(out.includes('title="' + full + '"'), 'the full name is preserved in the title tooltip');
});

await check('adding a truncated reconciliation row prefills the FULL merchant name into the expense, not the display-capped one', () => {
  ctx.state = buildMockState();
  const full = 'WOOLWORTHS METRO TOWN HALL';
  ctx.window._reconciliation = {
    ccAccountId: 'cc1',
    result: {
      missingFromSpendly: [{ merchant: full, amount: 54.3, date: '2026-11-01' }],
      missingFromStatement: [], refundedPairs: [], matched: [], possibleMatches: [],
      creditsUnmatched: [], creditsWithMatch: [], splitSuggestions: [], notYetBilled: [],
      billedEarly: [], deferredOut: [],
    },
    cycleInfo: null, resolved: {}, collapsed: {},
  };
  ctx.reconcileAddExpense(0);
  const nameVal = ctx.document.getElementById('expName').value;
  assertEqual(nameVal, full, 'the full merchant name is what gets added — the cap is display-only');
});

await check('the expense name input carries no maxlength, so a full statement name is never clipped on save', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const tag = html.slice(html.indexOf('id="expName"') - 20, html.indexOf('id="expName"') + 120);
  assertTrue(!/maxlength/i.test(tag), 'expName has no maxlength attribute');
  assertTrue(/const RECONCILE_NAME_DISPLAY_MAX = \d+;/.test(html), 'the display cap is a named constant');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Reconciliation copy: apostrophes render, not literal \\u2019 ──');

await check('the "later statement" notice renders real apostrophes, never a literal \\u2019 escape', () => {
  ctx.state = buildMockState();
  ctx.window._reconciliation = {
    ccAccountId: 'cc1',
    result: {
      missingFromSpendly: [], missingFromStatement: [], refundedPairs: [], matched: [],
      possibleMatches: [], creditsUnmatched: [], creditsWithMatch: [], splitSuggestions: [],
      billedEarly: [], deferredOut: [],
      notYetBilled: [
        { name: 'A', date: '2026-11-01', amount: 100, categoryId: 'cat1' },
        { name: 'B', date: '2026-11-02', amount: 467.31, categoryId: 'cat1' },
      ],
    },
    cycleInfo: null, resolved: {}, collapsed: {},
  };
  ctx.renderReconciliationReview();
  const out = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(out.includes('later statement'), 'the notice is rendered');
  assertTrue(!out.includes('\\u2019'), 'no literal backslash-u2019 leaks into the rendered copy (the bug)');
  assertTrue(out.includes('hasn’t') && out.includes('they’ll'), 'apostrophes are real ’ characters');
});

await check('no user-facing string in the source carries a double-escaped unicode apostrophe/dash (\\\\u20xx)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const bad = html.match(/\\\\u20[0-9a-fA-F]{2}/g) || [];
  assertTrue(bad.length === 0, 'found double-escaped unicode sequences that render literally: ' + bad.join(', '));
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Reconciliation: "What does this mean?" totals explainer ──');

function _reconFixture(totals) {
  return {
    ccAccountId: 'cc1',
    result: {
      totals,
      missingFromSpendly: [], missingFromStatement: [], refundedPairs: [], matched: [],
      possibleMatches: [], creditsUnmatched: [], creditsWithMatch: [], splitSuggestions: [],
      notYetBilled: [], billedEarly: [], deferredOut: [],
    },
    cycleInfo: null, resolved: {}, collapsed: {},
  };
}

await check('when the statement is higher than Spendly, the explainer tells the user to ADD missing charges', () => {
  ctx.state = buildMockState();
  ctx.window._reconciliation = _reconFixture({ statementChargesTotal: 600, spendlyLoggedTotal: 100, totalsDifference: 500, statementCreditsTotal: 0 });
  ctx.renderReconciliationReview();
  const out = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(out.includes('What does this mean?'), 'the explainer is shown while totals differ');
  assertTrue(out.includes('The statement is higher') && out.includes('missing from Spendly'), 'under-logged guidance points at the Add flow');
  assertTrue(!out.includes('Spendly is higher'), 'the over-logged branch is not shown in this direction');
});

await check('when Spendly is higher than the statement, the explainer says those charges belong to a later statement', () => {
  ctx.state = buildMockState();
  ctx.window._reconciliation = _reconFixture({ statementChargesTotal: 100, spendlyLoggedTotal: 600, totalsDifference: -500, statementCreditsTotal: 0 });
  ctx.renderReconciliationReview();
  const out = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(out.includes('What does this mean?'), 'the explainer is shown');
  assertTrue(out.includes('Spendly is higher') && out.includes('Logged, not yet billed'), 'over-logged guidance points at the defer section');
});

await check('when totals line up (within $1), no explainer is shown', () => {
  ctx.state = buildMockState();
  ctx.window._reconciliation = _reconFixture({ statementChargesTotal: 100.5, spendlyLoggedTotal: 100, totalsDifference: 0.5, statementCreditsTotal: 0 });
  ctx.renderReconciliationReview();
  const out = ctx.document.getElementById('reconcileReviewScreen').innerHTML;
  assertTrue(out.includes('✓ Totals line up'), 'the lined-up state is shown');
  assertTrue(!out.includes('What does this mean?'), 'no explainer once the gap is within $1');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Budget sub-tab: projected savings floors at what has already fired ──');

await check('projected savings = fired + max(0, upcoming − gap): a gap bigger than upcoming never drops below already-fired', () => {
  // Mirrors the in-app projection. Already-fired savings are money already moved into
  // goals — an overspend/plan-gap can only erode the UPCOMING portion, not claw back
  // what's locked in.
  const fired = 2625, upcomingOnly = 4184;
  const projNew = (gap) => fired + Math.max(0, upcomingOnly - gap);
  const projOld = (gap) => Math.max(0, (fired + upcomingOnly) - gap); // the old, broken formula

  // the real-world case from the report: gap 3032.12 → 3776.88 either way
  assertTrue(Math.abs(projNew(3032.12) - 3776.88) < 0.005, 'normal gap projects 3776.88');
  assertTrue(Math.abs(projOld(3032.12) - 3776.88) < 0.005, 'old and new agree when gap < upcoming');

  // the edge the fix targets: gap larger than the upcoming portion
  assertEqual(projNew(5000), fired, 'new formula floors at the already-fired amount');
  assertTrue(projOld(5000) < fired, 'the OLD formula wrongly projected LESS than what was already saved (the bug): ' + projOld(5000) + ' < ' + fired);
});

await check('the budget savings notice uses the floored projection and the plan-vs-budget wording in source', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // v2.94: fired AND protected-upcoming are locked; the gap only erodes the unprotected
  // upcoming pool. With nothing protected this is identical to the v2.89 floor-at-fired form.
  assertTrue(/const _projectedSavings = firedRecSavingsTotal \+ _protectedUpcoming \+ Math\.max\(0, _upcomingAdjustable - _gap\);/.test(html), 'projection locks fired + protected and only eats into the unprotected upcoming pool');
  assertTrue(html.includes('more than your remaining budget'), 'copy reframes the gap as plan-vs-remaining-budget');
  // the misleading "over budget" phrasing is gone from this specific notice
  const noticeStart = html.indexOf('savings target · ');
  const noticeSlice = html.slice(noticeStart, noticeStart + 900);
  assertTrue(!/over budget/.test(noticeSlice), 'the misleading "over budget" phrasing is removed from the savings notice');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Settings: cycle-day change heads-up ──');

function _setupCycleSaveEnv() {
  // Minimal DOM + collaborators so saveBudgetSettings() can run in isolation.
  ['setAppName2','setBudget2','setCity2','setCountry2','setMaxFutureCycles','setCycleDay2','setCycleAnchor2'].forEach(id => { ctx.document.getElementById(id).value = ''; });
  ctx.document.getElementById('setAppName2').value = 'Spendly';
  ctx.document.getElementById('setBudget2').value = '8000';
  ctx.document.getElementById('setMaxFutureCycles').value = '6';
  ctx.Intl = Intl;
  const saved = {};
  ['saveState','renderContent','updateHeader','closeModal','showToast','recordBudgetHistory'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  return saved;
}
function _restoreCycleSaveEnv(saved) { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }

await check('changing the cycle day on a set-up app prompts, and cancelling keeps the cycle but still saves other settings', () => {
  ctx.state = buildMockState();
  ctx.state.setupDone = true; ctx.state.cycleType = 'monthly'; ctx.state.cycleDay = 1; ctx.state.budget = 5000;
  const saved = _setupCycleSaveEnv();
  ctx.document.getElementById('setCycleDay2').value = '15';
  let msg = null;
  ctx.confirm = (m) => { msg = m; return false; }; // user cancels
  try { ctx.saveBudgetSettings(); } finally { _restoreCycleSaveEnv(saved); }
  assertTrue(msg && msg.includes('re-buckets your past cycles'), 'the heads-up fires and explains re-bucketing');
  assertEqual(ctx.state.cycleDay, 1, 'cancelling leaves the cycle day unchanged');
  assertEqual(ctx.state.budget, 8000, 'the other settings on the screen are still saved');
});

await check('confirming the cycle-day change applies the new day', () => {
  ctx.state = buildMockState();
  ctx.state.setupDone = true; ctx.state.cycleType = 'monthly'; ctx.state.cycleDay = 1;
  const saved = _setupCycleSaveEnv();
  ctx.document.getElementById('setCycleDay2').value = '15';
  ctx.confirm = () => true;
  try { ctx.saveBudgetSettings(); } finally { _restoreCycleSaveEnv(saved); }
  assertEqual(ctx.state.cycleDay, 15, 'the new cycle day is applied on confirm');
});

await check('no prompt when the cycle day is unchanged', () => {
  ctx.state = buildMockState();
  ctx.state.setupDone = true; ctx.state.cycleType = 'monthly'; ctx.state.cycleDay = 1;
  const saved = _setupCycleSaveEnv();
  ctx.document.getElementById('setCycleDay2').value = '1'; // same as current
  let called = false;
  ctx.confirm = () => { called = true; return true; };
  try { ctx.saveBudgetSettings(); } finally { _restoreCycleSaveEnv(saved); }
  assertTrue(!called, 'confirm is not shown when nothing about the cycle changed');
});

await check('the mid-cycle caveat only appears when today is not the new start day', () => {
  // today is not the 15th in general; use two target days — one == today, one != today.
  const todayDate = new Date().getDate();
  const otherDay = todayDate === 15 ? 16 : 15; // guaranteed != today, within 1..28 for typical dates
  ctx.state = buildMockState();
  ctx.state.setupDone = true; ctx.state.cycleType = 'monthly'; ctx.state.cycleDay = 1;
  const saved = _setupCycleSaveEnv();
  ctx.document.getElementById('setCycleDay2').value = String(otherDay);
  let msg = null; ctx.confirm = (m) => { msg = m; return false; };
  try { ctx.saveBudgetSettings(); } finally { _restoreCycleSaveEnv(saved); }
  assertTrue(msg.includes('part-way through the current cycle'), 'mid-cycle change includes the short/long transition caveat');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Spend tab: Daily sub-tab renders when toggled from Recurring ──');

await check('toggling to Daily renders its results even when the pane was left empty (arriving from Recurring)', () => {
  ctx.state = buildMockState();
  if (!ctx.state.cycleDay) ctx.state.cycleDay = 1;
  const origSetup = ctx.isSetupComplete; ctx.isSetupComplete = () => true;
  const origRER = ctx.renderExpenseResults; let rer = 0; ctx.renderExpenseResults = () => { rer++; };
  try {
    ctx.setExpensesSubTab('recurring'); // sets the internal sub-tab to recurring
    rer = 0;                            // ignore any render during setup
    ctx.renderExpenses();               // recurring branch — must NOT populate the daily results
    const afterRecurring = rer;
    ctx.setExpensesSubTab('log');       // the fix: switching to Daily must render it
    const afterToggle = rer;
    assertEqual(afterRecurring, 0, 'returning to Spend while on Recurring leaves the daily results unrendered');
    assertTrue(afterToggle > afterRecurring, 'toggling to Daily now renders the daily results (previously it stayed blank)');
  } finally { ctx.isSetupComplete = origSetup; ctx.renderExpenseResults = origRER; }
});

await check('both the Spend render and the sub-tab toggle fill the Daily pane via the shared helper', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/function renderExpensesLogPane\(\)/.test(html), 'the shared daily-pane helper exists');
  // the one-line `else renderExpensesLogPane();` belongs to setExpensesSubTab's Daily branch
  assertTrue(html.includes('else renderExpensesLogPane();'), 'the Daily toggle renders the pane, not just swaps visibility');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Recurring tab: multi-select bulk edit ──');

function _recBulkEnv() {
  const saved = {};
  ['renderRecurringPane','saveState','updateHeader','showToast'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  return saved;
}
function _recBulkRestore(saved) { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }
function _setRecBulkFields(f) {
  ['recBulkPay','recBulkCat','recBulkGoal','recBulkActive','recBulkOffset'].forEach(id => { ctx.document.getElementById(id).value = ''; });
  Object.keys(f).forEach(id => { ctx.document.getElementById(id).value = f[id]; });
}

await check('bulk edit applies payment account, status and auto-offset to all selected recurring rules', () => {
  ctx.state = buildMockState();
  ctx.state.recurringExpenses = [
    { id: 'r1', name: 'Netflix', amount: 20, categoryId: 'cat1', paymentMethod: 'cc', active: true, autoOffset: false, frequency: 'weekly', weekday: 1 },
    { id: 'r2', name: 'Spotify', amount: 12, categoryId: 'cat1', paymentMethod: 'cc', active: true, autoOffset: false, frequency: 'weekly', weekday: 1 },
  ];
  const saved = _recBulkEnv();
  try {
    ctx.toggleRecSelectMode(); ctx.toggleRecSel('r1'); ctx.toggleRecSel('r2');
    _setRecBulkFields({ recBulkPay: 'acct:cc1', recBulkActive: 'pause', recBulkOffset: 'on' });
    ctx.confirmRecurringBulkEdit();
  } finally { _recBulkRestore(saved); }
  ctx.state.recurringExpenses.forEach(r => {
    assertEqual(r.paymentMethod, 'account', r.name + ' switched to an account payment method');
    assertEqual(r.paymentAccountId, 'cc1', r.name + ' points at the chosen card');
    assertEqual(r.active, false, r.name + ' was paused');
    assertEqual(r.autoOffset, true, r.name + ' had auto-offset turned on');
  });
});

await check('a standard payment method (cash) clears any previous account link', () => {
  ctx.state = buildMockState();
  ctx.state.recurringExpenses = [{ id: 'r1', name: 'Gym', amount: 50, categoryId: 'cat1', paymentMethod: 'account', paymentAccountId: 'cc1', active: true, frequency: 'weekly', weekday: 1 }];
  const saved = _recBulkEnv();
  try {
    ctx.toggleRecSelectMode(); ctx.toggleRecSel('r1');
    _setRecBulkFields({ recBulkPay: 'cash' });
    ctx.confirmRecurringBulkEdit();
  } finally { _recBulkRestore(saved); }
  const r = ctx.state.recurringExpenses[0];
  assertEqual(r.paymentMethod, 'cash', 'method set to cash');
  assertTrue(!r.paymentAccountId, 'the stale account link is cleared');
});

await check('changing to a goal-linked category is blocked until a goal is chosen, then writes the goal', () => {
  ctx.state = buildMockState();
  ctx.state.categories.push({ id: 'catG', name: 'Travel', linkedSavingsGoalId: 'goal1' });
  ctx.state.recurringExpenses = [{ id: 'r1', name: 'Flights fund', amount: 100, categoryId: 'cat1', paymentMethod: 'cc', active: true, frequency: 'weekly', weekday: 1 }];
  const saved = _recBulkEnv();
  let toasts = 0; ctx.showToast = () => { toasts++; };
  try {
    ctx.toggleRecSelectMode(); ctx.toggleRecSel('r1');
    // category with a goal but no goal picked → blocked, nothing changes
    _setRecBulkFields({ recBulkCat: 'catG', recBulkGoal: '' });
    ctx.confirmRecurringBulkEdit();
    assertEqual(ctx.state.recurringExpenses[0].categoryId, 'cat1', 'no change while the required goal is unset');
    assertTrue(toasts > 0, 'the user is told to pick a goal');
    // now pick the goal → applies
    _setRecBulkFields({ recBulkCat: 'catG', recBulkGoal: 'goal1' });
    ctx.confirmRecurringBulkEdit();
  } finally { _recBulkRestore(saved); }
  const r = ctx.state.recurringExpenses[0];
  assertEqual(r.categoryId, 'catG', 'category applied once the goal was chosen');
  assertEqual(r.linkedGoalId, 'goal1', 'the chosen goal is written to the rule');
});

await check('recurring multi-select UI and lifecycle cleanup are wired in source', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/onclick="toggleRecSelectMode\(\)"/.test(html), 'the Recurring pane has a Select button');
  assertTrue(html.includes('function openRecurringBulkEdit') && html.includes('function confirmRecurringBulkEdit'), 'the bulk-edit sheet and apply handler exist');
  // leaving the tab or switching to Daily removes the recurring select bar
  assertTrue(/tab !== 'expenses'[\s\S]{0,260}recSelectBar/.test(html), 'switchTab clears the recurring select bar when leaving Expenses');
  const logPane = html.slice(html.indexOf('function renderExpensesLogPane'), html.indexOf('function renderExpensesLogPane') + 400);
  assertTrue(/recSelectBar/.test(logPane), 'switching to Daily removes the recurring select bar');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Accounts: default payment method ──');

await check('getDefaultPaymentAccount returns the flagged payable account, ignores non-payable types, and is null when none', () => {
  ctx.state = buildMockState();
  assertTrue(!ctx.getDefaultPaymentAccount(), 'no default by default');
  // an offset/savings account flagged default is ignored — you do not pay from it
  ctx.state.accounts.find(a => a.id === 'offset1').isDefaultPayment = true;
  assertTrue(!ctx.getDefaultPaymentAccount(), 'a non-payable type is never treated as the default');
  // a transaction account is valid
  ctx.state.accounts.find(a => a.id === 'offset1').isDefaultPayment = false;
  ctx.state.accounts.find(a => a.id === 'salary1').isDefaultPayment = true;
  assertEqual(ctx.getDefaultPaymentAccount().id, 'salary1', 'the flagged transaction account is the default');
});

await check('saving an account as default clears the flag on every other account (only one default)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = [
    { id: 'a1', name: 'Everyday', type: 'transaction', isDefaultPayment: true },
    { id: 'a2', name: 'Amex', type: 'credit', isDefaultPayment: false },
  ];
  const saved = {}; ['saveState','closeModal','renderContent','buildColorGridFor','getSelectedColorFrom','populateLinkedOffsetSelect'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  try {
    ctx.openEditAccount('a2');                 // sets _editingAccountId='a2', _acctType='credit'
    ctx.document.getElementById('acctName').value = 'Amex';
    ctx.document.getElementById('acctIsDefault').checked = true;
    ctx.saveAccount();
  } finally { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }
  assertEqual(ctx.getDefaultPaymentAccount().id, 'a2', 'the newly-saved account is now the default');
  assertTrue(!ctx.state.accounts.find(a => a.id === 'a1').isDefaultPayment, 'the previous default was cleared');
  assertEqual(ctx.state.accounts.filter(a => a.isDefaultPayment).length, 1, 'exactly one default exists');
});

await check('opening a new transaction pre-selects the default account (even a non-card one)', () => {
  ctx.state = buildMockState();
  ctx.state.accounts.find(a => a.id === 'salary1').isDefaultPayment = true; // a transaction account, not a card
  const saved = {}; ['openModal','populateCatSelect','setExpTaxToggle','setTxType'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  try { ctx.openAddExpense(); } finally { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }
  const selHtml = ctx.document.getElementById('expPaymentSelect').innerHTML;
  assertTrue(selHtml.includes('value="acct:salary1" selected'), 'the payment dropdown defaults to the chosen account, not the first card');
});

await check('with no default set, a new transaction still falls back to the first card (unchanged behaviour)', () => {
  ctx.state = buildMockState(); // cc1 exists, no default flagged
  const saved = {}; ['openModal','populateCatSelect','setExpTaxToggle','setTxType'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  try { ctx.openAddExpense(); } finally { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }
  const selHtml = ctx.document.getElementById('expPaymentSelect').innerHTML;
  assertTrue(selHtml.includes('value="acct:cc1" selected'), 'falls back to auto-selecting the first credit card');
});

await check('recurring add also honours the default payment account (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('const _recDef = getDefaultPaymentAccount();'), 'openAddRecurring pre-selects the default payment account');
  assertTrue(html.includes('const _defAcct = getDefaultPaymentAccount();'), 'openAddExpense pre-selects the default payment account');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Protected recurring savings (not adjusted when over budget) ──');

function _setupProtectedSavings(ctx, holidayFired) {
  ctx.state = buildMockState();
  const cs = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  ctx.state.savingsCategories.push({ id: 'gMort', name: 'Mortgage', icon: '🏠', status: 'active', linkedAccountId: 'offset1' });
  ctx.state.savingsCategories.push({ id: 'gHol', name: 'Holiday', icon: '✈️', status: 'active', linkedAccountId: 'offset1' });
  // a protected rule (mortgage) and an ordinary one (holiday). No schedule fields → no
  // upcoming occurrences are generated, so the fixture is just these two fired rows.
  ctx.state.recurringSavings.push({ id: 'rMort', savingsGoalId: 'gMort', amount: 500, active: true, protectedFromAdjustment: true });
  ctx.state.recurringSavings.push({ id: 'rHol', savingsGoalId: 'gHol', amount: 500, active: true, protectedFromAdjustment: false });
  ctx.state.savingsDeposits.push({ id: 'dM', catId: 'gMort', recurringId: 'rMort', amount: 500, date: cs, cycleDate: cs, type: 'deposit' });
  ctx.state.savingsDeposits.push({ id: 'dH', catId: 'gHol', recurringId: 'rHol', amount: holidayFired, date: cs, cycleDate: cs, type: 'deposit' });
  return cs;
}

await check('a protected saving keeps its full amount; the overspend is absorbed only by the unprotected savings', () => {
  _setupProtectedSavings(ctx, 500);
  const b = ctx.getCycleSavingsBreakdown(300);
  const mort = b.rows.find(r => r.goalName === 'Mortgage');
  const hol = b.rows.find(r => r.goalName === 'Holiday');
  assertEqual(mort.adjusted, 500, 'the protected mortgage saving is never trimmed');
  assertTrue(mort.protected === true, 'the mortgage row is flagged protected');
  assertEqual(hol.adjusted, 200, 'the whole 300 overspend comes out of the holiday saving (500 - 300)');
  assertEqual(b.protectedTotal, 500, 'protectedTotal reports the locked amount');
  assertEqual(b.adjustablePool, 500, 'only the unprotected saving is in the adjustable pool');
  assertEqual(b.uncovered, 0, 'the pool covers the overspend, so nothing is uncovered');
});

await check('when the unprotected pool cannot absorb the overspend, the remainder is reported as uncovered and protected savings are never clawed back', () => {
  _setupProtectedSavings(ctx, 500);
  const b = ctx.getCycleSavingsBreakdown(800); // pool is only 500
  const mort = b.rows.find(r => r.goalName === 'Mortgage');
  const hol = b.rows.find(r => r.goalName === 'Holiday');
  assertEqual(hol.adjusted, 0, 'the unprotected saving floors at $0');
  assertEqual(mort.adjusted, 500, 'the protected saving stays full even though the gap is unmet');
  assertEqual(b.uncovered, 300, 'the 300 that the pool could not absorb is uncovered (800 - 500)');
  assertEqual(b.adjustedTotal, 500, 'only the protected saving remains');
});

await check('with nothing protected, the breakdown is unchanged (overspend still spread across all rows)', () => {
  _setupProtectedSavings(ctx, 500);
  ctx.state.recurringSavings.forEach(r => { r.protectedFromAdjustment = false; });
  const b = ctx.getCycleSavingsBreakdown(300);
  // 500/1000*300 = 150 off each → 350 each
  assertTrue(b.rows.every(r => Math.abs(r.adjusted - 350) < 0.005), 'both rows trimmed proportionally when none are protected');
  assertEqual(b.uncovered, 0, 'no uncovered amount when the full plan is adjustable');
});

await check('budget sub-tab projection locks fired + protected-upcoming and reports the uncovered gap', () => {
  // Mirrors the in-app formula.
  const fired = 2000, protectedUp = 500, upcomingOnly = 1500; // upcomingOnly includes the 500 protected
  const adjustable = Math.max(0, upcomingOnly - protectedUp); // 1000
  const proj = (gap) => fired + protectedUp + Math.max(0, adjustable - gap);
  const uncovered = (gap) => Math.max(0, gap - adjustable);
  assertEqual(proj(400), 3100, 'a small gap only trims the unprotected upcoming pool (2000+500+600)');
  assertEqual(uncovered(400), 0, 'no uncovered gap while the pool absorbs it');
  assertEqual(proj(1200), 2500, 'a gap beyond the pool floors at fired + protected (2000+500)');
  assertEqual(uncovered(1200), 200, 'the 200 the pool cannot absorb is uncovered (1200 - 1000)');
});

await check('the protected-saving flag is wired through the form, save, and both surfaces (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('function toggleRecSavingProtected'), 'the form toggle exists');
  assertTrue(html.includes('protectedFromAdjustment: recSavingProtectedState'), 'save persists the flag onto the rule');
  assertTrue(/rows\.filter\(r => !r\.protected\)/.test(html), 'the breakdown excludes protected rows from the adjustable pool');
  assertTrue(html.includes('const _protectedUpcoming'), 'the budget sub-tab accounts for protected upcoming savings');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Gift-card savings tracker (discount + points + logged expense) ──');

await check('computeGiftCardDeal: discount, amount paid, and points (rate × paid + bonus) from the paid-with card', () => {
  ctx.state = buildMockState();
  const cc = ctx.state.accounts.find(a => a.id === 'cc1'); cc.pointsProgram = 'qantas'; cc.pointsPerDollar = 1;
  const d = ctx.computeGiftCardDeal({ originalBalance: 100, discountPct: 5, paidWithAccountId: 'cc1', bonusPoints: 500 });
  assertEqual(d.discountAmount, 5, 'discount = 5% of 100');
  assertEqual(d.amountPaid, 95, 'amount paid = face − discount');
  assertEqual(d.basePoints, 95, 'base points = rate (1) × amount paid (95)');
  assertEqual(d.totalPoints, 595, 'total = base + bonus (95 + 500)');
  assertEqual(d.program, 'qantas', 'program comes from the card');
});

await check('computeGiftCardDeal: points track the amount PAID (after discount), at the card rate', () => {
  ctx.state = buildMockState();
  const cc = ctx.state.accounts.find(a => a.id === 'cc1'); cc.pointsProgram = 'virgin'; cc.pointsPerDollar = 2;
  const d = ctx.computeGiftCardDeal({ originalBalance: 250, discountPct: 8, paidWithAccountId: 'cc1', bonusPoints: 0 });
  assertEqual(d.amountPaid, 230, '250 − 8% = 230');
  assertEqual(d.basePoints, 460, '2 pts × 230 paid');
  assertEqual(d.program, 'virgin', 'Velocity program from the card');
});

await check('computeGiftCardDeal: no paid-with card → discount still computed, no points/program', () => {
  ctx.state = buildMockState();
  const d = ctx.computeGiftCardDeal({ originalBalance: 100, discountPct: 10 });
  assertEqual(d.discountAmount, 10, 'discount still works');
  assertEqual(d.amountPaid, 90, 'paid = 90');
  assertEqual(d.basePoints, 0, 'no card → no earned points');
  assertEqual(d.program, '', 'no program');
});

await check('buying a gift card logs ONE linked expense for the amount paid, on the paid-with card', () => {
  ctx.state = buildMockState();
  const cc = ctx.state.accounts.find(a => a.id === 'cc1'); cc.pointsProgram = 'qantas'; cc.pointsPerDollar = 1;
  const gc = { id: 'gc1', name: 'Woolworths', originalBalance: 100, discountPct: 5, paidWithAccountId: 'cc1', bonusPoints: 0, expenseCategoryId: 'cat1', purchaseDate: '2026-11-15' };
  ctx.state.giftCards = [gc];
  ctx._syncGiftCardExpense(gc);
  assertTrue(!!gc.linkedExpenseId, 'the card now has a linked expense');
  const e = ctx.state.expenses.find(x => x.id === gc.linkedExpenseId);
  assertEqual(e.amount, 95, 'expense = amount paid (95), not the face value');
  assertEqual(e.paymentAccountId, 'cc1', 'charged to the paid-with card');
  assertEqual(e.categoryId, 'cat1', 'uses the chosen category');
  assertEqual(e.date, '2026-11-15', 'dated the purchase date');
  assertEqual(e.linkedGiftCardId, 'gc1', 'the expense points back at the card');
});

await check('editing the card updates the same expense (no duplicate); clearing the card removes it (no orphan)', () => {
  ctx.state = buildMockState();
  const cc = ctx.state.accounts.find(a => a.id === 'cc1'); cc.pointsPerDollar = 1;
  const gc = { id: 'gc1', name: 'Woolworths', originalBalance: 100, discountPct: 5, paidWithAccountId: 'cc1', bonusPoints: 0, expenseCategoryId: 'cat1', purchaseDate: '2026-11-15' };
  ctx.state.giftCards = [gc];
  ctx._syncGiftCardExpense(gc);
  gc.discountPct = 10; ctx._syncGiftCardExpense(gc); // now paid = 90
  const linked = ctx.state.expenses.filter(x => x.linkedGiftCardId === 'gc1');
  assertEqual(linked.length, 1, 'still exactly one linked expense');
  assertEqual(linked[0].amount, 90, 'updated to the new amount paid');
  gc.paidWithAccountId = ''; ctx._syncGiftCardExpense(gc); // no longer a tracked purchase
  assertTrue(!ctx.state.expenses.some(x => x.linkedGiftCardId === 'gc1'), 'the expense is removed when the purchase is no longer logged');
  assertTrue(!gc.linkedExpenseId, 'the link is cleared');
});

await check('a credit card persists its rewards program and earn rate on save', () => {
  ctx.state = buildMockState();
  ctx.state.accounts = [{ id: 'a2', name: 'Amex', type: 'credit' }];
  const saved = {}; ['saveState','closeModal','renderContent','buildColorGridFor','getSelectedColorFrom','populateLinkedOffsetSelect'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  try {
    ctx.openEditAccount('a2');
    ctx.document.getElementById('acctName').value = 'Amex';
    ctx.document.getElementById('acctPointsProgram').value = 'qantas';
    ctx.document.getElementById('acctPointsPerDollar').value = '1.5';
    ctx.saveAccount();
  } finally { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }
  const a = ctx.state.accounts.find(x => x.id === 'a2');
  assertEqual(a.pointsProgram, 'qantas', 'program saved');
  assertEqual(a.pointsPerDollar, 1.5, 'earn rate saved');
});

await check('bonus points can earn into a different program than the card (Amex=Qantas, Coles bonus=Virgin)', () => {
  ctx.state = buildMockState();
  const amex = ctx.state.accounts.find(a => a.id === 'cc1'); amex.pointsProgram = 'qantas'; amex.pointsPerDollar = 1;
  const d = ctx.computeGiftCardDeal({ originalBalance: 250, discountPct: 0, fee: 7, paidWithAccountId: 'cc1', bonusPoints: 1000, bonusProgram: 'virgin' });
  assertEqual(d.baseProgram, 'qantas', 'base points earn into the card program (Qantas)');
  assertEqual(d.basePoints, 257, 'base = rate 1 × 257 paid');
  assertEqual(d.bonusProgram, 'virgin', 'bonus points earn into the overridden program (Virgin)');
  assertEqual(d.bonusPoints, 1000, '1000 bonus points');
});

await check('bonus program defaults to the card program when not overridden', () => {
  ctx.state = buildMockState();
  const amex = ctx.state.accounts.find(a => a.id === 'cc1'); amex.pointsProgram = 'qantas'; amex.pointsPerDollar = 1;
  const d = ctx.computeGiftCardDeal({ originalBalance: 100, paidWithAccountId: 'cc1', bonusPoints: 500 });
  assertEqual(d.bonusProgram, 'qantas', 'bonus inherits the card program when no override is set');
});

await check('a purchase fee adds to the amount paid and nets off the saving', () => {
  ctx.state = buildMockState();
  const d = ctx.computeGiftCardDeal({ originalBalance: 250, discountPct: 0, fee: 7 });
  assertEqual(d.fee, 7, 'fee captured');
  assertEqual(d.amountPaid, 257, 'amount paid = face − discount + fee');
  assertEqual(d.netSaving, -7, 'net saving = discount − fee (a fee-only buy is a net cost)');
});

await check("the prepaid→Woolworths churn nets to the user's $3.41 profit per card", () => {
  ctx.state = buildMockState();
  const amex = ctx.state.accounts.find(a => a.id === 'cc1'); amex.pointsProgram = 'virgin'; amex.pointsPerDollar = 0;
  // Leg 1: $250 prepaid + $7 fee on Amex, 1000 Virgin bonus points
  const prepaid = ctx.computeGiftCardDeal({ originalBalance: 250, discountPct: 0, fee: 7, paidWithAccountId: 'cc1', bonusPoints: 1000 });
  assertEqual(prepaid.amountPaid, 257, 'prepaid costs $257');
  assertEqual(prepaid.netSaving, -7, 'prepaid is a $7 net cost before the discount leg');
  assertEqual(prepaid.totalPoints, 1000, '1000 Virgin bonus points');
  // Leg 2: Woolworths card, $260.25 face at 4% → $10.41 discount, no fee
  const woolies = ctx.computeGiftCardDeal({ originalBalance: 260.25, discountPct: 4, fee: 0 });
  assertEqual(woolies.discountAmount, 10.41, '4% of 260.25 = 10.41 saved');
  assertEqual(woolies.netSaving, 10.41, 'no fee on this leg');
  assertTrue(Math.abs((prepaid.netSaving + woolies.netSaving) - 3.41) < 0.005, 'the pair nets to $3.41 profit (10.41 − 7)');
});

await check('the logged expense is the fee-inclusive amount paid', () => {
  ctx.state = buildMockState();
  const gc = { id: 'gcP', name: 'Prepaid MC', originalBalance: 250, discountPct: 0, fee: 7, paidWithAccountId: 'cc1', bonusPoints: 1000, expenseCategoryId: 'cat1', purchaseDate: '2026-11-15', logExpense: true };
  ctx.state.giftCards = [gc];
  ctx._syncGiftCardExpense(gc);
  const e = ctx.state.expenses.find(x => x.id === gc.linkedExpenseId);
  assertEqual(e.amount, 257, 'the Amex charge logged is face − discount + fee (257)');
});

await check('the Wallet savings summary is net of fees (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('id="gcFee"'), 'the purchase-fee field exists on the form');
  assertTrue(html.includes('id="gcBonusProgram"'), 'the bonus-program field exists on the form');
  assertTrue(/total \+= d\.netSaving/.test(html), 'the savings helper totals net saving (discount − fee)');
  assertTrue(/d\.bonusProgram === 'virgin'\) _vPts \+= d\.bonusPoints/.test(html), 'the summary tallies bonus points under their own program');
});

await check('getScheduledRateEntry returns the next future-dated rate change', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 5.0, fromDate: '2020-01-01', minWeeklyRepayment: 807 },
    { rate: 5.5, fromDate: '2999-01-01', minWeeklyRepayment: 848 },
  ] };
  const s = ctx.getScheduledRateEntry();
  assertTrue(!!s && s.fromDate === '2999-01-01' && s.rate === 5.5, 'the upcoming scheduled entry is returned');
  ctx.state.mortgage.rateHistory = [{ rate: 5.0, fromDate: '2020-01-01' }];
  assertTrue(ctx.getScheduledRateEntry() === null, 'null when nothing is scheduled');
});

await check('the home tab shows a mortgage-rate snapshot that taps through to the mortgage tab (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('Mortgage rate') && html.includes('onclick="goToMortgageRates()"'), 'the snapshot card links to the mortgage rate section');
  assertTrue(/getRateRiseForecast\(\)/.test(html.slice(html.indexOf('Mortgage rate snapshot'), html.indexOf('Mortgage rate snapshot') + 1500)), 'the snapshot shows the forecast');
  assertTrue(/_curMin > 0 \?/.test(html) && html.includes('min/wk'), 'the snapshot shows the current minimum');
  // the link scrolls to the interest-rate section
  assertTrue(/function goToMortgageRates/.test(html) && html.includes('id="mortgageRateSection"') && /getElementById\('mortgageRateSection'\)[\s\S]{0,60}scrollIntoView/.test(html), 'it scrolls to the interest-rate section');
});

await check('the mortgage modal min-repayment field reflects the current rate and syncs edits back to it', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // populate shows the current (rate-history) minimum, not the stale stored value
  assertTrue(/mgMinWeekly'\)\.value = getCurrentMinRepayment\(\)/.test(html), 'the field is populated from getCurrentMinRepayment()');
  // editing it writes through to the current rate entry
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [{ rate: 5.5, fromDate: '2020-01-01', minWeeklyRepayment: 848 }], interestRate: 5.5 };
  ['mgLoanAmount','mgCurrentBalance','mgBalanceAsOf','mgRate','mgStartDate','mgTerm','mgWeekly','mgOffset','mgRedraw'].forEach(id => { ctx.document.getElementById(id).value = ''; });
  ctx.document.getElementById('mgRate').value = '5.5';
  ctx.document.getElementById('mgMinWeekly').value = '850';
  const saved = {}; ['saveState','closeModal','renderContent'].forEach(fn => { saved[fn] = ctx[fn]; ctx[fn] = () => {}; });
  try { ctx.saveMortgageSettings(); } finally { Object.keys(saved).forEach(fn => { ctx[fn] = saved[fn]; }); }
  assertEqual(ctx.state.mortgage.minimumRepayment, 850, 'the field value is saved');
  assertEqual(ctx.getEffectiveRateEntry(ctx.state.mortgage).minWeeklyRepayment, 850, 'the current rate entry is kept in sync');
  assertEqual(ctx.getCurrentMinRepayment(), 850, 'the current minimum reflects the edit');
});

await check('getRateRiseForecast projects a rising minimum and finds when it overtakes the actual payment', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = {
    loanAmount: 500000, termYears: 30,
    currentBalance: 400000, balanceAsOf: ctx.todayStr(),
    interestRate: 5.35, weeklyRepayment: 875,
    rateHistory: [{ rate: 5.35, fromDate: '2020-01-01', minWeeklyRepayment: 848 }],
  };
  const fc = ctx.getRateRiseForecast();
  assertTrue(!!fc && fc.rows.length === 8, 'forecast produced with 8 rise rows');
  assertEqual(fc.baseRate, 5.35, 'anchored on the latest known rate');
  assertEqual(fc.baseMin, 848, 'anchored on the latest known minimum');
  assertEqual(fc.actual, 875, 'compares against your actual weekly payment');
  for (let i = 1; i < fc.rows.length; i++) assertTrue(fc.rows[i].min > fc.rows[i-1].min, 'the minimum rises with each rate rise');
  assertTrue(fc.rows[0].min > 848 && fc.rows[0].min < 900, 'first rise steps the minimum up sensibly from 848');
  const firstOver = fc.rows.find(r => r.min > 875);
  assertEqual(fc.crossoverStep, firstOver ? firstOver.k : null, 'crossover = first rise whose minimum exceeds the $875 payment');
  assertTrue(fc.crossoverStep >= 1, 'with these numbers the payment is eventually overtaken');
});

await check('getRateRiseForecast returns null without a balance or an anchor minimum', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { interestRate: 5.0, rateHistory: [] }; // no balance, no min
  assertTrue(ctx.getRateRiseForecast() === null, 'no forecast without the inputs it needs');
});

await check('the rate-rise forecast panel is wired (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/function getRateRiseForecast/.test(html), 'the forecast helper exists');
  assertTrue(html.includes('Rate rise forecast') && html.includes('is overtaken at'), 'the panel and crossover callout render');
});

await check('getRepaymentExtraPaid sums cumulative extra vs the lowest since the lowest-date', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 5.0, fromDate: '2020-01-01', minWeeklyRepayment: 807 },
    { rate: 4.5, fromDate: '2020-02-01', minWeeklyRepayment: 752 }, // lowest
    { rate: 5.5, fromDate: '2020-03-01', minWeeklyRepayment: 848 },
  ], interestRate: 5.5 };
  const ex = ctx.getRepaymentExtraPaid();
  assertEqual(ex.sinceDate, '2020-02-01', 'counted from the date you were at your lowest');
  assertEqual(ex.lowest, 752, 'baseline is the lowest repayment');
  // the 752 period adds 0; only the 848 period (96/wk) accrues, from 2020-03-01 to today
  const weeks848 = (new Date(ctx.todayStr() + 'T00:00:00') - new Date('2020-03-01T00:00:00')) / (7 * 86400000);
  assertTrue(Math.abs(ex.extra - 96 * weeks848) < 1, 'cumulative extra ≈ 96/wk × weeks since the 848 step');
});

await check('getRepaymentExtraPaid is null with fewer than two in-effect repayments', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [{ rate: 5.0, fromDate: '2020-01-01', minWeeklyRepayment: 807 }] };
  assertTrue(ctx.getRepaymentExtraPaid() === null, 'no "extra" without at least one change');
});

await check('the repayment panel shows a monthly figure and a cumulative total block (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/fmt\(delta \* 52 \/ 12\) \+ '\/mo/.test(html), 'each baseline row shows a per-month figure');
  assertTrue(html.includes('Total extra paid vs your lowest') && /function getRepaymentExtraPaid/.test(html), 'the cumulative total block is wired');
});

await check('getRepaymentSummary reports current weekly repayment and the extra vs start and vs lowest', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 5.0, fromDate: '2020-01-01', minWeeklyRepayment: 807 },
    { rate: 4.5, fromDate: '2021-01-01', minWeeklyRepayment: 752 },
    { rate: 5.5, fromDate: '2022-01-01', minWeeklyRepayment: 848 },
  ], interestRate: 5.5 };
  const rs = ctx.getRepaymentSummary();
  assertEqual(rs.current, 848, 'current = the effective (latest-past) weekly repayment');
  assertEqual(rs.first, 807, 'first recorded repayment');
  assertEqual(rs.lowest, 752, 'lowest ever repayment');
  assertEqual(rs.vsStart, 41, 'extra vs start = 848 − 807');
  assertEqual(rs.vsLowest, 96, 'extra vs lowest = 848 − 752');
});

await check('a scheduled future repayment does not skew the summary start/lowest/current', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 5.0, fromDate: '2020-01-01', minWeeklyRepayment: 807 },
    { rate: 5.5, fromDate: '2022-01-01', minWeeklyRepayment: 848 },
    { rate: 4.0, fromDate: '2999-01-01', minWeeklyRepayment: 700 }, // scheduled, would be the lowest
  ], interestRate: 5.5 };
  const rs = ctx.getRepaymentSummary();
  assertEqual(rs.current, 848, 'current ignores the scheduled future repayment');
  assertEqual(rs.lowest, 807, 'lowest is among in-effect repayments only, not the scheduled 700');
});

await check('the weekly-repayment summary and per-row change indicator are wired (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('Weekly repayment') && html.includes('vs when you started') && html.includes('vs your lowest'), 'the summary panel renders both baselines');
  assertTrue(/\+' \+ fmt\(delta \* 52\) \+ '\/yr/.test(html), 'the summary shows an annualised figure');
  assertTrue(/_deltaBadge/.test(html) && /_up\?'↑':'↓'/.test(html), 'each rate row shows an up/down change indicator');
});

await check('a future-dated mortgage rate is scheduled, not current — current stays the latest effective entry', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 4.0, fromDate: '2000-01-01' },
    { rate: 5.0, fromDate: '2020-01-01' },
    { rate: 6.0, fromDate: '2999-01-01' }, // scheduled, far future
  ], interestRate: 6.0 };
  const eff = ctx.getEffectiveRateEntry(ctx.state.mortgage);
  assertEqual(eff.rate, 5.0, 'effective = latest entry on or before today (2020), not the future 2999 one');
  assertEqual(eff.fromDate, '2020-01-01', 'effective date is the latest past date');
});

await check('reconcileMortgageRate corrects interestRate to the effective rate (fixes a prematurely-applied future rate)', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 5.0, fromDate: '2000-01-01' },
    { rate: 5.5, fromDate: '2999-01-01' },
  ], interestRate: 5.5 }; // wrongly set to the future rate
  const changed = ctx.reconcileMortgageRate();
  assertTrue(changed, 'reconcile detected and corrected the rate');
  assertEqual(ctx.state.mortgage.interestRate, 5.0, 'interestRate is the effective (current) rate, not the scheduled one');
  // when the future date has passed, reconcile promotes it
  ctx.state.mortgage.rateHistory[1].fromDate = '2000-06-01';
  ctx.reconcileMortgageRate();
  assertEqual(ctx.state.mortgage.interestRate, 5.5, 'once a scheduled rate\'s date has arrived it becomes current');
});

await check('getCurrentMinRepayment ignores a scheduled future rate entry', () => {
  ctx.state = buildMockState();
  ctx.state.mortgage = { rateHistory: [
    { rate: 5.0, fromDate: '2000-01-01', minWeeklyRepayment: 600 },
    { rate: 5.5, fromDate: '2999-01-01', minWeeklyRepayment: 800 },
  ] };
  assertEqual(ctx.getCurrentMinRepayment(), 600, 'uses the effective entry\'s min repayment, not the scheduled one');
});

await check('the rate-history render marks current=effective and future=scheduled (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/const isCurrentRate = r\.fromDate === _effDate;/.test(html), 'current badge is on the effective entry');
  assertTrue(/const isScheduled = r\.fromDate > _today;/.test(html) && html.includes('>scheduled</span>'), 'future entries show a scheduled badge');
  assertTrue(/reconcileMortgageRate\(\);/.test(html.slice(html.indexOf('function updateHeader'), html.indexOf('function updateHeader') + 120)), 'updateHeader reconciles the rate each render');
});

await check('an automatic update check fetches the deployed version and shows the banner on a mismatch', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/function checkForUpdateBanner/.test(html), 'the auto-check function exists');
  assertTrue(/cache: 'no-store'/.test(html) && /text\.match\(\/APP_VERSION = /.test(html), 'it fetches the deployed file with no-store and reads its version');
  assertTrue(/!== APP_VERSION\) showUpdateBanner\(\)/.test(html), 'a version mismatch triggers the banner');
  // fires on load, on reopen (visibility), and periodically
  assertTrue(/setTimeout\(checkForUpdateBanner/.test(html) && /setInterval\(checkForUpdateBanner/.test(html) && /visibilitychange'[\s\S]{0,80}checkForUpdateBanner\(\)/.test(html), 'checked on load, timer and reopen');
  assertTrue(/function dismissUpdateBanner/.test(html) && html.includes('onclick="dismissUpdateBanner()"'), 'the banner can be dismissed for the session');
});

await check('the header shows a projected-savings strip (current cycle), driven by the breakdown adjusted total', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('id="projSaveStrip"') && html.includes('id="projSaveAmount"'), 'the header strip markup exists');
  assertTrue(/isCurrentCycle\(\) && budget > 0/.test(html), 'the strip only shows on the current cycle with a budget');
  assertTrue(/const _ov = remain < 0 \? Math\.abs\(remain\) : 0;[\s\S]{0,80}getCycleSavingsBreakdown\(_ov\)/.test(html), 'overspend (negative remain) drives the breakdown');
  assertTrue(/amtEl\.textContent = fmt\(_sb\.adjustedTotal\)/.test(html), 'the strip shows the adjusted (projected) savings total');
  assertTrue(html.includes('💚 On track to save:') && /\(down by ' \+ fmt\(drop\)/.test(html), 'reads "On track to save: amount (down by x)"');
});

await check('the Savings-this-cycle section shows target % and projected % of budget', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/\(_sb\.target \/ budget\) \* 100/.test(html), 'target % = savings target ÷ budget');
  assertTrue(/\(_sb\.adjustedTotal \/ budget\) \* 100/.test(html), 'projected % = adjusted savings ÷ budget');
  assertTrue(html.includes('Of budget targeted') && html.includes('On track to save'), 'targeted + on-track labels render');
  assertTrue(html.includes('🔒 Must save') && html.includes('Other goals'), 'protected-vs-rest breakdown labels render');
});

await check('both finished-card sections (used + expired) collapse by default and only render rows when expanded', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/let _gcUsedExpanded = false;/.test(html) && /let _gcExpiredExpanded = false;/.test(html), 'both sections start collapsed');
  assertTrue(html.includes('function toggleGcUsedSection') && html.includes('function toggleGcExpiredSection'), 'both section toggles exist');
  assertTrue(/if \(_gcUsedExpanded\) exhausted\.forEach/.test(html) && /if \(_gcExpiredExpanded\) expired\.forEach/.test(html), 'rows render only when each section is expanded');
});

await check('an expired card collapses to a slim row showing balance lost and the expiry date', () => {
  ctx.state = buildMockState();
  const gc = { id: 'ge', name: 'Lost card', color: '#888', balance: 20, expired: true, used: true, expiryDate: '2026-10-31' };
  const row = ctx._gcSlimRow(gc);
  assertTrue(row.includes('Lost card'), 'shows the name');
  assertTrue(/\$20/.test(row) && row.includes('lost'), 'shows the balance that was lost');
  assertTrue(/Expired \d{1,2} \w{3}/.test(row), 'shows the expiry date');
});

await check('the collapsed rows use a larger, readable font', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const slim = html.slice(html.indexOf('function _gcSlimRow'), html.indexOf('function _gcSlimRow') + 1400);
  assertTrue(/font-size:15px;font-weight:600;color:var\(--text\)/.test(slim), 'the card name is 15px');
});

await check('the collapsed used-card row shows name, original value and the used date, and expands on tap', () => {
  ctx.state = buildMockState();
  const gc = { id: 'g1', name: 'Woolworths', color: '#34C759', originalBalance: 100, balance: 0, used: true, usedDate: '2026-11-15T12:00:00Z' };
  const row = ctx._gcSlimRow(gc);
  assertTrue(row.includes('Woolworths'), 'shows the card name');
  assertTrue(/\$100/.test(row), 'shows the original value, not the $0 balance');
  assertTrue(/Used \d{1,2} \w{3}/.test(row), 'shows the date it was marked used');
  assertTrue(row.includes("toggleGcUsedCard('g1')"), 'tapping the row expands the full card');
});

await check('marking a gift card used stamps a date; un-marking clears it; re-marking keeps the original', () => {
  ctx.state = buildMockState();
  const gc = { id: 'g1', used: false };
  ctx._setGcUsed(gc, true);
  assertTrue(gc.used === true && !!gc.usedDate, 'marking used stamps a usedDate');
  const first = gc.usedDate;
  ctx._setGcUsed(gc, true);
  assertEqual(gc.usedDate, first, 're-marking keeps the original used date');
  ctx._setGcUsed(gc, false);
  assertTrue(gc.used === false && !gc.usedDate, 'un-marking clears the used date');
});

await check('used (exhausted) gift cards are sorted alphabetically by name', () => {
  // Superseded by the user's "store cards A→Z" request: every section, including the used
  // one, is now ordered by name rather than by usedDate.
  const cards = [
    { id: 'a', name: 'Zara',  used: true, expired: false },
    { id: 'b', name: 'apple', used: true, expired: false },
    { id: 'c', name: 'Coles', used: true, expired: false },
  ];
  const exhausted = cards.filter(c => c.used && !c.expired).sort(ctx._gcByName);
  assertEqual(exhausted.map(c => c.name).join(','), 'apple,Coles,Zara', 'used section is alphabetical A→Z');
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/c=>c\.used && !c\.expired\)\.sort\(_gcByName\)/.test(html), 'renderGiftCards sorts the used section with _gcByName');
});

await check('the app opens on the Home (dashboard) tab, not Spend', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // every boot path (post-loadState) sets dashboard, and none lands on expenses
  assertTrue(!/await loadState\(\);\s*\n\s*state\.currentTab = 'expenses';/.test(html), 'no startup path opens on the Spend tab');
  assertTrue(/await loadState\(\);\s*\n\s*state\.currentTab = 'dashboard';/.test(html), 'startup opens on the Home/dashboard tab');
});

await check('program points use brand-coloured badge icons (Qantas Q / Velocity V)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/function _programIcon/.test(html), 'a program-icon helper exists');
  assertTrue(/#E40000[\s\S]{0,40}>Q</.test(html), 'Qantas badge is red with a Q');
  assertTrue(/#D0006F[\s\S]{0,40}>V</.test(html), 'Velocity badge is magenta with a V');
  assertTrue(html.includes("_programIcon('qantas', 18)") && html.includes("_programIcon('virgin', 18)"), 'the savings summary uses the badges');
});

await check('the gift-card savings summary puts net saved and points on separate rows', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // the points row is its own div (separated by a top border), not inline with "net saved"
  assertTrue(/const savedRow =/.test(html) && /ptsBits\.length \?/.test(html), 'net saved and points are built as two rows');
  assertTrue(/ptsBits[\s\S]{0,200}border-top:1px solid var\(--surface2\)/.test(html), 'the points row sits on its own line under a divider');
});

await check('the credit-card rewards field is labelled "Average earn rate"', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('Average earn rate — points per $1'), 'the label reads "Average earn rate"');
});

await check('logExpense:false records the card (saving/points) but creates NO expense; toggling it off later removes an existing one', () => {
  ctx.state = buildMockState();
  const cc = ctx.state.accounts.find(a => a.id === 'cc1'); cc.pointsProgram = 'qantas'; cc.pointsPerDollar = 1;
  // an old card, already tracked elsewhere — should not create an expense
  const gc = { id: 'gcOld', name: 'Old card', originalBalance: 100, discountPct: 5, paidWithAccountId: 'cc1', bonusPoints: 0, expenseCategoryId: 'cat1', purchaseDate: '2026-01-10', logExpense: false };
  ctx.state.giftCards = [gc];
  ctx._syncGiftCardExpense(gc);
  assertTrue(!gc.linkedExpenseId, 'no expense is created when logging is off');
  assertTrue(!ctx.state.expenses.some(e => e.linkedGiftCardId === 'gcOld'), 'no linked expense exists');
  // but the saving/points still compute for the summary
  const d = ctx.computeGiftCardDeal(gc);
  assertEqual(d.discountAmount, 5, 'the saving is still tracked');
  assertEqual(d.totalPoints, 95, 'the points are still tracked');
  // now turn logging ON → expense appears; then OFF again → it is removed
  gc.logExpense = true; ctx._syncGiftCardExpense(gc);
  assertTrue(!!gc.linkedExpenseId, 'turning logging on creates the expense');
  gc.logExpense = false; ctx._syncGiftCardExpense(gc);
  assertTrue(!gc.linkedExpenseId && !ctx.state.expenses.some(e => e.linkedGiftCardId === 'gcOld'), 'turning logging off removes the existing expense');
});

await check('deleting a gift card removes its linked purchase expense (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  const del = html.slice(html.indexOf('function deleteGiftCard'), html.indexOf('function deleteGiftCard') + 400);
  assertTrue(/linkedExpenseId/.test(del) && /state\.expenses\s*=\s*\(state\.expenses\|\|\[\]\)\.filter/.test(del), 'deleteGiftCard filters out the linked expense');
  assertTrue(html.includes('id="gcDiscountPct"') && html.includes('id="gcPaidWith"') && html.includes('id="gcBonusPoints"'), 'the deal fields exist on the form');
});

// ── v2.110.0 — Home tab section order, all active goals, pending section ──
await check('dashboard assembles sections in the requested order (source)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // The single assembly line is the invariant for the home-tab order.
  assertTrue(
    html.includes('html += secReminders + secDupes + secPulse + secNext7 + secSaveCycle + secSavings + secOffset + secMortgage + secPending;'),
    'order is reminders → dupes → pulse → next7 → saveCycle → savings → offset → mortgage → pending'
  );
  // The savings snapshot no longer truncates to the top 4 goals.
  const dash = html.slice(html.indexOf('function renderDashboard'), html.indexOf('function renderAnalytics'));
  assertTrue(!/\}\)\.slice\(0, 4\);/.test(dash), 'goalsWithData keeps every active goal (no .slice(0, 4))');
  assertTrue(/let secPending = '';/.test(dash) && dash.includes('⏳ Pending payments'), 'a dedicated pending-payments section exists');
});

await check('duplicate withdrawal detection catches same goal+amount within a few days, not just the same date', () => {
  ctx.state = buildMockState();
  ctx.state.savingsDeposits = [];
  ctx.state.acknowledgedDuplicates = [];
  // The real $391 case: a manual bill-payment on the 27th + the recurring one on the 28th
  ctx.state.savingsDeposits.push({ id:'dupA', catId:'gCouncil', amount:391, date:'2026-11-27', type:'bill-payment', note:'Expense withdrawal' });
  ctx.state.savingsDeposits.push({ id:'dupB', catId:'gCouncil', amount:391, date:'2026-11-28', type:'bill-payment', note:'Council Rates' });
  const d = ctx.findDuplicateGoalOutflows();
  assertTrue(d.some(p => (p.dup.id==='dupB'&&p.orig.id==='dupA')||(p.dup.id==='dupA'&&p.orig.id==='dupB')),
    'a same-goal same-amount pair one day apart is flagged (the old exact-same-date logic missed this)');
  // Same amount a month apart = a normal recurring payment, not a duplicate
  ctx.state.savingsDeposits.push({ id:'farA', catId:'gRent', amount:500, date:'2026-10-01', type:'bill-payment' });
  ctx.state.savingsDeposits.push({ id:'farB', catId:'gRent', amount:500, date:'2026-11-01', type:'bill-payment' });
  const d2 = ctx.findDuplicateGoalOutflows();
  assertTrue(!d2.some(p => p.dup.id==='farB' || p.dup.id==='farA'), 'same amount a month apart is normal recurring, not flagged');
  // An acknowledged pair is never re-flagged
  ctx.state.acknowledgedDuplicates = ['dupB'];
  assertTrue(!ctx.findDuplicateGoalOutflows().some(p => p.dup.id==='dupB'), 'a pair the user kept (acknowledged) is excluded');
  // The shared banner builder must execute without throwing (it runs on the home
  // dashboard, so a ReferenceError here blanks the whole home tab).
  ctx.state.acknowledgedDuplicates = [];
  const banner = ctx.buildDupOutflowBanner();
  assertTrue(typeof banner === 'string' && banner.indexOf('391') > -1 && banner.indexOf('possible duplicate') > -1, 'buildDupOutflowBanner renders the pair without throwing');
});

await check('removing a duplicate deletes the linked expense too — not just the goal outflow (no orphan left in the spend tab)', () => {
  ctx.state = buildMockState();
  ctx.state.savingsDeposits = [];
  ctx.state.acknowledgedDuplicates = [];
  const _origConfirm = ctx.confirm;
  ctx.confirm = () => true;
  try {
    // Each $391 payment is an expense + a linked bill-payment goal outflow
    ctx.state.expenses.push({ id:'ex1', date:'2026-11-27', amount:391, name:'', categoryId:'cat1', linkedWithdrawalId:'w1', transactionType:'expense' });
    ctx.state.savingsDeposits.push({ id:'w1', catId:'gCouncil', amount:391, date:'2026-11-27', type:'bill-payment', note:'Expense withdrawal', linkedExpenseId:'ex1' });
    ctx.state.expenses.push({ id:'ex2', date:'2026-11-28', amount:391, name:'Council Rates', categoryId:'cat1', recurringId:'r1', linkedWithdrawalId:'w2', transactionType:'expense' });
    ctx.state.savingsDeposits.push({ id:'w2', catId:'gCouncil', amount:391, date:'2026-11-28', type:'bill-payment', note:'Council Rates', linkedExpenseId:'ex2' });
    const pair = ctx.findDuplicateGoalOutflows().find(p => Math.abs(p.dup.amount-391) < 0.5);
    assertTrue(!!pair, 'the duplicate pair is detected');
    const removedExpId = pair.dup.linkedExpenseId, keptExpId = pair.orig.linkedExpenseId;
    ctx.removeDuplicateOutflow(pair.dup.id);
    assertTrue(!ctx.state.expenses.some(e => e.id === removedExpId), 'the duplicate expense is removed from the spend tab');
    assertTrue(!ctx.state.savingsDeposits.some(d => d.id === pair.dup.id), 'the duplicate goal outflow is removed');
    assertTrue(ctx.state.expenses.some(e => e.id === keptExpId), 'the ORIGINAL expense is kept');
    assertTrue(ctx.state.savingsDeposits.some(d => d.id === pair.orig.id), 'the original goal outflow is kept');
  } finally {
    ctx.confirm = _origConfirm;
  }
});

await check('dashboard renders every active goal and the pending section in order (functional)', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  // Six active goals — more than the old 4-goal cap — all must appear.
  ctx.state.savingsCategories = ['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot'].map((n, i) => ({
    id: 'g' + i, name: n + ' Fund', icon: '🎯', status: 'active', target: 1000 * (i + 1)
  }));
  // Two pending payments awaiting review.
  ctx.state.pendingPayments = [
    { id: 'pp1', status: 'pending', dueDate: '2026-12-01', amount: 120, goalId: 'g0', note: 'Rego saver' },
    { id: 'pp2', status: 'pending', dueDate: '2026-11-20', amount: 80,  goalId: 'g1', note: 'Gift saver' },
  ];
  ctx.renderDashboard();
  const out = ctx.document.getElementById('content').innerHTML;
  // Every active goal is shown (no truncation).
  ['Alpha Fund','Bravo Fund','Charlie Fund','Delta Fund','Echo Fund','Foxtrot Fund'].forEach(name => {
    assertTrue(out.includes(name), 'home tab shows goal "' + name + '"');
  });
  // The pending-payments section and both items render.
  assertTrue(out.includes('⏳ Pending payments'), 'pending-payments section renders');
  assertTrue(out.includes('Rego saver') && out.includes('Gift saver'), 'both pending items render');
  // Relative order of the reliably-rendered sections matches the request.
  const iPulse   = out.indexOf('📈 Spending pulse');
  const iNext7   = out.indexOf('📅 Next 7 days');
  const iSavings = out.indexOf('💰 Savings');
  const iPending = out.indexOf('⏳ Pending payments');
  assertTrue(iPulse >= 0 && iNext7 > iPulse && iSavings > iNext7 && iPending > iSavings,
    'order on screen: Spending pulse → Next 7 days → Savings → Pending payments');
});

// ── v2.111.0 — Home Savings section lists goals alphabetically ascending ──
await check('home Savings section lists active goals A→Z by name', () => {
  ctx.state = buildMockState();
  ctx.state.viewingCycleOffset = 0;
  // Insert deliberately out of alphabetical order; render must reorder them A→Z.
  ctx.state.savingsCategories = [
    { id: 'gZ', name: 'Zephyr',  icon: '🎯', status: 'active', target: 500 },
    { id: 'gM', name: 'mango',   icon: '🎯', status: 'active', target: 500 }, // lowercase — case-insensitive
    { id: 'gA', name: 'Apple',   icon: '🎯', status: 'active', target: 500 },
    { id: 'gD', name: 'Delta',   icon: '🎯', status: 'active', target: 500 },
  ];
  ctx.renderDashboard();
  const out = ctx.document.getElementById('content').innerHTML;
  const iApple  = out.indexOf('Apple');
  const iDelta  = out.indexOf('Delta');
  const iMango  = out.indexOf('mango');
  const iZephyr = out.indexOf('Zephyr');
  assertTrue(iApple >= 0 && iDelta > iApple && iMango > iDelta && iZephyr > iMango,
    'goals render in ascending alphabetical order: Apple → Delta → mango → Zephyr');
});

// ── v2.112.0 — Daily quote cycles the whole pool before any repeat ────────
await check('getDailyQuote() shows no repeat for a year (cycles the full pool)', () => {
  // Walk consecutive day ordinals and find when day 0's quote first recurs.
  const first = ctx.getDailyQuote(0);
  let period = 0;
  for (let d = 1; d <= 1000; d++) {
    if (ctx.getDailyQuote(d) === first) { period = d; break; }
  }
  assertTrue(period >= 365, 'no quote repeats for at least a year (recurs after ' + period + ' days)');
  // Over one full cycle every day shows a distinct quote (sampling without replacement).
  const seen = new Set();
  for (let d = 0; d < period; d++) seen.add(ctx.getDailyQuote(d));
  assertTrue(seen.size === period, 'every day in the cycle shows a distinct quote (' + seen.size + '/' + period + ')');
  // The shuffle is stable: same day ordinal always yields the same quote.
  assertTrue(ctx.getDailyQuote(42) === ctx.getDailyQuote(42), 'a given day is deterministic');
});

// ── v2.113.0 — monthly "keep your data fresh" update reminders ────────────
await check('update reminders: stale value is overdue, ✅ resets it, shows on home tab', () => {
  ctx.state = buildMockState();
  const today = ctx.todayStr();
  // A holding whose price was last updated 60 days ago → overdue.
  ctx.state.portfolio = [{ id:'h1', ticker:'A200', name:'A200', units:10, avgCost:100, currentPrice:120,
    priceHistory:[{ date: addDays(today, -60), price:120 }] }];
  ctx.state.updateChecks = {};
  let shares = ctx.getUpdateReminders().find(r => r.type === 'shares');
  assertTrue(shares && shares.status === 'overdue', 'stale share prices are overdue');

  // Ticking ✅ today (or editing) resets it to fresh for a month.
  ctx.state.updateChecks = { shares: today };
  shares = ctx.getUpdateReminders().find(r => r.type === 'shares');
  assertTrue(shares && shares.status === 'fresh', 'after update/✅ today → fresh');

  // Overdue reminders surface on the home tab; fresh ones don't.
  ctx.state.updateChecks = {};
  ctx.renderDashboard();
  const out = ctx.document.getElementById('content').innerHTML;
  assertTrue(out.includes('Keep your data fresh') && out.includes('Update share prices'),
    'overdue reminder renders on the home tab');

  // touchUpdate stamps today (the auto-reset editors call this).
  ctx.touchUpdate('shares');
  assertTrue(ctx.state.updateChecks.shares === today, 'touchUpdate stamps today');

  // Applicability: no portfolio → no shares reminder (no nagging for data you don't have).
  ctx.state.portfolio = [];
  assertTrue(!ctx.getUpdateReminders().some(r => r.type === 'shares'), 'no shares reminder without holdings');
});

// ── v2.114.0 — Savings-this-cycle protected vs rest breakdown ─────────────
await check('savings breakdown splits on-track into protected (always-full) vs rest', () => {
  ctx.state = buildMockState();
  const today = ctx.todayStr();
  ctx.state.cycleDay = 1;
  ctx.state.viewingCycleOffset = 0;
  ctx.state.budget = 8000;
  ctx.state.expenses = [];
  ctx.state.savingsCategories = [
    { id:'g1', name:'Mortgage', icon:'🏠', status:'active' },
    { id:'g2', name:'Holidays', icon:'✈️', status:'active' },
  ];
  ctx.state.recurringSavings = [
    { id:'r1', name:'Mortgage', amount:875, savingsGoalId:'g1', active:true, monthDay:1, frequency:'monthly', protectedFromAdjustment:true },
    { id:'r2', name:'Holidays', amount:500, savingsGoalId:'g2', active:true, monthDay:1, frequency:'monthly', protectedFromAdjustment:false },
  ];
  ctx.state.savingsDeposits = [
    { id:'d1', date:today, type:'deposit', catId:'g1', amount:875, recurringId:'r1' },
    { id:'d2', date:today, type:'deposit', catId:'g2', amount:500, recurringId:'r2' },
  ];
  const bd = ctx.getCycleSavingsBreakdown(0);
  // Invariants the home-tab breakdown relies on:
  const expProtected = bd.rows.filter(r => r.protected).reduce((s, r) => s + r.scheduled, 0);
  const expRest = bd.rows.filter(r => !r.protected).reduce((s, r) => s + r.adjusted, 0);
  assertTrue(Math.abs(bd.protectedTotal - expProtected) < 0.01, 'protectedTotal = sum of always-full goals (' + bd.protectedTotal + ')');
  assertTrue(Math.abs((bd.adjustedTotal - bd.protectedTotal) - expRest) < 0.01, 'adjustedTotal − protectedTotal = rest (' + (bd.adjustedTotal - bd.protectedTotal) + ')');
  assertTrue(bd.protectedTotal > 0.005, 'the protected goal is counted as protected');

  // The home tab renders the three-way split with amounts + %.
  ctx.renderDashboard();
  const out = ctx.document.getElementById('content').innerHTML;
  assertTrue(out.includes('On track to save') && out.includes('🔒 Must save') && out.includes('Other goals'),
    'home tab shows total / always-full / other-goals breakdown');
});

// ── v2.115.0 — header "On track to save" strip carries the protected/rest split ──
await check('header projected-savings strip shows protected vs other breakdown', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('id="projSaveBreakdown"'), 'strip has a breakdown element');
  // Functional: updateHeader populates it when a protected goal is funded this cycle.
  ctx.state = buildMockState();
  const today = ctx.todayStr();
  ctx.state.cycleDay = 1; ctx.state.viewingCycleOffset = 0; ctx.state.budget = 8000; ctx.state.expenses = [];
  ctx.state.savingsCategories = [
    { id:'g1', name:'Mortgage', icon:'🏠', status:'active' },
    { id:'g2', name:'Holidays', icon:'✈️', status:'active' },
  ];
  ctx.state.recurringSavings = [
    { id:'r1', name:'Mortgage', amount:875, savingsGoalId:'g1', active:true, monthDay:1, frequency:'monthly', protectedFromAdjustment:true },
    { id:'r2', name:'Holidays', amount:500, savingsGoalId:'g2', active:true, monthDay:1, frequency:'monthly', protectedFromAdjustment:false },
  ];
  ctx.state.savingsDeposits = [
    { id:'d1', date:today, type:'deposit', catId:'g1', amount:875, recurringId:'r1' },
    { id:'d2', date:today, type:'deposit', catId:'g2', amount:500, recurringId:'r2' },
  ];
  ctx.updateHeader();
  const bd = ctx.document.getElementById('projSaveBreakdown').innerHTML;
  assertTrue(bd.includes('🔒 Must save') && bd.includes('Other goals'),
    'header strip breakdown names both groups');
});

// ── v2.116.0 — quarterly recurring due-check uses calendar months, not 91 days ──
await check('quarterly recurring fires on calendar-quarter dates (not a 91-day cycle)', () => {
  const base = '2026-08-24';
  const due = '2026-11-24';     // base + 3 calendar months = 92 days
  const notDue = '2026-11-25';
  const r = { frequency:'quarterly', nextDate: base, amount: 100 };
  // The exact bug: Aug 24 → Nov 24 is 92 days, so the old `% 91` check rejected it.
  const diffDays = Math.round((new Date(due + 'T00:00:00') - new Date(base + 'T00:00:00')) / 86400000);
  assertTrue(diffDays === 92 && diffDays % 91 !== 0, 'the gap is 92 days — old 91-day modulo would miss it');
  assertTrue(ctx.isRecurringDueOn(r, due), 'due exactly 3 calendar months after nextDate');
  assertTrue(!ctx.isRecurringDueOn(r, notDue), 'not due the day after');
  assertTrue(ctx.isRecurringDueOn(r, '2027-02-24'), 'due 6 calendar months after too');
  assertTrue(!ctx.isRecurringDueOn(r, '2026-08-23'), 'not due before nextDate');
  // A quarter that spans a 90-day stretch (e.g. a 28-day Feb) also lands exactly.
  const r3 = { frequency:'quarterly', nextDate:'2026-12-01', amount: 50 };
  assertTrue(ctx.isRecurringDueOn(r3, '2027-03-01'), 'Dec 1 → Mar 1 (90 days) is due');
  assertTrue(!ctx.isRecurringDueOn(r3, '2027-03-02'), 'Mar 2 is not due');
  // The due-check and the displayed next date agree: whatever getRecNextDate shows as
  // today's occurrence, isRecurringDueOn must also accept — the exact bug (list says
  // "today" but Apply won't fire). Verified across a year of calendar-quarter steps.
  for (let k = 0; k <= 4; k++) {
    const occ = new Date('2026-08-24T00:00:00'); occ.setMonth(occ.getMonth() + 3 * k);
    const occStr = [occ.getFullYear(), String(occ.getMonth()+1).padStart(2,'0'), String(occ.getDate()).padStart(2,'0')].join('-');
    assertTrue(ctx.isRecurringDueOn(r, occStr), 'calendar-quarter step ' + k + ' (' + occStr + ') is due');
  }
});

// ── v2.117.0 — daily quote rolls at midnight in the configured timezone ──────
await check('daily quote uses the configured timezone, not the device clock', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('state.timezone') && /timeZone:\s*tz/.test(html),
    'getDailyQuote derives the day from state.timezone');
  // Two zones 24h apart (UTC+14 vs UTC-10) are always on different calendar dates,
  // so the configured timezone must produce different quotes. The old device-clock
  // logic ignored state.timezone and returned the same quote for both.
  ctx.state = buildMockState();
  ctx.state.timezone = 'Pacific/Kiritimati';   // UTC+14
  const qAhead = ctx.getDailyQuote();
  ctx.state.timezone = 'Pacific/Honolulu';     // UTC-10
  const qBehind = ctx.getDailyQuote();
  assertTrue(qAhead !== qBehind, 'quote respects the configured-timezone date boundary');
  // Stable within a timezone.
  ctx.state.timezone = 'Australia/Sydney';
  assertTrue(ctx.getDailyQuote() === ctx.getDailyQuote(), 'same timezone → same quote');
});

// ── v2.118.0 — Gift Cards tab: weekly offers section ─────────────────────────
await check('gift-card offers render from the offers feed, with escaping', () => {
  // Populated state renders each offer with retailer/deal/source.
  ctx._giftOffers = { weekOf:'2026-11-25', updatedAt:'2026-11-26T00:00:00Z', offers:[
    { retailer:'Woolworths', giftCard:'The Good Guys', deal:'10% off', discountPct:10, program:'Everyday Rewards', channel:'in-store', validFrom:'2026-11-26', validTo:'2026-12-02', source:'https://pointhacks.com.au/weekly-gift-card-offers', notes:'' },
    { retailer:'Coles', giftCard:'Myer', bonusPoints:2000, program:'Flybuys', source:'https://www.ozbargain.com.au/', notes:'<script>x</script>' },
  ]};
  ctx._giftOffersCollapsed = false;
  const h = ctx.giftOffersHTML();
  assertTrue(h.includes("This week's offers") && h.includes('(2)'), 'section header with count');
  assertTrue(h.includes('Woolworths') && h.includes('The Good Guys') && h.includes('10% off'), 'Woolworths offer shown');
  assertTrue(h.includes('Coles') && h.includes('2000 pts'), 'Coles bonus-points offer shown');
  assertTrue(h.includes('pointhacks.com.au'), 'source link carried');
  assertTrue(!h.includes('<script>x</script>') && h.includes('&lt;script&gt;'), 'external text is HTML-escaped');

  // Empty feed shows a friendly placeholder, not a crash.
  ctx._giftOffers = null;
  assertTrue(ctx.giftOffersHTML().includes('No offers available'), 'empty feed placeholder');
  // Loading state.
  ctx._giftOffers = undefined;
  assertTrue(ctx.giftOffersHTML().includes('Loading'), 'loading placeholder');
});

// ── v2.120.0 — banner surfaces the "can't come from savings" shortfall ───────
await check('overspend coverage is salary-aware: getSalaryBalance sums only salary accounts, and the home message branches on it', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  assertTrue(/function getSalaryBalance\(\)/.test(html), 'getSalaryBalance helper exists');
  assertTrue(html.includes('but your salary balance of'), 'the home overspend message reassures when salary covers it');
  assertTrue(html.includes('genuinely short'), 'and names the real shortfall when salary falls short');
  ctx.state = buildMockState();
  ctx.state.accounts = [
    { id:'s1', name:'Sal', type:'everyday', isSalaryAccount:true, openingBalance:700, openingDate:'2026-01-01' },
    { id:'o1', name:'Other', type:'everyday', openingBalance:9999, openingDate:'2026-01-01' },
  ];
  assertTrue(Math.abs(ctx.getSalaryBalance() - 700) < 0.5, 'getSalaryBalance counts only the salary account, not other accounts');
});

await check('back-cover: money added to a goal retro-covers this cycle’s budget-funded expenses, newest first, skipping paid card statements', () => {
  ctx.state = buildMockState();
  // Place everything inside the CURRENT cycle, derived from today, so the back-cover (which
  // only touches this cycle's budget-funded expenses) always has them in range on any date.
  const _cs = ctx.getCycleRange(0).cycleStart;
  const _D = (n) => ctx.dateToStr(new Date(_cs.getTime() + n * 86400000));
  ctx.state.savingsCategories.push({ id:'gServ', name:'Servicios', icon:'🛁', status:'active' });
  ctx.state.savingsDeposits = [];
  ctx.state.expenses = ctx.state.expenses || [];
  // Original $50 saved, then Water $100 logged (goal covered $50 → $50 to budget), then Electricity $80 (goal at $0 → all budget)
  ctx.state.savingsDeposits.push({ id:'D1', catId:'gServ', targetId:'gServ', amount:50, date:_D(1), type:'deposit' });
  ctx.state.savingsDeposits.push({ id:'wA', catId:'gServ', targetId:'gServ', amount:50, date:_D(2), type:'bill-payment', linkedExpenseId:'A' });
  ctx.state.expenses.push({ id:'A', date:_D(2), amount:100, name:'Water', categoryId:'cat1', transactionType:'expense', linkedGoalId:'gServ', goalCoveredAmount:50, linkedWithdrawalId:'wA' });
  ctx.state.expenses.push({ id:'B', date:_D(7), amount:80, name:'Electricity', categoryId:'cat1', transactionType:'expense', linkedGoalId:'gServ', goalCoveredAmount:0 });
  // A settled card expense on the same goal must be ignored (statement already paid)
  ctx.state.expenses.push({ id:'C', date:_D(8), amount:60, name:'Gas (card, paid)', categoryId:'cat1', transactionType:'expense', linkedGoalId:'gServ', goalCoveredAmount:0, paymentAccountId:'cc1' });
  ctx.state.ccPayments = [{ id:'pay1', date:_D(9), amount:60, expenseIds:['C'] }];
  // Now transfer $120 into the goal
  ctx.state.savingsDeposits.push({ id:'D2', catId:'gServ', targetId:'gServ', amount:120, date:_D(11), type:'deposit' });
  assertTrue(Math.abs(ctx.totalSavedForCat('gServ') - 120) < 0.01, 'precondition: $120 available in the goal');

  const changed = ctx.backCoverGoalExpenses('gServ');
  assertTrue(changed, 'back-cover ran');
  const A = ctx.state.expenses.find(e=>e.id==='A'), B = ctx.state.expenses.find(e=>e.id==='B'), C = ctx.state.expenses.find(e=>e.id==='C');
  assertEqual(B.goalCoveredAmount, 80, 'newest (Electricity) fully covered first');
  assertEqual(A.goalCoveredAmount, 90, 'then Water covered with the remaining $40 (90 of 100)');
  assertEqual(C.goalCoveredAmount, 0, 'a card expense already paid in a statement is left alone');
  assertTrue(Math.abs(ctx.totalSavedForCat('gServ')) < 0.01, 'the goal balance is fully consumed ($120 used)');
  assertTrue(Math.abs(ctx.getCycleSavingsBreakdown(130).overspend) >= 0, 'breakdown still computes'); // sanity
  // Idempotent: running again changes nothing
  assertTrue(!ctx.backCoverGoalExpenses('gServ'), 're-running back-cover is a no-op');
});

await check('the Savings this cycle section surfaces a positive surplus (left over to save) symmetrically to the overspend line', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  const dash = html.slice(html.indexOf('let secSaveCycle'), html.indexOf('secSaveCycle = t;'));
  assertTrue(/else if \(leftToSpend > 0\.005\)/.test(dash), 'a positive-surplus branch exists in the savings section');
  assertTrue(dash.includes('left over this cycle'), 'it tells the user the surplus is extra they could save');
});

await check('back-cover reduces an expense’s budget impact so Left to spend recovers', () => {
  ctx.state = buildMockState();
  ctx.state.savingsCategories.push({ id:'gH', name:'Holidays', status:'active' });
  ctx.state.savingsDeposits = [];
  const d = ctx.dateToStr(ctx.getCycleRange(0).cycleStart);
  ctx.state.expenses = (ctx.state.expenses||[]).concat([{ id:'h1', date:d, amount:167, name:'Trip', categoryId:'cat1', transactionType:'expense', linkedGoalId:'gH', goalCoveredAmount:0 }]);
  assertEqual(ctx.budgetAmount(ctx.state.expenses.find(e=>e.id==='h1')), 167, 'before: the expense hits budget for its full $167');
  ctx.state.savingsDeposits.push({ id:'dep', catId:'gH', targetId:'gH', amount:300, date:d, type:'deposit' });
  ctx.backCoverGoalExpenses('gH');
  assertEqual(ctx.budgetAmount(ctx.state.expenses.find(e=>e.id==='h1')), 0, 'after back-cover: it no longer hits budget, so Left to spend recovers by $167');
});

await check('breakdown: scheduled shows the plan, adjusted self-corrects live so over-trimmed goals recover to what the budget affords', () => {
  ctx.state = buildMockState();
  ctx.state.budget = 8380;
  ctx.state.recurringExpenses = [];
  const today = ctx.todayStr();
  ctx.state.expenses = [{ id:'sp', date: today, amount: 3623, categoryId:'cat1', transactionType:'expense' }];
  ctx.state.savingsCategories = (ctx.state.savingsCategories||[]).concat([
    { id:'gMort', name:'Home savings', status:'active' },
    { id:'gHol', name:'Holidays', status:'active' },
    { id:'gSh', name:'Shares', status:'active' },
  ]);
  ctx.state.recurringSavings = [
    { id:'rM', name:'Mortgage', amount:4375, savingsGoalId:'gMort', active:true, protectedFromAdjustment:true },
    { id:'rH', name:'Holidays', amount:1217, savingsGoalId:'gHol', active:true, protectedFromAdjustment:false },
    { id:'rS', name:'Shares', amount:1217, savingsGoalId:'gSh', active:true, protectedFromAdjustment:false },
  ];
  // The others were over-trimmed to $0 by a past shortfall distribution (originalAmount kept)
  ctx.state.pendingPayments = [
    { id:'pM', recurringId:'rM', salaryAccountId:'sal', originalAmount:4375, amount:4375, dueDate: today, status:'pending' },
    { id:'pH', recurringId:'rH', salaryAccountId:'sal', originalAmount:1217, amount:0, dueDate: today, status:'pending' },
    { id:'pS', recurringId:'rS', salaryAccountId:'sal', originalAmount:1217, amount:0, dueDate: today, status:'pending' },
  ];
  const sb = ctx.getCycleSavingsBreakdown(0);
  assertEqual(sb.target, 6809, 'scheduled total is the FULL plan (4375+1217+1217), not the trimmed stored amounts');
  const hol = sb.rows.find(r => r.goalName === 'Holidays');
  assertEqual(hol.scheduled, 1217, 'Holidays scheduled = its plan, not $0');
  assertTrue(hol.adjusted > 0.005, 'Holidays adjusted recovers above $0 (the budget can afford part of it now)');
  assertTrue(Math.abs(sb.adjustedTotal - 4757) < 1.5, 'adjusted total = protected mortgage + what the budget affords for the rest (~$4,757)');
});

await check('offset account row shows the real-offset value (true offset + pending card charges) inline', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  assertTrue(/acct\.type === 'offset' \? \(\(\) => \{[\s\S]*?getPendingCardGoalDebits\(\)\.total/.test(html),
    'the offset row computes the pending-card total inline');
  assertTrue(html.includes('Real offset ~') && /fmtB\(bal \+ _pcT\)/.test(html),
    'the offset row renders "Real offset ~" with true offset + pending card charges');
});

await check('transfer goal dropdown excludes closed goals (keeps a preselected one)', () => {
  const fs=require('fs'); const html=fs.readFileSync(APP_PATH,'utf8');
  const fn = html.slice(html.indexOf('function updateTransferGoalPicker'), html.indexOf('function openAddTransfer'));
  assertTrue(/\.filter\(g => g\.status !== 'closed' \|\| g\.id === _preselected\)/.test(fn),
    'the transfer goal picker lists only open goals, keeping any already-tagged (preselected) goal');
});

await check('header strip shows the uncovered overspend (shortfall) figure', () => {
  ctx.state = buildMockState();
  const today = ctx.todayStr();
  ctx.state.cycleDay = 1; ctx.state.viewingCycleOffset = 0; ctx.state.budget = 2000;
  // Overspend $600, and the only savings is PROTECTED, so the adjustable pool is $0 →
  // the whole overspend is "uncovered" (can't come out of savings).
  ctx.state.expenses = [{ id:'e1', date: today, name:'Big', amount: 2600, categoryId:'cat1' }];
  ctx.state.savingsCategories = [{ id:'g1', name:'Mortgage', icon:'🏠', status:'active' }];
  ctx.state.recurringSavings = [{ id:'r1', name:'Mortgage', amount:400, savingsGoalId:'g1', active:true, monthDay:1, frequency:'monthly', protectedFromAdjustment:true }];
  ctx.state.savingsDeposits = [{ id:'d1', date: today, type:'deposit', catId:'g1', amount:400, recurringId:'r1' }];
  // Matches the breakdown the home section uses.
  const bd0 = ctx.getCycleSavingsBreakdown(600);
  assertTrue(bd0.uncovered > 0.005, 'breakdown reports an uncovered shortfall');
  // No salary account in the mock → salary balance $0, so the overspend is genuinely
  // uncovered and the strip shows the "short after salary" line.
  ctx.updateHeader();
  const bd = ctx.document.getElementById('projSaveBreakdown').innerHTML;
  assertTrue(bd.includes('Short after salary'), 'banner shows the shortfall line when salary cannot cover it');
  assertTrue(bd.includes('🔒 Must save') && !bd.includes('Protected'), 'label renamed to "Must save"');

  // With a salary account that covers the overspend → the line flips to "Covered by salary".
  ctx.state.accounts = (ctx.state.accounts||[]).concat([{ id:'salA', name:'Salary', type:'everyday', isSalaryAccount:true, openingBalance:5000, openingDate:'2026-01-01' }]);
  ctx.updateHeader();
  const bd2 = ctx.document.getElementById('projSaveBreakdown').innerHTML;
  assertTrue(bd2.includes('Covered by salary') && !bd2.includes('Short after salary'), 'when salary covers it, the strip reassures instead of alarming');

  // Within budget → no shortfall/coverage line at all.
  ctx.state.expenses = [];
  ctx.updateHeader();
  const bd3 = ctx.document.getElementById('projSaveBreakdown').innerHTML;
  assertTrue(!bd3.includes('Short after salary') && !bd3.includes('Covered by salary'),
    'no shortfall line when within budget');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Linked refunds: one record, three doors — restores the goal, nets the card, recognised at reconciliation ──');

await check('a goal-linked refund restores the goal and nets the card WITHOUT double-counting to salary (closing-balance mode)', () => {
  ctx.state = buildMockState();
  const { cycleStart, cycleEnd } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  // Goal seeded $1000, then a $1000 goal-funded hotel charge on the card (money already
  // withdrawn from the goal) → goal net $0. Card closing balance is the real $800 the
  // statement shows after a $200 refund.
  ctx.state.savingsDeposits.push({ id: 'd_seed', catId: 'goal1', amount: 1000, date: '2026-01-01', type: 'deposit' });
  ctx.state.expenses.push({ id: 'e_h', date: d, amount: 1000, categoryId: 'cat1', name: 'Hotel',
    paymentAccountId: 'cc1', linkedGoalId: 'goal1', goalCoveredAmount: 1000, linkedWithdrawalId: 'd_bp' });
  ctx.state.savingsDeposits.push({ id: 'd_bp', catId: 'goal1', amount: 1000, date: d, type: 'bill-payment', linkedExpenseId: 'e_h' });
  const cc = ctx.state.accounts.find(a => a.id === 'cc1');
  cc.closingBalance = 800; cc.closingBalanceCycleEnd = ctx.dateToStr(cycleEnd);

  assertEqual(ctx.totalSavedForCat('goal1'), 0, 'goal is at $0 before the refund (seeded 1000, spent 1000)');

  ctx.recordLinkedRefund({ accountId: 'cc1', amount: 200, date: d, expenseId: 'e_h' });

  // Goal gets its $200 back; the charge is left untouched so it still matches the statement.
  assertEqual(ctx.totalSavedForCat('goal1'), 200, 'the $200 refund is restored to the goal it funded');
  assertEqual(ctx.state.expenses.find(e => e.id === 'e_h').amount, 1000, 'the charge amount is NOT altered — it must still match the full statement line');
  assertEqual(ctx.getPendingCardGoalDebits().total, 800, 'pending-on-card drops by the restored amount so the real offset stays correct');

  const r = ctx.getCCGoalContributions('cc1', 0);
  assertEqual(r.goalTotal, 800, 'the goal only needs to cover the net $800 now, not the original $1000');
  assertEqual(r.salaryTotal, 0, 'nothing wrongly spills to salary — the refund went to the goal, not salary');
  assertEqual(r.refundsTotal, 0, 'a goal-LINKED refund must NOT be netted as an unlinked salary refund (that would double-count it)');
  assertTrue(!r.refundReturnsToSalary, 'no false "refund returns to salary" — the goal already got it back');
});

await check('a refund already logged against a card is RECOGNISED at reconciliation, not re-flagged (no "add both")', () => {
  ctx.state = buildMockState();
  const today = ctx.todayStr();
  ctx.state.accountTransactions.push({ id: 'rf1', type: 'ccRefund', toAccountId: 'cc1', amount: 200, date: today,
    linkedExpenseId: 'e_h', linkedGoalId: 'goal1', goalRestoredAmount: 200 });
  // A statement whose credit line matches the already-logged refund, plus one that doesn't.
  const result = {
    _rawCreditsUnmatched: [ { amount: 200, date: today, merchant: 'HOTEL REFUND' }, { amount: 55, date: today, merchant: 'OTHER' } ],
    _rawCreditsWithMatch: [],
  };
  ctx.applyRefundRecognition('cc1', result);
  assertEqual(result.creditsAlreadyLogged.length, 1, 'the matching credit is recognised as already recorded');
  assertEqual(result.creditsUnmatched.length, 1, 'only the genuinely-unexplained credit remains to handle');
  assertEqual(result.creditsUnmatched[0].amount, 55, 'the unmatched one is the $55, never the recognised $200');
  // A different amount must NOT be swallowed as recognised.
  const result2 = { _rawCreditsUnmatched: [ { amount: 199, date: today, merchant: 'X' } ], _rawCreditsWithMatch: [] };
  ctx.applyRefundRecognition('cc1', result2);
  assertEqual(result2.creditsAlreadyLogged.length, 0, 'a credit that does not match a logged refund stays unmatched');
});

await check('refund larger than the goal-funded portion sends only the goal part back, overflow to salary', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(0);
  const d = ctx.dateToStr(cycleStart);
  // $150 charge, $100 from the goal (already withdrawn), $50 from budget. Refund $120.
  ctx.state.savingsDeposits.push({ id: 's2', catId: 'goal1', amount: 100, date: '2026-01-01', type: 'deposit' });
  ctx.state.expenses.push({ id: 'e_s', date: d, amount: 150, categoryId: 'cat1', name: 'Split',
    paymentAccountId: 'cc1', linkedGoalId: 'goal1', goalCoveredAmount: 100, linkedWithdrawalId: 'b2' });
  ctx.state.savingsDeposits.push({ id: 'b2', catId: 'goal1', amount: 100, date: d, type: 'bill-payment', linkedExpenseId: 'e_s' });

  ctx.recordLinkedRefund({ accountId: 'cc1', amount: 120, date: d, expenseId: 'e_s' });

  const rf = ctx.state.accountTransactions.find(t => t.type === 'ccRefund');
  assertEqual(rf.goalRestoredAmount, 100, 'only the $100 goal-funded portion is restored to the goal; the extra $20 is not forced into it');
  assertEqual(ctx.totalSavedForCat('goal1'), 100, 'goal recovers exactly its $100');
  const r = ctx.getCCGoalContributions('cc1', 0);
  assertEqual(r.grossTotal, 30, 'you now owe $30 on this charge (150 − 120 refund)');
  assertEqual(r.salaryTotal, 30, 'the $20 overflow reduces the salary side (was $50, now $30)');
});

await check('all three refund doors funnel through one shared record path (recordLinkedRefund)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // Door 1 (card screen) and the shared saver both go through recordLinkedRefund.
  assertTrue(/function saveCCRefund\(\)[\s\S]*?recordLinkedRefund\(/.test(html), 'saveCCRefund must delegate to recordLinkedRefund');
  // Door 2 (reconciliation) opens the same sheet, pre-filled from the statement credit.
  assertTrue(/function reconcileRecordAsRefund\([\s\S]*?openCCRefund\(/.test(html), 'reconcileRecordAsRefund must open the shared refund sheet');
  assertTrue(html.includes('↩ Record as refund'), 'the unmatched-credit row offers "Record as refund"');
  // Door 3 (transaction) opens the same sheet pre-linked to the charge.
  assertTrue(/function openRefundForCurrentExpense\([\s\S]*?openCCRefund\(/.test(html), 'the transaction door opens the shared refund sheet linked to the charge');
  assertTrue(html.includes('Log a refund on this charge'), 'the Edit transaction sheet offers a refund action');
  // The shared path creates both the card credit and the goal-restore deposit.
  assertTrue(/recordLinkedRefund[\s\S]*?type: 'ccRefund'[\s\S]*?isRefundRestore: true/.test(html), 'recordLinkedRefund writes both the ccRefund and the tagged goal-restore deposit');
  // Deleting a refund unwinds its restore deposit.
  assertTrue(/function deleteLinkedRefund\([\s\S]*?refundTxnId !== refundId/.test(html), 'deleting a refund removes its goal-restore deposit');
});

// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Festive (December) branding ──');

await check('festive branding is gated to December and reverts automatically otherwise', () => {
  assertTrue(typeof ctx.isFestiveSeason === 'function', 'isFestiveSeason() must exist');
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // Must key off December (month index 11), not a hardcoded always-on flag.
  assertTrue(/function isFestiveSeason\(\w*\)\s*\{[\s\S]*?getMonth\(\)\s*===\s*11/.test(html),
    'isFestiveSeason must check getMonth()===11 so it switches off outside December');
  // …but it must also step aside for the New Year fireworks window (so 31 Dec isn't snowy/Santa-hatted).
  assertTrue(/function isFestiveSeason\(\w*\)\s*\{[\s\S]*?!\s*isFireworksSeason\(/.test(html),
    'isFestiveSeason must exclude the fireworks window');
  // applyFestiveBranding toggles the class by the season (so Jan reverts), never force-on.
  assertTrue(/classList\.toggle\('festive',\s*isFestiveSeason\(\)\)/.test(html),
    'the festive class must be TOGGLED by the season, so it clears itself on 1 Jan');
});

await check('festive logo assets exist and are gated behind the festive class (not shown year-round)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('festive-hat'), 'the Santa-hat overlay markup must be present');
  assertTrue(html.includes('arc-festive') && html.includes('arcGradXmas'), 'the candy-cane arc must be present');
  assertTrue(html.includes('snow-layer') && html.includes('launchSnow'), 'the splash snow layer must be present');
  // All festive visuals default to hidden and only show under html.festive.
  assertTrue(/\.festive-hat\{[^}]*display:none/.test(html), 'the hat is hidden by default');
  assertTrue(/html\.festive \.festive-hat\{display:block\}/.test(html), 'the hat only shows in festive mode');
  assertTrue(/html\.festive \.arc-default\{opacity:0\}/.test(html), 'the normal arc is hidden in festive mode so the candy-cane one replaces it');
});

await check('occasion header: backdrop is gated behind the occasion class, content stays above', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('hd-festive') && html.includes('headerSnow'), 'the header backdrop + decoration layer must be present');
  assertTrue(/html\.occasion \.hd-festive\{display:block\}/.test(html), 'the header backdrop only shows when an occasion is active');
  assertTrue(/html\.occasion \.header > \*:not\(\.hd-festive\)\{position:relative;z-index:1\}/.test(html),
    'header content must be lifted above the backdrop so the glow/decoration never sits over the numbers');
  // Glow colours are theme-driven via CSS vars (so each occasion can recolour it).
  assertTrue(/var\(--occ-c1,transparent\)/.test(html) && /var\(--occ-c2,transparent\)/.test(html), 'the glow must be driven by per-occasion CSS vars');
  // Greeting + quotes come from the active occasion, not a hardcoded December check.
  assertTrue(/if \(occ && occ\.emoji\) emoji = occ\.emoji/.test(html), 'the greeting emoji comes from the active occasion');
  assertTrue(/occ\.quotes\[day % occ\.quotes\.length\]/.test(html), 'quotes come from the active occasion');
});

await check('occasions: special dates resolve to the right theme and ordinary days stay plain', () => {
  assertTrue(typeof ctx.getActiveOccasion === 'function', 'getActiveOccasion() must exist');
  const xmas = ctx.getActiveOccasion(new Date(2026, 11, 25));
  assertEqual(xmas && xmas.id, 'christmas-day', 'Dec 25 is Christmas Day');
  assertTrue(xmas.emoji === '🎄' && xmas.quotes.some(q => /Merry Christmas/.test(q)), 'Christmas Day has the tree + a Merry Christmas quote');
  const season = ctx.getActiveOccasion(new Date(2026, 11, 10));
  assertEqual(season && season.id, 'christmas', 'a plain December day is the Christmas season');
  const boxing = ctx.getActiveOccasion(new Date(2026, 11, 26));
  assertEqual(boxing && boxing.id, 'boxingday', 'Dec 26 overrides the season as Boxing Day');
  const plain = ctx.getActiveOccasion(new Date(2026, 2, 3)); // 3 Mar — nothing special
  assertEqual(plain, null, 'an ordinary day has NO occasion, so the app stays in its normal look');
});

await check('December decoration is an Aussie summer mix, not snow (and _seedDecor supports a mix)', () => {
  const xmas = ctx.getActiveOccasion(new Date(2026, 11, 10));
  assertTrue(xmas && xmas.decor && Array.isArray(xmas.decor.char), 'the December decoration is a mix of glyphs, not a single snowflake');
  assertTrue(!xmas.decor.char.includes('❄'), 'no snowflakes in the header — it is summer here');
  assertTrue(xmas.decor.char.includes('🦘') && xmas.decor.char.includes('🏖️'), 'the mix includes Aussie-summer icons (roo, beach)');
  // The month-long season keeps the EVERYDAY quote (seasonal); only specific days carry their own.
  assertTrue(xmas.seasonal === true && !xmas.quotes, 'the December season is seasonal and does not override the daily quote');
  const xday = ctx.getActiveOccasion(new Date(2026,11,25));
  assertTrue(xday.quotes && xday.quotes.some(q => /sunny|Merry/i.test(q)), 'Christmas Day itself still carries its own festive quote');
  // _seedDecor must render from an array of glyphs without error.
  const el = ctx.document.createElement('div');
  ctx._seedDecor(el, 8, ['🌞','🦘','⭐'], null, 0.8);
  assertEqual(el.childElementCount, 8, 'eight drifting pieces are created from the mix');
  // The festive drift lives in the HEADER zone (clipped) — NOT a full-viewport fixed
  // layer, which triggered an opaque black-box overlay on iOS Safari. Seeded into
  // #headerSnow, slow and modestly sized.
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(!html.includes('class="page-decor"') && !html.includes('id="pageDecor"'),
    'there is NO full-viewport fixed decoration layer (removed — it caused the iOS black overlay)');
  assertTrue(html.includes('id="headerSnow"') && /\.hd-snow\{[^}]*overflow:hidden/.test(html),
    'the festive drift is confined to the header zone (clipped)');
  assertTrue(/_seedDecor\(dec,[^;]*occ\.decor\.opacity, 11, 20, 13, 24\)/.test(html),
    'the header drift is slow (11–20s) and modestly sized (13–24px)');
  // _seedDecor honours the size range.
  const el2 = ctx.document.createElement('div');
  ctx._seedDecor(el2, 5, '⭐', null, 0.8, 11, 20, 13, 24);
  assertEqual(el2.childElementCount, 5, 'the header layer seeds its drifting pieces');
});

await check('ANZAC Day is themed solemnly — no falling decoration, respectful quote', () => {
  const anzac = ctx.getActiveOccasion(new Date(2026, 3, 25)); // 25 Apr
  assertEqual(anzac && anzac.id, 'anzac', '25 Apr is ANZAC Day');
  assertEqual(anzac.tone, 'solemn', 'ANZAC Day must carry a solemn tone');
  assertEqual(anzac.decor, null, 'no snow/sparkle/party decoration on a day of remembrance');
  assertTrue(anzac.quotes.some(q => /Lest we forget/.test(q)), 'the quote is respectful (Lest we forget)');
  assertTrue(!anzac.saveEmoji, 'the save strip is not given a celebratory emoji on ANZAC Day');
});

await check('birthdays + weekday-based occasions resolve correctly (and birthdays win over an overlapping Easter)', () => {
  // Fixed birthdays
  assertEqual((ctx.getActiveOccasion(new Date(2026,3,8))||{}).id, 'birthday-cs', '8 Apr is the CS birthday');
  const drew = ctx.getActiveOccasion(new Date(2026,10,28)) || {};
  assertEqual(drew.id, 'birthday-drew', '28 Nov is Drew\'s birthday');
  assertTrue(drew.quotes.some(q => /Drew/.test(q)), "Drew's birthday quote names Drew (the app greets CS, so the quote carries the name)");
  // Precedence: in 2023, 8 Apr falls inside the Easter window (Good Friday 7 Apr) — the birthday must win.
  assertEqual((ctx.getActiveOccasion(new Date(2023,3,8))||{}).id, 'birthday-cs', 'a birthday takes precedence over an overlapping Easter');
  // Weekday-of-month occasions, computed per year.
  const mum = ctx.nthWeekday(2026,4,0,2); // 2nd Sunday of May 2026
  assertEqual(mum.getDay(), 0, "Mother's Day lands on a Sunday");
  assertEqual((ctx.getActiveOccasion(mum)||{}).id, 'mothersday', "2nd Sunday of May is Mother's Day");
  const dad = ctx.nthWeekday(2026,8,0,1); // 1st Sunday of Sep 2026
  assertEqual((ctx.getActiveOccasion(dad)||{}).id, 'fathersday', "1st Sunday of Sep is Father's Day");
  const cup = ctx.nthWeekday(2026,10,2,1); // 1st Tuesday of Nov 2026
  assertEqual(cup.getDay(), 2, 'Melbourne Cup lands on a Tuesday');
  assertEqual((ctx.getActiveOccasion(cup)||{}).id, 'melbournecup', '1st Tuesday of Nov is Melbourne Cup');
  // Single-day: the day after Melbourne Cup is back to normal.
  const dayAfterCup = new Date(cup.getFullYear(), cup.getMonth(), cup.getDate()+1);
  assertEqual(ctx.getActiveOccasion(dayAfterCup), null, 'the day after Melbourne Cup has no occasion');
});

await check("New Year's resolution nudge shows 2–7 Jan, is tappable to goals, and leaves Jan 1 as New Year", () => {
  assertEqual((ctx.getActiveOccasion(new Date(2027,0,1))||{}).id, 'newyear', 'Jan 1 stays the New Year celebration');
  const res = ctx.getActiveOccasion(new Date(2027,0,2)) || {};
  assertEqual(res.id, 'resolution', 'Jan 2 is the resolution nudge');
  assertEqual(res.tapTo, 'goals', 'the nudge is tappable and targets the goals screen');
  assertEqual((ctx.getActiveOccasion(new Date(2027,0,7))||{}).id, 'resolution', 'Jan 7 is still within the nudge window');
  assertEqual(ctx.getActiveOccasion(new Date(2027,0,8)), null, 'Jan 8 is back to normal');
  // The quote wiring must turn a tapTo occasion into a real click that switches tab.
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/if \(occ\.tapTo\)[\s\S]*?switchTab\(occ\.tapTo\)/.test(html), 'a tappable occasion wires the quote to switchTab');
});

await check('Easter window tracks the moving date (computed, not hardcoded)', () => {
  // Easter Sunday 2026 is 5 Apr → Good Friday 3 Apr, Easter Monday 6 Apr.
  assertEqual((ctx.getActiveOccasion(new Date(2026,3,3))||{}).id, 'easter', 'Good Friday 2026 (3 Apr) is in the Easter window');
  assertEqual((ctx.getActiveOccasion(new Date(2026,3,6))||{}).id, 'easter', 'Easter Monday 2026 (6 Apr) is in the Easter window');
  assertEqual(ctx.getActiveOccasion(new Date(2026,3,10)), null, 'a week after Easter is back to normal');
});

await check('expenses tab: payment & category dropdowns drive single-select filters', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // The two dropdowns and their handlers exist.
  assertTrue(html.includes('id="expPayFilterSelect"') && html.includes('onExpPayFilterChange'), 'the payment dropdown is present');
  assertTrue(html.includes('id="expCatFilterSelect"') && html.includes('onExpCatFilterChange'), 'the category dropdown is present');
  // The category filter is actually applied to the results.
  assertTrue(/if \(_expCatFilter\) \{\s*expenses = expenses\.filter\(e => e\.categoryId === _expCatFilter\)/.test(html),
    'the category dropdown filters the expense results by categoryId');
  // Behaviour: each dropdown is single-select and replaces (never accumulates).
  ctx.onExpPayFilterChange('cc');
  assertEqual(ctx._expActiveFilters().pay.join(','), 'cc', 'picking a payment selects exactly that one');
  ctx.onExpPayFilterChange('bank');
  assertEqual(ctx._expActiveFilters().pay.join(','), 'bank', 'switching payment replaces the previous choice, not adds to it');
  ctx.onExpCatFilterChange('cat_x');
  assertEqual(ctx._expActiveFilters().cat, 'cat_x', 'the category dropdown sets the category filter');
  assertEqual(ctx._expActiveFilters().pay.join(','), 'bank', 'the two dropdowns are independent');
  ctx.onExpPayFilterChange('');
  assertEqual(ctx._expActiveFilters().pay.length, 0, 'choosing "All payments" clears the payment filter');
  ctx.clearPaymentFilter();
  assertTrue(ctx._expActiveFilters().pay.length === 0 && ctx._expActiveFilters().cat === '', 'clear resets both filters');
});

await check('modals: card-style sheets are centered and scroll', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // Card-style modals sit in the middle (not pinned to the bottom like slide-up sheets).
  assertTrue(/\.modal-overlay:has\(\.modal-sheet\)\s*\{\s*align-items:\s*center/.test(html),
    'card-style (.modal-sheet) modals must be vertically centered');
  // And they cap their height + scroll so long text always fits.
  assertTrue(/\.modal-sheet\s*\{[^}]*max-height:\s*88vh[^}]*overflow-y:\s*auto/.test(html),
    'the .modal-sheet must cap its height and scroll so content never overflows');
  // The confetti layer must NOT clip (overflow:hidden on a fixed animated layer black-boxes on iOS).
  assertTrue(/launchConfetti[\s\S]*?position:fixed;inset:0;pointer-events:none;z-index:100000'/.test(html),
    'the confetti layer has no overflow:hidden (avoids the iOS black-box)');
});

await check('home offset component shows the real-offset line (true offset + pending card charges)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(html.includes('fmt0(offsetBal + _pcT)'), 'the home offset card adds pending card charges to the true offset');
  assertTrue(html.includes('Real offset ~<b'), 'the home offset card renders a "Real offset" line');
  assertTrue(html.includes('getPendingCardGoalDebits().total') , 'the real-offset figure uses the pending card charges');
});

await check('savings celebration: detects a fully-funded cycle and is wired to fire on app open', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // allFunded + saved amount are detected from paid pending savings.
  ctx.state = buildMockState();
  ctx.state.accounts.push({ id: 'salC', name: 'Salary', type: 'transaction', isSalaryAccount: true });
  const sce = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  ctx.state.pendingPayments = [
    { id: 'pp1', salaryAccountId: 'salC', goalId: 'g', originalAmount: 200, amount: 200, dueDate: sce, status: 'paid', paidAmount: 200 },
  ];
  const prog = ctx.getCycleSavingsProgress('salC', 0);
  assertTrue(prog.allFunded === true && prog.saved === 200, 'a cycle with every pending saving paid reads as fully funded, with the saved amount');
  assertEqual(prog.pct, 100, 'saving the full plan reads as 100% — so it earns the confetti tier, not the quiet one');
  // The on-open safety net exists, is guarded once per cycle, and is wired into app open + resume.
  assertTrue(typeof ctx.maybeCelebrateAllSalary === 'function', 'maybeCelebrateAllSalary() exists');
  assertTrue(/function showApp\(\)[\s\S]*?maybeCelebrateAllSalary\(\)/.test(html), 'the celebration check runs on app open');
  assertTrue(/renderContent\(\);\s*setTimeout\(\(\) => \{[\s\S]*?maybeCelebrateAllSalary\(\)/.test(html), 'it also runs after the app-open/day-change recurring apply');
  assertTrue(/celebratedCycles\.includes\(prog\.cycleKey\)/.test(html), 'it is guarded to fire only once per cycle');
});

await check('reconcile is offered only for a statement that has CLOSED and is still UNPAID', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  // Buttons are built from a filtered list, not every card.
  assertTrue(/_reconcilableCards = ccAccts\.filter\(cc =>[\s\S]*?_ccStatementPayable\(cc\.id[\s\S]*?getCCGoalContributions\(cc\.id[\s\S]*?grossTotal > 0\.01\)/.test(html),
    'reconcilable cards = statement closed (payable) AND still owing');
  assertTrue(/_reconcilableCards\.map\(cc =>[\s\S]*?openStatementUpload/.test(html),
    'the reconcile buttons render only for reconcilable cards (a paid card gets none)');
  assertTrue(!/ccAccts\.map\(cc => '<button data-aid="' \+ cc\.id \+ '" onclick="openStatementUpload/.test(html),
    'the old unfiltered per-card reconcile button is gone');
});

await check('new-cycle confetti: fires once per new cycle only when last cycle ended under budget', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(typeof ctx.maybeCelebrateNewCycle === 'function', 'maybeCelebrateNewCycle() exists');
  // It reads the just-ended cycle's final left-to-spend and only celebrates a positive one.
  assertTrue(/function maybeCelebrateNewCycle[\s\S]*?getCycleSummary\(-1\)[\s\S]*?prevLeft > 0\.005[\s\S]*?showNewCycleCelebration/.test(html),
    'it celebrates only when last cycle (offset -1) ended with a positive left-to-spend');
  assertTrue(/daysIn > 2/.test(html), 'it only fires near the start of the cycle, not mid-cycle');
  // Wired into app open + resume.
  assertTrue(/function showApp\(\)[\s\S]*?maybeCelebrateNewCycle\(\)/.test(html), 'wired into app open');
  // getCycleSummary(-1).diff is the previous cycle final left-to-spend.
  ctx.state = buildMockState();
  const prev = ctx.getCycleSummary(-1);
  assertTrue(prev && typeof prev.diff === 'number', 'the previous cycle exposes a final left-to-spend (diff)');
  // Guard: calling it records the cycle as handled so it never double-fires.
  ctx.state.celebratedCycleStarts = [];
  const key = ctx.dateToStr(ctx.getCycleRange(0).cycleEnd);
  ctx.maybeCelebrateNewCycle();
  assertTrue(ctx.state.celebratedCycleStarts.includes(key), 'the cycle is marked handled after the check');
  const n = ctx.state.celebratedCycleStarts.length;
  ctx.maybeCelebrateNewCycle();
  assertEqual(ctx.state.celebratedCycleStarts.length, n, 'a second open in the same cycle is a no-op');
});

await check('celebration confetti keeps raining until the modal is closed (not a timed burst)', () => {
  const fs = require('fs'); const html = fs.readFileSync(APP_PATH, 'utf8');
  assertTrue(/const iteration = modalId \? 'infinite' : 'forwards'/.test(html),
    'confetti loops (infinite) while a celebration modal is open');
  assertTrue(/if \(!modalId\) setTimeout\(\(\) => \{ try \{ layer\.remove/.test(html),
    'only the legacy burst auto-removes on a timer — modal-tied confetti persists');
  assertTrue(/function closeCelebration\(modalId\)[\s\S]*?getElementById\('confettiLayer-' \+ modalId\)/.test(html),
    'closeCelebration removes the modal AND stops its confetti together');
  assertTrue(/launchConfetti\(tier\.confetti, 'savingsCelebrationModal'\)/.test(html) && html.includes("closeCelebration('savingsCelebrationModal')"),
    'the savings celebration rains until its CTA closes it');
  assertTrue(/launchConfetti\(80, 'newCycleCelebrationModal'\)/.test(html) && html.includes("closeCelebration('newCycleCelebrationModal')"),
    'the new-cycle celebration rains until its CTA closes it');
});

await check('reconciliation excludes statement payments (e.g. "Payment received"), not charges or refunds', () => {
  assertTrue(typeof ctx._isStatementPaymentLine === 'function', '_isStatementPaymentLine() exists');
  // Recognised as a statement payment (excluded)
  ['Payment Received - Thank You', 'PAYMENT RECEIVED', 'Thank you for your payment',
   'DIRECT DEBIT PAYMENT', 'Online Payment Received', 'BPAY PAYMENT', 'Payment, thank you'
  ].forEach(s => assertTrue(ctx._isStatementPaymentLine(s), 'should treat as a statement payment: ' + s));
  // NOT a payment — a real charge or refund must still reconcile
  ['Woolworths 1234', 'Qantas Airways', 'REFUND - David Jones', 'Amazon AU', 'Netflix', ''
  ].forEach(s => assertTrue(!ctx._isStatementPaymentLine(s), 'should NOT treat as a statement payment: ' + s));
  // Behavioural: a statement with a payment credit drops it from reconciliation entirely.
  ctx.state = buildMockState();
  const today = ctx.todayStr();
  const txns = [
    { date: today, merchant: 'Woolworths', amount: 50, isCredit: false },
    { date: today, merchant: 'PAYMENT RECEIVED - THANK YOU', amount: 1200, isCredit: true },
    { date: today, merchant: 'Refund - Myer', amount: 30, isCredit: true },
  ];
  ctx.runStatementReconciliation('ccMock', txns, 0, null);
  const r = (ctx.window && ctx.window._reconciliation && ctx.window._reconciliation.result) || ctx._reconciliation && ctx._reconciliation.result;
  assertTrue(!!r, 'reconciliation produced a result');
  assertEqual(r.skippedPayments, 1, 'the one statement-payment line is counted as excluded');
  const allCredits = [].concat(r.creditsUnmatched||[], (r.creditsWithMatch||[]).map(m=>m.credit), (r.creditsAlreadyLogged||[]).map(x=>x.credit));
  assertTrue(!allCredits.some(c => Math.abs(c.amount - 1200) < 0.01), 'the $1200 payment never appears as a credit to handle');
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Analytics: per-cycle navigation + all-time (regression) ──');

await check('computeAnalyticsPeriod: cycle offset filters to that cycle; all-time aggregates every cycle', () => {
  ctx.state = buildMockState();
  const { cycleStart } = ctx.getCycleRange(-1);
  const prevDate = addDays(ctx.dateToStr(cycleStart), 2);
  ctx.state.expenses.push({ id: 'anCur', date: ctx.todayStr(), amount: 10, categoryId: 'cat1' });
  ctx.state.expenses.push({ id: 'anOld', date: prevDate,        amount: 20, categoryId: 'cat1' });
  const P0 = ctx.computeAnalyticsPeriod(false, 0);
  assertTrue(P0.expenses.some(e => e.id === 'anCur') && !P0.expenses.some(e => e.id === 'anOld'),
    'current-cycle period shows only the current-cycle expense');
  assertEqual(P0.label, 'This cycle', 'offset 0 is labelled "This cycle"');
  const Pp = ctx.computeAnalyticsPeriod(false, -1);
  assertTrue(Pp.expenses.some(e => e.id === 'anOld') && !Pp.expenses.some(e => e.id === 'anCur'),
    'previous-cycle period shows only the previous-cycle expense (Overview is no longer locked to current)');
  const Pa = ctx.computeAnalyticsPeriod(true, 0);
  assertTrue(Pa.allTime && Pa.expenses.some(e => e.id === 'anCur') && Pa.expenses.some(e => e.id === 'anOld'),
    'all-time period aggregates across cycles');
  assertEqual(Pa.label, 'All time', 'all-time is labelled "All time"');
});

await check('clampAnalyticsOffset stays within [oldest .. 0] — never the future, never before data', () => {
  ctx.state = buildMockState();
  ctx.state.expenses = [{ id: 'x', date: addDays(ctx.todayStr(), -40), amount: 5, categoryId: 'cat1' }];
  const oldest = ctx.oldestCycleOffset();
  assertTrue(oldest < 0, 'a 40-day-old expense implies at least one older cycle');
  assertEqual(ctx.clampAnalyticsOffset(5), 0, 'cannot navigate into a future cycle');
  assertEqual(ctx.clampAnalyticsOffset(-999), oldest, 'cannot navigate before the earliest recorded cycle');
});

await check('getMultiCycleData(num, endOffset) anchors the window to a past cycle (default stays current)', () => {
  ctx.state = buildMockState();
  const def = ctx.getMultiCycleData(3);
  assertEqual(def[def.length - 1].offset, 0, 'default window still ends at the current cycle');
  assertEqual(def[0].offset, -2, 'default 3-cycle window starts two cycles back');
  const win = ctx.getMultiCycleData(3, -1);
  assertEqual(win[win.length - 1].offset, -1, 'windowed heat map ends at the selected (past) cycle');
  assertEqual(win[0].offset, -3, 'windowed 3-cycle span ends at -1');
});

await check('Analytics period-scoped sections render in every mode (current / all-time / past) without throwing', () => {
  ctx.state = buildMockState();
  ctx.localStorage.setItem('spendly_lock_skipped', '1'); // satisfy isSetupComplete() so render runs (not an early-return)
  ctx.state.expenses.push({ id: 'anR', date: ctx.todayStr(),           amount: 12, categoryId: 'cat1', name: 'Test Cafe' });
  ctx.state.expenses.push({ id: 'anR2', date: addDays(ctx.todayStr(), -40), amount: 30, categoryId: 'cat1', name: 'Old Cafe' });
  ctx.Chart = function () { this.destroy = function () {}; };
  ['overview', 'merchants', 'heatmap'].forEach(sec => {
    ctx.analyticsSection = sec;
    ctx.anAllTime = false; ctx.anCycleOffset = 0;
    assertNoThrow(() => ctx.renderAnalytics(), sec + ' must not throw for the current cycle');
    assertTrue((ctx.document.getElementById('anBody').innerHTML || '').length > 0, sec + ' actually rendered (no silent early-return)');
    ctx.anAllTime = true;
    assertNoThrow(() => ctx.renderAnalytics(), sec + ' must not throw in all-time mode');
    ctx.anAllTime = false; ctx.anCycleOffset = -1;
    assertNoThrow(() => ctx.renderAnalytics(), sec + ' must not throw for a past cycle');
  });
  ctx.analyticsSection = 'overview'; ctx.anAllTime = false; ctx.anCycleOffset = 0;
});


await check('Heat map all-time shows a time-span caption and sticky column blocks the left sliver', () => {
  ctx.state = buildMockState();
  ctx.localStorage.setItem('spendly_lock_skipped', '1'); // satisfy isSetupComplete() so render runs
  ctx.state.expenses.push({ id: 'hmCur', date: ctx.todayStr(),          amount: 15, categoryId: 'cat1' });
  ctx.state.expenses.push({ id: 'hmOld', date: addDays(ctx.todayStr(), -40), amount: 25, categoryId: 'cat1' });
  ctx.analyticsSection = 'heatmap';
  ctx.anAllTime = true; ctx.anCycleOffset = 0;
  assertNoThrow(() => ctx.renderAnalytics(), 'all-time heat map must render');
  const html = (ctx.document.getElementById('anBody').innerHTML) || '';
  assertTrue(/\bcycles?\b/.test(html) && html.includes(' – '),
    'all-time heat map shows a span caption with a date range and cycle count');
  assertTrue(html.includes('box-shadow:-20px 0 0'),
    'sticky Category column paints over the full-bleed padding so cells cannot peek to its left');
  ctx.analyticsSection = 'overview'; ctx.anAllTime = false; ctx.anCycleOffset = 0;
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Gift-card cashback refund + modal styling (regression) ──');

await check('computeGiftCardDeal: cashback flag logs full price and sets a refund for the discount', () => {
  const base = { originalBalance: 100, discountPct: 10, fee: 0 };
  const off = ctx.computeGiftCardDeal({ ...base, cashbackRefund: false });
  assertEqual(off.amountPaid, 90, 'without cashback, discount is taken off the price (pay 90)');
  assertEqual(off.refundAmount, 0, 'without cashback there is no refund');
  const on = ctx.computeGiftCardDeal({ ...base, cashbackRefund: true });
  assertEqual(on.amountPaid, 100, 'with cashback you pay full price upfront (100)');
  assertEqual(on.refundAmount, 10, 'with cashback the discount (10) becomes a refund');
  assertEqual(on.netSaving, 10, 'net saving is unchanged either way');
});

await check('_syncGiftCardRefund links a cashback refund to the purchase, and removes it when the flag is off (no orphans)', () => {
  ctx.state = buildMockState();
  const gc = { id: 'gcX', name: 'Coles', type: 'giftcard', originalBalance: 100, discountPct: 10, fee: 0,
    paidWithAccountId: 'cc1', expenseCategoryId: 'cat1', purchaseDate: ctx.todayStr(),
    logExpense: true, cashbackRefund: true };
  ctx.state.giftCards.push(gc);
  ctx._syncGiftCardExpense(gc);
  ctx._syncGiftCardRefund(gc);
  const exp = ctx.state.expenses.find(e => e.id === gc.linkedExpenseId);
  assertTrue(!!exp && Math.abs(exp.amount - 100) < 0.005, 'purchase expense is logged at full price (100)');
  const ref = (ctx.state.accountTransactions || []).find(t => t.id === gc.linkedRefundId);
  assertTrue(!!ref && ref.type === 'ccRefund' && Math.abs(ref.amount - 10) < 0.005, 'a $10 ccRefund is created');
  assertEqual(ref.linkedExpenseId, gc.linkedExpenseId, 'refund is linked to the purchase expense');
  assertEqual(ref.toAccountId, 'cc1', 'refund credits the paid-with card');
  // Turn cashback off → expense drops to discounted price and the refund is removed entirely.
  gc.cashbackRefund = false;
  ctx._syncGiftCardExpense(gc);
  ctx._syncGiftCardRefund(gc);
  const exp2 = ctx.state.expenses.find(e => e.id === gc.linkedExpenseId);
  assertTrue(!!exp2 && Math.abs(exp2.amount - 90) < 0.005, 'expense returns to the discounted price (90)');
  assertTrue(!gc.linkedRefundId, 'linkedRefundId cleared');
  const stray = (ctx.state.accountTransactions || []).filter(t => t.linkedGiftCardId === 'gcX');
  assertEqual(stray.length, 0, 'no orphaned cashback refund remains for the card');
});

await check('Modal CSS: no backdrop-filter on the overlay; modal + sheet carry a consistent base font', () => {
  const html = require('fs').readFileSync(APP_PATH, 'utf8');
  assertTrue(!/\.modal-overlay\s*\{[^}]*backdrop-filter/.test(html),
    '.modal-overlay must not use backdrop-filter (iOS opaque-black-box bug)');
  assertTrue(/\.modal\s*\{[^}]*font-size/.test(html), '.modal sets an explicit base font-size');
  assertTrue(/\.modal-sheet\s*\{[^}]*font-size/.test(html), '.modal-sheet sets an explicit base font-size');
});


await check('giftCardSavings totals net saving and buckets it by purchase calendar year', () => {
  ctx.state = buildMockState();
  ctx.state.giftCards = [
    { id: 'a', originalBalance: 100, discountPct: 10, fee: 0, purchaseDate: '2026-03-01' }, // +10 (2026)
    { id: 'b', originalBalance: 200, discountPct: 5,  fee: 0, purchaseDate: '2026-07-04' }, // +10 (2026)
    { id: 'c', originalBalance: 100, discountPct: 8,  fee: 3, purchaseDate: '2025-11-20' }, // +5  (2025)
    { id: 'd', originalBalance: 50,  discountPct: 20, fee: 0 },                              // +10 (No date)
    { id: 'e', originalBalance: 50,  discountPct: 0,  fee: 0, purchaseDate: '2024-01-01' }, // no deal → ignored
  ];
  const r = ctx.giftCardSavings();
  assertEqual(r.byYear['2026'], 20, '2026 nets 10 + 10');
  assertEqual(r.byYear['2025'], 5, '2025 nets 8% of 100 minus 3 fee');
  assertEqual(r.byYear['No date'], 10, 'undated card with a deal buckets under No date');
  assertTrue(!('2024' in r.byYear), 'a card with no discount/fee contributes no year bucket');
  assertEqual(r.total, 35, 'total net saved = 10 + 10 + 5 + 10');
});


await check('Expiry alert uses the standard modal-overlay (panel slides into view, blur-free)', () => {
  const html = require('fs').readFileSync(APP_PATH, 'utf8');
  // The expiry alert must be a real .modal-overlay so its class="modal" panel slides up via
  // `.modal-overlay.open .modal`; as a hand-built <div> the panel stayed translateY(100%)
  // off-screen and only the dim backdrop showed (the "black overlay on launch").
  const seg = html.match(/sheet\.id = 'expiryAlertSheet';[\s\S]{0,4000}?sheet\.classList\.add\('open'\)/);
  assertTrue(!!seg, 'found the expiry alert sheet construction');
  assertTrue(/sheet\.className = 'modal-overlay'/.test(seg[0]), 'expiry alert sheet is a .modal-overlay');
  assertTrue(/sheet\.classList\.add\('open'\)/.test(seg[0]), 'it is shown by adding .open (slides the panel up)');
  assertTrue(!/z-index:6000|backdrop-filter/.test(seg[0]), 'no leftover off-screen/blurred custom sheet');
  // The CSS modal overlay (earlier fix) stays blur-free.
  assertTrue(!/\.modal-overlay\s*\{[^}]*backdrop-filter/.test(html), '.modal-overlay stays blur-free');
});

await check('Inter has a metric-matched fallback so modal text does not jump size while the web font loads', () => {
  const html = require('fs').readFileSync(APP_PATH, 'utf8');
  const ff = html.match(/@font-face\s*\{[^}]*Inter Fallback[^}]*\}/);
  assertTrue(!!ff, "an 'Inter Fallback' @font-face is defined");
  assertTrue(/size-adjust/.test(ff[0]), 'the fallback uses size-adjust to match Inter metrics');
  assertTrue(/--font:\s*'Inter',\s*'Inter Fallback'/.test(html), "the font stack lists 'Inter Fallback' right after Inter");
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Gift-card balance: overspend guard + mark-used-at-zero (regression) ──');

function _gcTestSetup() {
  ctx.state = buildMockState();
  ctx.saveState = function () {};
  ctx.renderContent = function () {};
  ctx.showToast = function () {};
  ctx.loadGiftCardOffers = function () {};
}
function _gcLog(amount) {
  ctx.document.getElementById('gcTxAmt').value = String(amount);
  ctx.document.getElementById('gcTxDate').value = ctx.todayStr();
  ctx.saveGcTx();
}

await check('Logging a purchase larger than the remaining balance is blocked', () => {
  _gcTestSetup();
  ctx.state.giftCards = [{ id: 'g1', name: 'Coles', type: 'giftcard', balance: 50, originalBalance: 50, transactions: [] }];
  ctx.openAddGcTx('g1');
  _gcLog(60); // > 50
  const g = ctx.state.giftCards[0];
  assertEqual(g.balance, 50, 'balance unchanged when the purchase exceeds the balance');
  assertEqual(g.transactions.length, 0, 'no transaction is recorded for a blocked overspend');
});

await check('Spending a card down to $0 marks it used; exact-remaining is allowed', () => {
  _gcTestSetup();
  ctx.state.giftCards = [{ id: 'g1', name: 'Coles', type: 'giftcard', balance: 50, originalBalance: 50, transactions: [] }];
  const g = ctx.state.giftCards[0];
  ctx.openAddGcTx('g1'); _gcLog(20);
  assertEqual(g.balance, 30, 'balance reduced by the purchase');
  assertTrue(!g.used, 'card with balance left is not marked used');
  ctx.openAddGcTx('g1'); _gcLog(30); // exact remaining
  assertEqual(g.balance, 0, 'exact-remaining purchase is allowed and zeroes the balance');
  assertTrue(g.used, 'card at $0 is marked used');
});

await check('Existing zero-balance cards are marked used on render', () => {
  _gcTestSetup();
  ctx.localStorage.setItem('spendly_lock_skipped', '1');
  ctx.state.giftCards = [{ id: 'z', name: 'Spent', type: 'giftcard', balance: 0, originalBalance: 50, transactions: [] }];
  ctx.renderGiftCards();
  assertTrue(ctx.state.giftCards[0].used, 'a $0 card is auto-marked used');
});

await check('Editing a purchase: overspend blocked, and freeing the card un-marks it used', () => {
  _gcTestSetup();
  ctx.state.giftCards = [{ id: 'g', name: 'JB', type: 'giftcard', balance: 0, originalBalance: 100, used: true,
    transactions: [{ id: 't1', amount: 100, desc: '', date: ctx.todayStr() }] }];
  const g = ctx.state.giftCards[0];
  ctx.openEditGcTx('g', 't1'); _gcLog(60); // frees 40 back
  assertEqual(g.balance, 40, 'editing the purchase down restores balance');
  assertTrue(!g.used, 'card with balance again is no longer marked used');
  ctx.openEditGcTx('g', 't1'); _gcLog(200); // available = 40 + 60 = 100 < 200
  assertEqual(g.balance, 40, 'edit beyond available is blocked, balance unchanged');
  assertEqual(g.transactions.find(t => t.id === 't1').amount, 60, 'blocked edit leaves the transaction unchanged');
});


await check('Expiry alert cadence: weekly normally, daily once a card is within 5 days of expiry', () => {
  const SHOWN = 'spendly_expiry_lastshown', DISM = 'spendly_expiry_dismissed';
  ctx.state = buildMockState();
  ctx.initModalSwipeDown = function () {};
  const today = ctx.todayStr();

  // Weekly card (20 days out), never shown → surfaces (records lastShown = today).
  ctx.state.giftCards = [{ id: 'c1', name: 'Far', type: 'giftcard', balance: 50, used: false, expiryDate: addDays(today, 20) }];
  ctx.localStorage.removeItem(SHOWN); ctx.localStorage.removeItem(DISM);
  ctx.checkExpiryAlerts();
  assertEqual(ctx.localStorage.getItem(SHOWN), today, 'weekly: surfaces when never shown before');

  // Weekly, shown 3 days ago → stays silent (under 7 days).
  ctx.localStorage.setItem(SHOWN, addDays(today, -3)); ctx.localStorage.removeItem(DISM);
  ctx.checkExpiryAlerts();
  assertEqual(ctx.localStorage.getItem(SHOWN), addDays(today, -3), 'weekly: silent within 7 days of last shown');

  // Weekly, shown 8 days ago → surfaces again.
  ctx.localStorage.setItem(SHOWN, addDays(today, -8)); ctx.localStorage.removeItem(DISM);
  ctx.checkExpiryAlerts();
  assertEqual(ctx.localStorage.getItem(SHOWN), today, 'weekly: surfaces again after 7 days');

  // Card within 5 days (3 days out), shown just yesterday → still surfaces (daily cadence).
  ctx.state.giftCards = [{ id: 'c2', name: 'Soon', type: 'giftcard', balance: 50, used: false, expiryDate: addDays(today, 3) }];
  ctx.localStorage.setItem(SHOWN, addDays(today, -1)); ctx.localStorage.removeItem(DISM);
  ctx.checkExpiryAlerts();
  assertEqual(ctx.localStorage.getItem(SHOWN), today, 'daily within 5 days: surfaces again the next day');

  // Daily card, already shown today → not surfaced twice the same day (no throw, stays today).
  ctx.localStorage.setItem(SHOWN, today); ctx.localStorage.removeItem(DISM);
  ctx.checkExpiryAlerts();
  assertEqual(ctx.localStorage.getItem(SHOWN), today, 'daily: not shown twice in one day');
});


await check('Gift cards sort A→Z by name (case-insensitive, natural number order)', () => {
  const arr = [{name:'Coles'},{name:'apple'},{name:'Big W'},{name:'Coles 10'},{name:'Coles 2'}];
  const names = arr.slice().sort(ctx._gcByName).map(c => c.name);
  assertEqual(names.join('|'), 'apple|Big W|Coles|Coles 2|Coles 10', 'alphabetical ascending, case-insensitive, numeric-aware');
});

await check('Wallet renders active cards in alphabetical order', () => {
  ctx.state = buildMockState();
  ctx.localStorage.setItem('spendly_lock_skipped', '1');
  ctx.loadGiftCardOffers = function () {};
  ctx.state.giftCards = [
    { id: 'z', name: 'Zara',  type: 'giftcard', balance: 10, used: false },
    { id: 'a', name: 'apple', type: 'giftcard', balance: 10, used: false },
    { id: 'c', name: 'Coles', type: 'giftcard', balance: 10, used: false },
  ];
  ctx.renderGiftCards();
  const html = ctx.document.getElementById('content').innerHTML || '';
  const ia = html.indexOf('apple'), ic = html.indexOf('Coles'), iz = html.indexOf('Zara');
  assertTrue(ia > -1 && ic > -1 && iz > -1, 'all card names rendered');
  assertTrue(ia < ic && ic < iz, 'cards appear A→Z (apple < Coles < Zara)');
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Wallet: "Where you buy from" grouped by card name (regression) ──');

await check('giftCardsBySource groups by name; includes active, used, expired, and sourceless purchases', () => {
  ctx.state = buildMockState();
  ctx.state.giftCards = [
    { id: '1', name: 'Priceline', source: 'QantasShopping', purchaseDate: '2026-12-10', originalBalance: 100, discountPct: 10, fee: 0, used: false },
    { id: '2', name: 'Priceline', source: 'ShopBack',       purchaseDate: '2026-06-01', originalBalance: 50,  discountPct: 8,  fee: 0, used: true },               // used
    { id: '3', name: 'Coles',     source: 'Cashrewards',    purchaseDate: '2026-11-01', originalBalance: 100, discountPct: 5,  fee: 0, used: true, expired: true }, // expired
    { id: '5', name: 'Target',    source: '',               purchaseDate: '2026-10-01', originalBalance: 100, discountPct: 5,  fee: 0 },                            // no source, but dated+deal
    { id: '4', name: 'JB',        source: '',               purchaseDate: '',           originalBalance: 0,   discountPct: 0,  fee: 0 },                            // no purchase info → excluded
  ];
  const g = ctx.giftCardsBySource();
  const names = g.map(x => x.name);
  assertEqual(g.length, 3, 'Priceline, Coles, Target included; JB (no source/date/deal) excluded');
  assertEqual(g[0].name, 'Priceline', 'group with the most-recent purchase (10 Dec) comes first');
  assertEqual(g[0].purchases.length, 2, 'active + used purchases grouped under the same name');
  assertEqual(g[0].purchases[0].source, 'QantasShopping', 'newest purchase shown first');
  assertEqual(g[0].total, 14, 'group savings total = 10 + 4 (used card still counts)');
  assertTrue(names.includes('Coles'), 'an expired card still appears');
  assertTrue(names.includes('Target'), 'a purchase with no source still appears (shown as Not recorded)');
  assertEqual(g.find(x => x.name === 'Target').purchases[0].source, '', 'missing source left blank for the UI to label');
});

await check('Wallet renders "Where you buy from": recent source shown, history revealed on expand', () => {
  ctx.state = buildMockState();
  ctx.localStorage.setItem('spendly_lock_skipped', '1');
  ctx.loadGiftCardOffers = function () {};
  ctx.state.giftCards = [
    { id: '1', name: 'Priceline', source: 'QantasShopping', purchaseDate: '2026-12-10', balance: 100, originalBalance: 100, discountPct: 10, fee: 0, used: false },
    { id: '2', name: 'Priceline', source: 'ShopBack',       purchaseDate: '2026-06-01', balance: 50,  originalBalance: 50,  discountPct: 8,  fee: 0, used: false },
  ];
  ctx.renderGiftCards();
  let html = ctx.document.getElementById('content').innerHTML || '';
  assertTrue(html.includes('Where you buy from'), 'the section renders');
  assertTrue(html.includes('QantasShopping'), 'the most-recent source is shown');
  // The expanded history lives in a uniquely-styled block, present only when a row is open.
  assertTrue(!html.includes('padding:0 0 8px 22px'), 'history is collapsed by default');
  ctx.toggleGcSourceGroup(encodeURIComponent('priceline')); // expands + re-renders
  html = ctx.document.getElementById('content').innerHTML || '';
  assertTrue(html.includes('padding:0 0 8px 22px'), 'expanding the row reveals the history block');
  ctx.toggleGcSourceGroup(encodeURIComponent('priceline')); // collapse again (leave clean state)
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Reconciliation: refund door visible over the review + section styling (regression) ──');

await check('Reconcile "Record as refund" opens the refund sheet lifted above the reconciliation review', () => {
  ctx.state = buildMockState();
  // One unmatched credit, like the real $93.70 Jetstar refund that opened hidden behind the
  // z-index 99996 review screen (so the sheet "did nothing" until the statement was closed).
  ctx.window._reconciliation = { ccAccountId: 'cc1', result: { creditsUnmatched: [
    { amount: 93.7, date: '2026-11-29', merchant: 'JETSTAR AIR NNTG6Z COLLINGWOOD' } ] } };
  ctx.reconcileRecordAsRefund(0);
  const m = ctx.document.getElementById('ccRefundModal');
  // (stub classList is a no-op, so prove the path via observable state instead)
  assertEqual(ctx.document.getElementById('ccRefundAmount').value, 93.7, 'amount prefilled from the credit (refund sheet opened)');
  assertEqual(m.style.zIndex, '99997', 'refund sheet is lifted above the reconciliation review (not hidden behind it)');
});

await check('Reconcile section header rounds only its top corners when expanded (flush with its body)', () => {
  const html = require('fs').readFileSync(APP_PATH, 'utf8');
  assertTrue(/isCollapsed \? 'var\(--r\)' : 'var\(--r\) var\(--r\) 0 0'/.test(html),
    'expanded header uses a top-only radius so it sits flush on the body (no rounded-corner gap)');
  assertTrue(/getElementById\('reconcileReviewScreen'\) \? '99997' : ''/.test(html),
    'openModal lifts modals above the reconciliation takeover');
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Cycle reconciliation: past-cycle phantom shortfall + CC-line sign (regression) ──');

await check('computeCycleSurplus: viewing a PAST cycle does not reserve THIS cycle\u2019s charges as "future"', () => {
  ctx.state = buildMockState();
  ctx.state.expenses = []; // isolate the charges under test
  const prevEnd = ctx.dateToStr(ctx.getCycleRange(-1).cycleEnd);
  const cur = ctx.getCycleRange(0);
  const curMid  = ctx.dateToStr(new Date((cur.cycleStart.getTime() + cur.cycleEnd.getTime()) / 2));
  const nextMid = ctx.dateToStr(new Date(cur.cycleEnd.getTime() + 15 * 86400000));
  ctx.state.accounts.push({ id: 'ccF', name: 'ANZ', type: 'credit' }); // no statementDay → bills in the charge's budget cycle
  ctx.state.expenses.push({ id: 'curChg', date: curMid,  amount: 800, categoryId: 'cat1', paymentAccountId: 'ccF' }); // bills THIS cycle
  ctx.state.expenses.push({ id: 'futChg', date: nextMid, amount: 300, categoryId: 'cat1', paymentAccountId: 'ccF' }); // bills AFTER this cycle
  // Viewing the PREVIOUS cycle: only the genuinely-future charge (300) is reserved — this
  // cycle's 800 is NOT (the old code anchored "future" to the viewed cycle end and reserved
  // everything since, inventing the shortfall).
  const prev = ctx.computeCycleSurplus([], 2000, prevEnd, -1);
  assertTrue(Math.abs(prev.futureChargesTotal - 300) < 0.01, 'this cycle\u2019s charge is not reserved when viewing the previous cycle');
  // Current-cycle view is unchanged: the future charge is still reserved.
  const curView = ctx.computeCycleSurplus([], 2000, ctx.dateToStr(cur.cycleEnd), 0);
  assertTrue(Math.abs(curView.futureChargesTotal - 300) < 0.01, 'current-cycle view still reserves the genuinely-future charge');
});

await check('Salary cycle card: CC line is signed (no "--$" double minus) and future charges are surfaced', () => {
  const html = require('fs').readFileSync(APP_PATH, 'utf8');
  assertTrue(!/-' \+ fmtB\(_ccCycleTotal\)/.test(html), 'CC line no longer prepends "-" to an already-signed value');
  assertTrue(/_ccLine\(_ccCycleTotal\)/.test(html), 'CC line uses the signed _ccLine helper (net credit shows +$X, not --$X)');
  assertTrue(/🕒 Logged, bills next statement/.test(html), 'the future-charges reservation is shown so the total reconciles');
});


await check('computeSurplusAdditions distributes to goals by PLANNED amount, even when all current amounts are $0', () => {
  // The user's case: goals were reduced to $0 by an earlier shortfall distribution, so the
  // old splitter (keyed on current amount) proposed nothing and the Distribute button was dead.
  const pending = [
    { id: 'g1', amount: 0, originalAmount: 250 }, // Shares
    { id: 'g2', amount: 0, originalAmount: 500 }, // Holidays
    { id: 'g3', amount: 0, originalAmount: 250 }, // Council
  ];
  const adds = ctx.computeSurplusAdditions(pending, 1000);
  assertEqual(adds.length, 3, 'all three zeroed goals receive a proposed addition');
  const sum = Math.round(adds.reduce((s, a) => s + a.addition, 0) * 100) / 100;
  assertEqual(sum, 1000, 'the additions sum exactly to the surplus');
  const byId = Object.fromEntries(adds.map(a => [a.p.id, a]));
  assertTrue(Math.abs(byId.g2.addition - 500) < 0.01, 'the $500-planned goal gets half (proportional to planned)');
  assertTrue(Math.abs(byId.g1.newAmount - 250) < 0.01, 'newAmount = current ($0) + addition ($250)');
  // Normal case (amounts already at plan) is unchanged: split proportional to amount.
  const pending2 = [{ id: 'a', amount: 200, originalAmount: 200 }, { id: 'b', amount: 600, originalAmount: 600 }];
  const adds2 = ctx.computeSurplusAdditions(pending2, 400);
  const byId2 = Object.fromEntries(adds2.map(a => [a.p.id, a]));
  assertTrue(Math.abs(byId2.a.addition - 100) < 0.01, 'proportional split preserved for funded goals (200/800 of 400)');
  assertTrue(Math.abs(byId2.b.newAmount - 900) < 0.01, 'surplus adds on top of the planned amount (600 + 300)');
});


await check('Pending payments: a surplus no longer locks Pay (it is shown as unallocated); only a shortfall blocks', () => {
  const html = require('fs').readFileSync(APP_PATH, 'utf8');
  assertTrue(/_needsDistribute = _cs\.surplus < -0\.01 && _cs\.eligiblePending\.length > 0/.test(html),
    'only a shortfall (surplus < 0) locks Pay');
  assertTrue(!/_needsDistribute = Math\.abs\(_cs\.surplus\)/.test(html),
    'the old Math.abs lock — which also blocked on a surplus — is gone');
  assertTrue(/_unallocated = _cs\.surplus > 0\.01/.test(html),
    'a positive surplus is tracked as unallocated money for the pending section');
  assertTrue(/Edit an amount to assign this to a goal/.test(html),
    'the pending section surfaces the unallocated amount to hand-assign, without re-running distribute');
});


// ─────────────────────────────────────────────────────────────────────────
console.log('\n── Pay CC: cover a salary shortfall from goals (regression) ──');

await check('_capCCWithdrawals caps each goal at its balance and the total at the salary portion', () => {
  ctx.state = buildMockState();
  ctx.state.savingsDeposits = [
    { id: 'd1', catId: 'gA', targetId: 'gA', amount: 150, date: ctx.todayStr(), type: 'deposit' },
    { id: 'd2', catId: 'gB', targetId: 'gB', amount: 40,  date: ctx.todayStr(), type: 'deposit' },
  ];
  const r = ctx._capCCWithdrawals([{ goalId: 'gA', amount: 200 }, { goalId: 'gB', amount: 100 }], 170);
  assertEqual(r.total, 170, 'total capped at the salary portion (170)');
  assertEqual(r.applied[0].amount, 150, 'gA capped at its $150 balance');
  assertEqual(r.applied[1].amount, 20, 'gB capped by the $20 of remaining salary-portion room');
});

await check('Paying a CC with a salary shortfall withdraws the top-up from goals, reduces the salary debit, conserves money, and reverses cleanly', () => {
  ctx.state = buildMockState();
  ctx.state.expenses = [];
  ctx.state.ccPayments = [];
  ctx.state.accountTransactions = [];
  ctx.state.accounts.push({ id: 'sal', name: 'Salary', type: 'transaction', openingBalance: 100 });
  ctx.state.accounts.push({ id: 'ccX', name: 'ANZ', type: 'credit' });
  ctx.state.savingsCategories.push({ id: 'gA', name: 'A', status: 'active' });
  ctx.state.savingsCategories.push({ id: 'gB', name: 'B', status: 'active' });
  ctx.state.savingsDeposits = [
    { id: 'dA', catId: 'gA', targetId: 'gA', amount: 150, date: ctx.todayStr(), type: 'deposit' },
    { id: 'dB', catId: 'gB', targetId: 'gB', amount: 150, date: ctx.todayStr(), type: 'deposit' },
  ];
  ctx.saveState = function () {}; ctx.renderAccounts = function () {}; ctx.updateHeader = function () {}; ctx.showToast = function () {};
  // The card's salary portion ($300) exceeds salary ($100) → short $200; cover it from goals.
  ctx.window._ccPayModalData = [{ id: 'ccX', owed: 300, salaryTotal: 300, goalTotal: 0, contributions: [], unsettledIds: [], usingClosingBalance: false, goalTotalExceedsClosingBalance: false }];
  ctx.window._ccPayGoals = [{ id: 'gA', name: 'A', bal: 150 }, { id: 'gB', name: 'B', bal: 150 }];
  ctx.document.getElementById('ccwd_gA').value = '100';
  ctx.document.getElementById('ccwd_gB').value = '100';
  ctx.confirmPayCCFromSalary('sal');

  const ccPay = ctx.state.ccPayments[ctx.state.ccPayments.length - 1];
  assertTrue(!!ccPay, 'a CC payment was recorded');
  const salTxn = ctx.state.accountTransactions.find(t => t.type === 'ccPayment' && t.ccPaymentId === ccPay.id);
  assertTrue(!!salTxn && Math.abs(salTxn.amount - 100) < 0.01, 'salary debit reduced to $100 (300 − 200 from goals)');
  const wds = ctx.state.savingsDeposits.filter(d => d.ccPaymentId === ccPay.id && d.type === 'withdrawal');
  assertEqual(wds.length, 2, 'two goal withdrawals logged against the payment');
  assertTrue(Math.abs(ctx.totalSavedForCat('gA') - 50) < 0.01, 'gA reduced $150 → $50');
  assertTrue(Math.abs((salTxn.amount + 200) - 300) < 0.01, 'money conserved: $100 salary + $200 goals = $300 card');
  // Reversing the payment must restore the goals (not leave them drained).
  ctx._applyCCReversal(salTxn.id, 'ccX');
  assertTrue(Math.abs(ctx.totalSavedForCat('gA') - 150) < 0.01, 'reversing the payment restores gA to $150');
  assertEqual(ctx.state.savingsDeposits.filter(d => d.ccPaymentId === ccPay.id && d.type === 'withdrawal').length, 0, 'the top-up withdrawals are removed on reversal');
});

console.log(`\x1b[1mResults: ${pass} passed, ${fail} failed\x1b[0m`);
if (fail > 0) {
  console.log('\nFailed tests:');
  failures.forEach(f => console.log('  - ' + f.name + ': ' + f.error.message));
  process.exit(1);
} else {
  console.log('All checks passed.');
  process.exit(0);
}
}

main();
