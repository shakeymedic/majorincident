// Pure helpers shared by the app and tests.
// IMPORTANT: keep this file dependency-free and side-effect-free.
(function (root) {
    const QR_SCHEMA_VERSION = 3;
    const QR_DEFAULT_TTL_MS = 8 * 60 * 60 * 1000;
    const QR_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
    // Single-patient QR text above this size switches to the multi-part (chunked) transfer.
    const PATIENT_QR_MAX_CHARS = 1200; // after compression; keeps a single code at or below ~QR version 25
    // Number of location-history items carried inside a single-patient QR (full history travels in transfer files / multi-part QR).
    const PATIENT_QR_LOCATION_HISTORY_MAX = 5;

    // ---------- Triage categories ----------
    // NHS England casualty labelling (2023): P1/P2/P3; "Not breathing" is TST only (silver);
    // "Dead" is MITT only (black). "P1 Hold" is a senior clinical decision (no published source confirmed for the
    // label; v0.19.9 stress test).
    const CATEGORIES = ['P1', 'P2', 'P3', 'NOT_BREATHING', 'DEAD', 'P1_HOLD'];
    const CATEGORY_INFO = {
        P1:            { short: 'P1', label: 'IMMEDIATE', colour: '#DA291C', text: '#FFFFFF' },
        P2:            { short: 'P2', label: 'URGENT', colour: '#FAE100', text: '#000000' },
        P3:            { short: 'P3', label: 'DELAYED', colour: '#007F3B', text: '#FFFFFF' },
        NOT_BREATHING: { short: 'Not Breathing', label: 'BREATHING NOT DETECTED', colour: '#A7A9AC', text: '#000000' },
        DEAD:          { short: 'DEAD', label: 'DECEASED', colour: '#000000', text: '#FFFFFF' },
        P1_HOLD:       { short: 'P1 Hold', label: 'P1 HOLD', colour: '#00AEEF', text: '#0F172A' },
    };
    function isValidCategory(c) { return CATEGORIES.indexOf(c) > -1; }
    function categoryShort(c) { return (CATEGORY_INFO[c] && CATEGORY_INFO[c].short) || String(c || ''); }
    function categoryLabel(c) { return (CATEGORY_INFO[c] && CATEGORY_INFO[c].label) || String(c || ''); }

    // Where a casualty is in the chain: still in the field, handed over to the Casualty Clearing Station (CCS,
    // also called the casualty clearing zone), or evacuated from scene. atCcs is set explicitly on the phone; for
    // records from older phones the sector/area label is used as a fallback.
    const STAGE_INFO = {
        field:     { short: 'Field', label: 'In the field', colour: '#005EB8' },
        ccs:       { short: 'CCS', label: 'At the casualty clearing station', colour: '#007F3B' },
        evacuated: { short: 'Evacuated', label: 'Evacuated from scene', colour: '#4C6272' },
    };
    const CCS_LABEL_RE = /\bCCS\b|\bCCP\b|casualty clearing|clearing station|clearing zone/i;
    function isCcsLabel(text) { return CCS_LABEL_RE.test(String(text || '')); }
    function patientStage(r) {
        if (!r) return 'field';
        if (r.evacuated) return 'evacuated';
        if (r.atCcs) return 'ccs';
        if (r.atCcs === false) return 'field';
        return isCcsLabel(r.sector) || isCcsLabel(r.area) ? 'ccs' : 'field';
    }
    // "Recorded in error": the record and its audit trail stay, but it is not a casualty, so it is left out of every
    // count, alert, map and hand over.
    function isVoided(r) { return !!(r && r.voidedAt); }
    function stageCounts(records) {
        const c = { field: 0, ccs: 0, evacuated: 0, hospitals: {} };
        (records || []).forEach(r => {
            if (isVoided(r)) return;
            const st = patientStage(r); c[st]++;
            if (st === 'evacuated') { const h = String(r.evacDest || '').trim() || 'Destination not recorded'; c.hospitals[h] = (c.hospitals[h] || 0) + 1; }
        });
        return c;
    }
    // Receiving hospitals offered when a casualty is evacuated (editable on the phone; any text is allowed).
    const DEFAULT_HOSPITALS = [
        'Queen Elizabeth Hospital Birmingham (MTC)', 'Birmingham Children\'s Hospital (MTC)', 'Heartlands Hospital', 'Good Hope Hospital',
        'Midland Metropolitan University Hospital', 'Russells Hall Hospital', 'New Cross Hospital', 'Walsall Manor Hospital',
        'University Hospital Coventry (MTC)', 'Royal Stoke University Hospital (MTC)', 'Worcestershire Royal Hospital', 'Alexandra Hospital, Redditch',
    ];

    // ---------- ASCII-safe JSON ----------
    // QR payloads are always pure ASCII: every non-ASCII character is written as a \uXXXX
    // escape. JSON.parse restores the identical string, so hashes still match, and no QR
    // library or scanner can mangle UTF-8 (accents, £, emoji from the quick-injury buttons).
    function toAsciiJSON(value) {
        return JSON.stringify(value).replace(/[\u007f-￿]/g, c => '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4));
    }

    // ---------- Identifiers ----------
    const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    function randomBytes(n) {
        const out = new Uint8Array(n);
        const c = (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') ? crypto : null;
        if (c) c.getRandomValues(out);
        else for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
        return out;
    }
    // Globally unique record identity. The human-facing patient ID can be edited or collide
    // between devices; the uid never changes and is what imports match on.
    function makeUid() {
        return Array.from(randomBytes(12)).map(b => ('0' + b.toString(16)).slice(-2)).join('');
    }
    // Short device code used as the default patient-ID prefix so two devices never both issue "TST-001".
    function makeDeviceCode() {
        return Array.from(randomBytes(4)).map(b => CROCKFORD[b % 32]).join('');
    }
    function _pad3(n) { n = String(n); while (n.length < 3) n = '0' + n; return n; }
    // Next unused automatic ID. Skips any ID already present so a patient can never be hidden by a reused ID.
    function nextAutoId(prefix, tool, counter, existingIds) {
        const taken = new Set(existingIds || []);
        let n = Math.max(1, parseInt(counter, 10) || 1);
        const base = [prefix, tool].filter(Boolean).join('-');
        let id = `${base}-${_pad3(n)}`;
        while (taken.has(id)) { n++; id = `${base}-${_pad3(n)}`; }
        return { id, counter: n };
    }

    // ---------- Incoming data sanitising ----------
    function _str(v, max) {
        if (v === undefined || v === null) return '';
        if (typeof v === 'object') return '';
        return String(v).slice(0, max || 200);
    }
    // Maximum stored length of each free-text field. The app's input boxes use lower limits
    // (FIELD_INPUT_LIMITS) so merged records have headroom and text is never cut in normal use.
    const FIELD_LIMITS = { id: 80, demos: 300, allergies: 2000, notes: 20000, evacDest: 200, evacVehicle: 200, hospitalId: 80, cardNo: 40, sector: 120, landmark: 120, floor: 60, area: 120, action: 300, reason: 160, triager: 80 };
    const FIELD_INPUT_LIMITS = { id: 60, demos: 200, allergies: 1000, notes: 10000, evacDest: 120, evacVehicle: 120, hospitalId: 60, cardNo: 30, sector: 80, landmark: 80, floor: 40, area: 80, triager: 60 };
    function _num(v) {
        if (v === undefined || v === null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    function sanitiseInterventions(obj) {
        const out = {};
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
        Object.keys(obj).slice(0, 60).forEach(k => {
            const key = _str(k, 60).trim();
            if (!key) return;
            const v = obj[k] && typeof obj[k] === 'object' ? obj[k] : {};
            const item = { time: _str(v.time, 16), ts: _num(v.ts) };
            if (v.by) item.by = _str(v.by, 80);
            out[key] = item;
        });
        return out;
    }
    function sanitiseTriageHistory(list) {
        if (!Array.isArray(list)) return [];
        return list.slice(-50).filter(x => x && typeof x === 'object').map(x => ({
            ts: _num(x.ts), category: _str(x.category, 20), reason: _str(x.reason, 120), action: _str(x.action, 200),
            tool: _str(x.tool, 16), by: _str(x.by, 80), kind: _str(x.kind, 30),
        }));
    }
    function sanitiseFieldTimes(obj) {
        const out = {};
        if (!obj || typeof obj !== 'object') return out;
        Object.keys(obj).slice(0, 40).forEach(k => { const n = _num(obj[k]); if (n !== null) out[_str(k, 40)] = n; });
        return out;
    }
    // Type-check every field of a record received from another device. Never trust a QR/file.
    // truncated (optional array): receives the names of any text fields that had to be shortened.
    function sanitisePatientRecord(rec, truncated) {
        if (!rec || typeof rec !== 'object') return null;
        const L = FIELD_LIMITS;
        if (Array.isArray(truncated)) Object.keys(L).forEach(k => { if (typeof rec[k] === 'string' && rec[k].length > L[k]) truncated.push(k); });
        const out = {
            id: _str(rec.id, L.id).trim(),
            uid: _str(rec.uid, 64),
            time: _str(rec.time, 16),
            timestamp: _num(rec.timestamp),
            createdAt: _num(rec.createdAt),
            createdBy: _str(rec.createdBy, 80),
            deviceId: _str(rec.deviceId, 16),
            tool: _str(rec.tool, 16),
            category: isValidCategory(rec.category) ? rec.category : '',
            action: _str(rec.action, L.action),
            reason: _str(rec.reason, L.reason),
            triager: _str(rec.triager, L.triager),
            locationConfidence: _str(rec.locationConfidence, 40),
            sector: _str(rec.sector, L.sector), landmark: _str(rec.landmark, L.landmark), floor: _str(rec.floor, L.floor), area: _str(rec.area, L.area),
            incidentCode: _str(rec.incidentCode, 20),
            demos: _str(rec.demos, L.demos),
            allergies: _str(rec.allergies, L.allergies),
            notes: _str(rec.notes, L.notes),
            highRisk: !!rec.highRisk,
            interventions: sanitiseInterventions(rec.interventions),
            evacuated: !!rec.evacuated,
            evacAt: _num(rec.evacAt),
            atCcs: rec.atCcs === undefined || rec.atCcs === null ? undefined : !!rec.atCcs,
            ccsAt: _num(rec.ccsAt),
            evacDest: _str(rec.evacDest, L.evacDest),
            evacVehicle: _str(rec.evacVehicle, L.evacVehicle),
            hospitalId: _str(rec.hospitalId, L.hospitalId),
            cardNo: _str(rec.cardNo, L.cardNo).trim(),
            tod: rec.category === 'DEAD' ? _str(rec.tod, 16) : '',   // only a casualty recorded as Dead has one
            injuries: sanitiseInjuries(rec.injuries),
            lastReassessed: _num(rec.lastReassessed),
            reassessOutcome: _str(rec.reassessOutcome, 20),
            lastDeteriorationAt: _num(rec.lastDeteriorationAt),
            handoverState: _str(rec.handoverState, 20),
            handoverAt: _num(rec.handoverAt),
            handoverTo: _str(rec.handoverTo, 80),
            triageHistory: sanitiseTriageHistory(rec.triageHistory),
            fts: sanitiseFieldTimes(rec.fts),
            updatedAt: _num(rec.updatedAt),
            voidedAt: _num(rec.voidedAt) || undefined,
            voidedBy: rec.voidedAt ? _str(rec.voidedBy, 80) : undefined,
            _rev: _num(rec._rev) || 0,
        };
        const cur = normaliseLocation(rec.currentLocation || rec.location);
        const init = normaliseLocation(rec.initialLocation || rec.location || rec.currentLocation);
        out.currentLocation = cur; out.location = cur; out.initialLocation = init;
        out.locationHistory = Array.isArray(rec.locationHistory) ? mergeLocationHistory([], rec.locationHistory.filter(x => x && typeof x === 'object').slice(-200)) : [];
        const lhn = _num(rec.locationHistoryTotal);
        if (lhn !== null) out.locationHistoryTotal = lhn;
        return out;
    }

    function escapeHTML(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fnv1a(str) {
        let h = 0x811c9dc5;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
        }
        return ('00000000' + h.toString(16)).slice(-8);
    }

    // Stable canonical JSON: recursively sort object keys so equivalent objects
    // produce identical strings regardless of insertion order. Arrays preserve order.
    function canonicalJSON(value) {
        if (value === null || typeof value !== 'object') return JSON.stringify(value);
        if (Array.isArray(value)) {
            return '[' + value.map(canonicalJSON).join(',') + ']';
        }
        const keys = Object.keys(value).sort();
        const parts = keys.map(k => JSON.stringify(k) + ':' + canonicalJSON(value[k]));
        return '{' + parts.join(',') + '}';
    }

    function buildPatientPayload(entry, opts, ctx) {
        opts = opts || {};
        ctx = ctx || {};
        const now = ctx.now || Date.now();
        const ttlMs = opts.ttlMs || QR_DEFAULT_TTL_MS;
        const recordVersion = (entry._rev || 0) + 0;
        const short = {};
        if (entry.id) short.i = entry.id;
        if (entry.time) short.tm = entry.time;
        if (entry.timestamp) short.ts = entry.timestamp;
        if (entry.tool) short.tl = entry.tool;
        if (entry.category) short.c = entry.category;
        if (entry.action) short.a = entry.action;
        if (entry.reason) short.r = entry.reason;
        if (entry.triager) short.tr = entry.triager;
        const currentLoc = normaliseLocation(entry.currentLocation || entry.location);
        const initialLoc = normaliseLocation(entry.initialLocation || entry.location);
        if (currentLoc) short.l = compactLocation(currentLoc);
        if (initialLoc) short.il = compactLocation(initialLoc);
        if (Array.isArray(entry.locationHistory) && entry.locationHistory.length) {
            // Keep the QR small enough to scan: most recent items only, plus the true total.
            const hist = entry.locationHistory;
            short.lh = hist.slice(-PATIENT_QR_LOCATION_HISTORY_MAX).map(compactLocationHistoryItem).filter(Boolean);
            if (hist.length > PATIENT_QR_LOCATION_HISTORY_MAX) short.lhn = hist.length;
        }
        if (entry.uid) short.u = entry.uid;
        if (entry.createdAt) short.ca = entry.createdAt;
        if (entry.createdBy) short.cb = entry.createdBy;
        if (entry.deviceId) short.dv = entry.deviceId;
        if (entry.updatedAt) short.up = entry.updatedAt;
        if (entry.fts && Object.keys(entry.fts).length) short.ft = entry.fts;
        if (Array.isArray(entry.triageHistory) && entry.triageHistory.length) short.th = entry.triageHistory.slice(-5);
        if (entry.hospitalId) short.hid = entry.hospitalId;
        if (entry.cardNo) short.cn = entry.cardNo;
        if (entry.tod) short.tod = entry.tod;
        if (entry.locationConfidence) short.lc = entry.locationConfidence;
        if (entry.landmark) short.lm = entry.landmark;
        if (entry.floor) short.fl = entry.floor;
        if (entry.area) short.ar = entry.area;
        if (entry.sector) short.s = entry.sector;
        if (entry.incidentCode) short.icd = entry.incidentCode;
        if (entry.demos) short.d = entry.demos;
        if (entry.allergies) short.al = entry.allergies;
        if (entry.notes) short.n = entry.notes;
        if (entry.highRisk) short.hr = 1;
        if (entry.interventions && Object.keys(entry.interventions).length > 0) short.in = entry.interventions;
        if (entry.evacuated) { short.ev = 1; if (entry.evacAt) short.eva = entry.evacAt; }
        if (entry.atCcs) short.cc = 1;
        if (entry.ccsAt) short.cca = entry.ccsAt; // distinct from 'ca' (createdAt)
        if (entry.evacDest) short.ed = entry.evacDest;
        if (entry.evacVehicle) short.evv = entry.evacVehicle;
        if (Array.isArray(entry.injuries) && entry.injuries.length) short.inj = entry.injuries;
        if (entry.lastReassessed) short.lr = entry.lastReassessed;
        if (entry.reassessOutcome) short.ro = entry.reassessOutcome;
        if (entry.handoverState) short.hs = entry.handoverState;
        if (entry.handoverAt) short.ha = entry.handoverAt;
        if (entry.handoverTo) short.ht = entry.handoverTo;
        if (entry.lastDeteriorationAt) short.ld = entry.lastDeteriorationAt;
        const wrapper = {
            t: 'MIT_P',
            v: QR_SCHEMA_VERSION,
            rv: recordVersion,
            g: now,
            x: now + ttlMs,
            sndr: ctx.sender || '',
            app: ctx.appVersion || '',
            d: short,
        };
        if (ctx.training) wrapper.trn = 1; // practice data: a real-mode device refuses it
        const canonical = canonicalJSON(wrapper);
        wrapper.h = fnv1a(canonical);
        return wrapper;
    }

    function decompressData(short, truncated) {
        const raw = {
            id: short.i || '',
            uid: short.u || '',
            createdAt: short.ca || null,
            createdBy: short.cb || '',
            deviceId: short.dv || '',
            updatedAt: short.up || null,
            fts: short.ft || {},
            triageHistory: short.th || [],
            hospitalId: short.hid || '',
            cardNo: short.cn || '',
            tod: short.tod || '',
            locationHistoryTotal: short.lhn || undefined,
            time: short.tm || '',
            timestamp: short.ts || null,
            tool: short.tl || '',
            // Never default a missing category (previously defaulted to P3 — the least urgent).
            category: short.c || '',
            action: short.a || '',
            reason: short.r || '',
            triager: short.tr || 'Unknown',
            location: short.l ? expandCompactLocation(short.l) : null,
            initialLocation: short.il ? expandCompactLocation(short.il) : (short.l ? expandCompactLocation(short.l) : null),
            currentLocation: short.l ? expandCompactLocation(short.l) : null,
            locationHistory: Array.isArray(short.lh) ? short.lh.map(expandCompactLocationHistoryItem).filter(Boolean) : [],
            locationConfidence: short.lc || '',
            landmark: short.lm || '',
            floor: short.fl || '',
            area: short.ar || '',
            sector: short.s || '',
            incidentCode: short.icd || '',
            demos: short.d || '',
            allergies: short.al || '',
            notes: short.n || '',
            highRisk: !!short.hr,
            interventions: short.in || {},
            evacuated: !!short.ev,
            evacAt: (short.ev && short.eva) || null,
            atCcs: !!short.cc,
            // Older senders (≤0.17.2) wrote ccsAt into 'ca' when the casualty was at the CCS.
            ccsAt: short.cca || (short.cc ? short.ca : null) || null,
            evacDest: short.ed || '',
            evacVehicle: short.evv || '',
            injuries: Array.isArray(short.inj) ? short.inj : [],
            lastReassessed: short.lr || null,
            reassessOutcome: short.ro || '',
            handoverState: short.hs || '',
            handoverAt: short.ha || null,
            handoverTo: short.ht || '',
            lastDeteriorationAt: short.ld || null,
        };
        return sanitisePatientRecord(raw, truncated);
    }
    // Incident code: short, typeable, same on every phone (e.g. "MCR-0926"). Letters, digits and dashes only.
    function normaliseIncidentCode(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20); }
    function _truncationWarning(fields) {
        if (!fields.length) return null;
        const uniq = fields.filter((f, i) => fields.indexOf(f) === i);
        return `Some text was too long and has been shortened: ${uniq.join(', ')}. Check the full record with the sender.`;
    }

    // Age / clock checks never block a patient handover — the clinical data does not become
    // untrue after a number of hours. They produce warnings the receiver must see.
    function _applyTimeChecks(meta, now) {
        meta.warnings = meta.warnings || [];
        if (meta.expiresAt && now > meta.expiresAt) {
            meta.expired = true;
            const ageMin = meta.generatedAt ? Math.round((now - meta.generatedAt) / 60000) : null;
            meta.warnings.push(`Older than the ${Math.round(QR_DEFAULT_TTL_MS / 3600000)}-hour freshness window${ageMin !== null ? ` (generated ${ageMin} min ago)` : ''}. The patient's condition may have changed — confirm with the sender or reassess.`);
        }
        if (meta.generatedAt && meta.generatedAt > now + QR_MAX_FUTURE_SKEW_MS) {
            meta.clockSkew = true;
            meta.warnings.push(`Sender's clock is ${Math.round((meta.generatedAt - now) / 60000)} min ahead of this device. Times on this record may be inaccurate.`);
        }
        return meta;
    }

    function validatePatientWrapper(wrapper, ctx) {
        ctx = ctx || {};
        if (!wrapper || typeof wrapper !== 'object') return { ok: false, reason: 'Invalid payload' };
        if (wrapper.t !== 'MIT_P') return { ok: false, reason: 'Not a MITT patient QR' };
        const meta = {
            schemaVersion: wrapper.v || 1,
            recordVersion: wrapper.rv || 0,
            generatedAt: wrapper.g || null,
            expiresAt: wrapper.x || null,
            sender: wrapper.sndr || '',
            app: wrapper.app || '',
            training: !!wrapper.trn,
            integrityOk: null,
        };
        if (wrapper.h) {
            const copy = Object.assign({}, wrapper);
            const givenHash = copy.h;
            delete copy.h;
            const canonical = canonicalJSON(copy);
            meta.integrityOk = (fnv1a(canonical) === givenHash);
        }
        const now = ctx.now || Date.now();
        _applyTimeChecks(meta, now);
        if (!wrapper.d || typeof wrapper.d !== 'object' || Array.isArray(wrapper.d)) return { ok: false, reason: 'No patient data in payload', meta };
        const cut = [];
        const data = decompressData(wrapper.d, cut);
        const tw = _truncationWarning(cut); if (tw) meta.warnings.push(tw);
        if (!data.id) return { ok: false, reason: 'Missing patient ID', meta };
        if (!isValidCategory(data.category)) return { ok: false, reason: 'Missing or invalid triage category', meta };
        return { ok: true, data, meta };
    }

    // ---------- Record merge ----------
    // Rules (clinical safety first):
    //  * Identity is by uid where both sides have one (see matchIncomingRecord).
    //  * Category: a MORE urgent incoming P1/P2/P3 is always taken; a less urgent one, or any change
    //    involving Not Breathing / Dead / P1 Hold, is never applied automatically — it is kept as a
    //    conflict for the operator (unless the operator already chose via meta.resolutions).
    //  * Nothing is silently lost: interventions, injuries, allergies, location history and
    //    triage history are unions; flags (high risk, evacuated) are OR-ed.
    //  * Notes never nest: if one side already contains the other, the superset is kept.
    //  * Allergies: both wordings are kept unless they are the same entry; "no ... allergy" against a reported allergy
    //    is kept as a conflict to check.
    //  * Every change and conflict is reported so the app can audit it field by field.
    const CATEGORY_URGENCY = { P1: 0, P2: 1, P3: 2 };
    const LOW_RISK_TEXT_FIELDS = ['sector', 'landmark', 'floor', 'area', 'evacDest', 'evacVehicle', 'hospitalId', 'cardNo', 'locationConfidence', 'incidentCode'];

    function resolveCategoryMerge(localCat, incCat, resolution) {
        if (!incCat || incCat === localCat) return { take: false };
        if (!localCat) return { take: true, why: 'local empty' };
        if (resolution === 'incoming') return { take: true, why: 'operator chose incoming' };
        if (resolution === 'local') return { take: false, why: 'operator kept local' };
        if (localCat in CATEGORY_URGENCY && incCat in CATEGORY_URGENCY) {
            if (CATEGORY_URGENCY[incCat] < CATEGORY_URGENCY[localCat]) return { take: true, why: 'incoming more urgent' };
            return { take: false, conflict: true, why: 'incoming less urgent — not downgraded automatically' };
        }
        return { take: false, conflict: true, why: 'change involves Not Breathing / Dead / P1 Hold — needs a clinician' };
    }
    function mergeNotesText(localNotes, incNotes, sender) {
        const loc = localNotes || '', inc = incNotes || '';
        if (!inc || inc === loc) return { text: loc, changed: false };
        if (!loc) return { text: inc, changed: true };
        if (loc.includes(inc)) return { text: loc, changed: false };
        if (inc.includes(loc)) return { text: inc, changed: true };
        return { text: `${loc} [Imported from ${sender || 'Unknown'}: ${inc}]`, changed: true };
    }
    function mergeAllergiesText(loc, inc) {
        loc = loc || ''; inc = inc || '';
        if (!inc || inc === loc) return { text: loc, changed: false };
        if (!loc) return { text: inc, changed: true };
        // Only whole entries count as the same: "penicillin" is inside "no penicillin allergy" but means the opposite.
        // A denial is never split at its commas ("no allergy to penicillin, latex").
        const denies = ALLERGY_DENIAL_RE.test(loc) || ALLERGY_DENIAL_RE.test(inc);
        const entries = (t) => t.split(denies ? /[;\n]/ : /[;,\n]/).map(x => x.trim()).filter(Boolean);
        const norm = (x) => x.toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
        const have = new Set(entries(loc).map(norm));
        const add = entries(inc).filter(x => { const k = norm(x); if (have.has(k)) return false; have.add(k); return true; });
        if (!add.length) return { text: loc, changed: false };
        return { text: `${loc}; ${add.join('; ')}`, changed: true, conflict: add.some(a => entries(loc).some(l => ALLERGY_DENIAL_RE.test(a) !== ALLERGY_DENIAL_RE.test(l))) };
    }
    const ALLERGY_DENIAL_RE = /\b(no|not|nil|none|nkda|nka|denies|denied|without)\b/i;
    function _fieldTime(rec, f) { return (rec && rec.fts && typeof rec.fts[f] === 'number') ? rec.fts[f] : null; }

    function mergePatientRecordsDetailed(local, incoming, meta) {
        meta = meta || {};
        const resolutions = meta.resolutions || {};
        const sender = meta.sender || incoming.triager || 'Unknown';
        const out = Object.assign({}, local);
        out.fts = Object.assign({}, local.fts || {});
        const changes = [], conflicts = [], decisions = [];
        const note = (field, from, to) => changes.push({ field, from, to });
        // Operator choices on differing values are part of the record of what happened.
        ['category', 'demos'].forEach(f => {
            if (resolutions[f] && incoming[f] && local[f] && incoming[f] !== local[f]) decisions.push({ field: f, chose: resolutions[f], local: local[f], incoming: incoming[f] });
        });

        // The tool, triage time and assessor belong to the assessment the category came from: the tool also sets the
        // reassessment interval. Who first recorded the casualty, and when, stays in createdBy / createdAt.
        const takeAssessment = () => {
            if (incoming.tool && incoming.tool !== local.tool) { note('tool', local.tool || '', incoming.tool); out.tool = incoming.tool; }
            if (!out.createdAt && local.timestamp) out.createdAt = local.timestamp;
            if (!out.createdBy && local.triager) out.createdBy = local.triager;
            ['action', 'reason', 'triager'].forEach(f => { if (incoming[f] && incoming[f] !== local[f]) { note(f, local[f] || '', incoming[f]); out[f] = incoming[f]; } });
            if (incoming.timestamp) out.timestamp = incoming.timestamp;
            if (incoming.time) out.time = incoming.time;
        };
        // Category (+ its action/reason)
        const cat = resolveCategoryMerge(local.category, incoming.category, resolutions.category);
        if (cat.take) {
            note('category', local.category || '', incoming.category);
            out.category = incoming.category;
            out.fts.category = Math.max(_fieldTime(incoming, 'category') || 0, Date.now());
            takeAssessment();
        } else if (cat.conflict) {
            conflicts.push({ field: 'category', local: local.category, incoming: incoming.category, why: cat.why });
        } else if (incoming.category && incoming.category === local.category && incoming.timestamp && incoming.timestamp > (local.timestamp || 0)) takeAssessment(); // the same category, triaged again later
        // A time of death goes with the Dead category only, never on its own (as todAfterChange does for a re-triage).
        const incTod = incoming.category === 'DEAD' ? incoming.tod || '' : '';
        const todT = _fieldTime(incoming, 'tod'), locTodT = _fieldTime(local, 'tod');
        const takeTod = incTod && (cat.take || !local.tod || (todT !== null && (locTodT === null || todT > locTodT)));
        const tod = out.category !== 'DEAD' ? '' : takeTod ? incTod : cat.take ? '' : local.tod || '';
        if (tod !== (local.tod || '')) { note('tod', local.tod || '', tod); out.tod = tod; if (takeTod && todT !== null) out.fts.tod = todT; }
        // Demographics: identity-critical — fill if empty, otherwise conflict unless operator chose.
        if (incoming.demos && incoming.demos !== local.demos) {
            if (!local.demos || resolutions.demos === 'incoming') { note('demos', local.demos || '', incoming.demos); out.demos = incoming.demos; }
            else if (resolutions.demos !== 'local') conflicts.push({ field: 'demos', local: local.demos, incoming: incoming.demos, why: 'demographics differ — confirm identity' });
        }
        // Allergies: union — never drop an allergy.
        const al = mergeAllergiesText(local.allergies, incoming.allergies);
        if (al.changed) { note('allergies', local.allergies || '', al.text); out.allergies = al.text; }
        if (al.conflict) conflicts.push({ field: 'allergies', local: local.allergies, incoming: incoming.allergies, why: 'allergy records differ, so both are kept — check which is right' });
        // Notes: bounded, no nesting.
        const nt = mergeNotesText(local.notes, incoming.notes, sender);
        if (nt.changed) { note('notes', local.notes || '', nt.text); out.notes = nt.text; }
        // Low-risk operational text: fill if empty, else newer field edit wins.
        LOW_RISK_TEXT_FIELDS.forEach(f => {
            const inc = incoming[f];
            if (!inc || inc === local[f]) return;
            const incT = _fieldTime(incoming, f), locT = _fieldTime(local, f);
            if (!local[f] || (incT !== null && (locT === null || incT > locT))) {
                note(f, local[f] || '', inc); out[f] = inc;
                if (incT !== null) out.fts[f] = incT;
            }
        });
        if (incoming.highRisk && !local.highRisk) { note('highRisk', false, true); out.highRisk = true; }
        if (incoming.evacuated && !local.evacuated) { note('evacuated', false, true); out.evacuated = true; if (incoming.evacAt) out.evacAt = incoming.evacAt; }
        else if (incoming.evacuated && local.evacuated && !local.evacAt && incoming.evacAt) out.evacAt = incoming.evacAt;
        // At the casualty clearing station: the newer mark or undo wins. A "false" with no time only means the sender
        // never marked it, so it never undoes a mark made here.
        const incCcsT = _fieldTime(incoming, 'atCcs') || (incoming.atCcs ? incoming.ccsAt || null : null);
        const locCcsT = _fieldTime(local, 'atCcs') || (local.atCcs ? local.ccsAt || null : null);
        const incCcsNewer = incCcsT !== null && (locCcsT === null || incCcsT > locCcsT);
        if (incoming.atCcs && !local.atCcs && (incCcsNewer || locCcsT === null)) {
            note('atCcs', false, true); out.atCcs = true; out.ccsAt = incoming.ccsAt || incCcsT || null;
            if (incCcsT !== null) out.fts.atCcs = incCcsT;
        } else if (incoming.atCcs === false && local.atCcs && incCcsNewer) {
            note('atCcs', true, false); out.atCcs = false; out.ccsAt = null; out.fts.atCcs = incCcsT;
        } else if (incoming.atCcs && local.atCcs && !local.ccsAt && incoming.ccsAt) out.ccsAt = incoming.ccsAt;
        if (!out.tool && incoming.tool) out.tool = incoming.tool;
        if (!out.uid && incoming.uid) out.uid = incoming.uid;
        if (incoming.createdAt && (!out.createdAt || incoming.createdAt < out.createdAt)) out.createdAt = incoming.createdAt;
        if (!out.createdBy && incoming.createdBy) out.createdBy = incoming.createdBy;

        // Location history always preserved; incoming current location wins only when it is newer.
        const locTs = (normaliseLocation(local.currentLocation || local.location) || {}).timestamp || 0;
        const incTs = (normaliseLocation(incoming.currentLocation || incoming.location) || {}).timestamp || 0;
        const beforeLoc = JSON.stringify(normaliseLocation(out.currentLocation || out.location) || null);
        mergeLocationFieldsInto(out, incoming, { preferIncoming: incTs > locTs, user: sender, reason: incTs > locTs ? 'import-merge' : 'import-history' });
        if (JSON.stringify(normaliseLocation(out.currentLocation || out.location) || null) !== beforeLoc) note('location', '', 'updated from import');

        // Interventions: union, earliest time kept.
        out.interventions = Object.assign({}, local.interventions || {});
        const added = [];
        Object.entries(incoming.interventions || {}).forEach(([k, v]) => {
            if (!out.interventions[k]) { out.interventions[k] = v; added.push(k); }
            else if (v && v.ts && out.interventions[k].ts && v.ts < out.interventions[k].ts) out.interventions[k] = v;
        });
        if (added.length) note('interventions', '', 'added ' + added.join(', '));
        // Injuries: union by ts|region|label.
        if (Array.isArray(incoming.injuries) && incoming.injuries.length) {
            const seen = new Set((out.injuries || []).map(m => `${m.ts}|${m.region}|${m.label}`));
            const merged = (out.injuries || []).slice();
            let n = 0;
            incoming.injuries.forEach(m => { const k = `${m.ts}|${m.region}|${m.label}`; if (!seen.has(k)) { merged.push(m); seen.add(k); n++; } });
            out.injuries = merged;
            if (n) note('injuries', '', `added ${n} mark(s)`);
        }
        // Triage history: union.
        if (Array.isArray(incoming.triageHistory) && incoming.triageHistory.length) {
            const seen = new Set((out.triageHistory || []).map(t => `${t.ts}|${t.category}`));
            const merged = (out.triageHistory || []).slice();
            incoming.triageHistory.forEach(t => { const k = `${t.ts}|${t.category}`; if (!seen.has(k)) { merged.push(t); seen.add(k); } });
            merged.sort((a, b) => (a.ts || 0) - (b.ts || 0));
            out.triageHistory = merged;
        }
        if (incoming.lastReassessed && (!out.lastReassessed || incoming.lastReassessed > out.lastReassessed)) {
            note('lastReassessed', out.lastReassessed || '', incoming.lastReassessed);
            out.lastReassessed = incoming.lastReassessed;
            if (incoming.reassessOutcome) out.reassessOutcome = incoming.reassessOutcome;
        }
        if (incoming.lastDeteriorationAt && (!out.lastDeteriorationAt || incoming.lastDeteriorationAt > out.lastDeteriorationAt)) out.lastDeteriorationAt = incoming.lastDeteriorationAt;
        if (incoming.updatedAt && (!out.updatedAt || incoming.updatedAt > out.updatedAt)) out.updatedAt = incoming.updatedAt;
        // Marked "recorded in error" here, but another phone still has them as a real casualty: never keep a real
        // casualty hidden, so the record comes back (and the change is reported).
        if (local.voidedAt && !incoming.voidedAt) { note('voidedAt', 'recorded in error', 'back in the counts: another phone has this casualty'); delete out.voidedAt; delete out.voidedBy; }
        // Local handover state is this device's own business; never overwritten by a sender's state.

        if (conflicts.length) {
            const at = meta.now || Date.now();
            out.importConflicts = (Array.isArray(local.importConflicts) ? local.importConflicts : []).concat(conflicts.map(c => Object.assign({ from: sender, at }, c)));
        }
        out._rev = Math.max(out._rev || 0, (meta && meta.recordVersion) || 0, incoming._rev || 0) + 1;
        return { record: out, changes, conflicts, decisions };
    }
    function mergePatientRecords(local, incoming, meta) {
        return mergePatientRecordsDetailed(local, incoming, meta).record;
    }

    // Which local record (if any) is the same patient as an incoming record?
    // uid match = same patient. Same human ID but different uids = a COLLISION (different patients).
    function matchIncomingRecord(incoming, list) {
        list = list || [];
        if (incoming.uid) {
            const byUid = list.findIndex(e => e && e.uid === incoming.uid);
            if (byUid > -1) return { index: byUid, how: 'uid' };
        }
        const byId = list.findIndex(e => e && e.id === incoming.id && !isVoided(e));   // a record made in error does not own its number
        if (byId === -1) return { index: -1, how: 'none' };
        const local = list[byId];
        if (incoming.uid && local.uid && incoming.uid !== local.uid) return { index: -1, how: 'collision', collidesWith: byId };
        return { index: byId, how: incoming.uid && local.uid ? 'uid' : 'legacy-id' };
    }
    function collisionSafeId(id, incoming, list) {
        const taken = new Set((list || []).map(e => e && e.id));
        const tag = (incoming.deviceId || (incoming.uid || '').slice(0, 4) || 'IMP').toUpperCase();
        let candidate = `${id}~${tag}`, n = 2;
        while (taken.has(candidate)) candidate = `${id}~${tag}${n++}`;
        return candidate;
    }

    // ACK payload builder. The receiver name MUST be the local user accepting
    // receipt — never the sender's name — so that when the sender scans the
    // ACK and logs HANDOVER_ACCEPTED, the audit trail records the correct
    // identity.
    function buildAckPayload(patientId, receiverName, ctx) {
        ctx = ctx || {};
        const ack = {
            t: 'MIT_ACK',
            v: 2,
            pid: patientId || '',
            rcv: receiverName || '',
            g: ctx.now || Date.now(),
            app: ctx.appVersion || '',
        };
        // Which exact version was accepted: lets the sender detect "receiver has an older copy".
        if (ctx.uid) ack.uid = ctx.uid;
        if (ctx.payloadHash) ack.ph = ctx.payloadHash;
        if (ctx.recordVersion !== undefined) ack.rv = ctx.recordVersion;
        if (ctx.device) ack.dev = ctx.device;
        ack.h = fnv1a(canonicalJSON(ack));
        return ack;
    }
    // Transfer-level ACK for multi-patient (all / sector) transfers.
    function buildTransferAckPayload(transferId, payloadHash, count, receiverName, ctx) {
        ctx = ctx || {};
        const ack = { t: 'MIT_TACK', v: 1, tid: transferId || '', ph: payloadHash || '', n: count || 0, rcv: receiverName || '', g: ctx.now || Date.now(), app: ctx.appVersion || '' };
        if (ctx.device) ack.dev = ctx.device;
        if (ctx.imported !== undefined) ack.imp = ctx.imported;
        if (ctx.merged !== undefined) ack.mrg = ctx.merged;
        ack.h = fnv1a(canonicalJSON(ack));
        return ack;
    }
    function verifyAckIntegrity(ack) {
        if (!ack || typeof ack !== 'object' || !ack.h) return null; // legacy ACK without hash
        const copy = Object.assign({}, ack); const h = copy.h; delete copy.h;
        return fnv1a(canonicalJSON(copy)) === h;
    }

    // ---------- Structured body-map injuries ----------
    // Each mark is { region, side, x, y, label, severity, time, ts }.
    // x/y are normalised 0..1 against the SVG viewBox for resolution-independent
    // re-render. region is derived from y (head/torso/legs); side from x.
    const BODYMAP_VIEWBOX = { w: 200, h: 400 };
    // The side is the PATIENT's side. The drawing is seen from the front unless view is 'Back': from the front the
    // patient's right is on the left of the screen, from the back it is on the right. (Before this the left half of
    // the screen was recorded as "Left" and the drawing was not labelled, so the side could be read either way.)
    function classifyBodymapPoint(x, y, view) {
        const region = y < 80 ? 'Head/Neck' : (y > 200 ? 'Legs' : 'Torso/Arms');
        const screenLeft = x < 100;
        const side = (view === 'Back') === screenLeft ? 'Left' : 'Right';
        return { region, side };
    }
    function buildInjuryMark(opts) {
        opts = opts || {};
        const x = +opts.x, y = +opts.y;
        const view = opts.view === 'Back' ? 'Back' : 'Front';
        const cls = classifyBodymapPoint(x, y, view);
        const ts = opts.ts || Date.now();
        const time = opts.time || new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        return {
            region: opts.region || cls.region,
            side: opts.side || cls.side,
            view,
            x: Math.max(0, Math.min(1, x / BODYMAP_VIEWBOX.w)),
            y: Math.max(0, Math.min(1, y / BODYMAP_VIEWBOX.h)),
            label: opts.label || '',
            severity: opts.severity || 'unspecified',
            time, ts,
        };
    }
    function injuriesToText(marks) {
        if (!Array.isArray(marks) || !marks.length) return '';
        return marks.map(m => {
            const lbl = m.label ? ' ' + m.label : '';
            const sev = m.severity && m.severity !== 'unspecified' ? ` (${m.severity})` : '';
            return `[${m.view === 'Back' ? 'Back ' : ''}${m.side ? m.side + ' ' : ''}${m.region}${lbl}${sev} @ ${m.time}]`;
        }).join(' ');
    }
    const INJURIES_MAX = 60; // as for interventions
    function sanitiseInjuries(marks) {
        if (!Array.isArray(marks)) return [];
        const out = [];
        for (const m of marks) {
            if (out.length >= INJURIES_MAX) break;
            if (!m || typeof m !== 'object') continue;
            const x = typeof m.x === 'number' ? m.x : 0;
            const y = typeof m.y === 'number' ? m.y : 0;
            const mark = {
                region: typeof m.region === 'string' ? m.region.slice(0, 32) : '',
                side: typeof m.side === 'string' ? m.side.slice(0, 16) : '',
                x: Math.max(0, Math.min(1, x)),
                y: Math.max(0, Math.min(1, y)),
                label: typeof m.label === 'string' ? m.label.slice(0, 64) : '',
                severity: typeof m.severity === 'string' ? m.severity.slice(0, 16) : 'unspecified',
                time: typeof m.time === 'string' ? m.time.slice(0, 16) : '',
                ts: typeof m.ts === 'number' ? m.ts : Date.now(),
            };
            // Front or back view. A mark made before the views were added has neither, and is left that way.
            if (m.view === 'Back' || m.view === 'Front') mark.view = m.view;
            out.push(mark);
        }
        return out;
    }

    // ---------- Bulk handover ----------
    const BULK_QR_SOFT_LIMIT = 1800; // approx safe QR capacity for level M
    function buildBulkPayload(entries, opts, ctx) {
        opts = opts || {};
        ctx = ctx || {};
        const now = ctx.now || Date.now();
        const ttlMs = opts.ttlMs || QR_DEFAULT_TTL_MS;
        // Compress each entry's data via the same buildPatientPayload short form
        const items = (entries || []).map(e => {
            const w = buildPatientPayload(e, { ttlMs }, ctx);
            return { rv: w.rv, d: w.d };
        });
        const wrapper = {
            t: 'MIT_BULK',
            v: 1,
            g: now,
            x: now + ttlMs,
            sndr: ctx.sender || '',
            sec: opts.sector || '',
            app: ctx.appVersion || '',
            n: items.length,
            items,
        };
        if (ctx.training) wrapper.trn = 1;   // as the other payloads: a real-mode phone refuses practice data (Gemini check 30 Dec 2026)
        const canonical = canonicalJSON(wrapper);
        wrapper.h = fnv1a(canonical);
        return wrapper;
    }
    function validateBulkWrapper(wrapper, ctx) {
        ctx = ctx || {};
        if (!wrapper || typeof wrapper !== 'object') return { ok: false, reason: 'Invalid payload' };
        if (wrapper.t !== 'MIT_BULK') return { ok: false, reason: 'Not a MITT bulk handover QR' };
        const meta = {
            schemaVersion: wrapper.v || 1,
            generatedAt: wrapper.g || null,
            expiresAt: wrapper.x || null,
            sender: wrapper.sndr || '',
            sector: wrapper.sec || '',
            count: wrapper.n || 0,
            training: !!wrapper.trn,
            integrityOk: null,
        };
        if (wrapper.h) {
            const copy = Object.assign({}, wrapper);
            const givenHash = copy.h;
            delete copy.h;
            meta.integrityOk = (fnv1a(canonicalJSON(copy)) === givenHash);
        }
        const now = ctx.now || Date.now();
        _applyTimeChecks(meta, now);
        if (!Array.isArray(wrapper.items)) return { ok: false, reason: 'No items', meta };
        const cut = [];
        const decodedAll = wrapper.items.map(it => {
            const decoded = decompressData((it && it.d) || {}, cut);
            decoded._rev = (it && it.rv) || 0;
            return decoded;
        });
        const tw = _truncationWarning(cut); if (tw) meta.warnings.push(tw);
        const data = decodedAll.filter(d => d.id && isValidCategory(d.category));
        if (data.length !== decodedAll.length) meta.warnings.push(`${decodedAll.length - data.length} record(s) skipped: missing ID or category.`);
        return { ok: true, data, meta };
    }
    function bulkPayloadFits(wrapper) {
        try { return JSON.stringify(wrapper).length <= BULK_QR_SOFT_LIMIT; } catch (_) { return false; }
    }

    // ---------- Full all-patient offline transfer ----------
    const ALL_TRANSFER_SCHEMA_VERSION = 1;
    const ALL_QR_CHUNK_SOFT_LIMIT = 800; // ~QR version 19-20 at level L: easier phone-to-phone scanning
    const ALL_PATIENT_FIELD_ORDER = [
        'id','time','timestamp','tool','category','action','reason','triager','location','initialLocation','currentLocation','locationHistory','locationConfidence','sector','landmark','floor','area',
        'demos','allergies','notes','highRisk','interventions','evacuated','evacDest','evacVehicle',
        'injuries','lastReassessed','reassessOutcome','lastDeteriorationAt','handoverState','handoverAt','handoverTo','_rev',
        'uid','createdAt','createdBy','deviceId','updatedAt','fts','triageHistory','hospitalId','tod','importConflicts','incidentCode','atCcs','ccsAt','evacAt','cardNo','voidedAt','voidedBy'
    ];

    function jsonClone(value) {
        if (value === undefined) return undefined;
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return null; }
    }

    function _numOrNull(v) {
        if (v === undefined || v === null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }
    function _roundCoord(v) {
        const n = _numOrNull(v);
        return n === null ? null : Math.round(n * 1e7) / 1e7;
    }
    function _roundMetric(v) {
        const n = _numOrNull(v);
        return n === null ? null : Math.round(n * 10) / 10;
    }
    function _stringOrEmpty(v, max) {
        if (v === undefined || v === null) return '';
        return String(v).trim().slice(0, max || 80);
    }
    function normaliseLocation(location, opts) {
        opts = opts || {};
        if (!location || typeof location !== 'object') return null;
        const lat = _roundCoord(location.lat !== undefined ? location.lat : location.latitude);
        const lng = _roundCoord(location.lng !== undefined ? location.lng : (location.lon !== undefined ? location.lon : location.longitude));
        const out = {};
        // Only a real place is kept: both numbers in range, and not exactly 0, 0 (what a faulty fix reports). v0.22.1 stress
        // test: a latitude of 999 was stored, and the commander's Fit map zoomed out to the whole world.
        const placeOk = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
        if (placeOk) { out.lat = lat.toFixed(7); out.lng = lng.toFixed(7); }
        const accuracy = _roundMetric(location.accuracy !== undefined ? location.accuracy : location.acc);
        if (accuracy !== null && accuracy >= 0) { out.accuracy = accuracy; out.acc = accuracy; }
        const altitude = _roundMetric(location.altitude);
        if (altitude !== null) out.altitude = altitude;
        const altitudeAccuracy = _roundMetric(location.altitudeAccuracy);
        if (altitudeAccuracy !== null) out.altitudeAccuracy = altitudeAccuracy;
        const heading = _roundMetric(location.heading);
        if (heading !== null) out.heading = heading;
        const speed = _roundMetric(location.speed);
        if (speed !== null) out.speed = speed;
        const ts = _numOrNull(location.timestamp !== undefined ? location.timestamp : opts.timestamp);
        if (ts !== null) out.timestamp = ts;
        const source = _stringOrEmpty(location.source || opts.source || '', 40);
        if (source) out.source = source;
        const age = _roundMetric(location.age !== undefined ? location.age : (out.timestamp ? ((opts.now || Date.now()) - out.timestamp) : null));
        if (age !== null && age >= 0) out.age = age;
        const confidence = _stringOrEmpty(location.confidence || opts.confidence || '', 40);
        if (confidence) out.confidence = confidence;
        const sector = _stringOrEmpty(location.sector || opts.sector || '', 80);
        if (sector) out.sector = sector;
        const landmark = _stringOrEmpty(location.landmark || opts.landmark || '', 80);
        if (landmark) out.landmark = landmark;
        const floor = _stringOrEmpty(location.floor || opts.floor || '', 40);
        if (floor) out.floor = floor;
        const area = _stringOrEmpty(location.area || opts.area || '', 80);
        if (area) out.area = area;
        return Object.keys(out).length ? out : null;
    }
    function compactLocation(loc) {
        const n = normaliseLocation(loc);
        if (!n) return null;
        const out = {};
        if (n.lat !== undefined) out.lt = n.lat;
        if (n.lng !== undefined) out.lg = n.lng;
        if (n.acc !== undefined) out.ac = n.acc;
        if (n.altitude !== undefined) out.al = n.altitude;
        if (n.altitudeAccuracy !== undefined) out.aa = n.altitudeAccuracy;
        if (n.heading !== undefined) out.hd = n.heading;
        if (n.speed !== undefined) out.sp = n.speed;
        if (n.timestamp !== undefined) out.ts = n.timestamp;
        if (n.source) out.so = n.source;
        if (n.age !== undefined) out.ag = n.age;
        if (n.confidence) out.cf = n.confidence;
        if (n.sector) out.sc = n.sector;
        if (n.landmark) out.lm = n.landmark;
        if (n.floor) out.fl = n.floor;
        if (n.area) out.ar = n.area;
        return out;
    }
    function expandCompactLocation(c) {
        if (!c || typeof c !== 'object') return null;
        return normaliseLocation({
            lat: c.lt !== undefined ? c.lt : c.lat,
            lng: c.lg !== undefined ? c.lg : c.lng,
            accuracy: c.ac !== undefined ? c.ac : c.accuracy,
            altitude: c.al !== undefined ? c.al : c.altitude,
            altitudeAccuracy: c.aa !== undefined ? c.aa : c.altitudeAccuracy,
            heading: c.hd !== undefined ? c.hd : c.heading,
            speed: c.sp !== undefined ? c.sp : c.speed,
            timestamp: c.ts !== undefined ? c.ts : c.timestamp,
            source: c.so !== undefined ? c.so : c.source,
            age: c.ag !== undefined ? c.ag : c.age,
            confidence: c.cf !== undefined ? c.cf : c.confidence,
            sector: c.sc !== undefined ? c.sc : c.sector,
            landmark: c.lm !== undefined ? c.lm : c.landmark,
            floor: c.fl !== undefined ? c.fl : c.floor,
            area: c.ar !== undefined ? c.ar : c.area,
        });
    }
    function compactLocationHistoryItem(item) {
        if (!item || typeof item !== 'object') return null;
        const loc = compactLocation(item.location || item);
        const out = loc || {};
        if (item.at || item.timestamp) out.at = item.at || item.timestamp;
        if (item.user || item.triager) out.usr = _stringOrEmpty(item.user || item.triager, 60);
        if (item.reason || item.action) out.rs = _stringOrEmpty(item.reason || item.action, 80);
        if (item.action) out.act = _stringOrEmpty(item.action, 80);
        return Object.keys(out).length ? out : null;
    }
    function expandCompactLocationHistoryItem(item) {
        if (!item || typeof item !== 'object') return null;
        const loc = expandCompactLocation(item);
        const out = Object.assign({}, loc || {});
        if (item.at) out.at = item.at;
        if (item.usr) out.user = item.usr;
        if (item.rs) out.reason = item.rs;
        if (item.act) out.action = item.act;
        return out;
    }
    // opts.maxAgeMs: ignore fixes older than this (relative to opts.now) so a patient is never
    // stamped with where the triager stood several minutes ago.
    function selectBestLocationFix(fixes, opts) {
        opts = opts || {};
        if (!Array.isArray(fixes) || !fixes.length) return null;
        const now = opts.now || Date.now();
        let best = null;
        for (const f of fixes) {
            const n = normaliseLocation(f);
            if (!n || n.lat === undefined || n.lng === undefined) continue;
            if (opts.maxAgeMs && (n.timestamp === undefined || now - n.timestamp > opts.maxAgeMs)) continue;
            if (!best) { best = n; continue; }
            const ba = _numOrNull(best.acc);
            const na = _numOrNull(n.acc);
            if (ba === null || (na !== null && na < ba)) best = n;
        }
        return best;
    }
    function classifyLocationAccuracy(acc) {
        const n = _numOrNull(acc);
        if (n === null) return { level:'unknown', label:'Unknown', warning:true, className:'unknown' };
        if (n <= 10) return { level:'exact', label:'GPS exact', warning:false, className:'good' };
        if (n <= 25) return { level:'approximate', label:'GPS approximate', warning:false, className:'ok' };
        if (n <= 50) return { level:'poor', label:'Poor GPS', warning:true, className:'warn' };
        return { level:'very-poor', label:'Very poor GPS', warning:true, className:'bad' };
    }
    function formatLocationAge(timestamp, now) {
        const ts = _numOrNull(timestamp);
        if (ts === null) return 'unknown age';
        const diff = Math.max(0, (now || Date.now()) - ts);
        if (diff < 60 * 1000) return 'just now';
        const mins = Math.round(diff / 60000);
        if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`;
        const hrs = Math.round(mins / 60);
        if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
        const days = Math.round(hrs / 24);
        return `${days} day${days === 1 ? '' : 's'} ago`;
    }
    function locationHistoryKey(item) {
        const loc = normaliseLocation(item.location || item) || {};
        return [item.at || item.timestamp || loc.timestamp || '', loc.lat || '', loc.lng || '', loc.acc || '', item.reason || item.action || '', item.user || item.triager || ''].join('|');
    }
    function appendLocationHistory(entry, location, meta) {
        meta = meta || {};
        const out = Object.assign({}, entry || {});
        const loc = normaliseLocation(location, { source: meta.source, confidence: meta.confidence, sector: meta.sector, landmark: meta.landmark, floor: meta.floor, area: meta.area });
        if (!loc) return out;
        const at = meta.at || loc.timestamp || Date.now();
        const item = Object.assign({}, loc, {
            at,
            user: meta.user || out.triager || '',
            source: loc.source || meta.source || '',
            reason: meta.reason || meta.action || 'location-update',
            action: meta.action || meta.reason || 'location-update',
            confidence: meta.confidence || loc.confidence || out.locationConfidence || '',
            sector: meta.sector !== undefined ? meta.sector : (loc.sector || out.sector || ''),
            landmark: meta.landmark !== undefined ? meta.landmark : (loc.landmark || out.landmark || ''),
            floor: meta.floor !== undefined ? meta.floor : (loc.floor || out.floor || ''),
            area: meta.area !== undefined ? meta.area : (loc.area || out.area || ''),
        });
        out.locationHistory = mergeLocationHistory(out.locationHistory || [], [item]);
        if (!out.initialLocation) out.initialLocation = normaliseLocation(item);
        out.currentLocation = normaliseLocation(item);
        out.location = out.currentLocation;
        if (item.confidence) out.locationConfidence = item.confidence;
        if (item.sector) out.sector = item.sector;
        if (item.landmark) out.landmark = item.landmark;
        if (item.floor) out.floor = item.floor;
        if (item.area) out.area = item.area;
        return out;
    }
    function mergeLocationHistory(a, b) {
        const out = [];
        const seen = new Set();
        for (const item of ([]).concat(a || [], b || [])) {
            const loc = normaliseLocation(item && (item.location || item));
            if (!item || typeof item !== 'object') continue;
            // Only the known fields, at a safe length: a record from another phone could carry anything here.
            const merged = Object.assign({}, loc || {});
            const at = _num(item.at);
            if (at !== null) merged.at = at;
            [['user', 60], ['triager', 60], ['reason', 80], ['action', 80]].forEach(([f, max]) => { const v = _str(item[f], max); if (v) merged[f] = v; });
            const k = locationHistoryKey(merged);
            if (!seen.has(k)) { seen.add(k); out.push(merged); }
        }
        out.sort((x,y) => ((x.at || x.timestamp || 0) - (y.at || y.timestamp || 0)));
        return out;
    }
    function mergeLocationFieldsInto(out, incoming, meta) {
        meta = meta || {};
        const incHist = Array.isArray(incoming.locationHistory) ? incoming.locationHistory : [];
        out.locationHistory = mergeLocationHistory(out.locationHistory || [], incHist);
        if (!out.initialLocation) out.initialLocation = normaliseLocation(incoming.initialLocation || incoming.location || incoming.currentLocation);
        else if (incoming.initialLocation) out.locationHistory = mergeLocationHistory(out.locationHistory, [Object.assign({ reason:'incoming-initial-location' }, incoming.initialLocation)]);
        const incCurrent = normaliseLocation(incoming.currentLocation || incoming.location);
        if (incCurrent && meta.preferIncoming) {
            const updated = appendLocationHistory(out, incCurrent, {
                user: meta.user || incoming.triager || '', source: incCurrent.source || 'import', reason: meta.reason || 'import-location',
                confidence: incoming.locationConfidence || incCurrent.confidence || '', sector: incoming.sector, landmark: incoming.landmark, floor: incoming.floor, area: incoming.area,
            });
            Object.assign(out, updated);
        }
        if (incoming.locationConfidence && (meta.preferIncoming || !out.locationConfidence)) out.locationConfidence = incoming.locationConfidence;
        if (incoming.landmark && (meta.preferIncoming || !out.landmark)) out.landmark = incoming.landmark;
        if (incoming.floor && (meta.preferIncoming || !out.floor)) out.floor = incoming.floor;
        if (incoming.area && (meta.preferIncoming || !out.area)) out.area = incoming.area;
        if (out.currentLocation) out.location = out.currentLocation;
        return out;
    }

    function clonePatientRecord(entry) {
        const src = entry || {};
        const out = {};
        ALL_PATIENT_FIELD_ORDER.forEach(k => {
            if (k === 'location' || k === 'initialLocation' || k === 'currentLocation') {
                const loc = normaliseLocation(src[k]);
                if (loc) out[k] = loc;
            } else if (k === 'locationHistory') {
                const hist = mergeLocationHistory([], src.locationHistory || []);
                if (hist.length) out.locationHistory = hist;
            } else if (Object.prototype.hasOwnProperty.call(src, k) && src[k] !== undefined) {
                out[k] = jsonClone(src[k]);
            }
        });
        // Preserve any future/offline fields added by the app without requiring a schema change.
        Object.keys(src).sort().forEach(k => {
            if (!Object.prototype.hasOwnProperty.call(out, k) && src[k] !== undefined && typeof src[k] !== 'function') {
                out[k] = jsonClone(src[k]);
            }
        });
        if (!out.currentLocation && out.location) out.currentLocation = normaliseLocation(out.location);
        if (!out.location && out.currentLocation) out.location = normaliseLocation(out.currentLocation);
        if (!out.initialLocation && out.currentLocation) out.initialLocation = normaliseLocation(out.currentLocation);
        if (!Array.isArray(out.locationHistory)) out.locationHistory = [];
        if (!out.id && src.i) out.id = src.i;
        if (!out.category && src.c) out.category = src.c;
        return out;
    }

    function buildAllPatientsPayload(entries, opts, ctx) {
        opts = opts || {};
        ctx = ctx || {};
        const now = ctx.now || Date.now();
        const ttlMs = opts.ttlMs || QR_DEFAULT_TTL_MS;
        const patients = (entries || []).map(clonePatientRecord);
        const audit = Array.isArray(opts.auditLog) ? opts.auditLog.map(jsonClone).filter(Boolean) : [];
        const wrapper = {
            t: 'MIT_ALL',
            v: ALL_TRANSFER_SCHEMA_VERSION,
            sv: QR_SCHEMA_VERSION,
            g: now,
            x: now + ttlMs,
            transferId: opts.transferId || fnv1a(`${now}|${ctx.sender || ''}|${patients.length}|${canonicalJSON(patients)}`),
            sndr: ctx.sender || '',
            app: ctx.appVersion || '',
            n: patients.length,
            patientFields: ALL_PATIENT_FIELD_ORDER.slice(),
            patients,
            audit,
            incident: jsonClone(opts.incident || {}) || {},
        };
        if (opts.scope) wrapper.scope = jsonClone(opts.scope);
        if (ctx.device) wrapper.dev = ctx.device;
        if (ctx.training) wrapper.trn = 1;
        const canonical = canonicalJSON(wrapper);
        wrapper.h = fnv1a(canonical);
        return wrapper;
    }

    function validateAllPatientsWrapper(wrapper, ctx) {
        ctx = ctx || {};
        if (!wrapper || typeof wrapper !== 'object') return { ok: false, reason: 'Invalid payload' };
        if (wrapper.t !== 'MIT_ALL') return { ok: false, reason: 'Not an all-patient transfer' };
        const meta = {
            schemaVersion: wrapper.v || 1,
            patientSchemaVersion: wrapper.sv || 1,
            generatedAt: wrapper.g || null,
            expiresAt: wrapper.x || null,
            transferId: wrapper.transferId || '',
            sender: wrapper.sndr || '',
            senderDevice: wrapper.dev || '',
            app: wrapper.app || '',
            count: wrapper.n || 0,
            scope: wrapper.scope || null,
            payloadHash: wrapper.h || '',
            training: !!wrapper.trn,
            incidentCode: (wrapper.incident && typeof wrapper.incident.incidentCode === 'string') ? wrapper.incident.incidentCode.slice(0, 20) : '',
            auditCount: Array.isArray(wrapper.audit) ? wrapper.audit.length : 0,
            integrityOk: null,
            warnings: [],
        };
        if (wrapper.h) {
            const copy = Object.assign({}, wrapper);
            const givenHash = copy.h;
            delete copy.h;
            meta.integrityOk = (fnv1a(canonicalJSON(copy)) === givenHash);
            if (!meta.integrityOk) return { ok: false, reason: 'All-patient payload integrity check failed (data corrupted in transit)', meta };
        }
        const now = ctx.now || Date.now();
        _applyTimeChecks(meta, now);
        if (!Array.isArray(wrapper.patients)) return { ok: false, reason: 'No patients in transfer', meta };
        const cut = [];
        const cleaned = wrapper.patients.map(p => sanitisePatientRecord(clonePatientRecord(p), cut));
        const tw = _truncationWarning(cut); if (tw) meta.warnings.push(tw);
        const data = cleaned.filter(d => d && d.id && isValidCategory(d.category));
        const skipped = cleaned.length - data.length;
        if (skipped) meta.warnings.push(`${skipped} record(s) cannot be imported: missing patient ID or triage category.`);
        if (!data.length) return { ok: false, reason: 'No valid patient records in transfer', meta, data };
        return { ok: true, data, skipped, audit: Array.isArray(wrapper.audit) ? wrapper.audit.map(jsonClone).filter(Boolean) : [], incident: wrapper.incident || {}, meta };
    }

    // Chunk a transport body. body is ASCII JSON ("json") or "MITZ1:" + base64 deflate ("z1").
    function buildAllPatientsChunks(payload, opts) {
        opts = opts || {};
        const maxChars = Math.max(400, opts.maxChars || ALL_QR_CHUNK_SOFT_LIMIT);
        const body = opts.body || ((typeof payload === 'string') ? payload : toAsciiJSON(payload));
        const enc = opts.enc || 'json';
        const transferId = (payload && payload.transferId) || fnv1a(body);
        const payloadHash = fnv1a(body);
        const generatedAt = (payload && payload.g) || Date.now();
        const expiresAt = (payload && payload.x) || (generatedAt + QR_DEFAULT_TTL_MS);
        const sender = (payload && payload.sndr) || '';
        const app = (payload && payload.app) || '';
        const overheadSample = { t:'MIT_ALL_CHUNK', v:1, transferId, totalChunks:999, chunkIndex:999, g:generatedAt, x:expiresAt, sndr:sender, app, payloadHash, chunkHash:'12345678', data:'', enc, h:'12345678' };
        const overhead = toAsciiJSON(overheadSample).length + 16;
        // Slice so that the ESCAPED chunk (quotes/backslashes double up) stays within maxChars.
        const budget = Math.max(100, maxChars - overhead);
        const slices = [];
        let pos = 0;
        while (pos < body.length) {
            let len = Math.min(budget, body.length - pos);
            while (len > 1 && JSON.stringify(body.slice(pos, pos + len)).length - 2 > budget) len = Math.floor(len * 0.9);
            slices.push(body.slice(pos, pos + len));
            pos += len;
        }
        if (!slices.length) slices.push('');
        const total = slices.length;
        return slices.map((data, i) => {
            const chunk = { t:'MIT_ALL_CHUNK', v:1, transferId, totalChunks:total, chunkIndex:i, g:generatedAt, x:expiresAt, sndr:sender, app, payloadHash, chunkHash:fnv1a(data), data };
            if (enc !== 'json') chunk.enc = enc;
            chunk.h = fnv1a(canonicalJSON(chunk));
            return chunk;
        });
    }

    function validateAllPatientChunk(chunk, ctx) {
        ctx = ctx || {};
        if (!chunk || typeof chunk !== 'object') return { ok:false, reason:'Invalid chunk' };
        if (chunk.t !== 'MIT_ALL_CHUNK') return { ok:false, reason:'Not an all-patient chunk' };
        const meta = {
            transferId: chunk.transferId || '', totalChunks: chunk.totalChunks || 0, chunkIndex: chunk.chunkIndex,
            generatedAt: chunk.g || null, expiresAt: chunk.x || null, sender: chunk.sndr || '', app: chunk.app || '',
            payloadHash: chunk.payloadHash || '', chunkHash: chunk.chunkHash || '', enc: chunk.enc || 'json', integrityOk: null, warnings: []
        };
        if (!meta.transferId) return { ok:false, reason:'Chunk missing transfer ID', meta };
        if (!Number.isInteger(meta.totalChunks) || meta.totalChunks < 1) return { ok:false, reason:'Chunk total invalid', meta };
        if (!Number.isInteger(meta.chunkIndex) || meta.chunkIndex < 0 || meta.chunkIndex >= meta.totalChunks) return { ok:false, reason:'Chunk number invalid', meta };
        if (typeof chunk.data !== 'string') return { ok:false, reason:'Chunk data missing', meta };
        if (chunk.chunkHash && fnv1a(chunk.data) !== chunk.chunkHash) return { ok:false, reason:'Chunk checksum failed', meta };
        if (chunk.h) {
            const copy = Object.assign({}, chunk); const givenHash = copy.h; delete copy.h;
            meta.integrityOk = (fnv1a(canonicalJSON(copy)) === givenHash);
            if (!meta.integrityOk) return { ok:false, reason:'Chunk wrapper integrity check failed', meta };
        }
        _applyTimeChecks(meta, ctx.now || Date.now());
        return { ok:true, chunk, meta };
    }

    // Join validated chunks. Does not decode/decompress.
    function reassembleChunkBody(chunks, ctx) {
        ctx = ctx || {};
        const seen = new Map();
        let firstMeta = null;
        for (const c of chunks || []) {
            const r = validateAllPatientChunk(c, ctx);
            if (!r.ok) return { ok:false, reason:r.reason, meta:r.meta || firstMeta };
            const m = r.meta;
            if (!firstMeta) firstMeta = m;
            if (m.transferId !== firstMeta.transferId || m.totalChunks !== firstMeta.totalChunks || m.payloadHash !== firstMeta.payloadHash) {
                return { ok:false, reason:'Chunk belongs to a different transfer', meta:m };
            }
            if (!seen.has(m.chunkIndex)) seen.set(m.chunkIndex, c);
        }
        if (!firstMeta) return { ok:false, reason:'No chunks scanned', received:0, total:0 };
        const total = firstMeta.totalChunks;
        if (seen.size < total) {
            const missing = []; for (let i = 0; i < total; i++) if (!seen.has(i)) missing.push(i);
            return { ok:false, incomplete:true, reason:`Need ${total - seen.size} more chunk(s)`, received:seen.size, total, missing, meta:firstMeta };
        }
        let body = '';
        for (let i = 0; i < total; i++) body += seen.get(i).data;
        if (fnv1a(body) !== firstMeta.payloadHash) return { ok:false, reason:'Overall transfer checksum failed', received:seen.size, total, meta:firstMeta };
        return { ok:true, body, enc:firstMeta.enc, received:seen.size, total, meta:firstMeta };
    }
    function _finishReassembly(text, joined, ctx) {
        let payload;
        try { payload = JSON.parse(text); } catch (_) { return { ok:false, reason:'Reassembled payload is not valid JSON', received:joined.received, total:joined.total, meta:joined.meta }; }
        const valid = validateAllPatientsWrapper(payload, ctx);
        if (!valid.ok) return Object.assign({ received:joined.received, total:joined.total }, valid);
        valid.received = joined.received; valid.total = joined.total; valid.wrapper = payload;
        return valid;
    }
    function reassembleAllPatientChunks(chunks, ctx) {
        const joined = reassembleChunkBody(chunks, ctx);
        if (!joined.ok) return joined;
        if (joined.enc !== 'json') return { ok:false, reason:'Compressed transfer: use reassembleAllPatientChunksAsync', received:joined.received, total:joined.total, meta:joined.meta };
        return _finishReassembly(joined.body, joined, ctx);
    }
    async function reassembleAllPatientChunksAsync(chunks, ctx) {
        const joined = reassembleChunkBody(chunks, ctx);
        if (!joined.ok) return joined;
        let text;
        try { text = await decodeTransportText(joined.body); }
        catch (e) { return { ok:false, reason:'Could not decompress transfer: ' + (e && e.message ? e.message : e), received:joined.received, total:joined.total, meta:joined.meta }; }
        return _finishReassembly(text, joined, ctx);
    }

    function _transferResult(payload, transport, enc, jsonText, maxChars) {
        if (transport.length <= maxChars) return { mode:'single', payload, text: jsonText, qrText: transport, enc, chunks:[], transferId:payload.transferId, totalChunks:1, byteLength:transport.length, jsonLength: jsonText.length };
        const chunks = buildAllPatientsChunks(payload, { maxChars, body: transport, enc });
        return { mode:'chunked', payload, text: jsonText, qrText: null, enc, chunks, transferId:payload.transferId, totalChunks:chunks.length, byteLength:transport.length, jsonLength: jsonText.length };
    }
    function buildAllPatientsTransfer(entries, opts, ctx) {
        opts = opts || {}; ctx = ctx || {};
        const payload = buildAllPatientsPayload(entries, opts, ctx);
        const text = toAsciiJSON(payload);
        return _transferResult(payload, text, 'json', text, opts.maxChars || ALL_QR_CHUNK_SOFT_LIMIT);
    }
    // Same as above but compresses (deflate + base64) where the platform supports it — typically 5-10x fewer QR codes.
    async function buildAllPatientsTransferAsync(entries, opts, ctx) {
        opts = opts || {}; ctx = ctx || {};
        const payload = buildAllPatientsPayload(entries, opts, ctx);
        const text = toAsciiJSON(payload);
        let transport = text, enc = 'json';
        if (opts.compress !== false) {
            const z = await encodeTransportText(text);
            if (z && z.length < text.length) { transport = z; enc = 'z1'; }
        }
        return _transferResult(payload, transport, enc, text, opts.maxChars || ALL_QR_CHUNK_SOFT_LIMIT);
    }

    // Import plan: uid-aware matching, field-level merge report, collisions renamed (never merged).
    function mergeAllPatientRecords(existingList, incomingList, meta) {
        const records = (existingList || []).map(clonePatientRecord);
        let imported = 0, merged = 0;
        const nearDuplicates = [], collisions = [], report = [];
        for (const raw of (incomingList || [])) {
            const incoming = Object.assign({}, raw);
            const recordMeta = Object.assign({}, meta || {}, { recordVersion: incoming._rev || (meta && meta.recordVersion) || 0 });
            const match = matchIncomingRecord(incoming, records);
            if (match.index > -1) {
                const res = mergePatientRecordsDetailed(records[match.index], incoming, recordMeta);
                records[match.index] = res.record;
                merged++;
                report.push({ id: res.record.id, uid: res.record.uid, action: 'merged', how: match.how, changes: res.changes, conflicts: res.conflicts });
                continue;
            }
            const entry = clonePatientRecord(incoming);
            if (match.how === 'collision') {
                const newId = collisionSafeId(incoming.id, incoming, records);
                collisions.push({ originalId: incoming.id, newId });
                entry.id = newId;
                entry.importConflicts = (entry.importConflicts || []).concat([{ field: 'id', local: incoming.id, incoming: newId, why: 'Same patient ID as a different local patient — imported under a new ID. Check the physical tag.', from: (meta && meta.sender) || '', at: (meta && meta.now) || Date.now() }]);
            }
            const cands = findDuplicateCandidates(entry, records, { threshold: 0.7 });
            if (cands.length) nearDuplicates.push({ incoming: entry, candidates: cands });
            if (!entry.uid) entry.uid = makeUid(); // legacy senders: give the record a permanent identity here
            entry.handoverState = 'received';
            entry.receivedFrom = (meta && meta.sender) || '';
            entry.receivedAt = (meta && meta.now) || Date.now();
            entry._rev = (incoming._rev || 0) + 1;
            records.push(entry);
            imported++;
            report.push({ id: entry.id, uid: entry.uid, action: match.how === 'collision' ? 'imported-renamed' : 'imported', how: match.how });
        }
        return { records, imported, merged, nearDuplicates, collisions, report };
    }

    // ---------- Transport encoding (compression) ----------
    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    function bytesToBase64(bytes) {
        let out = '', i = 0;
        for (; i + 2 < bytes.length; i += 3) {
            const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
            out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
        }
        if (i < bytes.length) {
            const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
            out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + '=';
        }
        return out;
    }
    function base64ToBytes(str) {
        const clean = String(str).replace(/[^A-Za-z0-9+/]/g, '');
        const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
        let o = 0;
        for (let i = 0; i < clean.length; i += 4) {
            const a = B64.indexOf(clean[i]), b = B64.indexOf(clean[i + 1]);
            const c = i + 2 < clean.length ? B64.indexOf(clean[i + 2]) : -1, d = i + 3 < clean.length ? B64.indexOf(clean[i + 3]) : -1;
            const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
            if (o < out.length) out[o++] = (n >> 16) & 255;
            if (c >= 0 && o < out.length) out[o++] = (n >> 8) & 255;
            if (d >= 0 && o < out.length) out[o++] = n & 255;
        }
        return out.slice(0, o);
    }
    function compressionSupported() {
        return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined' && typeof Blob !== 'undefined' && typeof Response !== 'undefined';
    }
    async function encodeTransportText(text) {
        if (!compressionSupported()) return null;
        try {
            const stream = new Blob([utf8Bytes(text)]).stream().pipeThrough(new CompressionStream('deflate'));
            const buf = new Uint8Array(await new Response(stream).arrayBuffer());
            return 'MITZ1:' + bytesToBase64(buf);
        } catch (_) { return null; }
    }
    function isCompressedTransport(text) { return typeof text === 'string' && text.indexOf('MITZ1:') === 0; }
    // Pure-JS inflate (vendor/pako_inflate.min.js) for browsers without DecompressionStream,
    // e.g. iPhones on iOS < 16.4, so they can still receive compressed QR handovers.
    function _jsInflate() {
        const g = (typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : null));
        if (!g || !g.pako || typeof g.pako.Inflate !== 'function') return null;
        return (bytes) => {
            const inf = new g.pako.Inflate();
            const keep = inf.onData;
            let total = 0;
            inf.onData = function (chunk) { total += chunk.length; if (total > INFLATED_MAX_BYTES) throw new Error(TOO_LARGE_MSG); keep.call(inf, chunk); };
            inf.push(bytes, true);
            if (inf.err) throw new Error(inf.msg || 'Damaged transfer');
            return inf.result;
        };
    }
    // A few bytes can be made to unpack to gigabytes and freeze the phone. A full 3,000-casualty transfer is well under this.
    const INFLATED_MAX_BYTES = 32 * 1024 * 1024;
    const TOO_LARGE_MSG = 'The transfer is too large to open';
    async function decodeTransportText(text) {
        if (!isCompressedTransport(text)) return text;
        const bytes = base64ToBytes(text.slice(6));
        if (!compressionSupported()) {
            const inflate = _jsInflate();
            if (!inflate) throw new Error('This browser cannot decompress transfers — use the transfer file instead');
            return new TextDecoder().decode(inflate(bytes));
        }
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
        const reader = stream.getReader();
        const parts = [];
        let total = 0;
        for (;;) {
            const r = await reader.read();
            if (r.done) break;
            total += r.value.length;
            if (total > INFLATED_MAX_BYTES) { try { await reader.cancel(); } catch (e) {} throw new Error(TOO_LARGE_MSG); }
            parts.push(r.value);
        }
        const buf = new Uint8Array(total);
        let at = 0;
        parts.forEach(p => { buf.set(p, at); at += p.length; });
        return new TextDecoder().decode(buf);
    }

    // ---------- Patient identity / duplicate matching ----------
    // Returns a 0..1 similarity score for two records using ID, demographics,
    // sector, category, time-of-triage and GPS proximity. Never returns 1.0
    // unless IDs match exactly; near-matches are surfaced for human review.
    function distanceMeters(a, b) {
        a = normaliseLocation(a); b = normaliseLocation(b);
        if (!a || !b || !a.lat || !b.lat) return null;
        const toRad = (d) => d * Math.PI / 180;
        const lat1 = parseFloat(a.lat), lng1 = parseFloat(a.lng);
        const lat2 = parseFloat(b.lat), lng2 = parseFloat(b.lng);
        if ([lat1,lng1,lat2,lng2].some(v => isNaN(v))) return null;
        const R = 6371000;
        const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
        const s = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng/2)**2;
        return 2 * R * Math.asin(Math.sqrt(s));
    }
    function _normaliseDemos(d) {
        return String(d || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    }
    function similarityScore(a, b) {
        if (!a || !b) return 0;
        if (a.id && b.id && a.id === b.id) return 1;
        let score = 0, used = 0;
        // Demographics (age band / sex blob)
        const da = _normaliseDemos(a.demos), db = _normaliseDemos(b.demos);
        if (da || db) {
            used += 0.30;
            if (da && db && da === db) score += 0.30;
            else if (da && db && (da.includes(db) || db.includes(da))) score += 0.20;
        }
        // Operational location labels (sector/landmark/floor/area) when coordinates are absent or weak.
        const labelA = [a.sector, a.landmark, a.floor, a.area].map(_normaliseDemos).filter(Boolean);
        const labelB = [b.sector, b.landmark, b.floor, b.area].map(_normaliseDemos).filter(Boolean);
        if (labelA.length || labelB.length) {
            used += 0.20;
            const overlap = labelA.filter(x => labelB.includes(x)).length;
            if (overlap) score += Math.min(0.20, 0.10 + 0.05 * overlap);
        }
        // Category
        if (a.category && b.category) {
            used += 0.10;
            if (a.category === b.category) score += 0.10;
        }
        // Time proximity (within 10 min)
        if (a.timestamp && b.timestamp) {
            used += 0.15;
            const dt = Math.abs(a.timestamp - b.timestamp);
            if (dt < 10*60*1000) score += 0.15 * (1 - dt / (10*60*1000));
        }
        // GPS proximity (within 30m strong, 100m weak)
        const dist = distanceMeters(a.currentLocation || a.location, b.currentLocation || b.location);
        if (dist !== null) {
            used += 0.30;
            if (dist < 30) score += 0.30;
            else if (dist < 100) score += 0.30 * (1 - (dist - 30) / 70);
        }
        const raw = used > 0 ? score / used : 0;
        // Category, sector and triage time alone are shared by many different casualties in a
        // mass-casualty incident. Without matching demographics or GPS within 100 m there is no
        // real evidence of identity, so the score is capped below every warning threshold.
        const demosMatch = !!(da && db && (da === db || da.includes(db) || db.includes(da)));
        const gpsNear = dist !== null && dist < 100;
        if (!demosMatch && !gpsNear) return Math.min(raw, 0.5);
        return raw;
    }
    function findDuplicateCandidates(incoming, existingList, opts) {
        opts = opts || {};
        const threshold = typeof opts.threshold === 'number' ? opts.threshold : 0.65;
        const out = [];
        for (const cand of existingList || []) {
            if (!cand || isVoided(cand) || cand.id === incoming.id) continue;   // recorded in error: not a casualty
            const s = similarityScore(incoming, cand);
            if (s >= threshold) out.push({ candidate: cand, score: s });
        }
        out.sort((a, b) => b.score - a.score);
        return out;
    }

    // ---------- Reassessment scheduling ----------
    // MITT P1/P2/P3 10/30/60 min are suggested timings, not from a published source; Jake confirmed them as
    // suggested timings on 30 Oct 2026. Users can change them in Settings.
    // Not Breathing (TST) is due immediately: reassessment by a healthcare responder as soon as possible (app wording,
    // not a quoted source; Jake confirmed 30 Oct 2026).
    // TST: NARU TST supplementary information (v1.0, April 2023) — re-triage "approximately every 15 minutes is a
    // reasonable starting point". So a P1/P2/P3 whose latest triage was TST uses the TST interval whatever its colour;
    // the P1/P2/P3 intervals apply once the casualty has had MITT.
    const REASSESS_INTERVALS = { P1: 10*60*1000, P2: 30*60*1000, P3: 60*60*1000, P1_HOLD: 30*60*1000, NOT_BREATHING: 5*60*1000, DEAD: null, TST: 15*60*1000 };
    function nextReassessmentDue(entry, now, intervals) {
        if (!entry) return null;
        const table = Object.assign({}, REASSESS_INTERVALS, intervals || {});
        const tstColour = entry.tool === 'TST' && (entry.category === 'P1' || entry.category === 'P2' || entry.category === 'P3');
        const interval = tstColour && table.TST ? table.TST : table[entry.category];
        if (interval === null || interval === undefined) return null;
        // "Worsened" at a reassessment means the category needs reviewing now: the timer stays due until the
        // casualty is re-triaged or their category is changed (both replace reassessOutcome).
        if (entry.reassessOutcome === 'worsened') {
            return (entry.lastReassessed != null) ? entry.lastReassessed : (entry.timestamp != null) ? entry.timestamp : ((now != null) ? now : Date.now());
        }
        if (entry.category === 'NOT_BREATHING' && entry.lastReassessed == null) {
            return (entry.timestamp != null) ? entry.timestamp : ((now != null) ? now : Date.now());
        }
        const last = (entry.lastReassessed != null) ? entry.lastReassessed
                  : (entry.timestamp != null) ? entry.timestamp
                  : (now != null) ? now : Date.now();
        return last + interval;
    }
    function reassessmentStatus(entry, now, intervals) {
        const t = now || Date.now();
        const due = nextReassessmentDue(entry, t, intervals);
        if (due === null) return { state: 'na', dueAt: null, overdueMs: 0 };
        const overdueMs = t - due;
        if (overdueMs >= 0 && entry && entry.category === 'NOT_BREATHING') return { state: 'overdue', dueAt: due, overdueMs, hcp: true };
        if (overdueMs > 0) return { state: 'overdue', dueAt: due, overdueMs };
        if (overdueMs > -2 * 60 * 1000) return { state: 'due-soon', dueAt: due, overdueMs };
        return { state: 'ok', dueAt: due, overdueMs };
    }
    function applyReassessment(entry, outcome, now) {
        const t = now || Date.now();
        const out = Object.assign({}, entry);
        out.lastReassessed = t;
        out.reassessOutcome = outcome || 'unchanged';
        out._rev = (out._rev || 0) + 1;
        return out;
    }

    // ---------- Deterioration detection ----------
    const CATEGORY_RANK = { P1: 0, P2: 1, P3: 2 };
    // Who may change a casualty's category by hand (v0.19.6). Clinicians: any change. Everyone else: only to a more
    // urgent category, and never to or from Not breathing, Dead or P1 Hold (clinician decisions). Re-triage with the
    // questions stays open to everyone.
    function canChangeCategory(role, from, to) {
        if (from === to || role === 'HCP') return { ok: true };
        if (to === 'DEAD' || to === 'P1_HOLD') return { ok: false, why: `${categoryShort(to)} can only be set by a healthcare professional.` };
        if (from === 'NOT_BREATHING' || from === 'DEAD' || from === 'P1_HOLD') return { ok: false, why: `A casualty recorded as ${categoryShort(from)} can only be changed by a healthcare professional.` };
        if (!categoryWorsened(from, to)) return { ok: false, why: 'Only a healthcare professional can make a casualty less urgent by hand. To check them again, use Re-triage and answer the questions.' };
        return { ok: true };
    }
    // A typed time of death ("HH:MM") with its date, as "HH:MM DD/MM/YYYY". A time later than now (more than 5 minutes
    // ahead) is taken as yesterday, e.g. 23:50 typed at 00:10 (v0.19.7 stress test: it always got today's date).
    function todWithDate(hhmm, nowMs) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
        const d = new Date(nowMs);
        if (m) {
            const typed = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Number(m[1]), Number(m[2]));
            if (typed.getTime() - nowMs > 5 * 60 * 1000) d.setDate(d.getDate() - 1);
        }
        const p2 = (x) => String(x).padStart(2, '0');
        const time = m ? `${p2(m[1])}:${m[2]}` : `${p2(d.getHours())}:${p2(d.getMinutes())}`;
        return `${time} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`;
    }
    // Re-triage answers the questions again, so a casualty can rightly become less urgent. But a casualty recorded as
    // Not breathing, Dead or P1 Hold must be reassessed by a healthcare professional (the app's own rule from v0.19.8,
    // signed off by Jake on 30 Oct 2026; not a quote from the NHS England TST card), so a
    // non-clinician cannot re-triage them out of it (v0.19.7 stress test: re-triage, "Walking? YES" gave P3).
    function canReTriage(role, from) {
        if (role === 'HCP') return { ok: true };
        if (from === 'NOT_BREATHING' || from === 'DEAD' || from === 'P1_HOLD') return { ok: false, why: `A casualty recorded as ${categoryShort(from)} must be reassessed by a healthcare professional. Ask a clinician to re-triage them.` };
        return { ok: true };
    }
    // "Change the last answer" fixes a mis-tap in the triage this phone has just saved. A non-clinician can use it only
    // while that triage is still the casualty's latest entry; once anything else has been recorded for the casualty,
    // moving them out of Not breathing, Dead or P1 Hold needs a clinician, as re-triage does (v0.19.9 stress test:
    // a correction got round the re-triage block).
    function canCorrect(role, from, stillLatest) {
        if (role === 'HCP' || stillLatest) return { ok: true };
        return canReTriage(role, from);
    }
    // MITT counting help: the breathing-rate and heart-rate cut-offs (NHS England MITT card, April 2023: breathing
    // rate 12-23 is the "yes" answer; heart rate 100 or more is the "yes" answer). The help only suggests: the
    // clinician still taps YES or NO. A 15-second count times 4 can be out by up to 4 a minute, so a counted rate
    // that close to a cut-off is flagged.
    const MITT_COUNT = {
        rr: { yesIf: (r) => r >= 12 && r <= 23, cuts: [12, 23] },
        hr: { yesIf: (r) => r >= 100, cuts: [100] },
    };
    function countNearCutoff(stepId, perMin, margin) {
        const c = MITT_COUNT[stepId];
        if (!c || !isFinite(perMin)) return false;
        const m = margin === undefined ? 4 : margin;
        return c.cuts.some(x => Math.abs(perMin - x) <= m);
    }
    // A time of death belongs only to a casualty recorded as Dead: any other category clears it (v0.19.6).
    function todAfterChange(category, newTod, oldTod) { return category === 'DEAD' ? String(newTod || oldTod || '') : ''; }
    function categoryWorsened(prev, next) {
        if (prev === next || !next) return false;
        const terminal = ['DEAD', 'NOT_BREATHING', 'P1_HOLD'];
        if (next === 'DEAD') return true; // prev !== next already checked
        if (next === 'NOT_BREATHING') return prev !== 'DEAD';
        if (terminal.indexOf(next) > -1) return terminal.indexOf(prev) === -1;
        const rp = CATEGORY_RANK[prev], rn = CATEGORY_RANK[next];
        if (rp === undefined || rn === undefined) return false;
        return rn < rp;
    }

    // ---------- Patient timeline ----------
    // Builds a chronological timeline for a patient by combining entry-level
    // events (triage complete, reassessments, evac, handover-out) with audit
    // log rows for the same patient ID and any structured injuries.
    function buildPatientTimeline(entry, auditLog) {
        const events = [];
        if (!entry) return events;
        if (Array.isArray(entry.triageHistory) && entry.triageHistory.length) {
            for (const t of entry.triageHistory) {
                events.push({ ts: t.ts || 0, kind: 'triage', label: `${t.kind === 'retriage' ? 'Re-triage' : (t.kind === 'correction' ? 'Triage corrected' : 'Triage')}: ${categoryShort(t.category)}${t.reason ? ' — ' + t.reason : ''}`, detail: [t.tool, t.by].filter(Boolean).join(' • ') });
            }
        } else if (entry.timestamp) {
            events.push({
                ts: entry.timestamp, kind: 'triage',
                label: `Triage: ${categoryShort(entry.category)}${entry.reason ? ' — ' + entry.reason : ''}`,
                detail: entry.tool || '',
            });
        }
        if (entry.interventions) {
            for (const [k, v] of Object.entries(entry.interventions)) {
                if (v && v.ts) events.push({ ts: v.ts, kind: 'intervention', label: k, detail: v.time || '' });
            }
        }
        if (Array.isArray(entry.injuries)) {
            for (const inj of entry.injuries) {
                events.push({ ts: inj.ts || 0, kind: 'injury', label: `Injury: ${inj.side ? inj.side + ' ' : ''}${inj.region}${inj.label ? ' — ' + inj.label : ''}`, detail: inj.severity || '' });
            }
        }
        if (entry.lastReassessed) {
            events.push({ ts: entry.lastReassessed, kind: 'reassess', label: `Reassessed: ${entry.reassessOutcome || 'unchanged'}`, detail: '' });
        }
        if (Array.isArray(entry.locationHistory)) {
            for (const loc of entry.locationHistory) {
                const parts = [];
                if (loc.sector) parts.push(loc.sector);
                if (loc.landmark) parts.push(loc.landmark);
                if (loc.floor) parts.push(`Floor ${loc.floor}`);
                if (loc.area) parts.push(loc.area);
                if (loc.lat && loc.lng) parts.push(`${loc.lat}, ${loc.lng}${loc.acc ? ' ±' + loc.acc + 'm' : ''}`);
                const conf = loc.confidence ? ` (${loc.confidence})` : '';
                events.push({ ts: loc.at || loc.timestamp || 0, kind: 'location', label: `Location: ${loc.reason || loc.action || 'updated'}${conf}`, detail: parts.join(' • ') });
            }
        }
        if (Array.isArray(auditLog)) {
            for (const a of auditLog) {
                if (!a) continue;
                // Match on the permanent uid where the audit row has one (survives ID changes); else on the ID.
                if (a.patientUid ? a.patientUid !== entry.uid : a.patientId !== entry.id) continue;
                if (['TRIAGE_COMPLETE','RETRIAGE_COMPLETE','TRIAGE_CORRECTED','INTERVENTION_ADDED','INTERVENTION_REMOVED','LOCATION_UPDATE','REASSESS'].includes(a.action)) continue; // already covered by record fields
                events.push({
                    ts: a.clinTime || a.sysTime, kind: 'audit',
                    label: String(a.action || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase()),
                    detail: a.details || '',
                });
            }
        }
        events.sort((a, b) => (a.ts || 0) - (b.ts || 0));
        return events;
    }

    // ---------- Short transfer code ----------
    // Encode a short, human-typeable code (Crockford base32) for paste fallback.
    // 6-char codes give ~1B combinations — sufficient for in-room handover.
    function shortCodeFromHash(hash) {
        const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
        let n = parseInt(hash || '0', 16) >>> 0;
        let s = '';
        for (let i = 0; i < 6; i++) { s = alphabet[n % 32] + s; n = Math.floor(n / 32); }
        return s;
    }

    // Triage flow logic (TST + MITT) — pure decision functions, matching the NHS England
    // TST and NHS MITT flowcharts (April 2023). The app's question text mirrors the cards.
    // G3 (Jake, 29 Oct 2026): NARU TST supplementary information v1.0 (April 2023): "any child under 2 should be
    // automatically triaged as a P1". The TST card does not print it, so the app offers it as a one-tap answer on
    // the first question (answer 'under2'), which catches a toddler who walks (P3) or babbles (P2) under the card.
    // Jake (30 Oct 2026): the under-2 answer must not skip severe bleeding, which needs treating straight away, so
    // it goes on to "Severe bleeding?" (step 'bleeding_u2'). Either answer is P1; YES records the bleeding too.
    const TST_UNDER2 = 'under2';
    function tstNext(stepId, answer) {
        if (answer === TST_UNDER2) return stepId === 'walking' ? { type: 'next', step: 'bleeding_u2' } : null;
        const flow = {
            walking: { yes: { type: 'result', category: 'P3', reason: 'Walking' }, no: { type: 'next', step: 'bleeding' } },
            bleeding: { yes: { type: 'result', category: 'P1', reason: 'Severe Bleeding' }, no: { type: 'next', step: 'talking' } },
            bleeding_u2: { yes: { type: 'result', category: 'P1', reason: 'Severe Bleeding, Child Under 2' }, no: { type: 'result', category: 'P1', reason: 'Child Under 2' } },
            talking: { yes: { type: 'next', step: 'penetrating' }, no: { type: 'next', step: 'breathing' } },
            penetrating: { yes: { type: 'result', category: 'P1', reason: 'Penetrating Injury' }, no: { type: 'result', category: 'P2', reason: 'Talking, No Penetrating Injury' } },
            breathing: { yes: { type: 'result', category: 'P1', reason: 'Not Talking, Breathing' }, no: { type: 'result', category: 'NOT_BREATHING', reason: 'Not Breathing' } },
        };
        if (!flow[stepId]) return null;
        return answer ? flow[stepId].yes : flow[stepId].no;
    }
    function mittNext(stepId, answer) {
        const flow = {
            cat_bleed: { yes: { type: 'result', category: 'P1', reason: 'Catastrophic Bleeding' }, no: { type: 'next', step: 'walking' } },
            walking: { yes: { type: 'result', category: 'P3', reason: 'Walking' }, no: { type: 'next', step: 'breathing' } },
            breathing: { yes: { type: 'next', step: 'voice' }, no: { type: 'result', category: 'DEAD', reason: 'Not Breathing' } },
            voice: { yes: { type: 'next', step: 'age' }, no: { type: 'result', category: 'P1', reason: 'Does Not Respond to Voice' } },
            // Children under 2 are P1, as in TST (Jake, 1 Nov 2026: the card's "over 2" made a 2-year-old P1 in MITT but not TST).
            age: { yes: { type: 'next', step: 'rr' }, no: { type: 'result', category: 'P1', reason: 'Aged Under 2' } },
            rr: { yes: { type: 'next', step: 'hr' }, no: { type: 'result', category: 'P1', reason: 'Breathing Rate Outside 12-23' } },
            // Card: "Heart Rate 100 or More" — YES -> P1, NO -> P2.
            hr: { yes: { type: 'result', category: 'P1', reason: 'Heart Rate 100 or More' }, no: { type: 'result', category: 'P2', reason: 'Heart Rate Under 100' } },
        };
        if (!flow[stepId]) return null;
        return answer ? flow[stepId].yes : flow[stepId].no;
    }

    // ---------- SHA-256 (audit hash chain) ----------
    function utf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
        const s = unescape(encodeURIComponent(String(str)));
        const out = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
    }
    // ---------- Live sharing: how much goes in one report ----------
    // The server refuses a report over 512 KB (v0.22.3 stress test, 6 Nov 2026: 60 casualties with long notes made a
    // 610 KB report; the phone sent the same report every 30 seconds and nothing after it ever got through). A report
    // is filled up to maxCount casualties and maxBytes of JSON (UTF-8), always with at least one casualty.
    const SHARE_REPORT_MAX_BYTES = 384 * 1024;
    function takeReportBatch(records, maxCount, maxBytes) {
        const cap = maxBytes || SHARE_REPORT_MAX_BYTES;
        const out = [];
        let size = 0;
        for (const r of (records || [])) {
            if (out.length >= (maxCount || 200)) break;
            const n = utf8Bytes(JSON.stringify(r)).length + 1;
            if (out.length && size + n > cap) break;
            out.push(r);
            size += n;
        }
        return out;
    }
    const _SHA_K = (() => {
        const k = [], primes = [];
        for (let n = 2; primes.length < 64; n++) { if (primes.every(p => n % p)) primes.push(n); }
        primes.forEach(p => k.push((Math.cbrt(p) % 1) * 4294967296 >>> 0));
        return { k, h: primes.slice(0, 8).map(p => (Math.sqrt(p) % 1) * 4294967296 >>> 0) };
    })();
    function sha256Hex(str) {
        const bytes = utf8Bytes(str);
        const l = bytes.length;
        const total = ((l + 9 + 63) >> 6) << 6;
        const m = new Uint8Array(total);
        m.set(bytes); m[l] = 0x80;
        const bitsHi = Math.floor(l / 0x20000000), bitsLo = (l << 3) >>> 0;
        m[total - 8] = (bitsHi >>> 24) & 255; m[total - 7] = (bitsHi >>> 16) & 255; m[total - 6] = (bitsHi >>> 8) & 255; m[total - 5] = bitsHi & 255;
        m[total - 4] = (bitsLo >>> 24) & 255; m[total - 3] = (bitsLo >>> 16) & 255; m[total - 2] = (bitsLo >>> 8) & 255; m[total - 1] = bitsLo & 255;
        const H = _SHA_K.h.slice(), K = _SHA_K.k, W = new Array(64);
        const rotr = (x, n) => (x >>> n) | (x << (32 - n));
        for (let off = 0; off < total; off += 64) {
            for (let i = 0; i < 16; i++) W[i] = ((m[off + i*4] << 24) | (m[off + i*4 + 1] << 16) | (m[off + i*4 + 2] << 8) | m[off + i*4 + 3]) >>> 0;
            for (let i = 16; i < 64; i++) {
                const s0 = rotr(W[i-15], 7) ^ rotr(W[i-15], 18) ^ (W[i-15] >>> 3);
                const s1 = rotr(W[i-2], 17) ^ rotr(W[i-2], 19) ^ (W[i-2] >>> 10);
                W[i] = (W[i-16] + s0 + W[i-7] + s1) >>> 0;
            }
            let [a, b, c, d, e, f, g, h] = H;
            for (let i = 0; i < 64; i++) {
                const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
                const ch = (e & f) ^ (~e & g);
                const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
                const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
                const maj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (S0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
            H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
        }
        return H.map(x => ('00000000' + x.toString(16)).slice(-8)).join('');
    }

    // ---------- Tamper-evident audit log ----------
    // Each entry carries seq, prevHash and hash = SHA-256(canonical entry without hash).
    // Editing, deleting or reordering any stored entry breaks the chain from that point.
    // (Evidence of tampering, not prevention: record the head hash externally — it is printed on every export.)
    const AUDIT_GENESIS = '0'.repeat(64);
    function sealAuditEntry(entry, prev) {
        const e = jsonClone(entry) || {};
        delete e.hash;
        e.seq = prev ? (prev.seq || 0) + 1 : 1;
        e.prevHash = prev ? prev.hash : AUDIT_GENESIS;
        e.hash = sha256Hex(canonicalJSON(e));
        return e;
    }
    function verifyAuditChain(entries) {
        const list = Array.isArray(entries) ? entries : [];
        let prev = null;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            const why = (reason) => ({ ok: false, count: list.length, verified: i, brokenAt: i, brokenSeq: e && e.seq, reason, headHash: list.length ? list[list.length - 1].hash : AUDIT_GENESIS });
            if (!e || !e.hash) return why('entry has no hash');
            if (e.seq !== (prev ? prev.seq + 1 : 1)) return why('sequence gap or reordering');
            if (e.prevHash !== (prev ? prev.hash : AUDIT_GENESIS)) return why('previous-hash link broken');
            const copy = Object.assign({}, e); delete copy.hash;
            if (sha256Hex(canonicalJSON(copy)) !== e.hash) return why('entry content altered');
            prev = e;
        }
        return { ok: true, count: list.length, verified: list.length, headHash: prev ? prev.hash : AUDIT_GENESIS };
    }
    // Seal pre-existing (unchained) entries once, preserving their content and marking them legacy.
    function sealLegacyAudit(entries) {
        const out = [];
        (entries || []).forEach(e => { out.push(sealAuditEntry(Object.assign({}, e, { legacyUnsealed: true }), out[out.length - 1] || null)); });
        return out;
    }
    function auditKey(a) {
        if (!a) return '';
        if (a.deviceId && a.seq && a.hash) return `${a.deviceId}|${a.seq}|${a.hash}`;
        return [a.sysTime, a.user, a.action, a.patientId, a.details].join('|');
    }
    // Other devices' audit rows are kept separately (they have their own chains) and de-duplicated.
    function mergeImportedAudit(existing, incoming, source) {
        const out = (existing || []).slice();
        const seen = new Set(out.map(auditKey));
        let added = 0;
        (incoming || []).forEach(a => {
            if (!a || typeof a !== 'object') return;
            const k = auditKey(a);
            if (seen.has(k)) return;
            seen.add(k);
            out.push(Object.assign({}, jsonClone(a), { importedVia: source || '' }));
            added++;
        });
        return { list: out, added };
    }

    // ---------- Export helpers ----------
    // CSV cell with formula-injection guard (cells starting = + - @ tab CR are prefixed with ').
    function csvCell(v) {
        if (v === undefined || v === null) return '""';
        let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
        // A plain number (e.g. longitude -2.2426 west of Greenwich) cannot run as a formula: keep it numeric.
        if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
    }
    // Unambiguous local timestamp with UTC offset, e.g. 2026-09-25T14:03:22.123+01:00
    function isoWithOffset(ts) {
        const n = _num(ts);
        if (n === null) return '';
        const d = new Date(n);
        const off = -d.getTimezoneOffset();
        const p = (x, w) => String(Math.abs(x)).padStart(w || 2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
    }

    // ---------- Legacy data migration ----------
    // Brings records saved by older versions up to date. Returns audit events describing every change.
    function migrateLegacyRecords(list, ctx) {
        ctx = ctx || {};
        const events = [];
        const records = (list || []).map(r => {
            const e = Object.assign({}, r);
            if (!e.uid) { e.uid = makeUid(); events.push({ action: 'RECORD_MIGRATED', patientId: e.id, details: 'Assigned permanent record uid (upgrade from earlier version)' }); }
            if (!e.createdAt) e.createdAt = e.timestamp || ctx.now || Date.now();
            if (!e.createdBy) e.createdBy = e.triager || '';
            if (!e.fts) e.fts = {};
            if (!Array.isArray(e.triageHistory) || !e.triageHistory.length) e.triageHistory = e.category ? [{ ts: e.timestamp || e.createdAt, category: e.category, reason: e.reason || '', action: e.action || '', tool: e.tool || '', by: e.triager || '', kind: 'triage' }] : [];
            if (e.category === 'DEAD' && e.tool === 'TST') {
                e.category = 'NOT_BREATHING';
                events.push({ action: 'CATEGORY_MIGRATED', patientId: e.id, details: 'TST outcome relabelled DEAD -> Not Breathing (NHS England labelling: Dead is MITT only). Needs healthcare reassessment.' });
            }
            return e;
        });
        const counts = {};
        records.forEach(r => { counts[r.id] = (counts[r.id] || 0) + 1; });
        Object.keys(counts).filter(id => counts[id] > 1).forEach(id => {
            events.push({ action: 'DUPLICATE_ID_FOUND', patientId: id, details: `${counts[id]} stored records share this ID (earlier version could reuse IDs). All are now shown — review each.` });
        });
        return { records, events };
    }


    // ---------- Location: UK grid references, map links and exports ----------
    // WGS84 (what phones report) -> OSGB36 (Ordnance Survey) by the standard 7-parameter Helmert
    // transformation, then the OS National Grid Transverse Mercator projection
    // (OS, "A guide to coordinate systems in Great Britain"). Helmert is accurate to ~5 m,
    // which is far better than any phone fix. Returns null outside the National Grid.
    const _DEG = Math.PI / 180;
    function _toCartesian(lat, lon, a, b) {
        const e2 = 1 - (b * b) / (a * a);
        const sinP = Math.sin(lat), cosP = Math.cos(lat);
        const nu = a / Math.sqrt(1 - e2 * sinP * sinP);
        return { x: nu * cosP * Math.cos(lon), y: nu * cosP * Math.sin(lon), z: (1 - e2) * nu * sinP };
    }
    function _toLatLon(c, a, b) {
        const e2 = 1 - (b * b) / (a * a);
        const p = Math.sqrt(c.x * c.x + c.y * c.y);
        let lat = Math.atan2(c.z, p * (1 - e2)), prev = 2 * Math.PI;
        for (let i = 0; i < 20 && Math.abs(lat - prev) > 1e-12; i++) {
            prev = lat;
            const nu = a / Math.sqrt(1 - e2 * Math.sin(lat) * Math.sin(lat));
            lat = Math.atan2(c.z + e2 * nu * Math.sin(lat), p);
        }
        return { lat, lon: Math.atan2(c.y, c.x) };
    }
    function wgs84ToOsgb36(latDeg, lonDeg) {
        const w = _toCartesian(latDeg * _DEG, lonDeg * _DEG, 6378137.000, 6356752.314245);
        const tx = -446.448, ty = 125.157, tz = -542.060, s1 = 1 + 20.4894e-6;
        const rx = -0.1502 / 3600 * _DEG, ry = -0.2470 / 3600 * _DEG, rz = -0.8421 / 3600 * _DEG;
        const o = {
            x: tx + s1 * w.x - rz * w.y + ry * w.z,
            y: ty + rz * w.x + s1 * w.y - rx * w.z,
            z: tz - ry * w.x + rx * w.y + s1 * w.z,
        };
        const ll = _toLatLon(o, 6377563.396, 6356256.909);
        return { lat: ll.lat / _DEG, lon: ll.lon / _DEG };
    }
    // OSGB36 latitude/longitude (degrees) -> National Grid easting/northing (metres).
    function osgb36ToEastNorth(latDeg, lonDeg) {
        const a = 6377563.396, b = 6356256.909, F0 = 0.9996012717;
        const lat0 = 49 * _DEG, lon0 = -2 * _DEG, N0 = -100000, E0 = 400000;
        const lat = latDeg * _DEG, lon = lonDeg * _DEG;
        const e2 = 1 - (b * b) / (a * a), n = (a - b) / (a + b), n2 = n * n, n3 = n * n * n;
        const sinP = Math.sin(lat), cosP = Math.cos(lat), tanP = Math.tan(lat);
        const nu = a * F0 / Math.sqrt(1 - e2 * sinP * sinP);
        const rho = a * F0 * (1 - e2) / Math.pow(1 - e2 * sinP * sinP, 1.5);
        const eta2 = nu / rho - 1;
        const M = b * F0 * ((1 + n + 1.25 * n2 + 1.25 * n3) * (lat - lat0)
            - (3 * n + 3 * n2 + 21 / 8 * n3) * Math.sin(lat - lat0) * Math.cos(lat + lat0)
            + (15 / 8 * n2 + 15 / 8 * n3) * Math.sin(2 * (lat - lat0)) * Math.cos(2 * (lat + lat0))
            - 35 / 24 * n3 * Math.sin(3 * (lat - lat0)) * Math.cos(3 * (lat + lat0)));
        const cos3 = cosP * cosP * cosP, cos5 = cos3 * cosP * cosP, tan2 = tanP * tanP, tan4 = tan2 * tan2;
        const I = M + N0;
        const II = nu / 2 * sinP * cosP;
        const III = nu / 24 * sinP * cos3 * (5 - tan2 + 9 * eta2);
        const IIIA = nu / 720 * sinP * cos5 * (61 - 58 * tan2 + tan4);
        const IV = nu * cosP;
        const V = nu / 6 * cos3 * (nu / rho - tan2);
        const VI = nu / 120 * cos5 * (5 - 18 * tan2 + tan4 + 14 * eta2 - 58 * tan2 * eta2);
        const dL = lon - lon0, dL2 = dL * dL, dL3 = dL2 * dL, dL4 = dL3 * dL, dL5 = dL4 * dL, dL6 = dL5 * dL;
        return { E: E0 + IV * dL + V * dL3 + VI * dL5, N: I + II * dL2 + III * dL4 + IIIA * dL6 };
    }
    // Formats easting/northing as a grid reference with letters: "SJ 83999 98041" (digits per axis, default 5 = 1 m).
    function eastNorthToGridRef(E, N, digits) {
        if (!isFinite(E) || !isFinite(N) || E < 0 || E >= 700000 || N < 0 || N >= 1300000) return null;
        digits = digits === undefined ? 5 : digits;
        const e100k = Math.floor(E / 100000), n100k = Math.floor(N / 100000);
        let l1 = (19 - n100k) - (19 - n100k) % 5 + Math.floor((e100k + 10) / 5);
        let l2 = (19 - n100k) * 5 % 25 + e100k % 5;
        if (l1 > 7) l1++;
        if (l2 > 7) l2++;
        const letters = String.fromCharCode(l1 + 65) + String.fromCharCode(l2 + 65);
        if (!digits) return letters;
        const scale = Math.pow(10, 5 - digits);
        const e = String(Math.floor((E % 100000) / scale)).padStart(digits, '0');
        const n = String(Math.floor((N % 100000) / scale)).padStart(digits, '0');
        return `${letters} ${e} ${n}`;
    }
    // WGS84 -> "TQ 30081 80204" (null outside Great Britain's grid, e.g. Northern Ireland, Ireland, abroad).
    function toOsGridRef(lat, lng, digits) {
        const la = _numOrNull(lat), lo = _numOrNull(lng);
        if (la === null || lo === null || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
        if (la < 49 || la > 61.5 || lo < -9 || lo > 2.5) return null; // outside the grid's useful area
        const o = wgs84ToOsgb36(la, lo);
        const en = osgb36ToEastNorth(o.lat, o.lon);
        return eastNorthToGridRef(en.E, en.N, digits);
    }
    // Coordinates for people: 5 decimal places (about 1 m), no trailing noise.
    function formatCoords(lat, lng) {
        const la = _numOrNull(lat), lo = _numOrNull(lng);
        if (la === null || lo === null) return '';
        return `${la.toFixed(5)}, ${lo.toFixed(5)}`;
    }
    // Links that open one point in the phone's maps apps (each is a plain https URL except geo:, which Android routes to the default maps app).
    function mapsLinks(lat, lng, label) {
        const la = _numOrNull(lat), lo = _numOrNull(lng);
        if (la === null || lo === null) return null;
        const ll = `${la.toFixed(6)},${lo.toFixed(6)}`;
        const q = encodeURIComponent(_stringOrEmpty(label || '', 80));
        return {
            google: `https://www.google.com/maps/search/?api=1&query=${ll}`,
            googleDirections: `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=walking`,
            apple: `https://maps.apple.com/?ll=${ll}&q=${q || 'Casualty'}`,
            osm: `https://www.openstreetmap.org/?mlat=${la.toFixed(6)}&mlon=${lo.toFixed(6)}#map=18/${la.toFixed(6)}/${lo.toFixed(6)}`,
            geo: `geo:${ll}?q=${ll}${q ? '(' + q + ')' : ''}`,
        };
    }
    // Greedy nearest-neighbour order starting from `from` ({lat,lng}) or from the first point.
    function orderNearest(points, from) {
        const left = (points || []).filter(p => p && _numOrNull(p.lat) !== null && _numOrNull(p.lng) !== null).slice();
        const out = [];
        let cur = from && _numOrNull(from.lat) !== null ? { lat: Number(from.lat), lng: Number(from.lng) } : null;
        while (left.length) {
            let bi = 0;
            if (cur) {
                let bd = Infinity;
                left.forEach((p, i) => { const d = distanceMeters(cur, p); if (d < bd) { bd = d; bi = i; } });
            }
            const next = left.splice(bi, 1)[0];
            out.push(next);
            cur = { lat: Number(next.lat), lng: Number(next.lng) };
        }
        return out;
    }
    // Google Maps can show several points only as a route: origin + up to 9 waypoints + destination.
    // Points are ordered nearest-first from `from` (the user's own position) when given.
    const GOOGLE_ROUTE_MAX_POINTS = 10;
    function googleMapsRouteUrl(points, from) {
        const ordered = orderNearest(points, from);
        const included = ordered.slice(0, GOOGLE_ROUTE_MAX_POINTS);
        if (!included.length) return null;
        const f = (p) => `${Number(p.lat).toFixed(6)},${Number(p.lng).toFixed(6)}`;
        const parts = ['https://www.google.com/maps/dir/?api=1'];
        const hasFrom = from && _numOrNull(from.lat) !== null && _numOrNull(from.lng) !== null;
        if (hasFrom) parts.push('origin=' + f(from));
        else if (included.length > 1) parts.push('origin=' + f(included[0]));
        const rest = hasFrom ? included : (included.length > 1 ? included.slice(1) : included);
        const dest = rest[rest.length - 1];
        parts.push('destination=' + f(dest));
        const way = rest.slice(0, -1);
        if (way.length) parts.push('waypoints=' + way.map(f).join('|'));
        parts.push('travelmode=walking');
        return { url: parts.join('&'), included, omitted: ordered.slice(GOOGLE_ROUTE_MAX_POINTS) };
    }
    function _xml(s) { return String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    // Points for export: one per record with coordinates.
    function locationPoints(records) {
        return (records || []).map(r => {
            const loc = normaliseLocation(r.currentLocation || r.location);
            if (!loc || loc.lat === undefined || loc.lng === undefined) return null;
            const place = [r.sector, r.landmark, r.floor ? 'Floor ' + r.floor : '', r.area].filter(Boolean).join(', ');
            return { uid: r.uid, id: r.id, category: r.category, lat: Number(loc.lat), lng: Number(loc.lng), acc: _numOrNull(loc.acc), timestamp: _numOrNull(loc.timestamp), place, evacuated: !!r.evacuated, highRisk: !!r.highRisk, confidence: r.locationConfidence || loc.confidence || '' };
        }).filter(Boolean);
    }
    function _pointDesc(p) {
        return [categoryShort(p.category) + (p.highRisk ? ' HIGH RISK' : ''), p.place, p.acc !== null ? `±${Math.round(p.acc)} m` : '', p.timestamp ? 'recorded ' + isoWithOffset(p.timestamp) : '', p.evacuated ? 'EVACUATED' : 'on scene', p.confidence ? 'confidence ' + p.confidence : ''].filter(Boolean).join(' • ');
    }
    function buildGpx(records, opts) {
        opts = opts || {};
        const pts = locationPoints(records);
        const name = _xml(opts.name || 'Major Incident Triage casualties');
        let out = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Major Incident Triage" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${name}</name><time>${new Date(opts.now || Date.now()).toISOString()}</time></metadata>\n`;
        pts.forEach(p => {
            out += `<wpt lat="${p.lat.toFixed(7)}" lon="${p.lng.toFixed(7)}">${p.timestamp ? `<time>${new Date(p.timestamp).toISOString()}</time>` : ''}<name>${_xml(p.id)} ${_xml(categoryShort(p.category))}</name><desc>${_xml(_pointDesc(p))}</desc><type>${_xml(p.category)}</type></wpt>\n`;
        });
        if (opts.ccs && _numOrNull(opts.ccs.lat) !== null) out += `<wpt lat="${Number(opts.ccs.lat).toFixed(7)}" lon="${Number(opts.ccs.lng).toFixed(7)}"><name>CCS</name><desc>Casualty clearing station</desc><type>CCS</type></wpt>\n`;
        return out + '</gpx>\n';
    }
    function buildKml(records, opts) {
        opts = opts || {};
        const pts = locationPoints(records);
        const name = _xml(opts.name || 'Major Incident Triage casualties');
        let out = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document><name>${name}</name>\n`;
        CATEGORIES.forEach(c => {
            const col = CATEGORY_INFO[c].colour.replace('#', '');
            const abgr = 'ff' + col.slice(4, 6) + col.slice(2, 4) + col.slice(0, 2);
            out += `<Style id="cat-${c}"><IconStyle><color>${abgr}</color><scale>1.2</scale><Icon><href>https://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>\n`;
        });
        pts.forEach(p => {
            out += `<Placemark><name>${_xml(p.id)} ${_xml(categoryShort(p.category))}</name><description>${_xml(_pointDesc(p))}</description><styleUrl>#cat-${_xml(p.category)}</styleUrl>${p.timestamp ? `<TimeStamp><when>${new Date(p.timestamp).toISOString()}</when></TimeStamp>` : ''}<Point><coordinates>${p.lng.toFixed(7)},${p.lat.toFixed(7)},0</coordinates></Point></Placemark>\n`;
        });
        if (opts.ccs && _numOrNull(opts.ccs.lat) !== null) out += `<Placemark><name>CCS</name><description>Casualty clearing station</description><Point><coordinates>${Number(opts.ccs.lng).toFixed(7)},${Number(opts.ccs.lat).toFixed(7)},0</coordinates></Point></Placemark>\n`;
        return out + '</Document>\n</kml>\n';
    }
    function buildGeoJson(records, opts) {
        opts = opts || {};
        const features = locationPoints(records).map(p => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [Number(p.lng.toFixed(7)), Number(p.lat.toFixed(7))] },
            properties: { id: p.id, uid: p.uid, category: p.category, categoryShort: categoryShort(p.category), colour: (CATEGORY_INFO[p.category] || {}).colour || '#005EB8', place: p.place, accuracyM: p.acc, recordedAt: p.timestamp ? new Date(p.timestamp).toISOString() : null, evacuated: p.evacuated, highRisk: p.highRisk, confidence: p.confidence, osGridRef: toOsGridRef(p.lat, p.lng) },
        }));
        if (opts.ccs && _numOrNull(opts.ccs.lat) !== null) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [Number(opts.ccs.lng), Number(opts.ccs.lat)] }, properties: { id: 'CCS', category: 'CCS', categoryShort: 'CCS', place: 'Casualty clearing station' } });
        return JSON.stringify({ type: 'FeatureCollection', name: opts.name || 'Major Incident Triage casualties', generated: new Date(opts.now || Date.now()).toISOString(), features }, null, 1);
    }
    // How to read a device fix: is it fresh, and did it probably come from satellites or from Wi-Fi / cell towers?
    // (Browsers never say which. Satellite fixes usually carry an altitude and are within ~30 m; Wi-Fi fixes
    // have no altitude and are often 30–150 m, which is what a phone gets indoors.)
    function classifyLocationFix(fix, now) {
        const n = normaliseLocation(fix);
        if (!n || n.lat === undefined) return { ok: false, likelySource: 'none', ageMs: null, ageState: 'none', accuracy: null, indoorHint: false };
        now = now || Date.now();
        const acc = _numOrNull(n.acc);
        const ageMs = n.timestamp !== undefined ? Math.max(0, now - n.timestamp) : null;
        const ageState = ageMs === null ? 'unknown' : ageMs <= 60 * 1000 ? 'fresh' : ageMs <= 5 * 60 * 1000 ? 'stale' : 'old';
        let likelySource = 'unknown';
        if (n.altitude !== undefined && acc !== null && acc <= 35) likelySource = 'gps';
        else if (acc !== null && acc <= 15) likelySource = 'gps';
        else if (acc !== null && acc >= 40) likelySource = 'network';
        return { ok: true, likelySource, ageMs, ageState, accuracy: acc, indoorHint: likelySource === 'network' || (acc !== null && acc > 50) };
    }
    // Plain-English explanation of a Geolocation API error, with the fix for the phone in hand.
    // installed: true when the app runs from the home screen (no address bar, so "tap the padlock" is impossible).
    // browser: 'chrome' | 'firefox' | 'samsung' | 'safari' | 'other' — an installed web app keeps the permissions of
    // the browser it was installed from, so the steps name that browser.
    function describeGeoError(code, platform, installed, browser) {
        platform = platform || 'other';
        browser = browser || (platform === 'ios' ? 'safari' : platform === 'android' ? 'chrome' : 'other');
        var site = 'majorincident.netlify.app';
        var phoneToggle = 'Swipe down from the top of the screen and check the phone\'s own Location toggle is on.';
        var steps;
        if (platform === 'android' && browser === 'firefox') {
            steps = installed ? [
                'Open the Firefox browser itself (not this app) and go to ' + site + '. Tap the padlock / shield icon next to the address → Permissions → Location → Allow. If Firefox asks, choose Allow. This alone is usually enough: the installed app uses Firefox\'s permission.',
                'Open this app again and tap "Try again" here.',
                'If it still says off: in Firefox, ⋮ → Settings → Site permissions → Location → "Ask to allow", and remove ' + site + ' from any Blocked list.',
                'Still off: phone Settings → Apps → Firefox → Permissions → Location → "Allow only while using the app". ' + phoneToggle
            ] : [
                'Tap the padlock / shield icon next to the web address → Permissions → Location → Allow.',
                '⋮ → Settings → Site permissions → Location → "Ask to allow", and remove ' + site + ' from any Blocked list.',
                'Phone Settings → Apps → Firefox → Permissions → Location → "Allow only while using the app".',
                phoneToggle,
                'Then tap "Try again" here.'
            ];
        } else if (platform === 'android' && browser === 'samsung') {
            steps = [
                (installed ? 'Open the Samsung Internet browser and go to ' + site + '. ' : '') + 'Tap the padlock next to the address → Permissions → Location → Allow.',
                'Samsung Internet → ☰ → Settings → Sites and downloads → Site permissions → Location → allow ' + site + '.',
                'Phone Settings → Apps → Samsung Internet → Permissions → Location → "Allow only while using the app".',
                phoneToggle,
                'Open this app again and tap "Try again" here.'
            ];
        } else if (platform === 'android' && installed) {
            steps = [
                'Close this app. On the home screen, press and hold the Major Incident Triage icon, then tap App info (ⓘ).',
                'Tap Permissions → Location → "Allow only while using the app". If Location is not listed, open Chrome → ⋮ → Settings → Site settings → Location and allow ' + site + '.',
                phoneToggle,
                'Open the app again and tap "Try again" here.'
            ];
        } else if (platform === 'android') {
            steps = [
                'Tap the padlock (or ⓘ) next to the web address → Permissions → Location → Allow.',
                'If there is no padlock: Chrome → ⋮ → Settings → Site settings → Location → allow ' + site + '.',
                phoneToggle,
                'Then tap "Try again" here.'
            ];
        } else if (platform === 'ios' && installed) {
            steps = [
                'Open the iPhone Settings app → Privacy & Security → Location Services → on.',
                'In the same list, find Safari Websites (and, if listed, Major Incident Triage) → "While Using the App".',
                'Open the app again and tap "Try again" here. If it still says blocked, remove the app from the Home Screen and add it again from Safari (Share → Add to Home Screen), then allow location when asked.'
            ];
        } else if (platform === 'ios') {
            steps = [
                'Open the iPhone Settings app → Privacy & Security → Location Services → on, and Safari Websites → "While Using the App".',
                'Settings → Safari → Location → Ask or Allow (if that option is shown).',
                'Reload this page and allow location when Safari asks.'
            ];
        } else {
            steps = ['Allow location for this site in the browser\'s site settings.', 'Make sure location is switched on for the device.', 'Then tap "Try again" here.'];
        }
        var enable = (platform === 'ios' ? 'On iPhone: ' : platform === 'android' ? 'On Android: ' : '') + steps.join(' ');
        if (code === 1) return { kind: 'denied', title: installed ? 'Location is switched off for this app' : 'Location is blocked for this app', help: enable, steps: steps, retry: false, note: 'The phone will not ask again by itself; it has to be turned on in the settings above.' };
        if (code === 2) return { kind: 'unavailable', title: 'Location unavailable right now', help: 'The phone could not work out where it is. Indoors, GPS cannot see satellites; the phone falls back to Wi-Fi and mobile masts, which can take a minute and is less precise. Move near a window or doorway if you can, and record the floor and room.', retry: true };
        if (code === 3) return { kind: 'timeout', title: 'Still finding your location', help: 'No fix yet. Indoors this can take a minute or more. Wi-Fi being on helps even without a network connection. Record the floor and room, or pin the position on the map.', retry: true };
        return { kind: 'unsupported', title: 'Location not supported', help: 'This browser cannot report a position. Record the sector, floor and room, or pin the position on the map.', retry: false };
    }

    // ---------- Demo incident (training only) ----------
    // A made-up incident for showing the app: four phones, 24 casualties across every category, positions,
    // interventions, injuries, re-triage, evacuations and handovers. Every time is relative to "now", so the
    // reassessment timers look real. elapsedMs > 0 plays the scripted events that happen after the demo starts
    // (used by the commander screen's demo, which updates by itself).
    const DEMO_INCIDENT = {
        code: 'DEMO01',
        name: 'DEMO: stand collapse at a music festival (fictional)',
        incidentCode: 'DEMO-KESTREL',
        site: { lat: 52.45365, lng: -1.90023 },
        ccs: { lat: 52.45240, lng: -1.89990 },
        loading: { lat: 52.45170, lng: -1.89900 },
        methane: {
            m: 'DECLARED',
            e: 'DEMO (fictional): Cannon Hill Park, Birmingham. Main stage on the lawn east of the boating lake, north grandstand. RVP Edgbaston Road gate.',
            t: 'Temporary grandstand collapse during a concert; crowd surge; metal debris',
            h: 'Unstable structure (inner cordon, no entry without Fire), crowd still dispersing, generators',
            a: 'Edgbaston Road gate only. Loading point by the MAC car park',
            n: 'About 25 casualties; several P1; 2 dead (estimate)',
            e_svc: 'Ambulance (HART, MERIT), Fire and Rescue (USAR requested), Police; event medical team on scene',
        },
        phones: [
            { deviceId: 'DEMOHT', triager: 'HART 1', role: 'HCP', prefix: 'DEMO-HT', sector: 'Casualty clearing station', desc: 'HART paramedic: MITT at the stand, then the casualty clearing station' },
            { deviceId: 'DEMOMD', triager: 'Medic 2', role: 'HCP', prefix: 'DEMO-MD', sector: 'Loading Point', desc: 'Paramedic at the casualty clearing station and loading point' },
            { deviceId: 'DEMODR', triager: 'MERIT doctor', role: 'HCP', prefix: 'DEMO-DR', sector: 'Casualty clearing station', desc: 'Doctor at the casualty clearing station (P1 Hold, confirming death)' },
            { deviceId: 'DEMOFR', triager: 'Fire crew 3', role: 'NON_HCP', prefix: 'DEMO-FR', sector: 'Inner Cordon', desc: 'Firefighter in the inner cordon (TST only)' },
        ],
    };
    const DEMO_ACTIONS = {
        'TST|Walking': 'P3 — walking. Send them to the casualty clearing station, or where instructed.',
        'TST|Severe Bleeding': 'P1 — control bleeding: pressure, tourniquet, packing. Then, if they are not talking but are breathing: open the airway and place them in the recovery position (leave the tourniquet on).',
        'TST|Penetrating Injury': 'P1 — immediate priority. Open wound to the chest or back: chest seal if trained.',
        'TST|Talking, No Penetrating Injury': 'P2 — urgent priority.',
        'TST|Not Breathing': 'NOT BREATHING — CPR if resources allow. Must be reassessed by a healthcare responder as soon as possible.',
        'MITT|Catastrophic Bleeding': 'P1 — control bleeding: pressure dressing, tourniquet, haemostatic packing. Then, if not responding to voice: airway and recovery position; open chest wound: chest seal.',
        'MITT|Walking': 'P3 — walking. Walking patients may be compensating for hidden injuries: reassess early.',
        'MITT|Not Breathing': 'DEAD.',
        'MITT|Does Not Respond to Voice': 'P1 — place in the recovery position.',
        'MITT|Aged 2 or Under': 'P1 — immediate priority. Keep warm and with their carer where possible.',
        'MITT|Aged Under 2': 'P1 — immediate priority. Keep warm and with their carer where possible.',
        'MITT|Breathing Rate Outside 12-23': 'P1 — immediate priority.',
        'MITT|Heart Rate 100 or More': 'P1 — immediate priority.',
        'MITT|Heart Rate Under 100': 'P2 — urgent priority.',
        'MITT|P1 Hold': 'P1 HOLD — senior clinical decision. Comfort care; review if resources allow.',
    };
    // t = minutes before "now" (negative t = seconds after the demo starts, see DEMO_EVENTS); at = [metres east, metres north] of a base point.
    // p = phone index; tri = [tool, category, reason, minutes ago, phone] for later triage steps.
    const DEMO_CASUALTIES = [
        { n: 1, p: 3, tool: 'TST', cat: 'P3', why: 'Walking', t: 42, base: 'site', at: [-20, 35], sector: 'Inner Cordon', landmark: 'North grandstand, east steps', demos: 'Adult F, about 20', notes: 'Lacerations left forearm. Walked to the casualty clearing station.', moved: { to: 'ccs', at: [10, -6], t: 36, sector: 'Casualty clearing station' }, tri: [['MITT', 'P3', 'Walking', 30, 2]], ints: { 'Pressure Dressing': 30 }, inj: [[38, 170, 'Laceration', 'minor', 30]] },
        { n: 2, p: 3, tool: 'TST', cat: 'P1', why: 'Severe Bleeding', t: 41, base: 'site', at: [5, 20], sector: 'Inner Cordon', landmark: 'Under the collapsed stand, north end', demos: 'Adult M, about 30', notes: 'Trapped right leg, freed by Fire 38 min ago.', moved: { to: 'loading', at: [0, 0], t: 15, sector: 'Loading Point' }, tri: [['MITT', 'P1', 'Catastrophic Bleeding', 25, 2]], ints: { 'Tourniquet': 40, 'TXA': 24, 'IO Access': 24 }, inj: [[120, 290, 'Crush / open fracture', 'severe', 39]], evac: { dest: 'Queen Elizabeth Hospital Birmingham (MTC)', vehicle: 'Ambulance 1', t: 12 }, ho: { state: 'accepted', to: 'Ambulance 1 crew', t: 13 } },
        { n: 3, p: 3, tool: 'TST', cat: 'NOT_BREATHING', why: 'Not Breathing', t: 40, base: 'site', at: [-10, 15], sector: 'Inner Cordon', landmark: 'Under the collapsed stand, centre', demos: 'Adult M', tri: [['MITT', 'DEAD', 'Not Breathing', 20, 2]], tod: 20 },
        { n: 4, p: 3, tool: 'TST', cat: 'NOT_BREATHING', why: 'Not Breathing', t: 6, base: 'site', at: [-30, 5], sector: 'Inner Cordon', landmark: 'West end of the stand', demos: 'Adult F', notes: 'Found under debris after the stand was made safe. Needs a clinician.' },
        { n: 5, p: 3, tool: 'TST', cat: 'P2', why: 'Talking, No Penetrating Injury', t: 38, base: 'site', at: [25, 30], sector: 'Inner Cordon', landmark: 'Front of the stage barrier', demos: 'Child M, about 10', notes: 'Parent with him. Deformed left wrist.', moved: { to: 'ccs', at: [-8, 4], t: 33, sector: 'Casualty clearing station' }, ints: { 'Splintage': 31 }, inj: [[40, 190, 'Fracture', 'moderate', 31]] },
        { n: 6, p: 3, tool: 'TST', cat: 'P1', why: 'Penetrating Injury', t: 35, base: 'site', at: [15, 10], sector: 'Inner Cordon', landmark: 'Stand framework, south side', demos: 'Adult M, about 50', notes: 'Metal rail wound to right flank. Not removed.', highRisk: true, moved: { to: 'ccs', at: [6, 10], t: 30, sector: 'Casualty clearing station' }, tri: [['MITT', 'P1', 'Heart Rate 100 or More', 28, 2]], ints: { 'Chest Seal': 33, 'Oxygen': 28, 'IO Access': 27 }, inj: [[130, 150, 'Penetrating', 'severe', 33]], re: { t: 18, outcome: 'unchanged' } },
        { n: 7, p: 0, tool: 'MITT', cat: 'P1', why: 'Catastrophic Bleeding', t: 37, base: 'site', at: [-5, 40], sector: 'Inner Cordon', landmark: 'North grandstand, centre steps', demos: 'Adult F, about 40', allergies: 'Penicillin', moved: { to: 'ccs', at: [-4, -10], t: 32, sector: 'Casualty clearing station' }, ints: { 'Tourniquet': 37, 'Wound Packing': 36, 'TXA': 30 }, inj: [[20, 140, 'Amputation, left forearm', 'severe', 37]], re: { t: 6, outcome: 'unchanged' } },
        { n: 8, p: 0, tool: 'MITT', cat: 'P1', why: 'Does Not Respond to Voice', t: 33, base: 'site', at: [0, 25], sector: 'Inner Cordon', landmark: 'Collapsed stand, north end', demos: 'Adult M, about 60', notes: 'Head injury, GCS about 8. Vomited once.', moved: { to: 'loading', at: [4, 3], t: 9, sector: 'Loading Point' }, ints: { 'Airway Open': 33, 'Recovery Pos': 33, 'Oxygen': 30 }, inj: [[100, 30, 'Scalp wound, boggy', 'severe', 33]], evac: { dest: 'Queen Elizabeth Hospital Birmingham (MTC)', vehicle: 'Ambulance 3', t: 5 }, ho: { state: 'accepted', to: 'Ambulance 3 crew', t: 6 } },
        { n: 9, p: 0, tool: 'MITT', cat: 'P1', why: 'Breathing Rate Outside 12-23', t: 30, base: 'ccs', at: [12, 2], sector: 'Casualty clearing station', landmark: 'P1 area, bay 1', demos: 'Adult M, about 35', notes: 'RR 32. Paradoxical movement right chest.', ints: { 'Oxygen': 30, 'Needle Decomp': 22 }, inj: [[140, 120, 'Flail segment', 'severe', 30]], re: { t: 4, outcome: 'unchanged' } },
        { n: 10, p: 0, tool: 'MITT', cat: 'P2', why: 'Heart Rate Under 100', t: 29, base: 'ccs', at: [-14, -2], sector: 'Casualty clearing station', landmark: 'P2 area', demos: 'Adult F, about 25', notes: 'Open tib/fib fracture, right.', ints: { 'Splintage': 27, 'Pressure Dressing': 27 }, inj: [[115, 330, 'Open fracture', 'moderate', 28]] },
        { n: 11, p: 2, tool: 'MITT', cat: 'P1_HOLD', why: 'P1 Hold', t: 27, base: 'ccs', at: [18, 8], sector: 'Casualty clearing station', landmark: 'P1 area, screened bay', demos: 'Adult M, about 80', notes: 'Senior clinical decision (MERIT doctor). Severe crush to chest and abdomen. Comfort care, review when resources allow.', ints: { 'Oxygen': 26 }, inj: [[100, 140, 'Crush', 'severe', 27]] },
        { n: 12, p: 0, tool: 'MITT', cat: 'P2', why: 'Heart Rate Under 100', t: 26, base: 'ccs', at: [-10, 6], sector: 'Casualty clearing station', landmark: 'P2 area', demos: 'Adult M, about 45', notes: 'Pelvic pain, fell about 3 m from the stand.', highRisk: true, ints: { 'Pelvic Binder': 25 }, inj: [[100, 200, 'Pelvis', 'severe', 25]], re: { t: 1, outcome: 'unchanged' } },
        { n: 13, p: 0, tool: 'MITT', cat: 'P3', why: 'Walking', t: 25, base: 'ccs', at: [-20, -12], sector: 'Casualty clearing station', landmark: 'P3 area (marquee)', demos: 'Adult F, about 30' },
        { n: 14, p: 0, tool: 'MITT', cat: 'P3', why: 'Walking', t: 24, base: 'ccs', at: [-24, -10], sector: 'Casualty clearing station', landmark: 'P3 area (marquee)', demos: 'Adult M, about 20', notes: 'Twisted ankle.' },
        { n: 15, p: 1, tool: 'MITT', cat: 'P2', why: 'Heart Rate Under 100', t: 22, base: 'ccs', at: [-12, 0], sector: 'Casualty clearing station', landmark: 'P2 area', demos: 'Adult F, about 55', notes: 'Fractured neck of femur, left.', moved: { to: 'loading', at: [-3, 2], t: 10, sector: 'Loading Point' }, ints: { 'Splintage': 20 }, evac: { dest: 'Heartlands Hospital', vehicle: 'Ambulance 2', t: 8 }, ho: { state: 'handed-over', to: 'Ambulance 2 crew', t: 9 } },
        { n: 16, p: 1, tool: 'MITT', cat: 'P3', why: 'Walking', t: 21, base: 'ccs', at: [-22, -15], sector: 'Casualty clearing station', landmark: 'P3 area (marquee)', demos: 'Adult M, about 30', notes: 'Small scalp laceration, no loss of consciousness.' },
        { n: 17, p: 1, tool: 'MITT', cat: 'P1', why: 'Aged Under 2', t: 20, base: 'loading', at: [6, -4], sector: 'Loading Point', landmark: 'Waiting for a paediatric-capable crew', demos: 'Child F, about 18 months', notes: 'With her mother (DEMO-MD-MITT-004). Bruising to the forehead, alert.', ints: { 'Oxygen': 19 }, inj: [[95, 25, 'Bruise', 'minor', 19]], ho: { state: 'pending', to: '', t: 3 } },
        { n: 18, p: 1, tool: 'MITT', cat: 'P3', why: 'Walking', t: 20, base: 'loading', at: [8, -2], sector: 'Loading Point', landmark: 'With her child (DEMO-MD-MITT-003)', demos: 'Adult F, about 30' },
        { n: 19, p: 1, tool: 'MITT', cat: 'P2', why: 'Heart Rate Under 100', t: 15, base: 'ccs', at: [-6, 12], sector: 'Casualty clearing station', landmark: 'P2 area, moved to P1 area', demos: 'Adult M, about 70', notes: 'Chest wall pain. Became pale and clammy.', tri: [['MITT', 'P1', 'Heart Rate 100 or More', 8, 1]], ints: { 'Oxygen': 8, 'IO Access': 7 }, inj: [[70, 120, 'Chest wall bruising', 'moderate', 15]] },
        { n: 20, p: 3, tool: 'TST', cat: 'P2', why: 'Talking, No Penetrating Injury', t: 12, base: 'site', at: [30, 18], sector: 'Inner Cordon', landmark: 'Beside the sound desk', demos: 'Adult M, about 40', notes: 'Back pain, cannot walk. Waiting for a clinician.' },
        { n: 21, p: 1, tool: 'MITT', cat: 'P3', why: 'Walking', t: 10, base: 'ccs', at: [-26, -8], sector: 'Casualty clearing station', landmark: 'P3 area (marquee)', demos: 'Adult F, about 65', notes: 'Wrist pain. Lives alone, needs a welfare check.' },
        { n: 22, p: 2, tool: 'MITT', cat: 'DEAD', why: 'Not Breathing', t: 34, base: 'site', at: [-15, 22], sector: 'Inner Cordon', landmark: 'Under the collapsed stand, centre', demos: 'Adult M', tod: 34, notes: 'Left in place for the police.' },
        { n: 23, p: 3, tool: 'TST', cat: 'P3', why: 'Walking', t: 4, base: 'site', at: [40, 40], sector: 'Inner Cordon', landmark: 'Stage left', demos: 'Adult F, about 20' },
        { n: 24, p: 1, tool: 'MITT', cat: 'P2', why: 'Heart Rate Under 100', t: 2, base: null, sector: 'Casualty clearing station', landmark: 'Came in by herself; no position yet', demos: 'Adult F, about 35', notes: 'Crush injury, right foot.' },
    ];
    // Things that happen after the demo starts (seconds), for the commander screen's self-updating demo.
    const DEMO_EVENTS = [
        { s: 30, add: { n: 25, p: 3, tool: 'TST', cat: 'P2', why: 'Talking, No Penetrating Injury', base: 'site', at: [-35, 30], sector: 'Inner Cordon', landmark: 'Behind the north grandstand', demos: 'Adult M, about 25', notes: 'Found by USAR. Leg injury.' } },
        { s: 60, evac: 9, dest: 'Queen Elizabeth Hospital Birmingham (MTC)', vehicle: 'Ambulance 4' },
        { s: 90, tri: 20, step: ['MITT', 'P1', 'Heart Rate 100 or More', 2], note: 'Deteriorated: pale, HR 124.' },
        { s: 120, tri: 4, step: ['MITT', 'P1', 'Does Not Respond to Voice', 2], note: 'Breathing after airway opened by the MERIT doctor.' },
        { s: 150, evac: 17, dest: 'Birmingham Children\'s Hospital (MTC)', vehicle: 'Ambulance 5' },
        { s: 180, add: { n: 26, p: 1, tool: 'MITT', cat: 'P3', why: 'Walking', base: 'ccs', at: [-28, -14], sector: 'Casualty clearing station', landmark: 'P3 area (marquee)', demos: 'Adult M, about 50' } },
        { s: 210, evac: 7, dest: 'Queen Elizabeth Hospital Birmingham (MTC)', vehicle: 'Ambulance 6' },
    ];
    function demoOffset(base, at) {
        const m = 111320;
        return { lat: base.lat + (at[1] || 0) / m, lng: base.lng + (at[0] || 0) / (m * Math.cos(base.lat * Math.PI / 180)) };
    }
    // Where a casualty ends up at the CCS: the area for their final priority.
    function demoArea(c) {
        const cat = c.tri && c.tri.length ? c.tri[c.tri.length - 1][1] : c.cat;
        if (c.moved && c.moved.to === 'loading') return 'Waiting for an ambulance';
        return cat === 'P1' ? 'P1 area' : cat === 'P2' ? 'P2 area' : cat === 'P3' ? 'P3 area (marquee)' : 'Screened area';
    }
    function demoTime(ts) { return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
    function demoId(c) {
        const phone = DEMO_INCIDENT.phones[c.p];
        const firstTool = c.tool;
        const same = DEMO_CASUALTIES.concat(DEMO_EVENTS.filter(e => e.add).map(e => e.add)).filter(x => x.p === c.p && x.tool === firstTool && x.n <= c.n).length;
        return `${phone.prefix}-${firstTool}-${('00' + same).slice(-3)}`;
    }
    function buildDemoRecord(c, now, startedAgoMs) {
        const min = 60 * 1000;
        const phone = DEMO_INCIDENT.phones[c.p];
        const ts = now - startedAgoMs;
        const action = DEMO_ACTIONS[`${c.tool}|${c.why}`] || '';
        const rec = {
            id: demoId(c), uid: 'demo' + ('0000' + c.n).slice(-4) + 'kestrel', createdAt: ts, createdBy: phone.triager, deviceId: phone.deviceId,
            updatedAt: ts, fts: {}, time: demoTime(ts), timestamp: ts, tool: c.tool, category: c.cat, action, reason: c.why, triager: phone.triager,
            triageHistory: [{ ts, category: c.cat, reason: c.why, action, tool: c.tool, by: phone.triager, kind: 'triage' }],
            tod: c.tod ? demoTime(now - c.tod * min) : '',
            location: null, initialLocation: null, currentLocation: null, locationHistory: [],
            locationConfidence: c.base ? 'gps-exact' : 'sector-only',
            sector: c.sector || '', landmark: c.landmark || '', floor: '', area: '', incidentCode: DEMO_INCIDENT.incidentCode,
            demos: c.demos || '', allergies: c.allergies || '', notes: c.notes || '', highRisk: !!c.highRisk, interventions: {}, injuries: [],
            evacuated: false, evacDest: '', evacVehicle: '', hospitalId: '', handoverState: '', _rev: 1, demo: true,
        };
        let out = rec;
        if (c.base) {
            const p = demoOffset(DEMO_INCIDENT[c.base], c.at || [0, 0]);
            out = appendLocationHistory(out, { lat: p.lat, lng: p.lng, accuracy: 6 + (c.n % 5) * 3, timestamp: ts, source: 'gps-watch' }, { user: phone.triager, reason: 'initial capture', source: 'gps-watch', confidence: 'gps-exact', sector: rec.sector, landmark: rec.landmark, at: ts });
        } else {
            out = appendLocationHistory(out, { timestamp: ts, source: 'sector-label' }, { user: phone.triager, reason: 'initial sector label', source: 'sector-label', confidence: 'sector-only', sector: rec.sector, landmark: rec.landmark, at: ts });
        }
        if (c.moved) {
            const mt = now - c.moved.t * min;
            const p = demoOffset(DEMO_INCIDENT[c.moved.to], c.moved.at || [0, 0]);
            out = appendLocationHistory(out, { lat: p.lat, lng: p.lng, accuracy: 8, timestamp: mt, source: 'gps-watch' }, { user: phone.triager, reason: c.moved.to === 'loading' ? 'Moved to the loading point' : 'Moved to casualty clearing', action: 'Moved', source: 'gps-watch', confidence: 'gps-exact', sector: c.moved.sector, landmark: c.moved.landmark || demoArea(c), at: mt });
        }
        Object.keys(c.ints || {}).forEach(k => { const t = now - c.ints[k] * min; out.interventions[k] = { time: demoTime(t), ts: t, by: phone.triager }; });
        out.injuries = (c.inj || []).map(i => buildInjuryMark({ x: i[0], y: i[1], label: i[2], severity: i[3], ts: now - i[4] * min, time: demoTime(now - i[4] * min) }));
        (c.tri || []).forEach(s => {
            const t = now - s[3] * min, by = DEMO_INCIDENT.phones[s[4]].triager;
            const act = DEMO_ACTIONS[`${s[0]}|${s[2]}`] || '';
            const worse = categoryWorsened(out.category, s[1]);
            out.triageHistory.push({ ts: t, category: s[1], reason: s[2], action: act, tool: s[0], by, kind: 'retriage' });
            Object.assign(out, { category: s[1], reason: s[2], action: act, tool: s[0], triager: by, time: demoTime(t), timestamp: t, lastReassessed: t, reassessOutcome: 're-triaged' });
            if (worse) out.lastDeteriorationAt = t;
            if (s[1] === 'DEAD' && !out.tod) out.tod = demoTime(t);
        });
        if (c.re) { out.lastReassessed = now - c.re.t * min; out.reassessOutcome = c.re.outcome; }
        if (c.ho) {
            const t = now - c.ho.t * min;
            out.handoverState = c.ho.state; out.handoverTo = c.ho.to || ''; out.handoverAt = t;
            if (c.ho.state !== 'pending') out.handoverLog = [{ to: c.ho.to, at: t, by: phone.triager, method: 'qr-ack', state: c.ho.state }];
        }
        // Found at (or moved to) the clearing station or the loading point: marked "at CCS" the way the phone does it.
        if (c.moved) { out.atCcs = true; out.ccsAt = now - c.moved.t * min; }
        else if (c.base === 'ccs' || c.base === 'loading') { out.atCcs = true; out.ccsAt = ts; }
        if (c.evac) { out.evacuated = true; out.evacDest = c.evac.dest; out.evacVehicle = c.evac.vehicle; out.evacAt = now - c.evac.t * min; }
        const times = [out.timestamp, out.lastReassessed || 0, out.handoverAt || 0, c.evac ? now - c.evac.t * min : 0].concat(Object.keys(out.interventions).map(k => out.interventions[k].ts));
        out.updatedAt = Math.max.apply(null, times.concat(out.locationHistory.map(h => h.at || 0)));
        return out;
    }
    // Returns { incident, records, devices }. opts.now (ms), opts.elapsedMs (time since the demo started; plays DEMO_EVENTS).
    function buildDemoScenario(opts) {
        opts = opts || {};
        const now = opts.now || Date.now();
        const elapsed = Math.max(0, opts.elapsedMs || 0);
        const start = now - elapsed; // when the demo was opened: the fixed casualties are timed back from here
        const min = 60 * 1000;
        const records = DEMO_CASUALTIES.map(c => buildDemoRecord(c, start, c.t * min));
        const byN = {};
        DEMO_CASUALTIES.forEach((c, i) => { byN[c.n] = records[i]; });
        DEMO_EVENTS.filter(e => e.s * 1000 <= elapsed).forEach(e => {
            const at = start + e.s * 1000;
            if (e.add) { const r = buildDemoRecord(e.add, start, -e.s * 1000); records.push(r); byN[e.add.n] = r; return; }
            const r = byN[e.evac || e.tri];
            if (!r) return;
            if (e.evac) {
                Object.assign(r, { evacuated: true, evacAt: at, evacDest: e.dest, evacVehicle: e.vehicle, handoverState: 'accepted', handoverTo: `${e.vehicle} crew`, handoverAt: at, updatedAt: at, _rev: (r._rev || 1) + 1 });
            } else {
                const by = DEMO_INCIDENT.phones[e.step[3]].triager, act = DEMO_ACTIONS[`${e.step[0]}|${e.step[2]}`] || '';
                if (categoryWorsened(r.category, e.step[1])) r.lastDeteriorationAt = at;
                r.triageHistory = r.triageHistory.concat([{ ts: at, category: e.step[1], reason: e.step[2], action: act, tool: e.step[0], by, kind: 'retriage' }]);
                Object.assign(r, { category: e.step[1], reason: e.step[2], action: act, tool: e.step[0], triager: by, time: demoTime(at), timestamp: at, lastReassessed: at, reassessOutcome: 're-triaged', updatedAt: at, _rev: (r._rev || 1) + 1 });
                if (e.note) r.notes = (r.notes ? r.notes + ' ' : '') + e.note;
            }
        });
        const devices = DEMO_INCIDENT.phones.map((ph, i) => {
            const mine = records.filter(r => r.deviceId === ph.deviceId);
            const last = Math.max.apply(null, [start - 50 * min].concat(mine.map(r => r.updatedAt || 0)));
            const lastSeen = Math.max(last, now - (i + 1) * 40 * 1000);
            // In the demo every phone shares its position: where its most recent casualty is, as of its last report.
            const newest = mine.filter(r => (r.currentLocation || r.location) && (r.currentLocation || r.location).lat).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
            const l = newest ? (newest.currentLocation || newest.location) : null;
            const position = l ? { lat: Number(l.lat), lng: Number(l.lng), acc: 9 + i * 4, timestamp: lastSeen, at: lastSeen } : undefined;
            return { deviceId: ph.deviceId, triager: ph.triager, role: i === 2 ? 'creator' : 'member', records: mine.length, lastSeen, joinedAt: start - 45 * min, position };
        });
        const ccs = normaliseLocation({ lat: DEMO_INCIDENT.ccs.lat, lng: DEMO_INCIDENT.ccs.lng, accuracy: 5, timestamp: start - 40 * min, source: 'map-pin' });
        const incident = {
            code: DEMO_INCIDENT.code, name: DEMO_INCIDENT.name, incidentCode: DEMO_INCIDENT.incidentCode, training: true, demo: true,
            createdAt: start - 45 * min, updatedAt: now, methane: Object.assign({}, DEMO_INCIDENT.methane), ccs,
            phones: DEMO_INCIDENT.phones.map(p => Object.assign({}, p)),
            nextEventInMs: (() => { const nx = DEMO_EVENTS.find(e => e.s * 1000 > elapsed); return nx ? nx.s * 1000 - elapsed : null; })(),
        };
        return { incident, records, devices };
    }
    function isDemoRecord(r) { return !!(r && (r.demo || /^demo\d{4}kestrel$/.test(String(r.uid || '')))); }

    // ---------- Debrief timings ----------
    // Key times for the debrief, worked out from the records alone (no audit trail needed, so the commander
    // screen can show the same figures as the phone). Every time is the earliest or latest one any record holds;
    // "mins" is minutes after the start (the first record, or opts.startedAt if that is earlier).
    function evacTime(r) { return r && r.evacuated ? (r.evacAt || (r.handoverState === 'accepted' && r.handoverAt) || r.updatedAt || null) : null; }
    function everHadMitt(r) { return !!r && (r.tool === 'MITT' || (r.triageHistory || []).some(t => t && t.tool === 'MITT')); }
    function firstMittAt(r) { const h = (r.triageHistory || []).filter(t => t && t.tool === 'MITT' && t.ts).map(t => t.ts); if (h.length) return Math.min.apply(null, h); return r.tool === 'MITT' ? (r.createdAt || r.timestamp || null) : null; }
    function debriefTimings(records, opts) {
        opts = opts || {};
        const recs = (records || []).filter(r => r && r.category && !isVoided(r));
        const created = recs.map(r => r.createdAt || r.timestamp).filter(Boolean);
        const out = { count: recs.length, rows: [], start: null };
        if (!recs.length) return out;
        const start = Math.min.apply(null, created.concat(opts.startedAt ? [opts.startedAt] : []));
        out.start = start;
        const mins = (t) => t ? Math.max(0, Math.round((t - start) / 60000)) : null;
        const row = (key, label, at, note) => out.rows.push({ key, label, at: at || null, mins: mins(at), note: note || '' });
        const minOf = (a) => a.length ? Math.min.apply(null, a) : null;
        const maxOf = (a) => a.length ? Math.max.apply(null, a) : null;
        row('first', 'First casualty recorded', minOf(created));
        const p1 = [];
        recs.forEach(r => {
            const h = (r.triageHistory || []).filter(t => t && t.ts && (t.category === 'P1' || t.category === 'P1_HOLD')).map(t => t.ts);
            if (h.length) p1.push(Math.min.apply(null, h)); else if (r.category === 'P1' || r.category === 'P1_HOLD') p1.push(r.createdAt || r.timestamp);
        });
        row('firstP1', 'First P1 identified', minOf(p1.filter(Boolean)), p1.length ? `${p1.length} casualt${p1.length === 1 ? 'y has' : 'ies have'} been P1 at some point` : 'No P1 recorded');
        row('lastTriaged', 'Last new casualty recorded', maxOf(created), `${recs.length} casualt${recs.length === 1 ? 'y' : 'ies'} in total`);
        // MITT sort: of the living casualties still on scene or moved on, how many have had MITT, and when the last one did.
        const sortable = recs.filter(r => r.category !== 'DEAD');
        const sorted = sortable.filter(everHadMitt);
        const pending = sortable.length - sorted.length;
        row('mittAll', 'Everyone sorted with MITT', pending ? null : maxOf(sorted.map(firstMittAt).filter(Boolean)), pending ? `${pending} casualt${pending === 1 ? 'y has' : 'ies have'} had TST only` : `${sorted.length} sorted`);
        const ccs = recs.map(r => r.ccsAt).filter(Boolean);
        row('firstCcs', 'First casualty at the casualty clearing station', minOf(ccs), ccs.length ? `${ccs.length} reached the casualty clearing station` : '');
        const evac = recs.map(evacTime).filter(Boolean);
        // No departure time (an older phone's QR did not send it): evacTime uses a later time, so say it is an estimate.
        const evacGuess = recs.filter(r => r.evacuated && !r.evacAt).length;
        row('firstEvac', 'First casualty left the scene', minOf(evac), evacGuess ? `${evacGuess} with no departure time recorded, so estimated` : '');
        const onScene = recs.filter(r => !r.evacuated && r.category !== 'DEAD').length;
        row('lastEvac', 'Last living casualty left the scene', onScene ? null : maxOf(evac), onScene ? `${onScene} living casualt${onScene === 1 ? 'y' : 'ies'} still on scene` : `${evac.length} evacuated`);
        // Scene time for P1s: from first record to leaving, as a median, because one long extrication skews a mean.
        const p1Scene = recs.filter(r => r.evacuated && (r.category === 'P1' || r.category === 'P1_HOLD')).map(r => (evacTime(r) - (r.createdAt || r.timestamp)) / 60000).filter(x => isFinite(x) && x >= 0).sort((a, b) => a - b);
        out.p1SceneMedianMins = p1Scene.length ? Math.round(p1Scene.length % 2 ? p1Scene[(p1Scene.length - 1) / 2] : (p1Scene[p1Scene.length / 2 - 1] + p1Scene[p1Scene.length / 2]) / 2) : null;
        out.p1SceneCount = p1Scene.length;
        return out;
    }

    // ---------- Shared map markings (set on the commander screen, shown on every linked phone) ----------
    const MAP_MARK_TYPES = {
        inner: { label: 'Inner cordon', short: 'Inner', circle: true, colour: '#DA291C', radius: 100 },
        outer: { label: 'Outer cordon', short: 'Outer', circle: true, colour: '#005EB8', radius: 400 },
        rvp: { label: 'Rendezvous point (RVP)', short: 'RVP', colour: '#7C2855' },
        loading: { label: 'Ambulance loading point', short: 'LOAD', colour: '#007F3B' },
        fcp: { label: 'Forward command post', short: 'FCP', colour: '#212B32' },
        hazard: { label: 'Hazard', short: '⚠', colour: '#ED8B00' },
    };
    const MAP_MARKS_MAX = 30;
    // A bubble of grouped casualties on a map takes the colour of the most urgent casualty in it. Not Breathing comes
    // straight after P1: it needs a clinician now (v0.19.12 check, fixed in v0.19.13: 9 P3s and 1 Not Breathing made a green bubble).
    // Evacuated casualties only colour a bubble that holds nobody still on scene.
    const MAP_URGENCY = ['P1', 'NOT_BREATHING', 'P1_HOLD', 'P2', 'P3', 'DEAD'];
    function clusterSummary(items) {
        const here = {}, all = {};
        (items || []).forEach(x => { const c = (x && x.category) || ''; all[c] = (all[c] || 0) + 1; if (!(x && x.evacuated)) here[c] = (here[c] || 0) + 1; });
        const onScene = Object.keys(here).length > 0;
        const use = onScene ? here : all;
        const counts = MAP_URGENCY.filter(c => use[c]).map(c => ({ category: c, n: use[c] }));
        return { top: counts.length ? counts[0].category : '', counts, onScene, total: (items || []).length };
    }
    function normaliseMapMarks(list) {
        if (!Array.isArray(list)) return [];
        const out = [];
        list.forEach(m => {
            if (!m || typeof m !== 'object' || out.length >= MAP_MARKS_MAX) return;
            const type = String(m.type || '');
            if (!Object.prototype.hasOwnProperty.call(MAP_MARK_TYPES, type)) return;
            const lat = _num(m.lat), lng = _num(m.lng);
            if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
            const mark = { id: _str(m.id, 24).replace(/[^A-Za-z0-9_-]/g, '') || ('m' + out.length), type, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, label: _str(m.label, 60).trim(), at: _num(m.at) };
            if (MAP_MARK_TYPES[type].circle) { const r = _num(m.radius); mark.radius = Math.round(Math.max(10, Math.min(5000, r === null ? MAP_MARK_TYPES[type].radius : r))); }
            out.push(mark);
        });
        return out;
    }

    // ---------- Rough count before triage (first crew on scene) ----------
    function roughCountText(t, at) {
        t = t || {};
        const w = Math.max(0, Math.floor(Number(t.walking) || 0)), l = Math.max(0, Math.floor(Number(t.lying) || 0)), d = Math.max(0, Math.floor(Number(t.dead) || 0));
        const when = at ? ' at ' + new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
        return `Rough count, not yet triaged${when}: about ${w + l + d} (walking ${w}, lying ${l}, apparently dead ${d})`;
    }

    // ---------- Incident decisions sent from the commander screen ----------
    // p1Hold: P1 Hold is hidden on every phone unless the commander turns it on for the incident (G2: not signed off
    // nationally; a senior clinical decision). mitt: a prompt that MITT is now in use, sent to chosen groups of phones (G6).
    // Groups: 'all', 'hcp' (phones signed in as clinicians) or 'sector:<name>' (phones whose sector / zone matches).
    const POLICY_GROUPS_MAX = 20;
    function _policyText(v, max) { return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max); }
    function normalisePolicyGroups(list) {
        const out = [];
        (Array.isArray(list) ? list : []).forEach(g => {
            const t = _policyText(g, 80);
            if (!t) return;
            const k = t === 'all' || t === 'hcp' ? t : /^sector:./i.test(t) ? 'sector:' + t.slice(7).trim() : '';
            if (k && k !== 'sector:' && out.indexOf(k) === -1 && out.length < POLICY_GROUPS_MAX) out.push(k);
        });
        return out;
    }
    function normalisePolicy(p) {
        p = (p && typeof p === 'object') ? p : {};
        const out = {};
        if (p.p1Hold && typeof p.p1Hold === 'object') {
            out.p1Hold = { on: !!p.p1Hold.on, at: Number(p.p1Hold.at) || 0, by: _policyText(p.p1Hold.by, 80) };
        }
        if (p.mitt && typeof p.mitt === 'object') {
            const groups = normalisePolicyGroups(p.mitt.groups);
            const id = _policyText(p.mitt.id, 24);
            if (id && groups.length) out.mitt = { id, at: Number(p.mitt.at) || 0, by: _policyText(p.mitt.by, 80), groups };
        }
        return out;
    }
    function policyGroupLabel(g) { return g === 'all' ? 'all phones' : g === 'hcp' ? 'clinicians' : String(g).indexOf('sector:') === 0 ? String(g).slice(7) : String(g); }
    // Does a commander prompt sent to these groups reach a phone with this role and sector? Sector names match
    // without regard to case or spacing ("Casualty clearing station" = "casualty  clearing station").
    function policyPromptApplies(groups, phone) {
        phone = phone || {};
        const norm = (v) => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const sector = norm(phone.sector);
        return normalisePolicyGroups(groups).some(g => g === 'all' || (g === 'hcp' && phone.role === 'HCP') || (g.indexOf('sector:') === 0 && sector && norm(g.slice(7)) === sector));
    }
    // P1 Hold may be offered only to a clinician on a phone linked to an incident whose commander has turned it on.
    function p1HoldAllowed(policy, role) { return role === 'HCP' && !!(policy && policy.p1Hold && policy.p1Hold.on); }

    const api = {
        QR_SCHEMA_VERSION, QR_DEFAULT_TTL_MS, QR_MAX_FUTURE_SKEW_MS,
        BODYMAP_VIEWBOX, BULK_QR_SOFT_LIMIT, ALL_QR_CHUNK_SOFT_LIMIT, ALL_TRANSFER_SCHEMA_VERSION, ALL_PATIENT_FIELD_ORDER, REASSESS_INTERVALS, CATEGORY_RANK,
        escapeHTML, fnv1a, canonicalJSON, buildPatientPayload, decompressData,
        validatePatientWrapper, mergePatientRecords, buildAckPayload,
        tstNext, mittNext, TST_UNDER2, canReTriage, canCorrect, todWithDate,
        classifyBodymapPoint, buildInjuryMark, injuriesToText, sanitiseInjuries,
        buildBulkPayload, validateBulkWrapper, bulkPayloadFits,
        clonePatientRecord, buildAllPatientsPayload, validateAllPatientsWrapper,
        buildAllPatientsChunks, validateAllPatientChunk, reassembleAllPatientChunks,
        buildAllPatientsTransfer, mergeAllPatientRecords,
        normaliseLocation, compactLocation, expandCompactLocation, selectBestLocationFix, classifyLocationAccuracy,
        formatLocationAge, appendLocationHistory, mergeLocationHistory, mergeLocationFieldsInto, distanceMeters,
        similarityScore, findDuplicateCandidates,
        nextReassessmentDue, reassessmentStatus, applyReassessment,
        categoryWorsened, canChangeCategory, todAfterChange, MITT_COUNT, countNearCutoff, takeReportBatch, SHARE_REPORT_MAX_BYTES, buildPatientTimeline, shortCodeFromHash,
        FIELD_LIMITS, FIELD_INPUT_LIMITS, normaliseIncidentCode,
        CATEGORIES, CATEGORY_INFO, PATIENT_QR_MAX_CHARS, PATIENT_QR_LOCATION_HISTORY_MAX, AUDIT_GENESIS,
        isValidCategory, categoryShort, categoryLabel, toAsciiJSON, makeUid, makeDeviceCode, nextAutoId,
        sanitisePatientRecord, sanitiseInterventions, mergePatientRecordsDetailed, matchIncomingRecord, collisionSafeId,
        STAGE_INFO, patientStage, stageCounts, isVoided, isCcsLabel, DEFAULT_HOSPITALS,
        resolveCategoryMerge, mergeNotesText, buildTransferAckPayload, verifyAckIntegrity,
        reassembleChunkBody, reassembleAllPatientChunksAsync, buildAllPatientsTransferAsync,
        encodeTransportText, decodeTransportText, isCompressedTransport, compressionSupported, bytesToBase64, base64ToBytes,
        sha256Hex, sealAuditEntry, verifyAuditChain, sealLegacyAudit, mergeImportedAudit, auditKey,
        csvCell, isoWithOffset, migrateLegacyRecords,
        wgs84ToOsgb36, osgb36ToEastNorth, eastNorthToGridRef, toOsGridRef, formatCoords, mapsLinks, orderNearest, googleMapsRouteUrl, GOOGLE_ROUTE_MAX_POINTS,
        locationPoints, buildGpx, buildKml, buildGeoJson, classifyLocationFix, describeGeoError,
        buildDemoScenario, isDemoRecord, DEMO_INCIDENT,
        debriefTimings, evacTime, MAP_MARK_TYPES, MAP_MARKS_MAX, normaliseMapMarks, roughCountText, MAP_URGENCY, clusterSummary,
        POLICY_GROUPS_MAX, normalisePolicyGroups, normalisePolicy, policyGroupLabel, policyPromptApplies, p1HoldAllowed,
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        root.MITTLib = api;
    }
})(typeof self !== 'undefined' ? self : this);
