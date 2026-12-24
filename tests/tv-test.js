// Run from repo root: node tests/tv-test.js  (mocks search, checks D-pad nav + queue)
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith('file:')) return r.continue();
    if (u.includes('instances.json')) return r.fulfill({ json: [['bad.test', { type: 'https', api: true, cors: true }], ['inv.test', { type: 'https', api: true, cors: true }]], headers: { 'access-control-allow-origin': '*' } });
    if (u.includes('bad.test')) return r.fulfill({ status: 500, body: 'down' });
    if (u.includes('inv.test/api/v1/search')) return r.fulfill({ json: Array.from({ length: 8 }, (_, i) => ({ type: 'video', videoId: 'abcdefghij' + i, title: 'Song ' + i + ' karaoke' })), headers: { 'access-control-allow-origin': '*' } });
    return r.fulfill({ body: '' }); // block YT / peerjs / images
  });
  await p.goto('file://' + process.cwd() + '/index.html');
  await p.waitForSelector('.card');
  console.log('cards', await p.locator('.card').count());
  for (const k of ['ArrowDown', 'ArrowDown']) await p.keyboard.press(k);
  console.log('focus after 2x down:', await p.evaluate(() => document.activeElement.className + ' ' + document.activeElement.textContent.slice(0, 20)));
  await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
  console.log('player class:', await p.evaluate(() => document.querySelector('#player').className), 'now:', await p.evaluate(() => now && now.title));
  await p.evaluate(() => tvBack());
  console.log('after back:', await p.evaluate(() => document.querySelector('#player').className));
  await p.locator('.card').nth(2).click(); await p.locator('.card').nth(3).click();
  console.log('queue len:', await p.evaluate(() => queue.length), '| up next bar has text:', await p.evaluate(() => /Up next/.test(document.querySelector('#bar').textContent)));
  await p.evaluate(() => next());
  console.log('after skip now:', await p.evaluate(() => now.title));
  console.log('errors:', errs);
  await b.close();
})();
