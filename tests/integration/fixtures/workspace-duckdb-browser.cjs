const assert = require('node:assert/strict');
const {readFileSync, writeFileSync} = require('node:fs');
const os = require('node:os');
const {chromium} = require('playwright');

const [fixtureDirectory, output] = process.argv.slice(2);
const urls = JSON.parse(readFileSync(fixtureDirectory + '/urls.json', 'utf8'));
const fixture = JSON.parse(readFileSync(fixtureDirectory + '/fixture.json', 'utf8'));
const samples = Number(process.env.CHARTS_BENCH_SAMPLES || 3);

function matchesView(response, predicate) {
  if (!new URL(response.url()).pathname.endsWith('/dashboard_view')) return false;
  const request = response.request().postDataJSON();
  return response.ok() && predicate(request);
}

async function measure(page, action, visible) {
  const responses = [];
  const collect = response => {
    if (['xhr', 'fetch', 'document', 'script', 'stylesheet'].includes(response.request().resourceType())) {
      responses.push(response);
    }
  };
  page.on('response', collect);
  const start = performance.now();
  try {
    const results = await action();
    await visible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const elapsedMs = performance.now() - start;
    let bodyBytes = 0;
    let dataBytes = 0;
    for (const response of responses) {
      if (!response.ok()) continue;
      const bytes = (await response.body()).length;
      bodyBytes += bytes;
      if (['xhr', 'fetch'].includes(response.request().resourceType())) dataBytes += bytes;
    }
    return {
      elapsedMs,
      requests: responses.length,
      decodedResponseBytes: bodyBytes,
      dataResponseBytes: dataBytes,
      backendMs: await Promise.all([...new Set(results)].map(async response => {
        const result = await response.json();
        return result.computed?.totalDurationMs ?? result.computed?.durationMs ?? null;
      })),
    };
  } finally {
    page.off('response', collect);
  }
}

async function readComponent(page, id, predicate = () => true) {
  return page.waitForResponse(response => matchesView(response, args => args.componentIds?.includes(id) && predicate(args)));
}

async function sample(browser, url, reader) {
  const context = await browser.newContext({viewport: {width: 1600, height: 1200}});
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const detail = page.getByRole('table').first();
  try {
    const first = await measure(page, async () => {
      const wait = ['revenue', 'transactions', 'detail'].map(id => readComponent(page, id));
      await page.goto(url);
      return Promise.all(wait);
    }, () => detail.getByRole('cell', {name: '2026-01-01', exact: true}).first().waitFor());
    const month = page.getByRole('combobox', {name: /Month/}).first();
    await month.click();
    const february = page.getByRole('option', {name: '2026-02-01', exact: true});
    await february.waitFor();
    const switchMonth = await measure(page, async () => {
      const wait = ['revenue', 'transactions', 'detail'].map(id => readComponent(page, id, args =>
        args.filters?.some(filter => filter.field === 'month' && filter.values?.length === 1 && filter.values[0] === '2026-02-01')));
      await february.click();
      const january = page.getByRole('option', {name: '2026-01-01，已选', exact: true});
      if (await january.isVisible()) {
        await january.click();
        await page.keyboard.press('Escape');
      }
      return Promise.all(wait);
    }, () => detail.getByRole('cell', {name: '2026-02-01', exact: true}).first().waitFor());
    const amount = detail.getByRole('columnheader', {name: /amount/i});
    const sorted = await measure(page, async () => {
      const wait = readComponent(page, 'detail', args => args.tableStates?.detail?.sortCol === 'amount');
      await amount.getByRole('button').first().click();
      return [await wait];
    }, () => amount.locator('xpath=self::*[@aria-sort="ascending" or @aria-sort="descending"]').waitFor());
    const nextPage = await measure(page, async () => {
      const wait = readComponent(page, 'detail', args => args.tableStates?.detail?.page === 2);
      await page.getByRole('button', {name: '下一页', exact: true}).first().click();
      const response = await wait;
      const result = await response.json();
      assert.equal(result.computed.tables.detail.totalRows, fixture.counts[1]);
      assert.equal(result.computed.tables.detail.page, 2);
      return [response];
    }, () => page.getByText(/^第 2 \/ /).first().waitFor());
    if (reader) {
      const document = await (await context.request.get(new URL('document.json', url).href)).json();
      assert.equal(document.snapshot.datasets, undefined);
    }
    return {first, switchMonth, sorted, nextPage};
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({channel: 'chromium', headless: true});
  try {
    const result = {
      fixture,
      environment: {platform: os.platform(), arch: os.arch(), cpu: os.cpus()[0]?.model, memory: os.totalmem(), browser: browser.version()},
      cache: 'New browser context per sample, same server process between samples',
      author: [],
      reader: [],
    };
    for (let index = 0; index < samples; index++) {
      for (const side of ['author', 'reader']) {
        result[side].push(await sample(browser, urls[side], side === 'reader'));
        writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
      }
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
