const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const helium = 'https://helium.example/restock?accountId=fixture';
const inventory = 'https://inventory.example/:x:/r/Shared%2520Documents/book.xlsx?d=x&web=1&e=a%3Ab';
const business = 'https://seller.example/reports#/report?id=102%3ADetailSalesTrafficBySKU';
const download = 'https://inventory.example/:x:/r/Shared%2520Documents/book.xlsx?d=x&e=a%3Ab&download=1';

function page(outcomes) {
  let click;
  const links = [];
  const status = { textContent: '' };
  const opened = [];
  const elements = {
    openRestockSources: { addEventListener(event, action) { assert.equal(event, 'click'); click = action; } },
    sourceOpenStatus: status,
    sourceFallbacks: {
      append(link) { links.push(link); },
      replaceChildren() { links.length = 0; },
      get childElementCount() { return links.length; },
    },
  };
  const sources = {
    '#heliumCard .source-link': { href: helium },
    '#inventoryCard .source-link': { href: inventory },
    '#businessCard .source-link': { href: business },
  };
  const document = {
    getElementById: id => elements[id],
    querySelector: selector => sources[selector],
    createElement(tag) { assert.equal(tag, 'a'); return {}; },
  };
  const window = {
    open(url, target) {
      const attempt = { url, target };
      const outcome = outcomes[opened.length];
      opened.push(attempt);
      if (outcome === 'blocked') return null;
      const tab = {
        opener: window,
        location: { replace(href) {
          if (outcome === 'failed') throw new Error('navigation unavailable');
          attempt.href = href;
          attempt.opener = tab.opener;
        } },
        close() { attempt.closed = true; },
      };
      return tab;
    },
  };
  vm.runInNewContext(read('restock-sources.js'), { window, document, URL });
  return { click: () => click({ detail: 1 }), opened, links, status, sources };
}

test('the source button is a non-submit action and does nothing on page load', () => {
  const html = read('index.html');
  assert.match(html, /<button\b(?=[^>]*\bid="openRestockSources")(?=[^>]*\btype="button")[^>]*>開啟三個來源<\/button>/);
  assert.match(html, /<script src="restock-sources\.js"><\/script>/);
  const { opened, links, status } = page([]);
  assert.deepEqual(opened, []);
  assert.deepEqual(links, []);
  assert.equal(status.textContent, '');
});

test('one click opens both original report URLs and requests the workbook download', () => {
  const ui = page([]);
  ui.click();
  assert.deepEqual(ui.opened.map(tab => tab.href), [helium, download, business]);
  assert.ok(ui.opened.every(tab => tab.target === '_blank' && tab.opener === null));
  assert.equal(ui.sources['#inventoryCard .source-link'].href, inventory);
  assert.deepEqual(ui.links, []);
  assert.match(ui.status.textContent, /下載要求/);
});

test('blocked and failed tabs get individual fallbacks without duplicating successful ones', () => {
  const ui = page(['blocked', 'failed', 'ok']);
  ui.click();
  assert.equal(ui.opened[1].closed, true);
  assert.equal(ui.opened[2].href, business);
  assert.deepEqual(ui.links.map(link => link.href), [helium, download]);
  assert.ok(ui.links.every(link => link.target === '_blank' && link.rel === 'noopener noreferrer'));
  assert.match(ui.status.textContent, /逐一點選/);
  ui.click();
  assert.deepEqual(ui.links, []);
});
