// Lightweight tests for lib.js — runs under plain Node (no test framework).
// Usage: node tests/lib.test.js
const assert = require('assert');
const lib = require('../lib.js');

let passed = 0, failed = 0;
function test(name, fn) {
    try { fn(); console.log('  ✓ ' + name); passed++; }
    catch (e) { console.error('  ✗ ' + name); console.error('    ' + (e && e.stack ? e.stack : e)); failed++; }
}
function group(name, fn) { console.log('\n' + name); fn(); }

group('escapeHTML', () => {
    test('escapes basic XSS payloads', () => {
        assert.strictEqual(lib.escapeHTML('<img src=x onerror=alert(1)>'),
            '&lt;img src=x onerror=alert(1)&gt;');
        assert.strictEqual(lib.escapeHTML(`"'&<>`), '&quot;&#39;&amp;&lt;&gt;');
    });
    test('handles null/undefined safely', () => {
        assert.strictEqual(lib.escapeHTML(null), '');
        assert.strictEqual(lib.escapeHTML(undefined), '');
    });
});

group('debriefTimings (v0.16.0)', () => {
    const T = 1760000000000, min = 60000;
    const recs = [
        { uid: 'a', id: 'A', category: 'P2', tool: 'TST', createdAt: T, triageHistory: [{ ts: T, tool: 'TST', category: 'P1' }, { ts: T + 12 * min, tool: 'MITT', category: 'P2' }], evacuated: true, evacAt: T + 40 * min, ccsAt: T + 20 * min },
        { uid: 'b', id: 'B', category: 'P1', tool: 'MITT', createdAt: T + 3 * min, triageHistory: [{ ts: T + 3 * min, tool: 'MITT', category: 'P1' }], evacuated: true, evacAt: T + 25 * min },
        { uid: 'c', id: 'C', category: 'P3', tool: 'TST', createdAt: T + 8 * min, triageHistory: [{ ts: T + 8 * min, tool: 'TST', category: 'P3' }] },
        { uid: 'd', id: 'D', category: 'DEAD', tool: 'MITT', createdAt: T + 9 * min },
    ];
    const byKey = (t) => { const o = {}; t.rows.forEach(r => { o[r.key] = r; }); return o; };
    test('works out the key times in minutes from the first record', () => {
        const t = lib.debriefTimings(recs);
        const k = byKey(t);
        assert.strictEqual(t.count, 4);
        assert.strictEqual(k.first.mins, 0);
        assert.strictEqual(k.firstP1.mins, 0);          // A was P1 on TST before MITT downgraded it
        assert.strictEqual(k.lastTriaged.mins, 9);
        assert.strictEqual(k.firstCcs.mins, 20);
        assert.strictEqual(k.firstEvac.mins, 25);
    });
    test('"everyone sorted with MITT" and "last left the scene" stay open while anyone is outstanding; Dead is ignored', () => {
        const k = byKey(lib.debriefTimings(recs));
        assert.strictEqual(k.mittAll.at, null);
        assert.match(k.mittAll.note, /1 casualty has had TST only/);
        assert.strictEqual(k.lastEvac.at, null);
        assert.match(k.lastEvac.note, /1 living casualty still on scene/);
        const done = recs.map(r => r.id === 'C' ? Object.assign({}, r, { tool: 'MITT', triageHistory: r.triageHistory.concat([{ ts: T + 30 * min, tool: 'MITT', category: 'P3' }]), evacuated: true, evacAt: T + 55 * min }) : r);
        const k2 = byKey(lib.debriefTimings(done));
        assert.strictEqual(k2.mittAll.mins, 30);
        assert.strictEqual(k2.lastEvac.mins, 55);
    });
    test('median P1 scene time uses evacuated P1s only', () => {
        const t = lib.debriefTimings(recs);
        assert.strictEqual(t.p1SceneCount, 1);
        assert.strictEqual(t.p1SceneMedianMins, 22);
    });
    test('an empty incident gives no rows and does not throw', () => {
        assert.deepStrictEqual(lib.debriefTimings([]).rows, []);
        assert.deepStrictEqual(lib.debriefTimings(null).rows, []);
    });
});

group('normaliseMapMarks and roughCountText (v0.16.0)', () => {
    test('keeps known types with valid coordinates, gives cordons a clamped radius and drops the rest', () => {
        const out = lib.normaliseMapMarks([{ type: 'outer', lat: 52.4, lng: -1.9 }, { type: 'inner', lat: 52.4, lng: -1.9, radius: 1 }, { type: 'rvp', lat: '52.41', lng: '-1.91', label: '<b>Gate</b>' }, { type: 'bogus', lat: 1, lng: 1 }, { type: 'fcp', lat: 91, lng: 0 }, null, 'x']);
        assert.deepStrictEqual(out.map(m => m.type), ['outer', 'inner', 'rvp']);
        assert.strictEqual(out[0].radius, 400);
        assert.strictEqual(out[1].radius, 10);
        assert.strictEqual(out[2].radius, undefined);
        assert.strictEqual(out[2].label, '<b>Gate</b>');   // stored as text; every screen escapes it
    });
    test('caps the number of markings', () => {
        const many = Array.from({ length: 50 }, (_, i) => ({ type: 'hazard', lat: 52, lng: -1 - i / 1000 }));
        assert.strictEqual(lib.normaliseMapMarks(many).length, lib.MAP_MARKS_MAX);
        assert.deepStrictEqual(lib.normaliseMapMarks('nope'), []);
    });
    test('rough count text adds up and never goes negative', () => {
        assert.match(lib.roughCountText({ walking: 12, lying: 5, dead: 1 }), /about 18 \(walking 12, lying 5, apparently dead 1\)/);
        assert.match(lib.roughCountText({ walking: -3 }), /about 0 /);
    });
});

group('fnv1a', () => {
    test('is deterministic and order-sensitive', () => {
        assert.strictEqual(lib.fnv1a('a'), lib.fnv1a('a'));
        assert.notStrictEqual(lib.fnv1a('ab'), lib.fnv1a('ba'));
    });
    test('produces 8-char hex', () => {
        assert.match(lib.fnv1a('any-string'), /^[0-9a-f]{8}$/);
    });
});

group('buildPatientPayload', () => {
    const sample = {
        id: 'TST-001', time: '12:34', timestamp: 1700000000000,
        tool: 'TST', category: 'P1', action: 'Immediate', reason: 'Catastrophic Bleeding',
        triager: 'Medic 1', highRisk: true, sector: 'CCS',
        notes: 'Bleeding right leg', demos: '35M',
        interventions: { Tourniquet: { time: '12:35', ts: 1700000060000 } },
        evacuated: false, evacDest: '', evacVehicle: '',
        _rev: 2,
    };
    test('contains versioning, expiry, integrity hash', () => {
        const ctx = { now: 1700000000000, sender: 'Medic 1', appVersion: '0.4.0' };
        const w = lib.buildPatientPayload(sample, { ttlMs: 60000 }, ctx);
        assert.strictEqual(w.t, 'MIT_P');
        assert.strictEqual(w.v, lib.QR_SCHEMA_VERSION);
        assert.strictEqual(w.rv, 2);
        assert.strictEqual(w.g, 1700000000000);
        assert.strictEqual(w.x, 1700000000000 + 60000);
        assert.match(w.h, /^[0-9a-f]{8}$/);
        assert.strictEqual(w.sndr, 'Medic 1');
        assert.strictEqual(w.app, '0.4.0');
        assert.deepStrictEqual(w.d.in, sample.interventions);
    });
    test('omits empty fields', () => {
        const w = lib.buildPatientPayload({ id: 'X', category: 'P3' }, {}, { now: 1700000000000 });
        assert.ok(!('al' in w.d));
        assert.ok(!('hr' in w.d));
        assert.ok(!('in' in w.d));
    });
});

group('validatePatientWrapper', () => {
    const ctx = { now: 1700000000000, sender: 'Medic 1' };
    const sample = { id: 'TST-001', category: 'P1', triager: 'Medic 1' };
    test('accepts a freshly-built payload', () => {
        const w = lib.buildPatientPayload(sample, { ttlMs: 60000 }, ctx);
        const r = lib.validatePatientWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.meta.integrityOk, true);
        assert.strictEqual(r.data.id, 'TST-001');
        assert.strictEqual(r.data.category, 'P1');
    });
    test('old payloads are accepted with a prominent warning (never blocked)', () => {
        const w = lib.buildPatientPayload(sample, { ttlMs: 60000 }, ctx);
        const r = lib.validatePatientWrapper(w, { now: ctx.now + 120000 });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.meta.expired, true);
        assert.match(r.meta.warnings.join(' '), /freshness window/i);
    });
    test('clock-skewed payloads are accepted with a warning', () => {
        const w = lib.buildPatientPayload(sample, { ttlMs: 60000 }, { now: ctx.now + 600000 });
        const r = lib.validatePatientWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.meta.clockSkew, true);
        assert.match(r.meta.warnings.join(' '), /clock/i);
    });
    test('rejects a payload with no category (never defaults to P3)', () => {
        const r = lib.validatePatientWrapper({ t: 'MIT_P', v: 3, rv: 1, g: ctx.now, x: ctx.now + 1000, d: { i: 'Z-1' } }, { now: ctx.now });
        assert.strictEqual(r.ok, false);
        assert.match(r.reason, /category/i);
    });
    test('rejects tampered integrity', () => {
        const w = lib.buildPatientPayload(sample, { ttlMs: 60000 }, ctx);
        // Mutate after hashing to force mismatch; remains valid for parse but integrityOk=false
        w.d.c = 'P3';
        const r = lib.validatePatientWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, true); // schema-valid but integrity flagged
        assert.strictEqual(r.meta.integrityOk, false);
    });
    test('rejects missing patient id', () => {
        const w = lib.buildPatientPayload({ category: 'P1' }, { ttlMs: 60000 }, ctx);
        const r = lib.validatePatientWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, false);
    });
    test('rejects unknown category', () => {
        const w = lib.buildPatientPayload({ id: 'X', category: 'PURPLE' }, { ttlMs: 60000 }, ctx);
        const r = lib.validatePatientWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, false);
    });
    test('rejects non-MITT payloads', () => {
        const r = lib.validatePatientWrapper({ t: 'OTHER', d: { i: 'x', c: 'P1' } });
        assert.strictEqual(r.ok, false);
    });
});

group('mergePatientRecords', () => {
    const localBase = {
        id: 'TST-001', category: 'P2', triager: 'Local Medic',
        notes: 'Initial assessment.', _rev: 3,
        interventions: { 'Wound Packing': { time: '11:00', ts: 1 } },
    };
    test('preserves local interventions', () => {
        const incoming = { id: 'TST-001', category: 'P1', notes: 'Re-check' };
        const out = lib.mergePatientRecords(localBase, incoming, { recordVersion: 5, sender: 'Other' });
        assert.ok(out.interventions['Wound Packing'], 'local intervention preserved');
        assert.strictEqual(out.category, 'P1', 'newer remote wins on category');
    });
    test('does not silently overwrite older remote', () => {
        const incoming = { id: 'TST-001', category: 'DEAD', notes: 'Old data' };
        const out = lib.mergePatientRecords(localBase, incoming, { recordVersion: 1, sender: 'Other' });
        assert.strictEqual(out.category, 'P2', 'older remote does not overwrite');
    });
    test('appends incoming notes with sender tag', () => {
        const incoming = { id: 'TST-001', notes: 'Spinal precautions' };
        const out = lib.mergePatientRecords(localBase, incoming, { recordVersion: 5, sender: 'Other' });
        assert.match(out.notes, /Spinal precautions/);
        assert.match(out.notes, /Imported from Other/);
    });
    test('unions interventions without dropping local', () => {
        const incoming = { interventions: { Tourniquet: { time: '11:30' } } };
        const out = lib.mergePatientRecords(localBase, incoming, { recordVersion: 5 });
        assert.ok(out.interventions['Tourniquet']);
        assert.ok(out.interventions['Wound Packing']);
    });
});

group('buildAckPayload', () => {
    test('uses provided receiver name verbatim', () => {
        const ack = lib.buildAckPayload('TST-001', 'Receiver Medic', { now: 1700000000000, appVersion: '0.5.0' });
        assert.strictEqual(ack.t, 'MIT_ACK');
        assert.strictEqual(ack.pid, 'TST-001');
        assert.strictEqual(ack.rcv, 'Receiver Medic');
        assert.strictEqual(ack.g, 1700000000000);
        assert.strictEqual(ack.app, '0.5.0');
    });
    test('regression: ACK records the local accepting user, NOT the sender', () => {
        // Simulates acceptPreview: the local user (triagerName) is the receiver.
        // The sender's name must never end up in `rcv`, otherwise when the
        // sender scans the ACK their device logs HANDOVER_ACCEPTED against the
        // wrong identity.
        const senderName = 'Sender Medic';
        const localTriager = 'Local Medic';
        const ack = lib.buildAckPayload('TST-001', localTriager, {});
        assert.strictEqual(ack.rcv, localTriager);
        assert.notStrictEqual(ack.rcv, senderName);
    });
    test('handles empty receiver gracefully', () => {
        const ack = lib.buildAckPayload('TST-001', '', {});
        assert.strictEqual(ack.rcv, '');
    });
});

group('triage flows', () => {
    test('TST: walking yes -> P3', () => {
        assert.deepStrictEqual(lib.tstNext('walking', true), { type: 'result', category: 'P3', reason: 'Walking' });
    });
    test('TST: bleeding yes -> P1', () => {
        assert.strictEqual(lib.tstNext('bleeding', true).category, 'P1');
    });
    test('TST: not breathing -> Not Breathing (silver), never DEAD', () => {
        assert.strictEqual(lib.tstNext('breathing', false).category, 'NOT_BREATHING');
    });
    test('TST: not talking but breathing -> P1', () => {
        assert.strictEqual(lib.tstNext('breathing', true).category, 'P1');
    });
    test('TST: talking, penetrating injury -> P1; none -> P2', () => {
        assert.strictEqual(lib.tstNext('penetrating', true).category, 'P1');
        assert.strictEqual(lib.tstNext('penetrating', false).category, 'P2');
    });
    test('MITT: not breathing -> DEAD', () => {
        assert.strictEqual(lib.mittNext('breathing', false).category, 'DEAD');
    });
    test('MITT: under 2 -> P1 (v0.22.2: lined up with TST); breathing rate outside 12-23 -> P1', () => {
        assert.strictEqual(lib.mittNext('age', false).category, 'P1');
        assert.strictEqual(lib.mittNext('age', false).reason, 'Aged Under 2');
        assert.strictEqual(lib.mittNext('age', true).step, 'rr');
        assert.strictEqual(lib.mittNext('rr', false).category, 'P1');
    });
    test('MITT: cat_bleed yes -> P1', () => {
        assert.strictEqual(lib.mittNext('cat_bleed', true).category, 'P1');
    });
    test('MITT card wording: "Heart rate 100 or more?" YES -> P1', () => {
        assert.strictEqual(lib.mittNext('hr', true).category, 'P1');
    });
    test('MITT card wording: "Heart rate 100 or more?" NO -> P2', () => {
        assert.strictEqual(lib.mittNext('hr', false).category, 'P2');
    });
    test('MITT: voice no -> P1', () => {
        assert.strictEqual(lib.mittNext('voice', false).category, 'P1');
    });
});

group('structured injuries', () => {
    test('buildInjuryMark normalises x/y and classifies region/side', () => {
        const m = lib.buildInjuryMark({ x: 30, y: 50, label: 'Burn', severity: 'severe', ts: 1700000000000 });
        assert.strictEqual(m.region, 'Head/Neck');
        assert.strictEqual(m.side, 'Right', 'front view: the left of the screen is the patient\'s right');
        assert.strictEqual(m.view, 'Front');
        assert.strictEqual(lib.buildInjuryMark({ x: 30, y: 50, view: 'Back', ts: 1 }).side, 'Left', 'back view: the left of the screen is the patient\'s left');
        assert.ok(m.x > 0 && m.x < 1);
        assert.ok(m.y > 0 && m.y < 1);
        assert.strictEqual(m.label, 'Burn');
        assert.strictEqual(m.severity, 'severe');
    });
    test('classifyBodymapPoint covers torso/legs/right side', () => {
        assert.deepStrictEqual(lib.classifyBodymapPoint(150, 300), { region: 'Legs', side: 'Left' });
        assert.deepStrictEqual(lib.classifyBodymapPoint(110, 150), { region: 'Torso/Arms', side: 'Left' });
        assert.deepStrictEqual(lib.classifyBodymapPoint(150, 300, 'Back'), { region: 'Legs', side: 'Right' });
        assert.deepStrictEqual(lib.classifyBodymapPoint(50, 150, 'Back'), { region: 'Torso/Arms', side: 'Left' });
        // The view survives cleaning; a mark from before the views keeps none; the text says when a mark is on the back.
        const clean = lib.sanitiseInjuries([{ region: 'Legs', side: 'Right', view: 'Back', x: 0.8, y: 0.8, time: '12:00', ts: 1 }, { region: 'Legs', side: 'Left', x: 0.2, y: 0.8, time: '12:01', ts: 2 }, { region: 'Legs', side: 'Left', view: 'sideways', x: 0.2, y: 0.8, ts: 3 }]);
        assert.deepStrictEqual(clean.map(m => m.view), ['Back', undefined, undefined]);
        assert.strictEqual(lib.injuriesToText(clean.slice(0, 2)), '[Back Right Legs @ 12:00] [Left Legs @ 12:01]');
    });
    test('injuriesToText formats marks for legacy notes', () => {
        const m = lib.buildInjuryMark({ x: 100, y: 150, label: 'Bleed', severity: 'moderate', ts: 1700000000000 });
        const txt = lib.injuriesToText([m]);
        assert.match(txt, /Torso\/Arms/);
        assert.match(txt, /Bleed/);
    });
    test('sanitiseInjuries clamps fields and rejects junk', () => {
        const bad = [null, 'string', { x: -5, y: 99, label: 'A'.repeat(200), severity: 'XX'.repeat(20) }];
        const ok = lib.sanitiseInjuries(bad);
        assert.strictEqual(ok.length, 1);
        assert.strictEqual(ok[0].x, 0);
        assert.strictEqual(ok[0].y, 1);
        assert.ok(ok[0].label.length <= 64);
    });
    test('round-trip through QR preserves injuries', () => {
        const entry = { id: 'X', category: 'P1', injuries: [{ region: 'Head/Neck', side: 'Left', x: 0.1, y: 0.1, label: 'Cut', severity: 'minor', time: '12:00', ts: 1 }] };
        const w = lib.buildPatientPayload(entry, {}, { now: 1700000000000 });
        const r = lib.validatePatientWrapper(w, { now: 1700000000000 });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.data.injuries.length, 1);
        assert.strictEqual(r.data.injuries[0].label, 'Cut');
    });
});

group('mergePatientRecords + injuries', () => {
    test('union injury marks without dropping local', () => {
        const local = { id: 'A', category: 'P2', _rev: 1, injuries: [{ region: 'Legs', x: 0.5, y: 0.7, label: 'Frac', ts: 1 }] };
        const incoming = { id: 'A', injuries: [{ region: 'Torso/Arms', x: 0.5, y: 0.4, label: 'Burn', ts: 2 }] };
        const out = lib.mergePatientRecords(local, incoming, { recordVersion: 2 });
        assert.strictEqual(out.injuries.length, 2);
    });
    test('reassessment fields preserved across merge if incoming newer', () => {
        const local = { id: 'A', category: 'P1', _rev: 1, lastReassessed: 100 };
        const incoming = { id: 'A', lastReassessed: 200, reassessOutcome: 'worsened' };
        const out = lib.mergePatientRecords(local, incoming, { recordVersion: 2 });
        assert.strictEqual(out.lastReassessed, 200);
        assert.strictEqual(out.reassessOutcome, 'worsened');
    });
});

group('bulk handover', () => {
    const ctx = { now: 1700000000000, sender: 'Lead 1', appVersion: '0.5.0' };
    const entries = [
        { id: 'TST-001', category: 'P1', triager: 'A', _rev: 1 },
        { id: 'TST-002', category: 'P2', triager: 'A', _rev: 1 },
    ];
    test('build/validate round-trip', () => {
        const w = lib.buildBulkPayload(entries, { sector: 'CCS', ttlMs: 60000 }, ctx);
        assert.strictEqual(w.t, 'MIT_BULK');
        assert.strictEqual(w.n, 2);
        assert.match(w.h, /^[0-9a-f]{8}$/);
        const r = lib.validateBulkWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.data.length, 2);
        assert.strictEqual(r.data[0].id, 'TST-001');
        assert.strictEqual(r.meta.sector, 'CCS');
    });
    test('old bulk payload accepted with warning', () => {
        const w = lib.buildBulkPayload(entries, { ttlMs: 60000 }, ctx);
        const r = lib.validateBulkWrapper(w, { now: ctx.now + 120000 });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.meta.expired, true);
    });
    test('bulkPayloadFits flags oversize payloads', () => {
        const big = Array.from({ length: 60 }, (_, i) => ({
            id: 'X-' + i, category: 'P1', triager: 'A',
            notes: 'Lorem ipsum dolor sit amet, '.repeat(8),
        }));
        const w = lib.buildBulkPayload(big, {}, ctx);
        assert.strictEqual(lib.bulkPayloadFits(w), false);
    });
    test('Gemini check 30 Dec 2026: a practice bulk payload carries the training flag', () => {
        const w = lib.buildBulkPayload(entries, { ttlMs: 60000 }, Object.assign({ training: true }, ctx));
        assert.strictEqual(w.trn, 1);
        const r = lib.validateBulkWrapper(w, { now: ctx.now });
        assert.strictEqual(r.ok, true); assert.strictEqual(r.meta.training, true); assert.strictEqual(r.meta.integrityOk, true);
        assert.strictEqual(lib.buildBulkPayload(entries, { ttlMs: 60000 }, ctx).trn, undefined);
    });
});


group('all-patient offline transfer', () => {
    const now = 1700000000000;
    const ctx = { now, sender: 'Incident Commander', appVersion: '0.6.0' };
    const sample = [
        {
            id: 'TST-001', time: '12:34', timestamp: now - 60000, tool: 'TST', category: 'P1',
            action: 'Immediate', reason: 'Catastrophic Bleeding', triager: 'Medic A', sector: 'Warm Zone',
            location: { lat: '53.480800', lng: '-2.242600', acc: 8 }, demos: '35M', allergies: 'Penicillin',
            notes: 'Right leg bleed', highRisk: true,
            interventions: { Tourniquet: { time: '12:35', ts: now - 30000, by: 'Medic A' } },
            injuries: [{ region: 'Legs', side: 'Right', x: 0.4, y: 0.8, label: 'Bleed', severity: 'severe', ts: now - 25000 }],
            evacuated: true, evacDest: 'ED Resus', evacVehicle: 'AMB-1',
            lastReassessed: now - 10000, reassessOutcome: 'unchanged', lastDeteriorationAt: now - 5000,
            handoverState: 'pending', handoverAt: now - 4000, handoverTo: 'CCS Lead', _rev: 7,
            customFutureField: { kept: true },
        },
        { id: 'TST-002', category: 'P3', triager: 'Medic B', sector: 'Cold Zone', notes: 'Walking wounded', _rev: 1 },
    ];

    test('builds a full typed payload with all clinical fields and audit metadata', () => {
        const auditLog = [{ action: 'TRIAGE_COMPLETE', patientId: 'TST-001', details: 'P1', sysTime: now - 60000 }];
        const w = lib.buildAllPatientsPayload(sample, { ttlMs: 60000, auditLog, incident: { name: 'Exercise', currentSector: 'Warm Zone' } }, ctx);
        assert.strictEqual(w.t, 'MIT_ALL');
        assert.strictEqual(w.v, lib.ALL_TRANSFER_SCHEMA_VERSION);
        assert.strictEqual(w.sv, lib.QR_SCHEMA_VERSION);
        assert.strictEqual(w.n, 2);
        assert.strictEqual(w.patients[0].location.acc, 8);
        assert.strictEqual(w.patients[0].triager, 'Medic A');
        assert.strictEqual(w.patients[0].sector, 'Warm Zone');
        assert.strictEqual(w.patients[0].evacDest, 'ED Resus');
        assert.strictEqual(w.patients[0].evacVehicle, 'AMB-1');
        assert.strictEqual(w.patients[0].handoverState, 'pending');
        assert.strictEqual(w.patients[0].lastDeteriorationAt, now - 5000);
        assert.deepStrictEqual(w.patients[0].customFutureField, { kept: true });
        assert.strictEqual(w.audit.length, 1);
        assert.match(w.h, /^[0-9a-f]{8}$/);
        const r = lib.validateAllPatientsWrapper(w, { now });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.data[0].interventions.Tourniquet.by, 'Medic A');
        assert.strictEqual(r.data[0].injuries[0].label, 'Bleed');
    });

    test('uses a single QR when payload fits and chunks when it does not', () => {
        const single = lib.buildAllPatientsTransfer(sample, { ttlMs: 60000, maxChars: 100000 }, ctx);
        assert.strictEqual(single.mode, 'single');
        assert.strictEqual(single.totalChunks, 1);
        const big = Array.from({ length: 18 }, (_, i) => Object.assign({}, sample[0], { id: 'BIG-' + i, notes: 'Detailed note '.repeat(50) }));
        const chunked = lib.buildAllPatientsTransfer(big, { ttlMs: 60000, maxChars: 900 }, ctx);
        assert.strictEqual(chunked.mode, 'chunked');
        assert.ok(chunked.totalChunks > 1);
        assert.strictEqual(chunked.chunks.length, chunked.totalChunks);
    });

    test('reassembles out-of-order chunks and ignores duplicate chunks', () => {
        const transfer = lib.buildAllPatientsTransfer(sample, { ttlMs: 60000, maxChars: 700 }, ctx);
        const chunks = transfer.chunks.length ? transfer.chunks : lib.buildAllPatientsChunks(transfer.payload, { maxChars: 700 });
        assert.ok(chunks.length >= 2);
        const mixed = [chunks[1], chunks[0], chunks[1]].concat(chunks.slice(2).reverse());
        const r = lib.reassembleAllPatientChunks(mixed, { now });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.data.length, sample.length);
        assert.strictEqual(r.meta.transferId, transfer.transferId);
    });

    test('reports missing chunk numbers before import can proceed', () => {
        const transfer = lib.buildAllPatientsTransfer(sample, { ttlMs: 60000, maxChars: 700 }, ctx);
        const chunks = transfer.chunks.length ? transfer.chunks : lib.buildAllPatientsChunks(transfer.payload, { maxChars: 700 });
        assert.ok(chunks.length >= 2);
        const r = lib.reassembleAllPatientChunks([chunks[0]], { now });
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.incomplete, true);
        assert.deepStrictEqual(r.missing, chunks.slice(1).map(c => c.chunkIndex));
    });

    test('rejects tampered chunk checksum and wrapper integrity failures', () => {
        const transfer = lib.buildAllPatientsTransfer(sample, { ttlMs: 60000, maxChars: 700 }, ctx);
        const chunk = Object.assign({}, transfer.chunks[0], { data: transfer.chunks[0].data + 'x' });
        const r = lib.validateAllPatientChunk(chunk, { now });
        assert.strictEqual(r.ok, false);
        assert.match(r.reason, /checksum|integrity/i);
        const wrapper = lib.buildAllPatientsPayload(sample, { ttlMs: 60000 }, ctx);
        wrapper.patients[0].category = 'P3';
        const wv = lib.validateAllPatientsWrapper(wrapper, { now });
        assert.strictEqual(wv.ok, false);
        assert.match(wv.reason, /integrity/i);
    });

    test('mergeAllPatientRecords safely merges exact IDs and keeps near duplicates separate', () => {
        const local = [{ id: 'TST-001', category: 'P2', triager: 'Local', demos: '35M', sector: 'Warm Zone', timestamp: now - 60000, interventions: { Oxygen: { ts: now - 50000 } }, _rev: 5 }];
        const incoming = [
            { id: 'TST-001', category: 'P1', notes: 'Remote reassessment', interventions: { Tourniquet: { ts: now - 30000 } }, _rev: 6 },
            { id: 'NEW-ALIAS', category: 'P2', demos: '35M', sector: 'Warm Zone', timestamp: now - 60000, location: { lat: '53.480800', lng: '-2.242600' }, _rev: 1 },
        ];
        const out = lib.mergeAllPatientRecords(local, incoming, { sender: 'Remote', recordVersion: 6 });
        assert.strictEqual(out.imported, 1);
        assert.strictEqual(out.merged, 1);
        const merged = out.records.find(r => r.id === 'TST-001');
        assert.ok(merged.interventions.Oxygen, 'local intervention kept');
        assert.ok(merged.interventions.Tourniquet, 'incoming intervention added');
        assert.ok(out.records.find(r => r.id === 'NEW-ALIAS'), 'near duplicate kept as separate record');
        assert.ok(out.nearDuplicates.length >= 1, 'near duplicate warning produced');
    });
});

group('duplicate matching', () => {
    test('exact ID returns 1.0', () => {
        assert.strictEqual(lib.similarityScore({ id: 'A' }, { id: 'A' }), 1);
    });
    test('different IDs but matching demos+sector+time score high', () => {
        const a = { id: 'A', demos: '35M', sector: 'CCS', category: 'P1', timestamp: 1000 };
        const b = { id: 'B', demos: '35M', sector: 'CCS', category: 'P1', timestamp: 1000 };
        const s = lib.similarityScore(a, b);
        assert.ok(s > 0.85, 'expected high similarity, got ' + s);
    });
    test('GPS proximity contributes to score', () => {
        const a = { id: 'A', location: { lat: '53.480000', lng: '-2.242600' } };
        const b = { id: 'B', location: { lat: '53.480010', lng: '-2.242600' } };
        const s = lib.similarityScore(a, b);
        assert.ok(s > 0.5);
    });
    test('findDuplicateCandidates respects threshold and never silently merges', () => {
        const incoming = { id: 'NEW', demos: '40F', sector: 'Decon', category: 'P2', timestamp: 5000 };
        const existing = [
            { id: 'OLD', demos: '40F', sector: 'Decon', category: 'P2', timestamp: 5000 },
            { id: 'X',   demos: '12M', sector: 'Other', category: 'P3', timestamp: 9999999 },
        ];
        const cands = lib.findDuplicateCandidates(incoming, existing);
        assert.strictEqual(cands.length, 1);
        assert.strictEqual(cands[0].candidate.id, 'OLD');
        assert.ok(cands[0].score >= 0.65);
    });
    test('Gemini check 30 Dec 2026: a record marked recorded in error is not offered as a duplicate', () => {
        const incoming = { id: 'NEW', demos: '40F', sector: 'Decon', category: 'P2', timestamp: 5000 };
        const existing = [{ id: 'OLD', demos: '40F', sector: 'Decon', category: 'P2', timestamp: 5000, voidedAt: 6000, voidedBy: 'A' }];
        assert.strictEqual(lib.findDuplicateCandidates(incoming, existing).length, 0);
    });
});


group('location accuracy helpers', () => {
    test('selectBestLocationFix keeps the lowest-accuracy fix', () => {
        const best = lib.selectBestLocationFix([
            { latitude: 53.48, longitude: -2.24, accuracy: 45, timestamp: 1000, source: 'gps-watch' },
            { latitude: 53.4801, longitude: -2.2401, accuracy: 8, timestamp: 2000, source: 'gps-watch' },
            { latitude: 53.4802, longitude: -2.2402, accuracy: 25, timestamp: 3000, source: 'gps-watch' },
        ]);
        assert.strictEqual(best.acc, 8);
        assert.strictEqual(best.lat, '53.4801000');
        assert.strictEqual(best.source, 'gps-watch');
    });
    test('classifyLocationAccuracy flags poor accuracy', () => {
        assert.strictEqual(lib.classifyLocationAccuracy(8).level, 'exact');
        assert.strictEqual(lib.classifyLocationAccuracy(20).level, 'approximate');
        assert.strictEqual(lib.classifyLocationAccuracy(40).warning, true);
        assert.strictEqual(lib.classifyLocationAccuracy(80).level, 'very-poor');
    });
    test('normaliseLocation stores full GPS metadata and labels', () => {
        const loc = lib.normaliseLocation({ latitude: 51.5, longitude: -0.12, accuracy: 12.34, altitude: 22, altitudeAccuracy: 5, heading: 180, speed: 1.2, timestamp: 1700000000000, source: 'gps-watch', sector: 'Warm', landmark: 'Gate A', floor: '1', area: 'Bay 2', confidence: 'gps-approximate' });
        assert.strictEqual(loc.lat, '51.5000000');
        assert.strictEqual(loc.lng, '-0.1200000');
        assert.strictEqual(loc.acc, 12.3);
        assert.strictEqual(loc.altitude, 22);
        assert.strictEqual(loc.landmark, 'Gate A');
        assert.strictEqual(loc.confidence, 'gps-approximate');
    });
    test('appendLocationHistory preserves initial and current locations', () => {
        const first = lib.appendLocationHistory({ id:'A', triager:'Medic' }, { lat: 51, lng: -1, accuracy: 30, timestamp: 1000 }, { user:'Medic', reason:'initial capture', source:'gps-watch', confidence:'gps-approximate', sector:'Warm' });
        const moved = lib.appendLocationHistory(first, { lat: 51.0001, lng: -1, accuracy: 10, timestamp: 2000 }, { user:'Medic', reason:'Moved to sector/area', source:'manual', confidence:'manual-corrected', sector:'CCS', area:'Bay 1' });
        assert.strictEqual(moved.initialLocation.lat, '51.0000000');
        assert.strictEqual(moved.currentLocation.lat, '51.0001000');
        assert.strictEqual(moved.locationHistory.length, 2);
        assert.strictEqual(moved.sector, 'CCS');
        assert.strictEqual(moved.area, 'Bay 1');
    });
    test('mergeLocationHistory deduplicates and sorts by timestamp', () => {
        const merged = lib.mergeLocationHistory([{ lat: 1, lng: 2, timestamp: 20, reason:'b' }], [{ lat: 1, lng: 2, timestamp: 10, reason:'a' }, { lat: 1, lng: 2, timestamp: 20, reason:'b' }]);
        assert.strictEqual(merged.length, 2);
        assert.strictEqual(merged[0].timestamp, 10);
    });
    test('formatLocationAge formats minutes and hours', () => {
        assert.strictEqual(lib.formatLocationAge(1000, 1000 + 30 * 1000), 'just now');
        assert.strictEqual(lib.formatLocationAge(1000, 1000 + 5 * 60 * 1000), '5 minutes ago');
        assert.strictEqual(lib.formatLocationAge(1000, 1000 + 2 * 60 * 60 * 1000), '2 hours ago');
    });
    test('distanceMeters calculates proximity', () => {
        const d = lib.distanceMeters({ lat: 53.480000, lng: -2.242600 }, { lat: 53.480010, lng: -2.242600 });
        assert.ok(d > 0 && d < 2);
    });
    test('duplicate matching uses location labels when coordinates are absent', () => {
        const a = { id:'A', demos:'35M', sector:'Warm', landmark:'Gate A', floor:'1', area:'Bay 2', category:'P2', timestamp:1000 };
        const b = { id:'B', demos:'35M', sector:'Warm', landmark:'Gate A', floor:'1', area:'Bay 2', category:'P2', timestamp:1000 };
        assert.ok(lib.similarityScore(a, b) > 0.85);
    });
    test('patient QR round-trip includes full location fields and history', () => {
        const entry = lib.appendLocationHistory({ id:'LOC-1', category:'P2', triager:'Medic A', sector:'Warm', landmark:'Gate A', locationConfidence:'gps-exact' }, { lat: 51.5, lng: -0.12, accuracy: 8, altitude: 15, timestamp: 1700000000000, source:'gps-watch' }, { user:'Medic A', reason:'initial capture', source:'gps-watch', confidence:'gps-exact', sector:'Warm', landmark:'Gate A' });
        const moved = lib.appendLocationHistory(entry, { lat: 51.5002, lng: -0.1202, accuracy: 5, timestamp: 1700000060000, source:'manual' }, { user:'Medic A', reason:'manual correction', source:'manual', confidence:'manual-corrected', sector:'CCS', area:'Bay 1' });
        const w = lib.buildPatientPayload(moved, { ttlMs: 60000 }, { now: 1700000100000, sender:'Medic A' });
        const r = lib.validatePatientWrapper(w, { now: 1700000100000 });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.data.currentLocation.acc, 5);
        assert.strictEqual(r.data.initialLocation.acc, 8);
        assert.strictEqual(r.data.locationHistory.length, 2);
        assert.strictEqual(r.data.area, 'Bay 1');
    });
    test('all-patient payload round-trip preserves current/initial/history and labels', () => {
        const patient = {
            id:'LOC-2', category:'P1', triager:'Medic B', sector:'Warm', landmark:'Stairs', floor:'2', area:'Room 4', locationConfidence:'manual-corrected',
            initialLocation:{ lat: 51.5, lng: -0.12, acc: 20, timestamp: 1000, source:'gps-watch' },
            currentLocation:{ lat: 51.51, lng: -0.13, acc: 6, altitude: 30, timestamp: 2000, source:'manual' },
            locationHistory:[{ lat: 51.5, lng: -0.12, acc: 20, at:1000, user:'Medic B', reason:'initial' }, { lat: 51.51, lng: -0.13, acc: 6, at:2000, user:'Medic B', reason:'manual correction' }],
        };
        const w = lib.buildAllPatientsPayload([patient], { ttlMs: 60000 }, { now: 3000, sender:'Lead' });
        const r = lib.validateAllPatientsWrapper(w, { now: 3000 });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.data[0].currentLocation.acc, 6);
        assert.strictEqual(r.data[0].initialLocation.acc, 20);
        assert.strictEqual(r.data[0].locationHistory.length, 2);
        assert.strictEqual(r.data[0].landmark, 'Stairs');
    });
});


group('incident decisions from the commander (G2, G6)', () => {
    test('normalisePolicy keeps only known fields and cleans text', () => {
        const p = lib.normalisePolicy({ p1Hold: { on: 1, at: 5, by: 'Dr <b>X</b>' }, mitt: { id: 'abc', at: 6, groups: ['all', 'sector: Casualty Clearing', 'nonsense', 'hcp', 'hcp'] }, extra: 1 });
        assert.deepStrictEqual(p, { p1Hold: { on: true, at: 5, by: 'Dr bX/b' }, mitt: { id: 'abc', at: 6, by: '', groups: ['all', 'sector:Casualty Clearing', 'hcp'] } });
        assert.deepStrictEqual(lib.normalisePolicy({ mitt: { id: 'x', groups: [] } }), {}, 'a prompt with no groups is dropped');
        assert.deepStrictEqual(lib.normalisePolicy(null), {});
    });
    test('a MITT prompt reaches the right phones', () => {
        assert.strictEqual(lib.policyPromptApplies(['all'], { role: 'NON_HCP', sector: '' }), true);
        assert.strictEqual(lib.policyPromptApplies(['hcp'], { role: 'HCP' }), true);
        assert.strictEqual(lib.policyPromptApplies(['hcp'], { role: 'NON_HCP' }), false);
        assert.strictEqual(lib.policyPromptApplies(['sector:Casualty Clearing'], { role: 'NON_HCP', sector: 'casualty  clearing ' }), true);
        assert.strictEqual(lib.policyPromptApplies(['sector:Casualty Clearing'], { role: 'HCP', sector: 'Inner Cordon' }), false);
        assert.strictEqual(lib.policyPromptApplies(['sector:Casualty Clearing'], { role: 'HCP', sector: '' }), false);
    });
    test('P1 Hold is offered only to clinicians, and only once the commander allows it', () => {
        assert.strictEqual(lib.p1HoldAllowed({}, 'HCP'), false);
        assert.strictEqual(lib.p1HoldAllowed({ p1Hold: { on: true } }, 'HCP'), true);
        assert.strictEqual(lib.p1HoldAllowed({ p1Hold: { on: true } }, 'NON_HCP'), false);
        assert.strictEqual(lib.p1HoldAllowed({ p1Hold: { on: false } }, 'HCP'), false);
    });
});

group('reassessment', () => {
    test('P1 due in 10 minutes from triage', () => {
        const e = { id: 'A', category: 'P1', timestamp: 1000 };
        assert.strictEqual(lib.nextReassessmentDue(e), 1000 + 10*60*1000);
    });
    test('G3: a child under 2 is P1 in TST from the first question; the answer means nothing elsewhere', () => {
        // Severe bleeding is still asked (Jake, 30 Oct 2026); either answer is P1.
        assert.deepStrictEqual(lib.tstNext('walking', lib.TST_UNDER2), { type: 'next', step: 'bleeding_u2' });
        assert.deepStrictEqual(lib.tstNext('bleeding_u2', true), { type: 'result', category: 'P1', reason: 'Severe Bleeding, Child Under 2' });
        assert.deepStrictEqual(lib.tstNext('bleeding_u2', false), { type: 'result', category: 'P1', reason: 'Child Under 2' });
        assert.strictEqual(lib.tstNext('bleeding_u2', lib.TST_UNDER2), null);
        assert.strictEqual(lib.tstNext('talking', lib.TST_UNDER2), null);
        assert.deepStrictEqual(lib.tstNext('walking', true), { type: 'result', category: 'P3', reason: 'Walking' }, 'card answers unchanged');
    });
    test('v0.19.8: a non-clinician cannot re-triage a casualty out of Not breathing, Dead or P1 Hold; other re-triage is allowed', () => {
        ['NOT_BREATHING', 'DEAD', 'P1_HOLD'].forEach(c => { assert.strictEqual(lib.canReTriage('NON_HCP', c).ok, false, c); assert.strictEqual(lib.canReTriage('HCP', c).ok, true, c); });
        ['P1', 'P2', 'P3'].forEach(c => assert.strictEqual(lib.canReTriage('NON_HCP', c).ok, true, c));
        assert.strictEqual(lib.canReTriage('', 'NOT_BREATHING').ok, false, 'no role chosen counts as non-clinician');
    });
    test('v0.19.10: "change the last answer" by a non-clinician follows the re-triage rule once anything newer is recorded', () => {
        assert.strictEqual(lib.canCorrect('NON_HCP', 'NOT_BREATHING', true).ok, true, 'fixing a mis-tap in the triage just saved');
        ['NOT_BREATHING', 'DEAD', 'P1_HOLD'].forEach(c => { assert.strictEqual(lib.canCorrect('NON_HCP', c, false).ok, false, c); assert.strictEqual(lib.canCorrect('HCP', c, false).ok, true, c); });
        assert.strictEqual(lib.canCorrect('NON_HCP', 'P2', false).ok, true);
    });
    test('v0.19.8: a typed time of death later than now is yesterday; otherwise today', () => {
        const at = new Date(2026, 9, 31, 0, 10).getTime();
        assert.strictEqual(lib.todWithDate('23:50', at), '23:50 30/10/2026');
        assert.strictEqual(lib.todWithDate('00:05', at), '00:05 31/10/2026');
        assert.strictEqual(lib.todWithDate('00:14', at), '00:14 31/10/2026', 'a few minutes ahead (clock difference) is still today');
        assert.strictEqual(lib.todWithDate('', at), '00:10 31/10/2026', 'no typed time: now');
        assert.strictEqual(lib.todWithDate('7:05', at), '07:05 30/10/2026');
    });
    test('G5: a TST P1, P2 or P3 is due in 15 minutes (NARU TST guidance); MITT keeps the P1/P2/P3 intervals', () => {
        ['P1', 'P2', 'P3'].forEach(c => assert.strictEqual(lib.nextReassessmentDue({ id: 'A', tool: 'TST', category: c, timestamp: 1000 }), 1000 + 15*60*1000, c));
        assert.strictEqual(lib.nextReassessmentDue({ id: 'A', tool: 'MITT', category: 'P2', timestamp: 1000 }), 1000 + 30*60*1000);
        assert.strictEqual(lib.nextReassessmentDue({ id: 'A', tool: 'TST', category: 'P3', timestamp: 1000 }, 0, { TST: 20*60*1000 }), 1000 + 20*60*1000, 'the phone setting wins');
        assert.strictEqual(lib.nextReassessmentDue({ id: 'A', tool: 'TST', category: 'NOT_BREATHING', timestamp: 1000 }), 1000, 'Not Breathing still due at once');
    });
    test('DEAD has no reassessment', () => {
        assert.strictEqual(lib.nextReassessmentDue({ id: 'A', category: 'DEAD' }), null);
    });
    test('reassessmentStatus flags overdue', () => {
        const e = { id: 'A', category: 'P1', timestamp: 0 };
        const s = lib.reassessmentStatus(e, 60*60*1000);
        assert.strictEqual(s.state, 'overdue');
    });
    test('v0.19.4: "worsened" keeps the reassessment due now until re-triaged or the category is changed', () => {
        const e = { id: 'A', category: 'P2', tool: 'TST', timestamp: 0 };
        const w = lib.applyReassessment(e, 'worsened', 60 * 1000);
        assert.strictEqual(lib.nextReassessmentDue(w, 60 * 1000), 60 * 1000);
        assert.strictEqual(lib.reassessmentStatus(w, 61 * 1000).state, 'overdue');
        const u = lib.applyReassessment(e, 'unchanged', 60 * 1000);
        assert.strictEqual(lib.reassessmentStatus(u, 61 * 1000).state, 'ok');
        const retriaged = Object.assign({}, w, { lastReassessed: 120 * 1000, reassessOutcome: 're-triaged' });
        assert.strictEqual(lib.reassessmentStatus(retriaged, 121 * 1000).state, 'ok');
    });
    test('applyReassessment bumps lastReassessed and rev', () => {
        const e = { id: 'A', category: 'P1', timestamp: 1, _rev: 2 };
        const out = lib.applyReassessment(e, 'improved', 1000);
        assert.strictEqual(out.lastReassessed, 1000);
        assert.strictEqual(out.reassessOutcome, 'improved');
        assert.strictEqual(out._rev, 3);
    });
});

group('deterioration', () => {
    test('P2 -> P1 is worsening', () => {
        assert.strictEqual(lib.categoryWorsened('P2', 'P1'), true);
    });
    test('P1 -> DEAD is worsening', () => {
        assert.strictEqual(lib.categoryWorsened('P1', 'DEAD'), true);
    });
    test('P2 -> P3 (improvement) is NOT worsening', () => {
        assert.strictEqual(lib.categoryWorsened('P2', 'P3'), false);
    });
    test('same category is not worsening', () => {
        assert.strictEqual(lib.categoryWorsened('P1', 'P1'), false);
    });
});

group('timeline', () => {
    test('combines triage, interventions, injuries, audit in chronological order', () => {
        const entry = {
            id: 'A', category: 'P1', reason: 'Bleed', tool: 'TST', timestamp: 1000,
            interventions: { Tourniquet: { time: '12:00', ts: 2000 } },
            injuries: [{ region: 'Legs', side: 'Right', label: 'Frac', ts: 1500 }],
            lastReassessed: 3000, reassessOutcome: 'unchanged',
        };
        const audit = [
            { patientId: 'A', action: 'EVACUATION', clinTime: 4000, sysTime: 4000, details: 'AMB-1' },
            { patientId: 'B', action: 'X', clinTime: 999, sysTime: 999 },
        ];
        const tl = lib.buildPatientTimeline(entry, audit);
        const ts = tl.map(e => e.ts);
        const sorted = ts.slice().sort((a,b)=>a-b);
        assert.deepStrictEqual(ts, sorted);
        const kinds = tl.map(e => e.kind);
        assert.ok(kinds.includes('triage'));
        assert.ok(kinds.includes('intervention'));
        assert.ok(kinds.includes('injury'));
        assert.ok(kinds.includes('reassess'));
        assert.ok(kinds.includes('audit'));
    });
});

group('shortCodeFromHash', () => {
    test('produces 6-char base32 codes', () => {
        const c = lib.shortCodeFromHash('abc12345');
        assert.match(c, /^[0-9A-HJKMNP-TV-Z]{6}$/);
    });
});


// ---------------------------------------------------------------------------
// Regression tests for the September 2026 safety review
// ---------------------------------------------------------------------------
group('review: identifiers', () => {
    test('nextAutoId never reuses an existing ID', () => {
        const r = lib.nextAutoId('K7QX', 'TST', 1, ['K7QX-TST-001', 'K7QX-TST-002']);
        assert.strictEqual(r.id, 'K7QX-TST-003');
        assert.strictEqual(r.counter, 3);
    });
    test('makeUid and makeDeviceCode produce distinct values', () => {
        assert.notStrictEqual(lib.makeUid(), lib.makeUid());
        assert.match(lib.makeDeviceCode(), /^[0-9A-HJKMNP-TV-Z]{4}$/);
    });
});

group('review: ASCII-safe QR text', () => {
    test('toAsciiJSON escapes all non-ASCII yet round-trips identically', () => {
        const obj = { n: '💥 Blast — Zoë lost £20' };
        const txt = lib.toAsciiJSON(obj);
        assert.ok(/^[\x00-\x7e]*$/.test(txt), 'pure ASCII');
        assert.deepStrictEqual(JSON.parse(txt), obj);
    });
    test('patient QR with emoji keeps a valid integrity hash after ASCII transport', () => {
        const w = lib.buildPatientPayload({ id: 'A', category: 'P1', notes: '💥 Blast 🧱 Crush', demos: 'Zoë' }, {}, { now: 1700000000000 });
        const r = lib.validatePatientWrapper(JSON.parse(lib.toAsciiJSON(w)), { now: 1700000000000 });
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.meta.integrityOk, true);
        assert.strictEqual(r.data.notes, '💥 Blast 🧱 Crush');
    });
    test('single-patient QR caps location history so it stays scannable', () => {
        let e = { id: 'L', category: 'P2' };
        for (let i = 0; i < 30; i++) e = lib.appendLocationHistory(e, { lat: 51.5 + i * 1e-4, lng: -0.1, accuracy: 8, timestamp: 1000 + i }, { user: 'M', reason: 'move ' + i });
        const w = lib.buildPatientPayload(e, {}, { now: 5000 });
        assert.strictEqual(w.d.lh.length, lib.PATIENT_QR_LOCATION_HISTORY_MAX);
        assert.strictEqual(w.d.lhn, 30);
        assert.ok(JSON.stringify(w).length < lib.PATIENT_QR_MAX_CHARS);
    });
});

group('review: merge safety', () => {
    test('a MORE urgent incoming category always propagates, whatever the edit counts', () => {
        const local = { id: 'A', uid: 'u1', category: 'P2', _rev: 50 };
        const out = lib.mergePatientRecordsDetailed(local, { id: 'A', uid: 'u1', category: 'P1', _rev: 2 }, { recordVersion: 2 });
        assert.strictEqual(out.record.category, 'P1');
        assert.ok(out.changes.some(c => c.field === 'category'));
    });
    test('a LESS urgent incoming category is never applied automatically', () => {
        const out = lib.mergePatientRecordsDetailed({ id: 'X', category: 'P1', _rev: 1 }, { id: 'X', category: 'P3' }, { recordVersion: 99 });
        assert.strictEqual(out.record.category, 'P1');
        assert.strictEqual(out.conflicts[0].field, 'category');
        assert.ok(out.record.importConflicts.length === 1);
    });
    test('operator resolution can accept a downgrade explicitly', () => {
        const out = lib.mergePatientRecordsDetailed({ id: 'X', category: 'P1' }, { id: 'X', category: 'P3' }, { resolutions: { category: 'incoming' } });
        assert.strictEqual(out.record.category, 'P3');
        assert.strictEqual(out.conflicts.length, 0);
    });
    test('Dead / Not Breathing changes always need a clinician', () => {
        const out = lib.mergePatientRecordsDetailed({ id: 'X', category: 'NOT_BREATHING' }, { id: 'X', category: 'DEAD' }, {});
        assert.strictEqual(out.record.category, 'NOT_BREATHING');
        assert.strictEqual(out.conflicts.length, 1);
    });
    test('notes do not grow on repeated A->B->A round trips', () => {
        let A = { id: 'P', uid: 'u', category: 'P1', notes: 'Bleeding R leg' };
        let B = Object.assign({}, A, { notes: A.notes + ' [Origin: A]' });
        const lens = [];
        for (let i = 0; i < 6; i++) {
            A = lib.mergePatientRecords(A, B, { sender: 'B' });
            B = lib.mergePatientRecords(B, A, { sender: 'A' });
            lens.push(A.notes.length);
        }
        assert.strictEqual(lens[5], lens[1], 'notes length stable: ' + lens.join(','));
    });
    test('allergies are unioned, never dropped', () => {
        const out = lib.mergePatientRecords({ id: 'A', category: 'P2', allergies: 'Penicillin' }, { id: 'A', allergies: 'Latex' }, {});
        assert.match(out.allergies, /Penicillin/);
        assert.match(out.allergies, /Latex/);
    });
    test('sender handover state is never imported into the receiver record', () => {
        const out = lib.mergePatientRecords({ id: 'A', category: 'P2', handoverState: 'received' }, { id: 'A', category: 'P2', handoverState: 'pending' }, {});
        assert.strictEqual(out.handoverState, 'received');
    });
    test('same ID but different uid is a collision: imported separately under a new ID', () => {
        const local = [{ id: 'TST-001', uid: 'aaa', category: 'P3', demos: '70F' }];
        const res = lib.mergeAllPatientRecords(local, [{ id: 'TST-001', uid: 'bbb', deviceId: 'Q9ZX', category: 'P1', demos: '20M' }], { sender: 'Other' });
        assert.strictEqual(res.merged, 0);
        assert.strictEqual(res.imported, 1);
        assert.strictEqual(res.collisions.length, 1);
        assert.strictEqual(res.records.find(r => r.uid === 'aaa').category, 'P3', 'local patient untouched');
        assert.strictEqual(res.records.find(r => r.uid === 'bbb').id, 'TST-001~Q9ZX');
    });
    test('matching by uid survives an ID edit on one device', () => {
        const res = lib.mergeAllPatientRecords([{ id: 'NEW-NAME', uid: 'u1', category: 'P2' }], [{ id: 'TST-001', uid: 'u1', category: 'P1' }], {});
        assert.strictEqual(res.merged, 1);
        assert.strictEqual(res.records.length, 1);
        assert.strictEqual(res.records[0].category, 'P1');
    });
});

group('review: duplicate warnings', () => {
    test('two different casualties sharing only sector/category/time are NOT flagged', () => {
        const a = { id: 'A-1', category: 'P2', sector: 'Inner Cordon', timestamp: 1000000 };
        const b = { id: 'B-7', category: 'P2', sector: 'Inner Cordon', timestamp: 1000000 - 120000 };
        assert.ok(lib.similarityScore(a, b) < 0.65);
    });
    test('matching demographics still flag a likely duplicate', () => {
        const a = { id: 'A-1', category: 'P2', sector: 'Inner Cordon', demos: '35M', timestamp: 1000000 };
        const b = { id: 'B-7', category: 'P2', sector: 'Inner Cordon', demos: '35M', timestamp: 1000000 };
        assert.ok(lib.similarityScore(a, b) >= 0.65);
    });
});

group('review: GPS freshness', () => {
    test('stale fixes are ignored even if more accurate', () => {
        const now = 10 * 60 * 1000 + 5000;
        const best = lib.selectBestLocationFix([
            { lat: 51.5, lng: -0.1, accuracy: 3, timestamp: 1000 },
            { lat: 51.502, lng: -0.1, accuracy: 15, timestamp: now - 1000 },
        ], { now, maxAgeMs: 30000 });
        assert.strictEqual(best.lat, '51.5020000');
    });
    test('returns null when every fix is stale', () => {
        assert.strictEqual(lib.selectBestLocationFix([{ lat: 1, lng: 1, accuracy: 5, timestamp: 0 }], { now: 999999, maxAgeMs: 30000 }), null);
    });
});

group('review: categories and reassessment', () => {
    test('Not Breathing is due for healthcare reassessment immediately', () => {
        const s = lib.reassessmentStatus({ id: 'A', category: 'NOT_BREATHING', timestamp: 1000 }, 1000);
        assert.strictEqual(s.state, 'overdue');
        assert.strictEqual(s.hcp, true);
    });
    test('P1 -> P1 Hold and P1 -> Not Breathing count as worsening; Not Breathing -> P1 does not', () => {
        assert.strictEqual(lib.categoryWorsened('P1', 'P1_HOLD'), true);
        assert.strictEqual(lib.categoryWorsened('P1', 'NOT_BREATHING'), true);
        assert.strictEqual(lib.categoryWorsened('NOT_BREATHING', 'P1'), false);
    });
    test('legacy TST "DEAD" is migrated to Not Breathing with an audit event', () => {
        const m = lib.migrateLegacyRecords([{ id: 'TST-001', tool: 'TST', category: 'DEAD', reason: 'Apnoeic', timestamp: 5 }]);
        assert.strictEqual(m.records[0].category, 'NOT_BREATHING');
        assert.ok(m.records[0].uid);
        assert.ok(m.events.some(e => e.action === 'CATEGORY_MIGRATED'));
    });
    test('legacy duplicate IDs are reported, not hidden', () => {
        const m = lib.migrateLegacyRecords([{ id: 'X', category: 'P1' }, { id: 'X', category: 'P3' }]);
        assert.strictEqual(m.records.length, 2);
        assert.ok(m.events.some(e => e.action === 'DUPLICATE_ID_FOUND'));
    });
});

group('review: tamper-evident audit', () => {
    test('SHA-256 matches known test vectors', () => {
        assert.strictEqual(lib.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        assert.strictEqual(lib.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        assert.strictEqual(lib.sha256Hex('£'), require('crypto').createHash('sha256').update('£').digest('hex'));
    });
    test('an intact chain verifies; edits, deletions and reordering are detected', () => {
        let chain = [];
        for (let i = 0; i < 5; i++) chain.push(lib.sealAuditEntry({ action: 'X' + i, details: 'd' + i, sysTime: i }, chain[chain.length - 1] || null));
        assert.strictEqual(lib.verifyAuditChain(chain).ok, true);
        const edited = chain.map(e => Object.assign({}, e)); edited[2].details = 'changed';
        assert.strictEqual(lib.verifyAuditChain(edited).ok, false);
        assert.strictEqual(lib.verifyAuditChain(edited).brokenAt, 2);
        assert.strictEqual(lib.verifyAuditChain(chain.filter((_, i) => i !== 1)).ok, false);
        assert.strictEqual(lib.verifyAuditChain([chain[0], chain[2], chain[1]]).ok, false);
    });
    test('imported audit is de-duplicated on repeated imports', () => {
        const a = [lib.sealAuditEntry({ deviceId: 'D1', action: 'A' }, null)];
        const first = lib.mergeImportedAudit([], a, 't1');
        const second = lib.mergeImportedAudit(first.list, a, 't2');
        assert.strictEqual(second.list.length, 1);
        assert.strictEqual(second.added, 0);
    });
    test('csvCell neutralises spreadsheet formulas', () => {
        assert.strictEqual(lib.csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
        assert.strictEqual(lib.csvCell('plain'), '"plain"');
    });
    test('csvCell keeps negative numbers (longitudes west of Greenwich) numeric, but still guards text starting with -', () => {
        assert.strictEqual(lib.csvCell('-2.2426000'), '"-2.2426000"');
        assert.strictEqual(lib.csvCell(-2.24), '"-2.24"');
        assert.strictEqual(lib.csvCell('-1'), '"-1"');
        assert.strictEqual(lib.csvCell('-2+3'), `"'-2+3"`);
        assert.strictEqual(lib.csvCell('-cmd|x'), `"'-cmd|x"`);
        assert.strictEqual(lib.csvCell('+44 7700'), `"'+44 7700"`);
    });
    test('any change to DEAD, and P1 Hold -> Not Breathing, count as deterioration', () => {
        assert.strictEqual(lib.categoryWorsened('P1_HOLD', 'DEAD'), true);
        assert.strictEqual(lib.categoryWorsened('NOT_BREATHING', 'DEAD'), true);
        assert.strictEqual(lib.categoryWorsened('P3', 'DEAD'), true);
        assert.strictEqual(lib.categoryWorsened('P1_HOLD', 'NOT_BREATHING'), true);
        assert.strictEqual(lib.categoryWorsened('DEAD', 'NOT_BREATHING'), false);
        assert.strictEqual(lib.categoryWorsened('DEAD', 'P1'), false);
        assert.strictEqual(lib.categoryWorsened('NOT_BREATHING', 'P1_HOLD'), false);
    });
    test('long allergies and notes survive a handover intact; anything over the limit is reported, never silently cut', () => {
        const allergies = 'Penicillin; '.repeat(80).trim(); // ~960 chars: longer than the old 300 limit
        const notes = 'Blast injury, both legs. '.repeat(300); // ~7500 chars: longer than the old 4000 limit
        const w = lib.buildPatientPayload({ id: 'L-1', uid: 'u1', category: 'P1', allergies, notes }, {}, { now: 1 });
        const v = lib.validatePatientWrapper(JSON.parse(lib.toAsciiJSON(w)), { now: 2 });
        assert.strictEqual(v.data.allergies, allergies);
        assert.strictEqual(v.data.notes, notes);
        assert.ok(!v.meta.warnings.some(x => /shortened/.test(x)));
        const huge = lib.buildPatientPayload({ id: 'L-2', uid: 'u2', category: 'P1', allergies: 'x'.repeat(lib.FIELD_LIMITS.allergies + 5) }, {}, { now: 1 });
        const v2 = lib.validatePatientWrapper(huge, { now: 2 });
        assert.ok(v2.meta.warnings.some(x => /shortened: allergies/.test(x)), v2.meta.warnings.join('|'));
        const all = lib.validateAllPatientsWrapper(lib.buildAllPatientsPayload([{ id: 'L-3', uid: 'u3', category: 'P2', notes: 'y'.repeat(lib.FIELD_LIMITS.notes + 1) }], {}, { now: 1 }), { now: 2 });
        assert.ok(all.meta.warnings.some(x => /shortened: notes/.test(x)));
        Object.keys(lib.FIELD_INPUT_LIMITS).forEach(k => assert.ok(lib.FIELD_INPUT_LIMITS[k] <= lib.FIELD_LIMITS[k], k));
    });
    test('training codes are marked inside the integrity hash, so the mark cannot be stripped unnoticed', () => {
        const w = lib.buildPatientPayload({ id: 'TRAIN-1', uid: 't1', category: 'P2' }, {}, { now: 1, training: true });
        assert.strictEqual(w.trn, 1);
        const v = lib.validatePatientWrapper(JSON.parse(JSON.stringify(w)), { now: 2 });
        assert.strictEqual(v.meta.training, true);
        assert.strictEqual(v.meta.integrityOk, true);
        const stripped = JSON.parse(JSON.stringify(w)); delete stripped.trn;
        assert.strictEqual(lib.validatePatientWrapper(stripped, { now: 2 }).meta.integrityOk, false);
        assert.strictEqual(lib.validatePatientWrapper(lib.buildPatientPayload({ id: 'R-1', uid: 'r1', category: 'P2' }, {}, { now: 1 }), { now: 2 }).meta.training, false);
        const all = lib.buildAllPatientsPayload([{ id: 'TRAIN-2', uid: 't2', category: 'P1' }], { incident: { incidentCode: 'EX-1' } }, { now: 1, training: true });
        const va = lib.validateAllPatientsWrapper(all, { now: 2 });
        assert.strictEqual(va.meta.training, true);
        assert.strictEqual(va.meta.incidentCode, 'EX-1');
    });
    test('incident code: normalised, carried in a patient QR, kept by sanitising, and filled in by a merge', () => {
        assert.strictEqual(lib.normaliseIncidentCode(' mcr 0926! '), 'MCR0926');
        assert.strictEqual(lib.normaliseIncidentCode('a'.repeat(40)).length, 20);
        const w = lib.buildPatientPayload({ id: 'I-1', uid: 'i1', category: 'P3', incidentCode: 'MCR-0926' }, {}, { now: 1 });
        assert.strictEqual(lib.validatePatientWrapper(w, { now: 2 }).data.incidentCode, 'MCR-0926');
        const merged = lib.mergePatientRecords({ id: 'I-1', uid: 'i1', category: 'P3' }, { id: 'I-1', uid: 'i1', category: 'P3', incidentCode: 'MCR-0926' }, {});
        assert.strictEqual(merged.incidentCode, 'MCR-0926');
    });
    test('isoWithOffset includes a UTC offset', () => {
        assert.match(lib.isoWithOffset(1700000000000), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
    });
});

group('review: acknowledgements', () => {
    test('ACK carries record version and payload hash and has integrity', () => {
        const ack = lib.buildAckPayload('A', 'Recv', { uid: 'u', payloadHash: 'abcd1234', recordVersion: 4, now: 1 });
        assert.strictEqual(ack.ph, 'abcd1234');
        assert.strictEqual(lib.verifyAckIntegrity(ack), true);
        ack.pid = 'B';
        assert.strictEqual(lib.verifyAckIntegrity(ack), false);
    });
    test('transfer ACK builds with integrity', () => {
        const t = lib.buildTransferAckPayload('tid', 'ph', 3, 'Recv', { now: 1 });
        assert.strictEqual(t.t, 'MIT_TACK');
        assert.strictEqual(lib.verifyAckIntegrity(t), true);
    });
});

group('review v0.9.0: OS grid references', () => {
    test('OS worked example: OSGB36 52°39′27.2531″N 1°43′4.5177″E -> E 651409.903 N 313177.270', () => {
        const en = lib.osgb36ToEastNorth(52 + 39 / 60 + 27.2531 / 3600, 1 + 43 / 60 + 4.5177 / 3600);
        assert.ok(Math.abs(en.E - 651409.903) < 0.01, 'E ' + en.E);
        assert.ok(Math.abs(en.N - 313177.270) < 0.01, 'N ' + en.N);
        assert.strictEqual(lib.eastNorthToGridRef(en.E, en.N), 'TG 51409 13177');
    });
    test('WGS84 -> grid ref matches the Movable Type reference (TG 51409 13177)', () => {
        assert.strictEqual(lib.toOsGridRef(52.65798, 1.71605), 'TG 51409 13177');
    });
    test('Manchester, London and Edinburgh land in the right 100 km squares', () => {
        assert.ok(/^SJ /.test(lib.toOsGridRef(53.4808, -2.2426)));
        assert.ok(/^TQ /.test(lib.toOsGridRef(51.5074, -0.1278)));
        assert.ok(/^NT /.test(lib.toOsGridRef(55.9533, -3.1883)));
    });
    test('digits option gives 6-figure and letters-only references', () => {
        assert.strictEqual(lib.toOsGridRef(52.65798, 1.71605, 3), 'TG 514 131');
        assert.strictEqual(lib.toOsGridRef(52.65798, 1.71605, 0), 'TG');
    });
    test('outside the grid returns null (Paris, Reykjavik, nonsense)', () => {
        assert.strictEqual(lib.toOsGridRef(48.8566, 2.3522), null);
        assert.strictEqual(lib.toOsGridRef(64.1466, -21.9426), null);
        assert.strictEqual(lib.toOsGridRef('x', 1), null);
        assert.strictEqual(lib.toOsGridRef(null, null), null);
    });
    test('formatCoords uses 5 decimal places and tolerates bad input', () => {
        assert.strictEqual(lib.formatCoords(53.480812345, -2.2426), '53.48081, -2.24260');
        assert.strictEqual(lib.formatCoords(undefined, 1), '');
    });
});

group('review v0.9.0: maps links and routes', () => {
    const pts = [
        { id: 'A', lat: 53.4800, lng: -2.2400 },
        { id: 'B', lat: 53.4900, lng: -2.2400 },
        { id: 'C', lat: 53.4810, lng: -2.2400 },
    ];
    test('mapsLinks builds Google, Apple, OSM and geo links for one point', () => {
        const l = lib.mapsLinks(53.4808, -2.2426, 'P1 <001>');
        assert.ok(l.google.indexOf('https://www.google.com/maps/search/?api=1&query=53.480800,-2.242600') === 0);
        assert.ok(l.googleDirections.indexOf('destination=53.480800,-2.242600') > 0);
        assert.ok(l.apple.indexOf('https://maps.apple.com/?ll=53.480800,-2.242600&q=P1%20%3C001%3E') === 0);
        assert.ok(l.osm.indexOf('mlat=53.480800&mlon=-2.242600') > 0);
        assert.ok(l.geo.indexOf('geo:53.480800,-2.242600') === 0);
        assert.strictEqual(lib.mapsLinks(null, 1), null);
    });
    test('orderNearest is greedy nearest-first from the given start', () => {
        const o = lib.orderNearest(pts, { lat: 53.4895, lng: -2.24 });
        assert.deepStrictEqual(o.map(p => p.id), ['B', 'C', 'A']);
        assert.deepStrictEqual(lib.orderNearest(pts).map(p => p.id), ['A', 'C', 'B']);
        assert.deepStrictEqual(lib.orderNearest([{ lat: 'x' }, null]), []);
    });
    test('googleMapsRouteUrl uses the user as origin and the farthest as destination', () => {
        const r = lib.googleMapsRouteUrl(pts, { lat: 53.4795, lng: -2.24 });
        assert.ok(r.url.indexOf('origin=53.479500,-2.240000') > 0);
        assert.ok(r.url.indexOf('destination=53.490000,-2.240000') > 0);
        assert.ok(r.url.indexOf('waypoints=53.480000,-2.240000|53.481000,-2.240000') > 0);
        assert.strictEqual(r.omitted.length, 0);
    });
    test('without a start point the first casualty is the origin', () => {
        const r = lib.googleMapsRouteUrl(pts);
        assert.ok(r.url.indexOf('origin=53.480000,-2.240000') > 0);
        assert.ok(r.url.indexOf('destination=53.490000,-2.240000') > 0);
        assert.ok(r.url.indexOf('waypoints=53.481000,-2.240000&') > 0);
        const one = lib.googleMapsRouteUrl([pts[0]]);
        assert.ok(one.url.indexOf('origin=') === -1 && one.url.indexOf('destination=53.480000,-2.240000') > 0);
        assert.strictEqual(lib.googleMapsRouteUrl([]), null);
    });
    test('more than 10 points: the nearest 10 are included and the rest reported as omitted', () => {
        const many = Array.from({ length: 14 }, (_, i) => ({ id: 'P' + i, lat: 53.48 + i * 0.001, lng: -2.24 }));
        const r = lib.googleMapsRouteUrl(many, { lat: 53.4799, lng: -2.24 });
        assert.strictEqual(lib.GOOGLE_ROUTE_MAX_POINTS, 10);
        assert.strictEqual(r.included.length, 10);
        assert.strictEqual(r.omitted.length, 4);
        assert.deepStrictEqual(r.omitted.map(p => p.id), ['P10', 'P11', 'P12', 'P13']);
        assert.strictEqual((r.url.match(/\|/g) || []).length, 8); // 9 waypoints
    });
});

group('review v0.9.0: location exports', () => {
    const now = 1760000000000;
    const recs = [
        { uid: 'u1', id: 'DEV-TST-001', category: 'P1', sector: 'Platform 2 & "North"', floor: '1', currentLocation: { lat: 53.4808, lng: -2.2426, acc: 12, timestamp: now - 60000 }, locationConfidence: 'gps-good' },
        { uid: 'u2', id: 'DEV-TST-002', category: 'P3', location: { lat: 53.4810, lng: -2.2430, acc: 70 }, evacuated: true, highRisk: true },
        { uid: 'u3', id: 'DEV-TST-003', category: 'P2' }, // no location: left out
        { uid: 'u4', id: 'DEV-TST-004', category: 'Dead', currentLocation: { lat: 'x' } },
    ];
    test('locationPoints keeps only records with coordinates and builds the place text', () => {
        const p = lib.locationPoints(recs);
        assert.strictEqual(p.length, 2);
        assert.strictEqual(p[0].place, 'Platform 2 & "North", Floor 1');
        assert.strictEqual(p[0].acc, 12);
        assert.strictEqual(p[0].confidence, 'gps-good');
        assert.strictEqual(p[1].evacuated, true);
        assert.strictEqual(p[1].timestamp, null);
        assert.deepStrictEqual(lib.locationPoints(null), []);
    });
    test('GPX has one <wpt> per located casualty plus the CCS, with XML escaping', () => {
        const gpx = lib.buildGpx(recs, { now, ccs: { lat: 53.49, lng: -2.25 } });
        assert.ok(gpx.indexOf('<?xml version="1.0"') === 0);
        assert.strictEqual((gpx.match(/<wpt /g) || []).length, 3);
        assert.ok(gpx.indexOf('<wpt lat="53.4808000" lon="-2.2426000">') > 0);
        assert.ok(gpx.indexOf('Platform 2 &amp; &quot;North&quot;') > 0);
        assert.ok(gpx.indexOf('<time>2025-10-09T08:52:20.000Z</time>') > 0);
        assert.ok(gpx.indexOf('<name>CCS</name>') > 0);
        assert.ok(gpx.indexOf('P3 HIGH RISK') > 0 && gpx.indexOf('EVACUATED') > 0);
        assert.ok(/<\/gpx>\n$/.test(gpx));
    });
    test('KML has a style per category, one Placemark per casualty and lon,lat order', () => {
        const kml = lib.buildKml(recs, { now });
        assert.strictEqual((kml.match(/<Style id="cat-/g) || []).length, lib.CATEGORIES.length);
        assert.strictEqual((kml.match(/<Placemark>/g) || []).length, 2);
        assert.ok(kml.indexOf('<coordinates>-2.2426000,53.4808000,0</coordinates>') > 0);
        assert.ok(kml.indexOf('<styleUrl>#cat-P1</styleUrl>') > 0);
        assert.ok(kml.indexOf('&amp; &quot;North&quot;') > 0);
    });
    test('GeoJSON is valid JSON with [lng, lat] coordinates and grid refs', () => {
        const gj = JSON.parse(lib.buildGeoJson(recs, { now, name: 'Test', ccs: { lat: 53.49, lng: -2.25 } }));
        assert.strictEqual(gj.type, 'FeatureCollection');
        assert.strictEqual(gj.name, 'Test');
        assert.strictEqual(gj.features.length, 3);
        assert.deepStrictEqual(gj.features[0].geometry.coordinates, [-2.2426, 53.4808]);
        assert.strictEqual(gj.features[0].properties.osGridRef, 'SJ 83997 98258');
        assert.strictEqual(gj.features[0].properties.recordedAt, new Date(now - 60000).toISOString());
        assert.strictEqual(gj.features[1].properties.highRisk, true);
        assert.strictEqual(gj.features[2].properties.id, 'CCS');
    });
});

group('review v0.9.0: reading a device fix', () => {
    const now = 1760000000000;
    test('a tight fix with altitude is probably satellite', () => {
        const c = lib.classifyLocationFix({ lat: 53.48, lng: -2.24, acc: 8, altitude: 40, timestamp: now - 5000 }, now);
        assert.strictEqual(c.ok, true);
        assert.strictEqual(c.likelySource, 'gps');
        assert.strictEqual(c.ageState, 'fresh');
        assert.strictEqual(c.ageMs, 5000);
        assert.strictEqual(c.indoorHint, false);
    });
    test('a wide fix with no altitude is probably Wi-Fi / mast (indoors)', () => {
        const c = lib.classifyLocationFix({ lat: 53.48, lng: -2.24, acc: 85, timestamp: now - 120000 }, now);
        assert.strictEqual(c.likelySource, 'network');
        assert.strictEqual(c.indoorHint, true);
        assert.strictEqual(c.ageState, 'stale');
    });
    test('age states: old after five minutes, unknown without a timestamp', () => {
        assert.strictEqual(lib.classifyLocationFix({ lat: 1, lng: 1, acc: 20, timestamp: now - 6 * 60000 }, now).ageState, 'old');
        const u = lib.classifyLocationFix({ lat: 1, lng: 1, acc: 20 }, now);
        assert.strictEqual(u.ageState, 'unknown');
        assert.strictEqual(u.likelySource, 'unknown');
    });
    test('no fix at all', () => {
        const n = lib.classifyLocationFix(null, now);
        assert.strictEqual(n.ok, false);
        assert.strictEqual(n.likelySource, 'none');
        assert.strictEqual(lib.classifyLocationFix({}, now).ok, false);
    });
    test('patientStage: explicit atCcs wins, sector label is the fallback, evacuated beats both', () => {
        assert.strictEqual(lib.patientStage({ sector: 'Inner Cordon' }), 'field');
        assert.strictEqual(lib.patientStage({ sector: 'Casualty Clearing' }), 'ccs');
        assert.strictEqual(lib.patientStage({ area: 'CCS bay 2' }), 'ccs');
        assert.strictEqual(lib.patientStage({ sector: 'Casualty Clearing', atCcs: false }), 'field');
        assert.strictEqual(lib.patientStage({ sector: 'Inner Cordon', atCcs: true }), 'ccs');
        assert.strictEqual(lib.patientStage({ atCcs: true, evacuated: true }), 'evacuated');
        assert.strictEqual(lib.patientStage(null), 'field');
        const c = lib.stageCounts([{ sector: 'A' }, { atCcs: true }, { evacuated: true, evacDest: 'QEHB' }, { evacuated: true, evacDest: ' QEHB ' }, { evacuated: true }]);
        assert.deepStrictEqual(c, { field: 1, ccs: 1, evacuated: 3, hospitals: { QEHB: 2, 'Destination not recorded': 1 } });
        assert.ok(lib.DEFAULT_HOSPITALS.length > 5);
    });
    test('atCcs and ccsAt survive the sanitiser, the handover QR and the all-patient transfer', () => {
        const s = lib.sanitisePatientRecord({ id: 'X-TST-001', category: 'P2', atCcs: true, ccsAt: 1700000000000, evacDest: 'Heartlands Hospital' });
        assert.strictEqual(s.atCcs, true); assert.strictEqual(s.ccsAt, 1700000000000);
        assert.strictEqual(lib.sanitisePatientRecord({ id: 'X', category: 'P2' }).atCcs, undefined, 'older phones leave it unset so the sector fallback applies');
        const w = lib.buildPatientPayload({ id: 'X-TST-001', uid: 'u1', category: 'P2', atCcs: true, ccsAt: 123, timestamp: 1 }, {}, { now: 1700000000000 });
        assert.strictEqual(w.d.cc, 1); assert.strictEqual(w.d.cca, 123);
        const dec = lib.decompressData(w.d);
        assert.strictEqual(dec.atCcs, true); assert.strictEqual(dec.ccsAt, 123);
        assert.strictEqual(lib.decompressData({ i: 'Y', c: 'P3' }).atCcs, false);
        // Regression: 'ca' used to carry both createdAt and ccsAt, so a handover at the CCS lost createdAt
        // and every received record gained a ccsAt. createdAt must come through untouched, ccsAt only when set.
        const w2 = lib.buildPatientPayload({ id: 'X-TST-002', uid: 'u2', category: 'P2', createdAt: 1000, atCcs: true, ccsAt: 5000, timestamp: 1 }, {}, { now: 1700000000000 });
        assert.strictEqual(w2.d.ca, 1000); assert.strictEqual(w2.d.cca, 5000);
        const dec2 = lib.decompressData(w2.d);
        assert.strictEqual(dec2.createdAt, 1000); assert.strictEqual(dec2.ccsAt, 5000);
        const w3 = lib.buildPatientPayload({ id: 'X-TST-003', uid: 'u3', category: 'P3', createdAt: 1000, timestamp: 1 }, {}, { now: 1700000000000 });
        const dec3 = lib.decompressData(w3.d);
        assert.strictEqual(dec3.createdAt, 1000); assert.strictEqual(dec3.ccsAt, null, 'a casualty never at the CCS has no ccsAt');
        // A QR from an older phone (<= 0.17.2) at the CCS still yields a ccsAt.
        assert.strictEqual(lib.decompressData({ i: 'Z', c: 'P2', cc: 1, ca: 777 }).ccsAt, 777);
        assert.ok(lib.ALL_PATIENT_FIELD_ORDER.indexOf('atCcs') > -1 && lib.ALL_PATIENT_FIELD_ORDER.indexOf('ccsAt') > -1);
    });
    test('describeGeoError explains each code and tailors the fix to the phone', () => {
        const ios = lib.describeGeoError(1, 'ios');
        assert.strictEqual(ios.kind, 'denied');
        assert.strictEqual(ios.retry, false);
        assert.ok(ios.help.indexOf('iPhone') >= 0);
        const and = lib.describeGeoError(1, 'android');
        assert.ok(and.help.indexOf('Android') >= 0);
        assert.ok(and.help.indexOf('padlock') >= 0, 'browser on Android: padlock route');
        const inst = lib.describeGeoError(1, 'android', true);
        assert.ok(inst.help.indexOf('padlock') < 0, 'installed app has no address bar, so no padlock step');
        assert.ok(inst.help.indexOf('App info') >= 0 && inst.help.indexOf('Permissions') >= 0, 'installed app: App info → Permissions');
        assert.ok(Array.isArray(inst.steps) && inst.steps.length >= 3);
        assert.ok(inst.note && inst.note.indexOf('will not ask again') >= 0);
        assert.ok(lib.describeGeoError(1, 'ios', true).help.indexOf('Add to Home Screen') >= 0);
        const fx = lib.describeGeoError(1, 'android', true, 'firefox');
        assert.ok(fx.help.indexOf('Firefox') >= 0 && fx.help.indexOf('Site permissions') >= 0, 'installed from Firefox: Firefox steps');
        assert.ok(fx.help.indexOf('App info') < 0, 'no Chrome WebAPK step for a Firefox install');
        assert.ok(lib.describeGeoError(1, 'android', false, 'samsung').help.indexOf('Samsung Internet') >= 0);
        assert.strictEqual(lib.describeGeoError(2).kind, 'unavailable');
        assert.strictEqual(lib.describeGeoError(2).retry, true);
        assert.strictEqual(lib.describeGeoError(3).kind, 'timeout');
        assert.ok(lib.describeGeoError(3).help.indexOf('pin') >= 0);
        assert.strictEqual(lib.describeGeoError(99).kind, 'unsupported');
        assert.strictEqual(lib.describeGeoError(undefined).retry, false);
    });
});

group('v0.11.0: demo incident', () => {
    const now = Date.UTC(2026, 9, 15, 12, 0, 0);
    const d = lib.buildDemoScenario({ now });
    test('24 casualties covering every category, from four phones', () => {
        assert.strictEqual(d.records.length, 24);
        lib.CATEGORIES.forEach(c => assert.ok(d.records.some(r => r.category === c), 'missing ' + c));
        assert.strictEqual(new Set(d.records.map(r => r.deviceId)).size, 4);
        assert.strictEqual(d.devices.length, 4);
        assert.ok(d.incident.training && d.incident.demo);
    });
    test('IDs and uids are unique and every record is recognised as demo', () => {
        assert.strictEqual(new Set(d.records.map(r => r.id)).size, d.records.length);
        assert.strictEqual(new Set(d.records.map(r => r.uid)).size, d.records.length);
        d.records.forEach(r => { assert.ok(lib.isDemoRecord(r)); assert.ok(lib.isDemoRecord(lib.sanitisePatientRecord(r)), 'uid survives sanitising'); });
        assert.ok(!lib.isDemoRecord({ uid: 'abc', id: 'X-TST-001' }));
    });
    test('records survive sanitising (QR / commander server) with category, location and interventions intact', () => {
        d.records.forEach(r => {
            const s = lib.sanitisePatientRecord(r);
            assert.strictEqual(s.category, r.category);
            assert.strictEqual(s.id, r.id);
            assert.deepStrictEqual(Object.keys(s.interventions).sort(), Object.keys(r.interventions).sort());
        });
        assert.ok(d.records.filter(r => r.currentLocation && r.currentLocation.lat).length >= 23);
        assert.ok(d.records.some(r => !(r.currentLocation && r.currentLocation.lat)), 'one casualty without a position');
    });
    test('nothing happens in the future and timers look real', () => {
        d.records.forEach(r => {
            assert.ok(r.timestamp <= now && r.createdAt <= now && r.updatedAt <= now, r.id);
            Object.keys(r.interventions).forEach(k => assert.ok(r.interventions[k].ts <= now));
        });
        const st = d.records.filter(r => !r.evacuated).map(r => lib.reassessmentStatus(r, now).state);
        assert.ok(st.includes('overdue') && st.includes('ok'));
        assert.ok(d.records.some(r => r.evacuated && r.evacDest));
        assert.ok(d.records.some(r => r.lastDeteriorationAt), 'a deterioration');
        assert.ok(d.records.some(r => r.handoverState === 'pending'));
        assert.ok(d.records.some(r => r.injuries.length && r.interventions.Tourniquet && !r.evacuated));
    });
    test('v0.14.1: the triage card number survives sanitising, cloning, the compact QR payload and a merge', () => {
        const r = lib.sanitisePatientRecord({ id: 'A-1', uid: 'u1', category: 'P2', cardNo: ' 0427 ' });
        assert.strictEqual(r.cardNo, '0427');
        assert.strictEqual(lib.clonePatientRecord(r).cardNo, '0427');
        const w = lib.buildPatientPayload(r, { ttlMs: 60000 }, { now: 1700000000000 });
        const back = lib.validatePatientWrapper(JSON.parse(JSON.stringify(w)), { now: 1700000000000 });
        assert.strictEqual(back.ok, true);
        assert.strictEqual(back.data.cardNo, '0427');
        const merged = lib.mergePatientRecords({ id: 'A-1', uid: 'u1', category: 'P2', cardNo: '' }, { id: 'A-1', uid: 'u1', category: 'P2', cardNo: '0427', fts: { cardNo: 5 } }, { recordVersion: 2, sender: 'Other' });
        assert.strictEqual(merged.cardNo, '0427');
    });
    test('v0.14.0: casualties at the CCS and evacuated to listed hospitals show as such on the commander screen', () => {
        const sc = lib.stageCounts(d.records);
        assert.ok(sc.field >= 5 && sc.ccs >= 10 && sc.evacuated >= 3, JSON.stringify(sc));
        d.records.filter(r => r.atCcs).forEach(r => assert.ok(r.ccsAt && r.ccsAt <= now && r.ccsAt >= r.createdAt, r.id));
        d.records.filter(r => r.evacuated).forEach(r => { assert.ok(r.evacAt && r.evacAt <= now, r.id); assert.ok(lib.DEFAULT_HOSPITALS.indexOf(r.evacDest) > -1, r.evacDest); });
        d.records.filter(r => r.sector === 'Inner Cordon').forEach(r => assert.ok(!r.atCcs || r.locationHistory.length > 1, r.id));
    });
    test('the same demo is built every time (fixed uids, so a reload replaces rather than duplicates)', () => {
        const again = lib.buildDemoScenario({ now: now + 5000 });
        assert.deepStrictEqual(again.records.map(r => r.uid), d.records.map(r => r.uid));
    });
    test('scripted events play out as time passes', () => {
        const later = lib.buildDemoScenario({ now: now + 300000, elapsedMs: 300000 });
        assert.strictEqual(later.records.length, 26);
        assert.ok(later.records.filter(r => r.evacuated).length > d.records.filter(r => r.evacuated).length);
        assert.ok(!later.records.some(r => r.category === 'NOT_BREATHING'), 'the not-breathing casualty is reassessed');
        assert.strictEqual(later.incident.nextEventInMs, null);
        later.records.forEach(r => assert.ok(r.updatedAt <= now + 300000));
        const early = lib.buildDemoScenario({ now: now + 10000, elapsedMs: 10000 });
        assert.strictEqual(early.records.length, 24);
        assert.strictEqual(early.incident.nextEventInMs, 20000);
    });
});

(async () => {
    console.log('\nreview: compressed multi-part transfer (async)');
    async function atest(name, fn) {
        try { await fn(); console.log('  ✓ ' + name); passed++; }
        catch (e) { console.error('  ✗ ' + name); console.error('    ' + (e && e.stack ? e.stack : e)); failed++; }
    }
    const now = 1700000000000;
    const many = Array.from({ length: 60 }, (_, i) => ({ id: 'DEV-TST-' + String(i).padStart(3, '0'), uid: 'u' + i, category: ['P1', 'P2', 'P3'][i % 3], notes: 'Blast injury 💥, lacerations to legs, Zoë', sector: 'Inner Cordon', triager: 'Medic ' + (i % 4), timestamp: now - i * 1000 }));
    await atest('compression cuts QR count and round-trips out of order', async () => {
        const plain = lib.buildAllPatientsTransfer(many, {}, { now, sender: 'A' });
        const z = await lib.buildAllPatientsTransferAsync(many, {}, { now, sender: 'A' });
        assert.strictEqual(z.enc, 'z1');
        assert.ok(z.totalChunks * 3 < plain.totalChunks, `compressed ${z.totalChunks} vs plain ${plain.totalChunks}`);
        const chunks = z.chunks.slice().reverse().concat([z.chunks[0]]);
        chunks.forEach(c => assert.ok(lib.toAsciiJSON(c).length <= lib.ALL_QR_CHUNK_SOFT_LIMIT + 5, 'chunk within QR size'));
        const r = await lib.reassembleAllPatientChunksAsync(chunks.map(c => JSON.parse(lib.toAsciiJSON(c))), { now });
        assert.strictEqual(r.ok, true, r.reason);
        assert.strictEqual(r.data.length, 60);
        assert.strictEqual(r.data[0].notes, many[0].notes);
    });
    await atest('uncompressed chunks stay within the QR size even with many escaped quotes', async () => {
        const t = lib.buildAllPatientsTransfer(many, { maxChars: 1400 }, { now });
        t.chunks.forEach(c => assert.ok(lib.toAsciiJSON(c).length <= 1400, 'len ' + lib.toAsciiJSON(c).length));
        assert.strictEqual(lib.reassembleAllPatientChunks(t.chunks, { now }).ok, true);
    });
    await atest('single compressed QR decodes', async () => {
        const z = await lib.buildAllPatientsTransferAsync(many.slice(0, 2), {}, { now });
        assert.strictEqual(z.mode, 'single');
        const txt = await lib.decodeTransportText(z.qrText);
        assert.strictEqual(lib.validateAllPatientsWrapper(JSON.parse(txt), { now }).ok, true);
    });
    await atest('compressed QR decodes without DecompressionStream (iOS < 16.4) via the bundled pako fallback', async () => {
        const z = await lib.buildAllPatientsTransferAsync(many.slice(0, 2), {}, { now });
        assert.ok(lib.isCompressedTransport(z.qrText));
        const native = await lib.decodeTransportText(z.qrText);
        const saved = { C: globalThis.CompressionStream, D: globalThis.DecompressionStream, pako: globalThis.pako };
        try {
            delete globalThis.CompressionStream; delete globalThis.DecompressionStream; delete globalThis.pako;
            assert.strictEqual(lib.compressionSupported(), false);
            await assert.rejects(() => lib.decodeTransportText(z.qrText), /cannot decompress/);
            globalThis.pako = require('../vendor/pako_inflate.min.js');
            assert.strictEqual(await lib.decodeTransportText(z.qrText), native);
        } finally {
            globalThis.CompressionStream = saved.C; globalThis.DecompressionStream = saved.D;
            if (saved.pako) globalThis.pako = saved.pako; else delete globalThis.pako;
        }
    });
    console.log('\nlib: v0.19.6 clinical checks (v0.19.5 test: no tests for these)');
    await test('MITT breathing rate: 12 to 23 is YES; 11 and 24 are NO', () => {
        const y = lib.MITT_COUNT.rr.yesIf;
        assert.deepStrictEqual([10, 11, 12, 13, 22, 23, 24, 30].map(y), [false, false, true, true, true, true, false, false]);
    });
    await test('MITT heart rate: 100 or more is YES; 99 is NO', () => {
        const y = lib.MITT_COUNT.hr.yesIf;
        assert.deepStrictEqual([60, 99, 100, 101, 140].map(y), [false, false, true, true, true]);
    });
    await test('a counted rate within 4 of a cut-off is flagged; one further away is not', () => {
        assert.strictEqual(lib.countNearCutoff('rr', 12), true);
        assert.strictEqual(lib.countNearCutoff('rr', 8), true);
        assert.strictEqual(lib.countNearCutoff('rr', 16), true);
        assert.strictEqual(lib.countNearCutoff('rr', 20), true);
        assert.strictEqual(lib.countNearCutoff('rr', 28), false);
        assert.strictEqual(lib.countNearCutoff('rr', 4), false);
        assert.strictEqual(lib.countNearCutoff('hr', 96), true);
        assert.strictEqual(lib.countNearCutoff('hr', 120), false);
        assert.strictEqual(lib.countNearCutoff('voice', 12), false);
    });
    await test('v0.22.4: a live-sharing report is filled by size, so long notes never make a report the server refuses', () => {
        const mk = (i, notes) => ({ uid: 'u' + i, id: 'P' + i, category: 'P2', notes });
        const longOnes = Array.from({ length: 60 }, (_, i) => mk(i, 'Long handover note. '.repeat(500)));
        const b = lib.takeReportBatch(longOnes, 200);
        const bytes = Buffer.byteLength(JSON.stringify({ deviceId: 'ABCDEFGH', clientNow: Date.now(), records: b }));
        assert.ok(b.length > 1 && b.length < 60, `took ${b.length}`);
        assert.ok(bytes < 512 * 1024, `report is ${bytes} bytes`);
        // Non-Latin notes take 2 bytes a letter: counted as bytes, not letters.
        const cyr = Array.from({ length: 30 }, (_, i) => mk(i, 'Пациент без сознания. '.repeat(450)));
        assert.ok(Buffer.byteLength(JSON.stringify(lib.takeReportBatch(cyr, 200))) < 512 * 1024);
        // Small casualties still go 200 at a time, and one casualty always goes even if it is big on its own.
        assert.strictEqual(lib.takeReportBatch(Array.from({ length: 250 }, (_, i) => mk(i, 'x')), 200).length, 200);
        assert.strictEqual(lib.takeReportBatch([mk(1, 'y'.repeat(20000))], 200, 1000).length, 1);
        assert.deepStrictEqual(lib.takeReportBatch([], 200), []);
    });
    await test('time of death is kept only while the category is Dead', () => {
        assert.strictEqual(lib.todAfterChange('DEAD', '16:26 30/10/2026', ''), '16:26 30/10/2026');
        assert.strictEqual(lib.todAfterChange('DEAD', '', '16:26 30/10/2026'), '16:26 30/10/2026', 'kept on a Dead re-triage with no new time');
        assert.strictEqual(lib.todAfterChange('P1', '', '16:26 30/10/2026'), '', 'cleared when the casualty is breathing');
        assert.strictEqual(lib.todAfterChange('NOT_BREATHING', '16:26', '16:26'), '');
    });
    await test('category changes by hand: clinicians any; others only more urgent, never to or from Not breathing, Dead or P1 Hold', () => {
        const ok = (role, a, b) => lib.canChangeCategory(role, a, b).ok;
        assert.strictEqual(ok('HCP', 'NOT_BREATHING', 'P3'), true);
        assert.strictEqual(ok('HCP', 'P1', 'DEAD'), true);
        assert.strictEqual(ok('NON_HCP', 'NOT_BREATHING', 'P3'), false, 'the v0.19.5 test case');
        assert.strictEqual(ok('NON_HCP', 'P1', 'P3'), false, 'less urgent');
        assert.strictEqual(ok('NON_HCP', 'P2', 'P3'), false);
        assert.strictEqual(ok('NON_HCP', 'P3', 'P2'), true, 'more urgent');
        assert.strictEqual(ok('NON_HCP', 'P2', 'P1'), true);
        assert.strictEqual(ok('NON_HCP', 'P1', 'DEAD'), false);
        assert.strictEqual(ok('NON_HCP', 'P1', 'P1_HOLD'), false);
        assert.strictEqual(ok('NON_HCP', 'DEAD', 'P1'), false);
        assert.strictEqual(ok('NON_HCP', 'P1_HOLD', 'P1'), false);
        assert.strictEqual(ok('NON_HCP', 'P2', 'P2'), true, 'no change');
        assert.match(lib.canChangeCategory('NON_HCP', 'P1', 'P3').why, /Re-triage/);
    });
    await test('map bubbles: coloured by the most urgent casualty, Not Breathing straight after P1, evacuated only when nobody else', () => {
        const S = (cats, evac) => lib.clusterSummary(cats.map((c, i) => ({ category: c, evacuated: !!(evac && evac[i]) })));
        assert.strictEqual(S(['P3', 'P3', 'P3', 'P3', 'P3', 'P3', 'P3', 'P3', 'P3', 'NOT_BREATHING']).top, 'NOT_BREATHING');
        assert.strictEqual(S(['P2', 'NOT_BREATHING', 'P1']).top, 'P1');
        assert.strictEqual(S(['P2', 'P1_HOLD', 'NOT_BREATHING']).top, 'NOT_BREATHING');
        assert.strictEqual(S(['P3', 'DEAD']).top, 'P3');
        assert.deepStrictEqual(S(['P3', 'P1', 'P3', 'DEAD']).counts, [{ category: 'P1', n: 1 }, { category: 'P3', n: 2 }, { category: 'DEAD', n: 1 }]);
        const e = S(['P1', 'P3'], [true, false]);
        assert.strictEqual(e.top, 'P3'); assert.strictEqual(e.onScene, true);
        const all = S(['P1', 'P3'], [true, true]);
        assert.strictEqual(all.top, 'P1'); assert.strictEqual(all.onScene, false);
    });
    test('recorded in error: kept, but not counted; its number is free; a real copy from another phone brings it back', () => {
        const v = { uid: 'v1', id: 'T1', category: 'P1', timestamp: 1000, voidedAt: 2000, voidedBy: 'A', _rev: 2 };
        assert.strictEqual(lib.stageCounts([v, { uid: 'x', id: 'T2', category: 'P3' }]).field, 1);
        assert.strictEqual(lib.debriefTimings([v]).count, 0);
        const s = lib.sanitisePatientRecord(v);
        assert.strictEqual(s.voidedAt, 2000); assert.strictEqual(s.voidedBy, 'A');
        assert.ok(!('voidedAt' in lib.clonePatientRecord(lib.sanitisePatientRecord({ uid: 'x', id: 'T2', category: 'P3' }))));
        assert.strictEqual(lib.matchIncomingRecord({ uid: 'n', id: 'T1' }, [v]).how, 'none');
        const back = lib.mergePatientRecordsDetailed(v, { uid: 'v1', id: 'T1', category: 'P1', _rev: 1 }, { sender: 'B' });
        assert.ok(!lib.isVoided(back.record)); assert.ok(back.changes.some(c => c.field === 'voidedAt'));
    });

    console.log('\nsecond-opinion review, December 2026 (docs/perplexity-fixes.md)');
    const T0 = 1700000000000, MIN = 60000;
    // Both ways a casualty arrives: one QR (mergePatientRecordsDetailed) and a transfer of many (mergeAllPatientRecords).
    const bothMerges = (local, incoming, meta) => [
        lib.mergePatientRecordsDetailed(local, incoming, Object.assign({ sender: 'B' }, meta || {})),
        (() => { const r = lib.mergeAllPatientRecords([local], [incoming], Object.assign({ sender: 'B' }, meta || {})); return { record: r.records[0], changes: r.report[0].changes, conflicts: r.report[0].conflicts }; })(),
    ];
    test('F05: a merged MITT assessment brings its own tool, time and assessor, so both phones have the same next check', () => {
        const local = { uid: 'u', id: 'A', category: 'P3', tool: 'TST', timestamp: T0, createdAt: T0, createdBy: 'Ann', triager: 'Ann', reason: 'Walking', updatedAt: T0 };
        const incoming = { uid: 'u', id: 'A', category: 'P1', tool: 'MITT', timestamp: T0 + MIN, lastReassessed: T0 + MIN, createdAt: T0, createdBy: 'Ann', triager: 'Bob', reason: 'Heart Rate 100 or More', updatedAt: T0 + MIN };
        bothMerges(local, incoming).forEach(({ record: r }) => {
            assert.deepStrictEqual([r.category, r.tool, r.timestamp, r.triager, r.reason, r.createdBy, r.createdAt], ['P1', 'MITT', T0 + MIN, 'Bob', 'Heart Rate 100 or More', 'Ann', T0]);
            assert.strictEqual(lib.nextReassessmentDue(r), lib.nextReassessmentDue(incoming));
        });
        // The same category triaged again later with the other tool: the later assessment sets the interval.
        const again = Object.assign({}, incoming, { category: 'P1' }), was = Object.assign({}, local, { category: 'P1' });
        bothMerges(was, again).forEach(({ record: r }) => assert.strictEqual(lib.nextReassessmentDue(r), lib.nextReassessmentDue(again)));
        // A less urgent category that is not applied leaves the local assessment alone.
        bothMerges(again, Object.assign({}, local, { timestamp: T0 + 5 * MIN })).forEach(({ record: r, conflicts }) => { assert.deepStrictEqual([r.category, r.tool, r.triager], ['P1', 'MITT', 'Bob']); assert.strictEqual(conflicts.length, 1); });
    });
    test('F06: "no penicillin allergy" and "penicillin" are both kept and flagged, whichever came first', () => {
        [['no penicillin allergy', 'penicillin'], ['penicillin', 'No penicillin allergy'], ['NKDA', 'latex']].forEach(([a, b]) => bothMerges({ uid: 'u', id: 'A', category: 'P2', allergies: a }, { uid: 'u', id: 'A', category: 'P2', allergies: b }).forEach(({ record, conflicts }) => {
            assert.strictEqual(record.allergies, a + '; ' + b);
            assert.ok(conflicts.some(c => c.field === 'allergies' && c.local === a && c.incoming === b), a + ' / ' + b);
            assert.ok(record.importConflicts.some(c => c.field === 'allergies' && c.from === 'B'));
            // The same code again adds nothing and flags nothing new.
            const twice = lib.mergePatientRecordsDetailed(record, { uid: 'u', id: 'A', category: 'P2', allergies: b }, { sender: 'B' });
            assert.strictEqual(twice.record.allergies, record.allergies); assert.strictEqual(twice.conflicts.length, 0);
        }));
        const m = (a, b) => lib.mergePatientRecordsDetailed({ id: 'A', category: 'P2', allergies: a }, { id: 'A', allergies: b }, {});
        assert.strictEqual(m('Penicillin, latex', 'LATEX').record.allergies, 'Penicillin, latex', 'the same entry is not repeated');
        assert.strictEqual(m('no allergy to penicillin, latex', 'latex').record.allergies, 'no allergy to penicillin, latex; latex', 'a denial is not split at its comma');
        assert.strictEqual(m('Penicillin', 'Latex').conflicts.length, 0);
    });
    test('F07: only a casualty who ends up Dead has a time of death', () => {
        const alive = { uid: 'u', id: 'A', category: 'P3', timestamp: T0 }, dead = { uid: 'u', id: 'A', category: 'DEAD', tod: '10:05 01/12/2026', fts: { tod: T0 + MIN }, timestamp: T0 + MIN };
        const m = (l, i, category) => lib.mergePatientRecordsDetailed(l, i, { sender: 'B', resolutions: category ? { category } : {} });
        assert.strictEqual(m(alive, dead, 'local').record.tod || '', '');
        assert.strictEqual(m(alive, dead).record.tod || '', '', 'not decided yet: still P3');
        assert.strictEqual(m(alive, dead, 'incoming').record.tod, dead.tod);
        const back = m(dead, alive, 'incoming');
        assert.deepStrictEqual([back.record.category, back.record.tod], ['P3', '']);
        assert.ok(back.changes.some(c => c.field === 'tod' && c.from === dead.tod), 'the removed time is reported for the audit trail');
        assert.strictEqual(m(dead, alive, 'local').record.tod, dead.tod);
        const corrected = Object.assign({}, dead, { tod: '10:09 01/12/2026', fts: { tod: T0 + 2 * MIN } });
        assert.strictEqual(m(dead, corrected).record.tod, corrected.tod, 'a later correction wins');
        assert.strictEqual(m(corrected, dead).record.tod, corrected.tod);
        assert.strictEqual(lib.sanitisePatientRecord({ id: 'A', category: 'P3', tod: '10:05' }).tod, '', 'new records too');
        assert.strictEqual(lib.sanitisePatientRecord({ id: 'A', category: 'DEAD', tod: '10:05' }).tod, '10:05');
    });
    test('F08: a move to the casualty clearing station is merged with its time; a later undo wins; "never marked" undoes nothing', () => {
        const field = { uid: 'u', id: 'A', category: 'P2', sector: 'Inner Cordon', atCcs: false, fts: { sector: T0 } };
        const atCcs = { uid: 'u', id: 'A', category: 'P2', sector: 'Casualty clearing station', atCcs: true, ccsAt: T0 + 5 * MIN, fts: { sector: T0 + 5 * MIN, atCcs: T0 + 5 * MIN } };
        bothMerges(field, atCcs).forEach(({ record: r, changes }) => {
            assert.deepStrictEqual([lib.patientStage(r), r.atCcs, r.ccsAt, r.sector], ['ccs', true, T0 + 5 * MIN, 'Casualty clearing station']);
            assert.ok(changes.some(c => c.field === 'atCcs'));
        });
        const undone = Object.assign({}, atCcs, { atCcs: false, ccsAt: null, fts: { atCcs: T0 + 9 * MIN } });
        bothMerges(atCcs, undone).forEach(({ record: r }) => assert.deepStrictEqual([r.atCcs, r.ccsAt], [false, null]));
        bothMerges(undone, atCcs).forEach(({ record: r }) => assert.strictEqual(r.atCcs, false, 'an older mark does not come back'));
        bothMerges(atCcs, field).forEach(({ record: r }) => assert.deepStrictEqual([r.atCcs, r.ccsAt], [true, T0 + 5 * MIN]));
        // Over a real QR, where a missing mark is read as false.
        const viaQr = lib.validatePatientWrapper(lib.buildPatientPayload(atCcs, {}, { now: T0 + 6 * MIN }), { now: T0 + 6 * MIN }).data;
        assert.strictEqual(lib.patientStage(lib.mergePatientRecords(field, viaQr, {})), 'ccs');
    });
    test('F09: the departure time survives a single-casualty QR; without one the debrief says it is an estimate', () => {
        const e = { uid: 'u', id: 'A', category: 'P1', tool: 'TST', timestamp: T0, createdAt: T0, evacuated: true, evacAt: T0 + 10 * MIN, updatedAt: T0 + 25 * MIN };
        const got = lib.validatePatientWrapper(lib.buildPatientPayload(e, {}, { now: T0 + 26 * MIN }), { now: T0 + 26 * MIN }).data;
        assert.strictEqual(got.evacAt, e.evacAt);
        const t = lib.debriefTimings([got]);
        assert.strictEqual(t.p1SceneMedianMins, 10);
        assert.strictEqual(t.rows.find(r => r.key === 'firstEvac').note, '');
        assert.match(lib.debriefTimings([Object.assign({}, got, { evacAt: null })]).rows.find(r => r.key === 'firstEvac').note, /estimated/);
        assert.strictEqual(lib.mergePatientRecords(Object.assign({}, e, { evacAt: null }), got, {}).evacAt, e.evacAt, 'fills a missing time');
    });
    test('S06: location history keeps only known fields at a safe length, and the checked position; injury marks are capped', () => {
        const s = lib.sanitisePatientRecord({ id: 'A', uid: 'u', category: 'P1', locationHistory: [{ lat: 51.5, lng: -0.1, at: 5, user: 'Ann', reason: 'x'.repeat(50000), evil: { a: [1] }, big: 'y'.repeat(9999) }, { lat: 'nope', lng: 999, at: 6 }, { location: { lat: 52, lng: -1 }, at: 7 }],
            injuries: Array.from({ length: 5000 }, (_, i) => ({ region: 'Legs', x: 0.5, y: 0.5, ts: i })) });
        assert.ok(JSON.stringify(s.locationHistory).length < 1000);
        const [a, b, c] = s.locationHistory;
        assert.deepStrictEqual([a.lat, a.lng, a.at, a.user, a.reason.length, 'evil' in a, 'big' in a], ['51.5000000', '-0.1000000', 5, 'Ann', 80, false, false]);
        assert.ok(!('lat' in b) && !('lng' in b), 'an impossible position is dropped');
        assert.strictEqual(c.lat, '52.0000000');
        assert.strictEqual(s.injuries.length, 60);
    });
    await atest('S13: a tiny transfer that unpacks to a huge size is refused, with and without DecompressionStream', async () => {
        const bomb = 'MITZ1:' + require('zlib').deflateSync(Buffer.alloc(40 * 1024 * 1024)).toString('base64');
        await assert.rejects(lib.decodeTransportText(bomb), /too large/);
        const saved = { C: globalThis.CompressionStream, pako: globalThis.pako };
        try { delete globalThis.CompressionStream; globalThis.pako = require('../vendor/pako_inflate.min.js'); await assert.rejects(lib.decodeTransportText(bomb), /too large/); }
        finally { globalThis.CompressionStream = saved.C; if (saved.pako) globalThis.pako = saved.pako; else delete globalThis.pako; }
    });
    test('S09: an exported KML makes no unencrypted request', () => {
        const kml = lib.buildKml([{ id: 'A', category: 'P1', location: { lat: 51.5, lng: -0.1 } }]);
        assert.ok(!/<href>http:/.test(kml)); assert.match(kml, /<href>https:/);
    });
    test('S07, S05: nothing but the app is served from the site folder; the database rules file refuses everyone', () => {
        const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
        const rules = fs.readFileSync(path.join(root, '_redirects'), 'utf8').split('\n').filter(l => l && l[0] !== '#').map(l => l.trim().split(/\s+/));
        const blocked = (p) => rules.some(([from, , code]) => code === '404!' && (from === p || (/\/\*$/.test(from) && p.indexOf(from.slice(0, -1)) === 0)));
        const app = /^\/([\w-]+\.(html|js|png|svg)|manifest\.json|_headers|_redirects)$/;   // Netlify never serves the last two
        fs.readdirSync(root, { withFileTypes: true }).filter(d => d.name !== '.git' && d.name !== 'vendor' && d.name !== '.well-known')
            .map(d => '/' + d.name + (d.isDirectory() ? '/x' : '')).filter(p => !app.test(p)).forEach(p => assert.ok(blocked(p), p + ' would be public'));
        const allow = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8').match(/allow [^;]*;/g);
        assert.deepStrictEqual(allow, ['allow read, write: if false;']);
    });
    console.log('\n' + (failed === 0 ? '✓' : '✗') + ` ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
})();

