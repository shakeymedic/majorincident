// Run from the repository root: node tests/e2e-explore/run.cjs
// Optional: E2E_CHROMIUM=/path/to/chromium; pass journey names for a targeted run.
const {start, clean} = require('./local.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PNG} = require('pngjs');
const jsQR = require('jsqr');
const {spawnSync} = require('node:child_process');
const out = path.join(__dirname, 'evidence');
const action = name => 'button[onclick^="' + name + '("]:visible';
const click = async (p,s) => {
  try { await p.locator(s).first().click(); }
  catch { throw new Error('Could not click ' + s); }
};
const visible = (p,s) => p.locator(s).first().waitFor({state:'visible'});
const text = (p,s) => p.locator(s).innerText();
const ready = p => p.waitForFunction(() => !document.body.classList.contains('tap-wait'));
const home = async p => { await click(p, action('homeButton')); await visible(p,'#home-screen'); };
async function expand(p, selector) {
  if (!await p.locator(selector).evaluate(d => d.open)) await click(p, selector + ' > summary');
}
async function visit(p) {
  await p.goto('/index.html');
  await visible(p,'#intro-screen');
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
}
async function setup(p, name = 'Unit A', med = true) {
  await visit(p);
  await click(p,med ? '#btn-path-medical' : '#btn-path-nonmed');
  await p.fill('#intro-triager',name);
  await click(p,med ? '#btn-role-clinician' : '#btn-role-responder');
  await visible(p,'#home-screen');
}
async function answer(p, yes) {
  await visible(p,'#question-screen');
  await ready(p);
  await click(p, yes ? '.btn-yes' : '.btn-no');
  await ready(p);
}
async function triage(p, answers = [true], tool = '#btn-start-triage') {
  await click(p,tool);
  for (const yes of answers) await answer(p, yes);
  await visible(p,'#result-screen');
  return text(p,'#r-patient-id');
}
async function more(p,section) {
  await ready(p);
  if (!await p.isVisible('#patient-more.open')) await click(p,'#btn-patient-more');
  if (section) await expand(p,'#sec-' + section);
}
async function log(p) {
  if (!await p.isVisible('#home-screen')) await home(p);
  await click(p,'#home-screen ' + action('showLog'));
  await visible(p,'#log-screen');
}
async function download(p, selector) {
  const [file] = await Promise.all([p.waitForEvent('download'), click(p,selector)]);
  const bytes = fs.readFileSync(await file.path());
  assert(bytes.length > 10);
  await file.delete();
  return bytes;
}
// Stop at the print dialogue, sample the actual print CSS, then use Chromium's PDF renderer.
async function print(p, selector, capture) {
  await p.evaluate(() => { window.print = () => { window.printCalled = true; }; window.printCalled = false; });
  await click(p,selector);
  await p.waitForFunction(() => window.printCalled);
  await p.emulateMedia({media:'print'});
  if (capture) await capture();
  const pdf = await p.pdf({format:'A4', printBackground:true});
  assert(pdf.length > 1000);
  const result = spawnSync('pdftotext',['-raw','-','-'],{input:pdf, encoding:'utf8'});
  assert.equal(result.status,0,'pdftotext required');
  await p.emulateMedia({media:'screen'});
  return result.stdout;
}
async function readQR(p, host = '#qrcode') {
  await visible(p,host);
  const data = await p.locator(host+' canvas').evaluate(c=>c.toDataURL().split(',')[1]);
  const png = PNG.sync.read(Buffer.from(data,'base64'));
  const decoded = jsQR(new Uint8ClampedArray(png.data),png.width,png.height);
  assert(decoded,'QR image did not decode');
  return decoded.data;
}
async function paste(p, data) {
  await click(p,'#btn-scan-paste'); await p.fill('#paste-input',data); await click(p,action('submitPaste'));
}
const journeys = {
  async multipart({page,record}) {
    const a = await page(), b = await page();
    await Promise.all([setup(a),setup(b,'Unit B')]);
    await Promise.all([a.context().setOffline(true),b.context().setOffline(true)]);
    const one = await triage(a);
    const two = await triage(a,[true],action('nextPatient'));
    await home(a); await click(a,'#btn-home-handover'); await expand(a,'#all-preflight-more');
    await a.check('#transfer-include-audit'); await click(a,action('startAllPatientsQrTransfer'));
    await visible(a,'#all-transfer-modal');
    const total = Number((await text(a,'#all-transfer-progress')).match(/of (\d+)/)?.[1]);
    assert(total>1 && total<30); record('parts',total);
    await click(b,action('scanPatientQR'));
    for (let n=total;n>0;n--) {
      await click(a,action('allTransferPrevChunk'));
      await paste(b,await readQR(a,'#all-transfer-qrcode'));
      if (n===total) {
        await visible(b,'#scan-progress.show'); await b.reload();
        await click(b,action('scanPatientQR')); await visible(b,'#scan-progress.show');
        assert((await text(b,'#scan-progress-text')).includes('1 of '+total));
      }
    }
    await click(b,'#btn-bulk-accept'); const ack = await readQR(b);
    await click(a,'#btn-scan-tack'); await paste(a,ack); await visible(a,'#ack-success-modal');
    assert.match(await text(a,'#ack-success-title'),/Transfer confirmed/);
    await click(b,action('closeQR')); await log(b);
    const rows = await text(b,'#log-body'); assert(rows.includes(one)&&rows.includes(two));
    assert.equal(await b.locator('tr.clickable-row').count(),2);
  },
  async tag({page,record,shot}) {
    const p = await page(); await setup(p);
    const original = await triage(p); await more(p,'notes');
    await p.fill('#p-card-no','TAG482'); await p.locator('#p-card-no').blur();
    await shot(p,'tag-original'); await click(p,action('closePatientMore')); await home(p);
    await click(p,action('scanPatientQR')); await paste(p,'TAG482');
    await visible(p,'#result-screen'); assert.equal(await text(p,'#r-patient-id'),original);
    await ready(p); await home(p); await click(p,'#btn-modes');
    await p.selectOption('#set-id-mode','MANUAL'); await click(p,action('closeModesMenu'));
    await click(p,'#btn-start-triage'); await p.fill('#manual-id-input','TAG482');
    await click(p,action('submitManualId'));
    if (await p.isVisible('#confirm-modal')) { record('matched',true); return; }
    await answer(p,true); record('matched',await text(p,'#r-patient-id')===original);
    await log(p); await p.fill('#log-search','TAG482');
    record('rowsForTag',await p.locator('#log-body .clickable-row').count()); await shot(p,'tag-duplicate');
  },
  async tally({page,record,shot}) {
    const p = await page(); await setup(p);
    async function count() {
      await expand(p,'#home-more'); await click(p,action('showMethane')); await click(p,'#btn-tally');
    }
    await count(); await click(p,'button[onclick*=walking]'); await p.reload(); await count();
    assert.equal(await text(p,'#tally-walking'),'1'); await click(p,action('tallyUndo'));
    record('undo',await text(p,'#toast')); record('walking',await text(p,'#tally-walking'));
    await shot(p,'tally-undo'); await click(p,action('tallyToMethane'));
    record('inserted',await p.inputValue('#m-num')); await shot(p,'tally-inserted');
  },
  async linked({page,record}) {
    const p = await page(); await p.goto('/demo.html');
    await p.selectOption('#n-phones','1'); await p.selectOption('#auto','0');
    // A visible phone can still be joining when the demo is ended.
    const [joined] = await Promise.all([
      p.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/join'),{timeout:12000}),
      click(p,'#btn-start')
    ]);
    record('joinStatus',joined.status()); assert(joined.ok()); await joined.finished();
    await visible(p,'#stage.on');
    await p.frameLocator('#cmd-frame').locator('#dash').waitFor({state:'visible',timeout:10000});
    await p.frameLocator('#phones iframe').locator('#home-screen').waitFor({state:'visible',timeout:10000});
    await click(p,'#btn-links'); await visible(p,'#links'); await click(p,'#btn-back');
    await click(p,'#btn-end'); await click(p,'#btn-end'); await visible(p,'#setup');
  },
  async manual({page,record}) {
    const p = await page(); await setup(p,'Unit 7');
    await click(p,'#btn-modes'); await p.selectOption('#set-id-mode','MANUAL');
    await click(p,action('closeModesMenu')); await click(p,'#btn-start-triage');
    await p.fill('#manual-id-input','   '); await click(p,action('submitManualId'));
    await visible(p,'#manual-id-modal'); assert.match(await text(p,'#toast'),/enter an ID/);
    await p.fill('#manual-id-input','  t  1234  '); await click(p,action('submitManualId'));
    await answer(p,true); assert.equal(await text(p,'#r-patient-id'),'T 1234');
    await click(p,action('nextPatient')); await p.fill('#manual-id-input','T1234');
    await click(p,action('submitManualId')); await visible(p,'#confirm-modal');
    assert.match(await text(p,'#confirm-title'),/already exists/); await click(p,'#confirm-cancel');
    await click(p,action('closeManualId')); await log(p);
    assert.equal(await p.locator('#log-body tr.clickable-row').count(),1);
    await home(p); await click(p,'#btn-start-triage'); await p.fill('#manual-id-input','T 42');
    await click(p,action('submitManualId')); await answer(p,false); await p.reload();
    await visible(p,'#confirm-modal'); record('abandoned',await text(p,'#confirm-title')); await click(p,'#confirm-ok');
    await log(p); assert.equal(await p.locator('#log-body tr.clickable-row').count(),1);
  },
  async handover({page,record,shot}) {
    const a = await page(), b = await page();
    await Promise.all([setup(a),setup(b,'Unit B')]);
    await Promise.all([a.context().setOffline(true),b.context().setOffline(true)]);
    const id = await triage(a);
    await more(a,'notes'); await a.fill('#p-card-no','EX-483'); await a.fill('#p-allergies','Café £5');
    await click(a,action('closePatientMore')); await click(a,'#btn-handover');
    const qr = await readQR(a); await click(b,action('scanPatientQR')); await paste(b,qr);
    await visible(b,'#preview-modal'); assert((await text(b,'#preview-modal')).includes(id));
    await click(b,'#btn-accept-preview'); const ack = await readQR(b);
    await click(a,action('closeQR')); await click(a,action('scanAckFromFlow')); await paste(a,ack);
    await visible(a,'#ack-success-modal'); assert.match(await text(a,'#ack-success-title'),/Handover accepted/i);
    await click(a,action('closeAckSuccess')); await click(b,action('closeQR'));
    await log(b); await click(b,'.clickable-row'); await more(b,'notes');
    record('tagTransferred',await b.inputValue('#p-card-no')==='EX-483');
    assert.equal(await b.inputValue('#p-allergies'),'Café £5');
    await home(a); await log(a);
    await a.selectOption('#log-filter','__onscene');
    record('onSceneHeader',await text(a,'#count-p3'));
    record('onSceneRows',await a.locator('#log-body .clickable-row').count());
    await shot(a,'handed-over-filter');
    await a.reload(); await log(a);
    record('afterReload',await text(a,'#count-p3'));
    await a.selectOption('#log-filter','__onscene'); await shot(a,'handed-over-reloaded');
    await home(a); await click(a,'#btn-home-map');
    await visible(a,'#map-screen'); record('mapOnScene',await text(a,'#map-n-onscene'));
    await shot(a,'handed-over-map');
  },
  async file({page,record}) {
    const a = await page(), b = await page();
    await Promise.all([setup(a),setup(b,'Unit B')]);
    await Promise.all([a.context().setOffline(true),b.context().setOffline(true)]);
    const one = await triage(a);
    const two = await triage(a,[false,false,false,false],action('nextPatient'));
    await home(a); await click(a,'#btn-home-handover'); await expand(a,'#all-preflight-more');
    const data = await download(a,'#all-preflight-modal '+ action('exportAllPatientsFile'));
    await expand(b,'#home-more');
    async function upload(buffer) {
      const [chooser] = await Promise.all([b.waitForEvent('filechooser'),click(b,action('openAllTransferFilePicker'))]);
      await chooser.setFiles({name:'exercise.json',mimeType:'application/json',buffer});
    }
    await upload(Buffer.from('not a transfer')); await visible(b,'#confirm-modal');
    record('rejected',await text(b,'#confirm-title')); await click(b,'#confirm-ok');
    for (let i=0;i<2;i++) {
      await upload(data); await visible(b,'#bulk-receive-modal'); await click(b,'#btn-bulk-accept');
      await visible(b,'#qr-modal'); record('receipt'+i,(await text(b,'#qr-summary')).split('•').slice(0,2));
      await click(b,action('closeQR'));
    }
    await b.reload(); await log(b); const rows = await text(b,'#log-body');
    assert(rows.includes(one) && rows.includes(two));
    assert.equal(await b.locator('tr.clickable-row').count(),2);
  },
  async commander({page,record,shot}) {
    const a = await page(), b = await page(), c = await page();
    await Promise.all([visit(a),visit(b),c.goto('/commander.html')]);
    await click(c,'[data-act=signIn]'); await visible(c,'#signin-error');
    await click(a,'#btn-path-cmd'); await click(a,'#btn-role-commander'); await visible(a,'#confirm-modal');
    assert.match(await text(a,'#confirm-title'),/name or call sign/); await click(a,'#confirm-ok');
    await a.fill('#intro-triager','Control'); await click(a,'#btn-role-commander'); await visible(a,'#cmd-modal');
    await expand(a,'#cmd-other-pins');
    // Only ephemeral, locally generated exercise details. Never persist or print these.
    await click(b,'#btn-intro-join'); await click(b,'#join-go'); await visible(b,'#join-error');
    await b.fill('#join-code',await text(a,'#cmd-code')); await b.fill('#join-pin',await text(a,'#cmd-pin'));
    await b.fill('#join-name','Unit B'); await click(b,'#join-who [data-role=HCP]');
    await click(b,'#join-jobs [data-job="Triage at the scene"]'); await click(b,'#join-go');
    await click(b,'#joined-ok'); await visible(b,'#home-screen');
    await b.context().setOffline(true); const id = await triage(b);
    await more(b,'location'); await b.fill('#p-floor','Mezzanine'); await b.fill('#p-area','Bay 4');
    await click(b,action('closePatientMore')); await home(b);
    const upload = b.waitForResponse(r=>r.request().method()==='PUT' && r.url().endsWith('/records') && r.ok(),{timeout:12000});
    await b.context().setOffline(false); await upload;
    await c.fill('#in-code',await text(a,'#cmd-code')); await c.fill('#in-pin',await text(a,'#cmd-cmdpin'));
    await c.fill('#in-by','Control'); await click(c,'[data-act=signIn]'); await visible(c,'#tbl-find');
    await c.fill('#tbl-find',id); await visible(c,'#tbl tbody tr:has-text("Bay 4")');
    record('floorShown',(await text(c,'#tbl')).includes('Mezzanine'));
    await c.locator('#tbl-find').evaluate(n=>n.scrollIntoView({block:'center'}));
    await shot(c,'commander-row');
    await c.fill('#tbl-find','Mezzanine'); record('noFloorResult',(await text(c,'#tbl')).includes('No casualty matches'));
    await shot(c,'commander-search'); await c.fill('#tbl-find','');
    const csv = (await download(c,'[data-act=exportCsv]')).toString(); assert(csv.includes(id)&&csv.includes('Mezzanine'));
    const geo = JSON.parse((await download(c,'[data-arg=geojson]')).toString());
    record('features',geo.features.length);
    const pdf = await print(c,'#btn-print',async () => {
      record('printScreenID',(await text(c,'#print-view')).includes(id));
    });
    record('summaryID',pdf.replace(/\s/g,'').includes(id));
    record('summaryFields',['commander summary','Bay 4','Mezzanine',...id.split('-')].map(x=>pdf.includes(x)));
    await click(c,'#btn-wall'); await click(c,'#btn-signout'); await click(c,'#ask-ok'); await visible(c,'#signin');
    await c.reload(); await visible(c,'#signin');
  },
  async demo({page,record}) {
    const p = await page(); await visit(p); await click(p,'#btn-demo'); await visible(p,'#demo-bar');
    for (const target of ['#question-screen','#result-screen','#qr-modal','#map-screen','#dash']) {
      await click(p,'#demo-bar-next'); await visible(p,target);
    }
    await visible(p,'#tbl tbody tr'); record('demoTablePopulated',!!(await text(p,'#tbl tbody')));
    await click(p,'#btn-start-page'); await visible(p,'#demo-bar');
  },
  async reference({page}) {
    const p = await page(); await setup(p); await p.context().setOffline(true);
    for (const target of ['privacy','accessibility','quick-reference']) {
      const r = await p.goto('/'+target+'.html'); assert(r.ok() && r.fromServiceWorker());
      await visible(p,'h1');
    }
    const pdf = await print(p,'button.print'); assert(pdf.includes('TST')&&pdf.includes('MITT'));
    await p.goBack(); assert(p.url().endsWith('accessibility.html'));
  },
  async first({page, record}) {
    const p = await page();
    await visit(p);
    await click(p,'#btn-path-medical'); await click(p,'#btn-intro-back');
    await click(p,'#btn-path-nonmed'); await click(p,'#btn-role-responder');
    await visible(p,'#home-screen');
    assert(!await p.isVisible('#btn-mitt'));
    await click(p,'#btn-modes');
    await click(p,action('toggleNightMode'));
    const mode = await p.locator('body').getAttribute('class');
    await p.goBack(); await p.waitForSelector('#modes-modal',{state:'hidden'});
    await p.reload(); await visible(p,'#home-screen');
    record('classesAfterReload', [mode,await p.locator('body').getAttribute('class')]);
    await click(p,'#btn-start-triage');
    const step = () => p.getAttribute('#question-screen','data-step-id');
    const first = await step();
    await answer(p,false); assert.notEqual(await step(),first);
    await p.goBack(); await p.waitForFunction(x => document.querySelector('#question-screen').dataset.stepId === x, first);
    await p.goBack(); await click(p,'#confirm-cancel'); await visible(p,'#question-screen');
    await click(p,action('confirmCancelCase')); await click(p,'#confirm-ok');
    await visible(p,'#home-screen');
    await click(p,action('scanPatientQR')); await click(p,'#btn-scan-paste');
    await click(p,action('submitPaste')); await visible(p,'#paste-modal');
    await p.goBack(); await visible(p,'#scanner-modal'); await p.goBack(); await visible(p,'#home-screen');
    await log(p); assert.match(await text(p,'#log-body'),/No casualties yet/);
  },
  async cases({page,record}) {
    const p = await page(); await setup(p);
    const id = await triage(p);
    await click(p,'#btn-change-answer');
    await answer(p,false); await answer(p,true);
    assert.equal(await text(p,'#r-patient-id'),id);
    await click(p,'#btn-reassess'); await click(p,'#reassess-usual button:has-text("Unchanged")');
    await more(p,'interventions'); await click(p,'[data-type="Oxygen"]');
    await expand(p,'#sec-notes'); await p.fill('#p-allergies','Café £5');
    await p.fill('#p-notes','Line one, "test"\nLine two'); await click(p,action('closePatientMore'));
    await click(p,'#btn-mitt-now'); await answer(p,false); await answer(p,true);
    await click(p,'#confirm-ok'); await visible(p,'#result-screen'); await ready(p);
    assert.equal(await text(p,'#r-patient-id'),id);
    await more(p,'notes'); assert.equal(await p.inputValue('#p-allergies'),'Café £5');
    assert.equal(await p.inputValue('#p-notes'),'Line one, "test"\nLine two');
    await click(p,action('openBodyMap')); await p.selectOption('#bodymap-label','Burn');
    await click(p,'#bodymap'); await visible(p,'#bodymap-marks circle');
    await click(p,action('undoLastInjury')); assert.equal(await p.locator('#bodymap-marks circle').count(),0);
    await click(p,action('closeBodyMap')); await click(p,'#btn-history'); await visible(p,'#timeline-modal');
    record('historyOxygen', (await text(p,'#timeline-modal')).includes('Oxygen'));
    await p.goBack(); await click(p, action('closePatientMore'));
    await log(p); assert.equal(await p.locator('#log-body .clickable-row').count(),1);
    await expand(p,'#log-exports');
    await click(p,action('showAuditVerification')); await visible(p,'#confirm-modal');
    record('audit', await text(p,'#confirm-title')); await click(p,'#confirm-ok');
    assert((await download(p,'button[onclick*=AUDIT]')).toString().includes('Oxygen'));
    const archive = JSON.parse((await download(p,action('downloadArchive'))).toString().replace(/^\uFEFF/,''));
    assert(JSON.stringify(archive).includes(id));
  },
  async location({page,shot,record}) {
    const p = await page(); await setup(p);
    const id = await triage(p); await more(p,'notes');
    await p.fill('#p-card-no','BLUE-482'); await p.fill('#p-demos','Adult');
    await expand(p,'#sec-location');
    await p.fill('#p-sector','East'); await p.fill('#p-floor','Mezzanine');
    await p.fill('#p-area','Bay 4'); await p.locator('#p-area').blur();
    await click(p,action('closePatientMore')); await log(p);
    for (const q of ['BLUE-482','East','Bay 4']) {
      await p.fill('#log-search',q); assert((await text(p,'#log-body')).includes(id));
    }
    await p.fill('#log-search',''); assert.match(await text(p,'#log-body'),/Mezzanine/);
    await shot(p,'floor-row');
    await p.fill('#log-search','Mezzanine'); record('floorMatches',await p.locator('.clickable-row').count());
    await shot(p,'floor-search'); await p.fill('#log-search','');
    await expand(p,'#log-exports');
    const csv = (await download(p,'button[onclick*=SNAPSHOT]')).toString();
    assert(csv.includes(id) && csv.includes('Mezzanine'));
    record('registerHasTag',csv.includes('BLUE-482'));
    // Plain text of the downloaded register, not an app screen.
    const raw = await p.context().newPage();
    await raw.setContent('<pre style="white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.45 monospace"></pre>');
    await raw.locator('pre').evaluate((el, value) => el.textContent = value, csv);
    await shot(raw,'register',true); await raw.close();
    const rendered = await print(p,'#btn-print-log',() => shot(p,'place-print',true));
    record('printedFields',['East','Mezzanine','Bay 4','BLUE-482'].map(s=>rendered.includes(s)));
    await click(p,'.clickable-row'); await more(p,'category');
    const label = await print(p,action('printPatientLabel'));
    record('labelHasID',label.includes(id));
  },
  async offline({page,record,shot}) {
    const p = await page(); await setup(p);
    await p.context().setOffline(true);
    await p.reload(); await visible(p,'#home-screen');
    assert.equal(await p.evaluate(()=>navigator.onLine),false);
    const id = await triage(p,[false,true],'#btn-mitt'); await more(p,'notes');
    await p.fill('#p-notes','Offline note'); await expand(p,'#sec-location');
    await p.fill('#p-landmark','West gate'); await p.fill('#p-area','Platform 8');
    await p.locator('#p-area').evaluate(n=>n.scrollIntoView({block:'center'}));
    await shot(p,'area-typed'); await p.reload(); await log(p);
    assert((await text(p,'#log-body')).includes(id));
    await click(p,'.clickable-row'); await more(p,'location');
    await p.locator('#p-area').scrollIntoViewIfNeeded();
    record('areaAfterReload',await p.inputValue('#p-area')); await shot(p,'area-reload');
    assert.equal(await p.inputValue('#p-landmark'),'West gate');
    await expand(p,'#sec-notes'); assert.equal(await p.inputValue('#p-notes'),'Offline note');
    await click(p,action('closePatientMore')); await home(p);
    await click(p,'#btn-home-map'); await visible(p,'#map-screen'); await click(p,'#map-chip-all');
    await visible(p,'#map-list-sec'); assert((await text(p,'#map-list-sec')).includes(id));
    await p.goBack(); await visible(p,'#home-screen'); await p.context().setOffline(false);
    await p.reload(); await log(p); assert((await text(p,'#log-body')).includes(id));
  },
  async move({page,shot,record}) {
    const p = await page(); await setup(p); await triage(p); await more(p,'location');
    await p.fill('#p-loc-lat','999'); await p.locator('#p-loc-lat').blur();
    record('warning',await text(p,'#toast')); await shot(p,'invalid-coordinate');
    await expand(p,'#sec-location-moves'); await click(p,'button:has-text("Moved to sector/area")');
    record('moveToast',await text(p,'#toast')); record('latitude',await p.inputValue('#p-loc-lat'));
    await shot(p,'invalid-move');
    await click(p,action('closePatientMore')); await log(p); await expand(p,'#log-exports');
    const audit = (await download(p,'button[onclick*=AUDIT]')).toString();
    record('confirmationLogged',audit.split('\n').some(l=>l.includes('LOCATION_CONFIRMED')&&l.includes('Moved to sector/area')));
  },
  async void({page,shot,record}) {
    const p = await page(); await setup(p); const id = await triage(p);
    await more(p,'transport'); await p.fill('#p-evac-dest','Exercise Hospital');
    await p.fill('#p-evac-vehicle','Van 2'); await click(p,'#btn-evac');
    await more(p,'category'); await click(p,'#btn-void'); await click(p,'#confirm-ok');
    await visible(p,'#log-void-note:visible, #result-screen:visible'); await log(p);
    await visible(p,'#log-void-note'); record('logTotals', await text(p,'#evac-summary')); await shot(p,'void-log');
    await expand(p,'#log-exports');
    const rendered = await print(p,'#btn-print-log',async () => {
      record('printTotals',await text(p,'#print-area p:last-of-type')); await shot(p,'void-print',true);
    });
    record('voidPdfEvac',/Evacuated\s+1/.test(rendered));
    await click(p,'#log-void-note'); assert((await text(p,'#log-body')).includes(id));
  },
  async methane({page,record}) {
    const p = await page(); await setup(p); await triage(p); await home(p);
    async function editor() { await expand(p,'#home-more'); await click(p,action('showMethane')); }
    await editor(); await click(p,action('showMethaneHistory'));
    assert.match(await text(p,'#methane-history-list'),/No saved/);
    await click(p,action('showMethane')); await p.fill('#m-loc','Site A, "West"');
    await p.fill('#m-type','Exercise'); await click(p,action('autoFillCasualties'));
    assert.match(await p.inputValue('#m-num'),/Total: 1/);
    await click(p,action('saveMethane')); await editor(); await p.fill('#m-haz','Café, £');
    await p.reload(); await editor(); record('draft',await p.inputValue('#m-haz'));
    await click(p,'#btn-tally'); await click(p,'button[onclick*=walking]'); await click(p,action('tallyUndo'));
    assert.equal(await text(p,'#tally-walking'),'0');
    await click(p,action('saveMethane')); await editor(); await click(p,action('showMethaneHistory'));
    assert.match(await text(p,'#methane-history-list'),/Version 2/);
    assert((await download(p,action('downloadMethaneCSV'))).toString().includes('Café'));
  }
};

async function run() {
  fs.mkdirSync(out,{recursive:true});
  const server = await start();
  const names = process.argv.slice(2);
  const results = {chromium:server.version, runs:[]};
  const full = !names.length;
  try {
    for (const repeat of [1,2]) {
      for (const [journey,fn] of Object.entries(journeys)) {
        if (!full && !names.includes(journey)) continue;
        await Promise.all([390,1280].map(async width => {
          const row = {journey,width,repeat,observations:{},events:{}};
          const pages = [];
          const page = async () => {const p = await server.device(width,row.events,'device'+(pages.length+1));pages.push(p);return p;};
          const shot = async (p,tag,fullPage=false) => {
            const file = tag+'-'+width+'-'+repeat+'.png';
            await p.screenshot({path:path.join(out,file),fullPage,animations:'disabled',
              mask:[p.locator('#in-code:visible,#in-pin:visible,#people-modal:visible,body:has(#dash) header:visible')]});
          };
          const record = (key,value) => {row.observations[key] = value;};
          try { await fn({page,shot,record,width}); row.completed = true; }
          catch (e) {
            row.completed = false; process.exitCode = 1;
            const line = e.stack.split('\n').find(s=>s.includes('run.cjs:'));
            console.log(journey,width,repeat,clean(e.message.split('\n')[0]),line?.trim(),
              await Promise.all(pages.map(p=>p.locator('.screen.active,.modal-overlay:visible,#patient-more.open,#dash:visible,#signin:visible').evaluateAll(els=>els.map(e=>e.id)).catch(()=>[]))));
          } finally {
            await Promise.all(pages.map(p=>p.context().close()));
            results.runs.push(row);
            console.log(journey,width,repeat,row.completed,JSON.stringify(row.observations),Object.keys(row.events).length);
          }
        }));
      }
    }
  } finally { await server.close(); }
  if (!process.exitCode && results.runs.length) {
    const file = full ? 'runs.json' : 'recheck.json';
    fs.writeFileSync(path.join(out,file),JSON.stringify(results,null,2)+'\n');
  }
}
run().catch(e=>{ console.error(clean(e.message)); process.exitCode=1; });
