// Loopback only. Same incident implementation and memory store as tests/e2e.js.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { createCore, memoryStore } = require('../../netlify/lib/incident-core.js');
const root = path.resolve(__dirname, '../..');
const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', wasm: 'application/wasm' };
async function start() {
  const api = createCore({store: memoryStore()});
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const r = await api.handle(req.method, url.pathname, req.headers, body, 'local');
      res.writeHead(r.status, r.headers);
      return res.end(r.body == null ? '' : JSON.stringify(r.body));
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const ext = file.split('.').pop();
    if (!/^(vendor\/)?[\w./-]+$/.test(file) || (!file.startsWith('vendor/') &&
        (file.includes('/') || !mime[ext] || file.startsWith('package'))) ||
        !fs.statSync(path.join(root, file), {throwIfNoEntry:false})?.isFile()) {
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, {'Content-Type':mime[ext] || 'application/octet-stream'});
    fs.createReadStream(path.join(root, file)).pipe(res);
  });
  const browser = await chromium.launch({executablePath:process.env.E2E_CHROMIUM,
    args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:1', '--proxy-bypass-list=127.0.0.1']});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseURL = 'http://127.0.0.1:' + server.address().port;
  async function device(width, events = {}, name = 'app') {
    const phone = width === 390;
    const context = await browser.newContext({baseURL, viewport:{width,height:phone ? 844 : 800},
      isMobile:phone, hasTouch:phone, locale:'en-GB', timezoneId:'Europe/London',
      permissions:['geolocation'], geolocation:{latitude:52.4,longitude:-1.9,accuracy:8}});
    const log = message => {
      const key = name + ' ' + message;
      events[key] = (events[key] || 0) + 1;
    };
    await context.route(url => !['data:', 'blob:'].includes(url.protocol) && url.origin !== baseURL,
      route => { log('external blocked'); return route.abort('blockedbyclient'); });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on('console', m => {
      if (m.type() === 'error') log('console: ' + clean(m.text()));
    });
    page.on('pageerror', e => log('exception: ' + clean(e.message)));
    const describe = req => {
      const url = new URL(req.url());
      const target = url.origin === baseURL ? url.pathname.replace(/(\/api\/incident)\/[^/]+/, '$1/[incident]') : '[external]';
      return req.method() + ' ' + target;
    };
    context.on('requestfailed', req => log(describe(req) + ' ' + clean(req.failure()?.errorText)));
    context.on('response', res => { if (res.status() >= 400) log(describe(res.request()) + ' HTTP ' + res.status()); });
    return page;
  }
  return {device, version:browser.version(), close:async () => { await browser.close(); server.close(); }};
}
function clean(value) {
  return String(value).replace(/\S+@\S+|https?:\/\/\S+|[\w-]{28,}/g, '[redacted]').slice(0,240);
}
module.exports = {start, clean};
