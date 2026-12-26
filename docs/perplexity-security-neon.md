# Defensive Security and Privacy Review — Major Incident Triage Tool

- **Application:** Major Incident Triage Tool (`mitt` v0.29.0, branded EM Evidence)
- **Scope:** Static PWA (`index.html`, `commander.html`, `commander.js`, `lib.js`, `demo.html`, `demo.js`, `demo-phone.js`, `sim-shim.js`, `sw.js`, `privacy.html`), Netlify Functions backend (`netlify/functions/*`, `netlify/lib/*`), hosting configuration (`netlify.toml`, `_headers`, `_redirects`), Android TWA wrapper (`android/`), and full git history secret scan.
- **Review date:** 26 December 2026
- **App code modified:** None.

## Summary of Findings

| # | Severity | Title | Location | Confidence |
|---|---|---|---|---|
| 1 | High | Unprompted live GPS tracking and silent incident joining via demo URL fragment | `sim-shim.js:17-23`, `demo-phone.js:23-53`, `index.html:8361, 8379` | High |
| 2 | High | Any joined responder can overwrite or void others' casualty records, alter CCS/METHANE, and spoof commander status | `netlify/lib/incident-core.js:563-732`, `commander.js:138, 415, 442, 464-483` | High |
| 3 | Medium | Triager PIN grants full read access to all casualties, responders' live GPS positions, and decisions | `netlify/lib/incident-core.js:275-276, 325, 742-776, 801-885, 1029-1041` | High |
| 4 | Medium | Silent fallback from UK Firestore (`europe-west2`) to non-UK Netlify Blobs with non-atomic counters | `netlify/lib/pick-store.mjs:13-16, 22-26`, `netlify/lib/firestore-store.js:103-108` | High |
| 5 | Medium | No Firestore security rules committed to verify client-side access is denied | `netlify/lib/firestore-store.js:9, 103-128` (absent `firestore.rules`) | High (repo state); external console unchecked |
| 6 | Medium | Input-sanitisation bypass in `locationHistory` and uncapped `injuries` array | `lib.js:196, 659-678, 947-959`, `netlify/lib/incident-core.js:420-428` | High (reproduced locally) |
| 7 | Medium | Repository root published publicly with incomplete `_redirects` blocklist (exposes `docs/`, lockfile, config) | `netlify.toml:2-3`, `_redirects:1-6` | High |
| 8 | Medium | Browser-only clinical role, `P1_HOLD`, and training-mode enforcement (plus phantom device registration on mismatch) | `index.html:3485-3502, 7589-7608, 7705-7707`, `netlify/lib/incident-core.js:466-495, 675-678` | High |
| 9 | Medium | Undisclosed third-party data transfers to Google/Apple Maps, HTTP KML icon URL, and privacy-notice discrepancies | `lib.js:1870-1919, 1952`, `index.html:6861, 6904, 7094-7116`, `privacy.html:44, 59-63` | High |
| 10 | Medium | Missing security headers on Netlify Functions API responses, `X-Incident-Store` disclosure, and `'unsafe-inline'` CSP on `index.html` | `netlify/functions/incident.mjs:23-24`, `_headers:1-9`, `index.html:10, 6904` | High |
| 11 | Low | Rate-limiting gaps: non-atomic creation cap, optional unsalted IP hashing, unthrottled 410 oracle, and unpaginated read amplification | `netlify/functions/incident.mjs:11`, `netlify/lib/incident-core.js:285-293, 435-445, 742-776` | High |
| 12 | Low | Plaintext PINs/keys in `localStorage`, commander `signOut()` auto-re-authentication, and `mit_device_keys` persisting past wipe | `index.html:6694, 7328-7338, 7681, 7711`, `commander.js:36-45, 76-86` | High |
| 13 | Low | Unbounded deflate decompression in transfer imports and unvalidated `deviceId` characters | `lib.js:1296-1307`, `netlify/lib/incident-core.js:431, 469, 567` | High |

No **Critical** issues (such as committed production secrets, unauthenticated cross-incident data access, or exploitable stored/reflected XSS) were found in the reviewed code.

---

## Architecture Note: Firebase and Firestore Model

This application does **not** include the client-side Firebase SDK, Firebase Authentication, Firebase Realtime Database, or Firebase Cloud Storage. There are no `firestore.rules`, `database.rules.json`, or `storage.rules` files in the repository.

All shared-incident storage is accessed strictly server-side from Netlify Functions (`netlify/functions/incident.mjs` and `netlify/functions/incident-cleanup.mjs`) using `@google-cloud/firestore` with a Google Cloud service account (`netlify/lib/firestore-store.js:103-128`), writing all incident documents, PIN hashes, device keys, casualty records, and rate-limit counters into a single collection (`mi_kv` by default, `netlify/lib/firestore-store.js:9`). Cross-incident isolation and per-PIN authorisation are enforced entirely in `netlify/lib/incident-core.js`, not by Firestore rules.

---

## Detailed Findings

### 1. Unprompted live GPS tracking and silent incident joining via demo URL fragment

- **Severity:** High
- **File and line:** `sim-shim.js:17-23`, `demo-phone.js:23-53`, `index.html:8361, 8379`
- **Why it is exploitable or risky:**
  `sim-shim.js:17-23` parses `#code=XXXXXX&pin=YYYYYY` into `window.MITT_DEMO_LINK` even when `#sim=N` is absent (meaning `navigator.geolocation` is **not** simulated). `demo-phone.js` is loaded unconditionally at `index.html:8379` and immediately executes `setUp()` whenever `window.MITT_DEMO_LINK` is present:
  1. If the victim's phone is already in training mode, or in real mode with `!inUse` (no local records, no triager name, and no active incident link), `demo-phone.js:26-38` switches to training mode and reloads with **no confirmation prompt**.
  2. After loading in training mode, `demo-phone.js:42` calls `setPosShare(true, 'demo link')` without asking the user, and `demo-phone.js:51` automatically calls `cmdJoin(L.code, L.pin)`.
  3. Because `index.html:8361` runs `initGPS()` unconditionally on load, any clinician who previously granted location permission to the app immediately begins streaming their real device GPS coordinates to the link creator's commander screen every 60 seconds. This directly contradicts `privacy.html:45`, which promises live position sharing is opt-in ("asks once whether to share your phone's position").
  4. Even when `inUse` is true in real mode, the confirmation modal at `demo-phone.js:32` only mentions switching to training mode and never discloses that live GPS sharing will be enabled or that the phone will join an external incident.
  5. Additionally, `demo-phone.js` leaves `#code=...&pin=...` in the URL hash (so it remains in browser history), and adding `&play=1` causes the victim's browser to automatically push simulated casualties into any training incident whose code and PIN are supplied.
- **Suggested fix:**
  - Never call `setPosShare(true, ...)` automatically outside `#sim=N` desktop simulations; require explicit user confirmation on real devices before joining an incident or enabling live GPS sharing.
  - Require an explicit confirmation dialog for all non-`#sim` demo links (even when `!inUse` or already in training mode), clearly stating the incident code and whether GPS sharing or auto-play is requested, and strip `#code=...&pin=...` from the URL via `history.replaceState` once handled.
- **Confidence:** High — directly verified across `sim-shim.js:17-26`, `demo-phone.js:23-53`, and `index.html:8361, 8379`.

---

### 2. Any joined responder can overwrite or void others' casualty records, alter CCS/METHANE, and spoof commander status

- **Severity:** High
- **File and line:** `netlify/lib/incident-core.js:563-732` (specifically `603-628`, `648-658`, `675-678`, `707-713`), `commander.js:138, 415, 442, 464-483, 645, 664`
- **Why it is exploitable or risky:**
  Once a responder has the shared triagers' PIN (distributed via QR code to every field phone in an exercise or incident) and joins, `PUT /api/incident/:code/records` (`push()`) validates only that `x-device-key` matches `body.deviceId` (`incident-core.js:572`). It enforces no per-record ownership, no merge rules, and no authorisation check on several privileged fields:
  1. **Cross-user casualty record tampering and silent voiding (`incident-core.js:603-628`):** Any joined device can obtain every casualty's `uid` (via `GET /api/incident/:code`, see Finding 3) and overwrite any other responder's or department's record by sending a record with the same `uid` and a current `updatedAt`. The server performs a raw last-write-wins replacement (unlike QR handover's `mergePatientRecordsDetailed`), allowing any single compromised or mischievous phone to downgrade `P1` casualties to `P3`, change categories to `DEAD` or `P1_HOLD`, alter free-text notes/interventions, or set `voidedAt` to hide casualties from all commander counts, alerts, and map markers (`commander.js:415`).
  2. **Spoofing `commander: true` with only the triagers' PIN (`incident-core.js:678`):** `push()` accepts `body.commander === true` under `need: 'member'` without verifying `a.level === 'commander'`. On the commander dashboard, a spoofed phone is labelled `"Incident commander"` (`commander.js:464`), has its job-assignment menu hidden (`commander.js:138`), and is excluded from team counts, silent-phone warnings (`commander.js:469, 478`), and MITT/clinician prompt counts (`commander.js:645, 664`).
  3. **Incident-wide CCS and METHANE overwrite (`incident-core.js:648-658, 707-713`):** Any joined phone can move the incident's Casualty Clearing Station marker (`meta.ccs`) or overwrite the shared METHANE report (`meta.methane`), triggering commander alerts without retaining previous versions on the server.
- **Suggested fix:**
  - Require `a.level === 'commander'` before accepting `body.commander === true` in `incident-core.js:678`.
  - When `cur` already exists in `push()` and `cur.reportedBy !== deviceId`, either apply deterministic merge logic (`lib.mergePatientRecordsDetailed`) rather than raw replacement, restrict `voidedAt` to the original creator (`firstReportedBy`) or `a.level === 'commander'`, and retain a minimal server-side change trail when another device modifies a record.
  - Consider restricting `meta.ccs` updates to `a.level === 'commander'` (or preserving CCS/METHANE history rather than overwriting in place).
- **Confidence:** High — directly verified in `netlify/lib/incident-core.js:563-732` and `commander.js`.

---

### 3. Triager PIN grants full read access to all casualties, responders' live GPS positions, and decisions

- **Severity:** Medium
- **File and line:** `netlify/lib/incident-core.js:275-276, 325, 742-776, 801-885, 1029-1041`, `commander.html:569`
- **Why it is exploitable or risky:**
  `lookup()` (`incident-core.js:1029-1030`) states that tag lookup returns "only exact matches on the patient ID or triage card number, so it cannot be used to browse the incident." However, `read()` (`incident-core.js:743`) and `readSync()` (`incident-core.js:802`) call `authed(..., 'read', ...)`, which accepts **any** valid PIN — including the triagers' PIN (`level === 'member'`).
  Although opening `commander.html` view-only with the triagers' PIN is noted as intentional in `commander.html:569` and `incident-core.js:773`, it creates a broad privacy and least-privilege gap: the triagers' PIN is broadcast to every responder via a wall QR code (`Add people`) and join links, yet a separate `viewPin` already exists for observers. Consequently, any field responder, student, or external volunteer given the triagers' join QR code can open `commander.html` or call `GET /api/incident/:code` to browse every casualty recorded by every other department/sector, read all free-text notes and commander decisions, and track every opted-in colleague's live GPS coordinates (`dev.position`) and duress alerts.
- **Suggested fix:**
  - Restrict `GET /api/incident/:code` (`read()` and `readSync()`) to `commander` and `view` PINs only, keeping the triagers' PIN strictly for field reporting (`join`, `push`, and exact-match `lookup`).
  - Update `commander.html:569` and `commander.js:42` so phones that only joined with the triagers' PIN cannot open the full commander overview unless they are given the view-only or commander PIN.
- **Confidence:** High — verified directly in `incident-core.js:275-276, 325, 743, 802, 1029-1030` and `commander.html:569`.

---

### 4. Silent fallback from UK Firestore (`europe-west2`) to non-UK Netlify Blobs with non-atomic counters

- **Severity:** Medium
- **File and line:** `netlify/lib/pick-store.mjs:13-16, 22-26`, `netlify/lib/firestore-store.js:1-2, 103-108`, `privacy.html:43`
- **Why it is exploitable or risky:**
  `privacy.html:43` states unambiguously that shared records are stored in Google Cloud Firestore in London (`europe-west2`, UK), and `firestore-store.js:1-2` notes that Netlify Blobs has no UK region. However, `pickStore()` (`pick-store.mjs:22-26`) silently falls back to `blobStore()` whenever any one of `FIRESTORE_PROJECT_ID`, `FIRESTORE_CLIENT_EMAIL`, or `FIRESTORE_PRIVATE_KEY` is empty, missing, or misnamed (for example after a key rotation or in a Netlify deploy preview / branch deploy).
  In addition to breaching the UK data-residency commitment in the privacy notice, `blobStore().incr` (`pick-store.mjs:15`) uses a non-atomic `get` followed by `setJSON`. Under concurrent serverless invocations, parallel wrong-PIN attempts or record pushes can miss each other's increments, weakening both the wrong-PIN lock-out and the 3,000-casualty cap.
- **Suggested fix:**
  - Fail closed in production when Firestore configuration is missing (return HTTP 503 and log an error), requiring an explicit opt-in environment variable (such as `ALLOW_BLOBS_FALLBACK=1`) only for non-production/local testing.
- **Confidence:** High — directly verified in `netlify/lib/pick-store.mjs:13-26` and `netlify/lib/firestore-store.js:103-108`.

---

### 5. No Firestore security rules committed to verify client-side access is denied

- **Severity:** Medium
- **File and line:** `netlify/lib/firestore-store.js:9, 103-128` (no `firestore.rules` or `firebase.json` in repository)
- **Why it is exploitable or risky:**
  Because `@google-cloud/firestore` authenticates with a service account, it bypasses Firestore Security Rules. However, if the same Google Cloud project has Firebase enabled or Firestore client REST/SDK access exposed with default or test-mode rules, anyone who learns the GCP project ID could read or modify the `mi_kv` collection directly — exposing every active incident's salted PIN hashes, `keySecret` HMAC keys (which forge `accessKey` and `deviceKey`), casualty records, and responder GPS positions. Because no `firestore.rules` file is committed to the repository, this control cannot be audited or regression-tested from source.
- **Suggested fix:**
  - Commit a deny-all `firestore.rules` file (`rules_version = '2'; service cloud.firestore { match /databases/{database}/documents { match /{document=**} { allow read, write: if false; } } }`) and verify in Google Cloud / Firebase Console that it is deployed.
  - Verify the service account in `FIRESTORE_CLIENT_EMAIL` has least-privilege IAM permissions scoped only to Firestore data access on the target database, and consider enabling Firestore TTL policies as a defence-in-depth backstop alongside `incident-cleanup.mjs`.
- **Confidence:** High that no rules file exists in the repository; live Google Cloud project configuration was not inspected (per session rules).

---

### 6. Input-sanitisation bypass in `locationHistory` and uncapped `injuries` array

- **Severity:** Medium
- **File and line:** `lib.js:196, 659-678, 947-959`, `netlify/lib/incident-core.js:420-428`, `commander.js:1291`
- **Why it is exploitable or risky:**
  `cleanRecord()` (`incident-core.js:420-428`) relies on `lib.sanitisePatientRecord(raw)` to validate and bound every incoming casualty record before storing it in Firestore and serving it to commander dashboards. Two gaps bypass `FIELD_LIMITS`:
  1. **`locationHistory` copies arbitrary unvalidated keys and unbounded values (`lib.js:196, 953`):** `mergeLocationHistory()` executes `Object.assign({}, loc || {}, item || {})`. Because the raw `item` is merged last, arbitrary nested objects, unbounded strings (for example a 50 KB+ `reason` or custom key), and even invalid `lat`/`lng` strings overwrite the normalised coordinates from `loc` and pass straight into Firestore. (Reproduced locally with Node against `lib.sanitisePatientRecord`.)
  2. **`injuries` array has no length limit (`lib.js:659-678`):** Unlike `interventions` (60), `triageHistory` (50), and `locationHistory` (200), `sanitiseInjuries()` does not cap array length. A single 500 KB push can attach thousands of injury entries to one casualty; when a commander opens that casualty (`commander.js:1291`), the browser builds thousands of SVG `<circle>` elements and `<li>` nodes, degrading dashboard responsiveness.
- **Suggested fix:**
  - In `mergeLocationHistory` (`lib.js:947-959`), explicitly allow-list and bound fields (`at`/`timestamp`, `reason`, `action`, `user`, `sector`, `landmark`, `floor`, `area`, plus normalised `lat`/`lng`/`acc`) and merge `loc` *after* allow-listed metadata so raw `item.lat`/`item.lng` cannot override normalised coordinates.
  - Cap `sanitiseInjuries` (`lib.js:659-678`) to a sensible maximum (for example 40–60 marks per casualty).
  - Add unit tests in `tests/lib.test.js` and `tests/incident-core.test.js` asserting unknown keys, oversized `locationHistory` strings, and excessive `injuries` counts are stripped/capped.
- **Confidence:** High — directly verified in source and reproduced locally using `node` against `lib.sanitisePatientRecord`.

---

### 7. Repository root published publicly with incomplete `_redirects` blocklist

- **Severity:** Medium
- **File and line:** `netlify.toml:2-3`, `_redirects:1-6`
- **Why it is exploitable or risky:**
  `netlify.toml:3` sets `publish = "."`, serving the entire repository root as static files. `_redirects` only blocks `/node_modules/*`, `/netlify/*`, `/tests/*`, `/android/*`, and `/.github/*`. Every other root file or directory is publicly downloadable over HTTPS — including `/package.json`, `/package-lock.json` (exact dependency versions), `/netlify.toml`, `/README.md` (detailed internal engineering notes), and **`/docs/*`**. In particular, if any security review document in `docs/` is committed and deployed without updating `_redirects`, it will be served publicly on the live site.
- **Suggested fix:**
  - Short term: add `/docs/* / 404!`, `/README.md / 404!`, `/package.json / 404!`, `/package-lock.json / 404!`, `/netlify.toml / 404!`, and `/*.md / 404!` to `_redirects`.
  - Longer term: move publishable static assets into a dedicated `public/` directory (or copy only an explicit allow-list in the Netlify build command) so non-app files can never be published accidentally.
- **Confidence:** High — directly verified in `netlify.toml:2-3` and `_redirects:1-6`.

---

### 8. Browser-only clinical role, `P1_HOLD`, and training-mode enforcement (plus phantom device registration on mismatch)

- **Severity:** Medium
- **File and line:** `index.html:3485-3502, 4983, 7589-7608, 7705-7707`, `lib.js:1439-1475, 2382`, `netlify/lib/incident-core.js:466-495, 586-628, 675-678`, `commander.js:442`
- **Why it is exploitable or risky:**
  Because the app intentionally uses no user accounts, clinical identity (`userRole: 'HCP'` vs `'NON_HCP'`) is self-declared in browser `localStorage` (`mit_user_role`). However, even for rules the server *does* know about, enforcement happens only in the browser:
  1. **`P1_HOLD` and clinical category rules are not enforced on the server:** `push()` (`incident-core.js:586-628`) never checks `policy.p1Hold.on` or `dev.userRole`. A non-clinical phone (`NON_HCP`) or modified client can submit `category: 'DEAD'` or `category: 'P1_HOLD'` even while the commander has left P1 Hold off; once any record carries `P1_HOLD`, `commander.js:442` automatically displays the P1 Hold tile on the commander dashboard.
  2. **Training vs real incident mismatch registers a phantom device before checking (`index.html:7705-7707`, `incident-core.js:466-495`):** `cmdJoin()` posts to `/api/incident/:code/join`, which writes the responder's `deviceId` and `triagerName` into `i/:code/d/:deviceId` on the server and returns 200. Only *afterwards* does `index.html:7707` check `!!r.body.training !== TRAINING` and abort locally — leaving the responder's real name and device registered in the wrong incident on the commander screen. Nor does the server validate `body.training` on `join()` or `push()`, allowing a modified client to mix training and real data.
  3. **Voice dictation training-only guard (`index.html:4983`):** Correctly enforced in both JS (`if (!TRAINING)`) and CSS (`body:not(.training)`), preventing accidental use in real mode; because `TRAINING` is stored in `localStorage`, anyone who toggles training mode (or opens a `#code=&pin=` demo link, see Finding 1) enables Web Speech API dictation.
- **Suggested fix:**
  - Pass `training: TRAINING` in `POST /join` and `PUT /records` and reject mismatches server-side with HTTP 409 *before* writing `keyDev(code, deviceId)`.
  - In `push()`, check `loadPolicyFields` and reject or flag `category === 'P1_HOLD'` when `policy.p1Hold.on` is not enabled (unless updating a record that already held `P1_HOLD` before withdrawal), and reject `DEAD`/`P1_HOLD` from devices declaring `userRole === 'NON_HCP'`.
- **Confidence:** High — directly verified in `index.html`, `lib.js`, `commander.js`, and `netlify/lib/incident-core.js`.

---

### 9. Undisclosed third-party data transfers to Google/Apple Maps, HTTP KML icon URL, and privacy-notice discrepancies

- **Severity:** Medium
- **File and line:** `lib.js:1870-1919, 1952`, `index.html:6861, 6904, 7094-7116`, `commander.js:1122`, `sw.js:89`, `privacy.html:44, 59-63`, `netlify/lib/incident-core.js:255, 1074`
- **Why it is exploitable or risky:**
  1. **Undisclosed Google Maps and Apple Maps external links (`lib.js:1870-1919`, `index.html:6904, 7094-7116`):** Tapping Directions, Open in Maps, or Walk-round route opens `https://www.google.com/maps/...` or `https://maps.apple.com/...`, sending exact casualty coordinates (`lat,lng`), the casualty ID label (`q=...` on Apple Maps), and — for the walk-round route (`googleMapsRouteUrl`, `lib.js:1908`) — the responder's own GPS origin plus up to nine casualty coordinates as waypoints to Google or Apple. `privacy.html:62` states: *"Nothing is sold or shared with anyone else, apart from the browser's own speech service ... The map tiles are loaded from OpenStreetMap"*, omitting Google Maps and Apple Maps.
  2. **Unencrypted HTTP Google URL embedded in exported KML (`lib.js:1952`):** `buildKml()` embeds `http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png`. Opening an exported KML file causes map viewers (such as Google Earth) to issue a plaintext HTTP request to Google.
  3. **OpenStreetMap tile requests (`index.html:6861`, `commander.js:1122`, `sw.js:89`):** Opening the map requests tiles from `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` up to zoom 19, revealing the user's IP address and the incident's approximate geographic location (tile `z/x/y`) to the OpenStreetMap Foundation. `privacy.html:62` mentions OpenStreetMap tiles briefly, but does not note that tile coordinates reveal the incident area.
  4. **Rate-limit retention discrepancy (`privacy.html:44` vs `incident-core.js:255, 1074`):** `privacy.html:44` states wrong-PIN attempt hashes are kept *"for 15 minutes"*, whereas `incident-core.js:255, 1074` keys rate-limit counters by UTC day (`rl/<hash>/<day>`) and retains them for up to ~48 hours until `cleanup()` removes days before yesterday. (Note also `privacy.html:24` states the notice was written for v0.17.5, whereas the app is now v0.29.0.)
- **Suggested fix:**
  - Update `privacy.html` (and bring its version stamp up to date) to disclose optional outbound links to Google Maps / Apple Maps, clarify that OpenStreetMap tile requests reveal the map area being viewed, and accurately state the ~24–48 hour retention window for hashed wrong-PIN counters (and `rc/` incident-creation counters).
  - Replace the `http://maps.google.com/...` icon URL in `lib.js:1952` with `https://` or omit the external icon href so KML files make no unencrypted third-party requests.
- **Confidence:** High — directly verified across `lib.js`, `index.html`, `commander.js`, `privacy.html`, and `netlify/lib/incident-core.js`.

---

### 10. Missing security headers on Netlify Functions API responses, `X-Incident-Store` disclosure, and `'unsafe-inline'` CSP on `index.html`

- **Severity:** Medium
- **File and line:** `netlify/functions/incident.mjs:23-24`, `_headers:1-9`, `index.html:10, 6904`
- **Why it is exploitable or risky:**
  1. **Netlify `_headers` does not apply to Netlify Functions:** `_headers` only sets security headers on static assets. `netlify/functions/incident.mjs:23` returns only `X-Content-Type-Options: nosniff`, `X-Incident-Store`, `Content-Type`, and `Cache-Control: no-store` (from `incident-core.js:226`). API responses omit `Strict-Transport-Security`, `X-Frame-Options: DENY` / `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, and `Cross-Origin-Resource-Policy: same-origin`. In addition, `X-Incident-Store` publicly reveals whether the backend is currently using `firestore` or `netlify-blobs` (which also signals when the non-atomic Blobs fallback is active).
  2. **`'unsafe-inline'` in `script-src` on `index.html` and global `_headers` (`_headers:7`, `index.html:10`):** While `commander.html:8` and `demo.html:6` cleanly enforce `script-src 'self'`, `index.html` contains a large inline `<script>` and inline `onclick="..."` handlers (including `popupHtml` at `index.html:6904`), forcing `_headers:7` to allow `'unsafe-inline'` across `/*`. Because `index.html` and `commander.html` share the same origin, any future HTML-injection bug on `index.html` would bypass CSP and could exfiltrate plaintext commander PINs and keys from `localStorage`.
  3. **`Permissions-Policy` scope (`_headers:5`):** Grants `camera=(self), geolocation=(self), microphone=(self)` globally on `/*`, even on `commander.html` and `privacy.html` which do not require camera or microphone access.
- **Suggested fix:**
  - Add `Strict-Transport-Security`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY`, and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` to the headers object in `netlify/functions/incident.mjs:23`, and remove `X-Incident-Store` (keep it in server logs only).
  - Move `index.html`'s inline script and `onclick` handlers into an external JS file (mirroring `commander.js`), then remove `'unsafe-inline'` from `script-src` in `index.html:10` and `_headers:7`.
  - Optionally scope `_headers` so `commander.html` and static notice pages disable `camera=(), microphone=(), geolocation=()`.
- **Confidence:** High — directly verified in `netlify/functions/incident.mjs`, `_headers`, `index.html`, and `commander.html`.

---

### 11. Rate-limiting gaps: non-atomic creation cap, optional unsalted IP hashing, unthrottled 410 oracle, and unpaginated read amplification

- **Severity:** Low
- **File and line:** `netlify/functions/incident.mjs:11`, `netlify/lib/incident-core.js:285-293, 435-445, 742-776`
- **Why it is exploitable or risky:**
  1. **Non-atomic incident-creation rate limit (`incident-core.js:435-445`):** `POST /api/incident` is unauthenticated and limits creation to 10/hour per IP using `store.get(ck)` + `store.set(ck, ...)` backed only by an in-memory `creates` Map. Across concurrent cold/warm Netlify Function instances, parallel requests can exceed `CREATE_MAX`, and there is no global cap on active incidents — creating a Firestore write/storage billing amplification risk (up to 3,000 records per incident, retained 24 hours).
  2. **Optional unsalted IP hashing (`incident.mjs:11`):** If `RATE_LIMIT_SALT` is unset in Netlify's environment, `incident-core.js:220` hashes raw IP addresses with unsalted SHA-256 (`rl/<16-hex>`). The entire IPv4 space (`2^32`) is trivially reversible via precomputation if Firestore data or backups are ever exposed.
  3. **Unthrottled 410 tombstone/expiry oracle (`incident-core.js:285-293`):** `authed()` reads `meta` and `keyTomb(code)` and returns HTTP 410 *before* checking or incrementing the client rate limit, allowing unthrottled probing of recently ended or expired incident codes (partially mitigated by 30-bit code entropy).
  4. **Legacy unpaginated `read()` amplification (`incident-core.js:742-776`):** Any caller holding even the view-only PIN can omit `x-incident-sync: 2` and trigger `read()`, forcing the server to list and bulk-read all up to 3,000 casualty records in a single invocation without pagination, amplifying Firestore read costs and memory use.
- **Suggested fix:**
  - Track `rc/` incident creation counts with atomic `store.incr` per hour bucket (as already done for `rl/` and `rk/`).
  - Require `RATE_LIMIT_SALT` in production (fail closed or log a critical alert if missing).
  - Check `(mine[win] || 0) >= RATE_MAX_FAILURES` before returning 410 tombstones, and deprecate or remove the legacy unpaginated `read()` path once older app versions are no longer supported.
- **Confidence:** High — directly verified in `netlify/functions/incident.mjs:11` and `netlify/lib/incident-core.js`.

---

### 12. Plaintext PINs/keys in `localStorage`, commander `signOut()` auto-re-authentication, and `mit_device_keys` persisting past wipe

- **Severity:** Low
- **File and line:** `index.html:6694, 7328-7338, 7681, 7711`, `commander.js:36-45, 52, 76-86`
- **Why it is exploitable or risky:**
  1. **Commander `signOut()` silently re-authenticates on reload (`commander.js:36-45, 76-86`):** When a commander opens `commander.html` on the same browser that started sharing, `loadCfg()` reads `mit_commander` / `trn_mit_commander` from `localStorage` and signs in with `cmdPin`. Clicking *Sign out* (`signOut()`, line 79) only clears `sessionStorage` (`mit_commander`) and leaves `localStorage` intact. On a shared control-room tablet or laptop, reloading `commander.html` immediately signs the next user straight back in as the incident commander without prompting for a PIN.
  2. **Plaintext credentials in `localStorage`:** `pin`, `cmdPin`, `viewPin`, `deviceKey`, and `accessKey` are stored in plaintext in `localStorage`, which persists across tab closes and is readable by any same-origin script (amplifying the impact of `'unsafe-inline'` in Finding 10).
  3. **`mit_device_keys` persists after data wipe (`index.html:6694, 7331-7338`):** `wipeIncidentData()` clears active incident state and stops live sharing, but does not clear `mit_device_keys`, leaving up to 20 historical incident codes and their corresponding device keys in `localStorage`.
- **Suggested fix:**
  - Set a `sessionStorage` flag on explicit `signOut()` (or require a click/PIN entry after sign-out) so `commander.js:36-45` does not silently auto-sign back in from `localStorage` on refresh.
  - Clear `mit_device_keys` inside `wipeIncidentData()` (`index.html:6694`).
- **Confidence:** High — directly verified in `commander.js:36-45, 76-86` and `index.html:6694, 7328-7338`.

---

### 13. Unbounded deflate decompression in transfer imports and unvalidated `deviceId` characters

- **Severity:** Low
- **File and line:** `lib.js:1296-1307`, `netlify/lib/incident-core.js:431, 469, 567, 894, 919`
- **Why it is exploitable or risky:**
  1. **Deflate bomb in QR / file handover (`lib.js:1296-1307`):** `decodeTransportText()` inflates `MITZ1:` payloads using `DecompressionStream('deflate')` or `pako.inflate()` with no maximum decompressed byte cap. A tiny crafted QR code or `.json` transfer file containing a highly compressible payload (for example hundreds of megabytes of zeroes) can exhaust browser memory and freeze or crash the clinician's tab during an incident.
  2. **Permissive `deviceId` validation (`incident-core.js:431, 469, 567`):** Unlike `uid` (`/^[A-Za-z0-9_-]{1,64}$/`, line 422) and `markId` (`lib.js:2328`), `deviceId` is only passed through `str(body.deviceId, 16)`, allowing `/`, `..`, spaces, and control characters (though `firestore-store.js:16` percent-encodes document IDs so path traversal out of `i/:code/d/` is prevented in Firestore).
- **Suggested fix:**
  - Stream-read `DecompressionStream` chunks in `decodeTransportText()` and abort if decompressed size exceeds a ceiling (for example 5 MB), and apply the same cap with `pako.Inflate` chunked mode.
  - Enforce `/^[A-Za-z0-9_-]{1,16}$/` on `deviceId` in `incident-core.js`.
- **Confidence:** High — directly verified in `lib.js:1296-1307` and `netlify/lib/incident-core.js`.

---

## Checked Areas With No Vulnerability Found

- **Secrets, keys, and personal email addresses in repository and git history:** Audited the full working tree (`git ls-files`) and full git commit history using automated pattern matching for private keys, service-account JSONs, cloud API tokens, and email addresses. No real secrets, API keys, service account credentials, or personal email addresses are committed; only synthetic test fixtures appear in `tests/firestore-store.test.js:94, 98, 109`. (Confidence: High.)
- **Cross-site scripting (XSS) via user-entered text:** Audited every `innerHTML`, `bindPopup`, and `L.divIcon` sink across `index.html`, `commander.js`, `demo.js`, `demo-phone.js`, and `lib.js`. `index.html` avoids `innerHTML` completely (using DOM builders and `textContent`), and `popupHtml` (`index.html:6900-6904`) safely encodes `uid` with `escapeHTML(JSON.stringify(entry.uid))`. `commander.js` consistently escapes user-controlled strings with `MITTLib.escapeHTML` across every rendered table, alert, timeline, modal, and map popup, reinforced by `script-src 'self'` in `commander.html:8`. No exploitable XSS was found. (Confidence: High.)
- **Vendored libraries and service worker isolation:** All third-party libraries (Leaflet, MarkerCluster, Tesseract.js + English traineddata, jsQR, QRCode, pako) are vendored locally under `vendor/`. `index.html:5252-5256` configures Tesseract with local paths and `workerBlobURL: false`, and CSP blocks external script/connect origins other than OpenStreetMap tiles. (Confidence: High.)
- **Android TWA configuration:** `android/app/src/main/AndroidManifest.xml` disables cloud backup (`android:allowBackup="false"`), matching `privacy.html:66`, and `.well-known/assetlinks.json` contains only the public app package name and SHA-256 signing certificate fingerprint. (Confidence: High.)
- **Scheduled cleanup endpoint:** `netlify/functions/incident-cleanup.mjs:12` exports only `{ schedule: '@hourly' }` with no HTTP `path`, preventing public HTTP triggering on Netlify. (Confidence: High.)

---

## Tests Executed

Dependencies were installed from the repository's lockfile (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund`) and the following local test suites were run without contacting any live services:

- **`npm test`** — **All passed (exit code 0):**
  - `tests/lib.test.js`: 164 passed, 0 failed.
  - `tests/incident-core.test.js`: 79 passed, 0 failed (covers PIN auth, role separation between triager/commander/view PINs, rate limits, device-key enforcement, concurrency, and cleanup).
  - `tests/firestore-store.test.js`: 7 store-contract tests + 79 `incident-core` suite tests passed against an in-memory Firestore stand-in.
  - `tests/load.test.js`: passed (concurrent load and stress scenarios).
- **`node tests/syntax-compat.js`** — **Passed (exit code 0):** all scripts ES2019-compatible.
- **Firestore rules tests:** None exist in the repository (`firestore.rules` is absent), so no rules tests could be run.

---

## Areas Not Checked

- **Browser end-to-end tests (`tests/e2e.js`):** Not executed because the Playwright Chromium binary (`/opt/pw-browsers/chromium-1194/chrome-linux/chrome`) is not installed in this environment and external browser downloads were skipped.
- **Live Google Cloud / Firebase Console configuration:** Not inspected (per session rules). Verify externally that Firestore Security Rules deny all client access (`allow read, write: if false;`), that the Firestore database is indeed provisioned in `europe-west2` (London), and that the service account holds minimal IAM roles.
- **Live Netlify site configuration and environment variables:** Not inspected (per session rules). Verify externally that `FIRESTORE_PROJECT_ID`, `FIRESTORE_CLIENT_EMAIL`, `FIRESTORE_PRIVATE_KEY`, and `RATE_LIMIT_SALT` are set in production (and preview/branch contexts), that functions execute in `lhr` (London), and that live HTTP response headers match `_headers` / `incident.mjs`.
- **Real Google Cloud Firestore Emulator integration:** Local `cloud-firestore-emulator` is not installed in this environment; `tests/firestore-store.test.js` was verified via its in-memory stand-in rather than the Java Firestore emulator.
- **Internal source of vendored libraries (`vendor/*`) and `npm` dependency tree vulnerabilities:** Vendored minified libraries were checked for external network calls via CSP/source configuration, not audited line-by-line for upstream CVEs (`npm audit` was not run against the live registry).
- **Android APK signing keys and Google Play Console settings:** Held outside the repository and not inspected.
