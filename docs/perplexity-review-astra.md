# EM Evidence | Major Incident Triage: functional review

| Ref | Finding | Severity | Confidence |
| --- | --- | --- | --- |
| F01 | A receiver can confirm a handover it failed to save | High | High |
| F02 | Recovery deletes the backup before the database accepts it | High | High |
| F03 | Closing a stale tab can erase newer casualties | High | High |
| F04 | An old bulk confirmation stops reminders for a changed casualty | High | High |
| F05 | A merged MITT assessment can keep the old TST timer | High | High |
| F06 | A denial can silently replace a reported allergy | High | High |
| F07 | A non-dead casualty can retain a time of death | Medium | High |
| F08 | A casualty moved to the clearing station can still count as in the field | Medium | High |
| F09 | A single-casualty QR loses the evacuation time | Medium | High |
| F10 | Clearing the incident restores the previous METHANE form | Medium | High |
| F11 | Updating a rough count deletes the rest of the casualty estimate | Medium | High |
| F12 | The confirmation button covers part of a multi-part QR on a small screen | Medium | High |
| F13 | Signing out in wall display hides the sign-in form | Low | High |

Reviewed 26 December 2026, version 0.29.0, revision `ba9a677`. Severity reflects the effect on an exercise, not the risk of clinical use. High means loss of records, misleading handover or an incorrect reassessment prompt; medium means a wrong detail or substantial disruption with a workaround; low means a recoverable navigation problem. Confidence refers to the behaviour described, not how often it occurs.

## Verification

- **Local suite:** After installing dependencies from `package-lock.json` with lifecycle scripts disabled, `npm test` passed: 164 library checks, 79 incident checks in memory, 7 Firestore adapter checks and the same 79 incident checks against the Firestore stand-in. The 30-phone, 300-record load test and `node tests/syntax-compat.js` also passed.
- **Browser suite:** `tests/e2e.js` completed with exit status 0, including the offline reload and small-screen checks. The bundled Playwright browser was absent, so I used the installed Chrome with a local-only launch wrapper. The test server ran the incident backend in memory. No production services were used.
- **Targeted checks:** Used synthetic casualties with the repository's local Playwright harness and installed Chrome, with external connections blocked. Simulated failed writes and page lifecycle events where specified. F05 to F09 use the actual Node library functions with synthetic records, not physical scans. No application source was changed.

## Saving and handover

### F01. A receiver can confirm a handover it failed to save

**High severity, high confidence.** `index.html:2774-2785, 5793-5801, 5834-5845, 6290-6304, 6348-6351`.

**Reproduced:** After the preview opened, I made the receiving phone's database write and reconnect fail, then accepted the handover. Both the single-casualty and 14-casualty paths displayed a “Received” confirmation QR while the save status said “NOT SAVED”. After reloading, the receiver had zero casualties. Both paths call `saveState()` without waiting for its result. A sender scanning that confirmation can stop its own reminders.

**Suggested fix:** Wait for a successful transaction before showing a confirmation or clearing the pending import. On failure, keep the records available for retry or export, explain that the sender must retain responsibility and make retry safe without duplicating the import.

### F02. Recovery deletes the backup before the database accepts it

**High severity, high confidence.** `index.html:2696-2726, 2756, 2775-2785`.

**Reproduced:** I saved a casualty and a METHANE report in backup storage, then reopened with IndexedDB available. The casualty returned, but the report history and its original audit event disappeared. In a second run I allowed the database read but failed all recovery writes. The casualty was visible in memory, the backup was already gone and the next reload showed zero casualties. Recovery takes only absent casualty UIDs from the backup, discards the rest of that snapshot and removes it before the first save completes.

**Suggested fix:** Keep the original backup until a complete recovery transaction commits. Reconcile matching UIDs rather than skipping them, retain report and wipe histories, and preserve the original audit chain separately with its provenance. If recovery fails, offer retry and export from the intact backup.

### F03. Closing a stale tab can erase newer casualties

**High severity, high confidence.** `index.html:2775-2796, 2884-2888, 8322-8339`.

**Reproduced:** I opened two tabs in the same browser context with an empty log, saved one casualty in A and dispatched the closing `pagehide` event in B without making any edits there. Reading IndexedDB immediately afterwards returned an empty log. The duplicate-tab banner warns the user to close the other copy, but that very action can write its older snapshot. The hidden-page handler also saves unconditionally.

**Suggested fix:** Allow one active writer per database, with other copies read-only until they reload the latest state. Check the stored revision inside the write transaction and reject stale saves. Do not write an unchanged snapshot on hide or close.

### F04. An old bulk confirmation stops reminders for a changed casualty

**High severity, high confidence.** `index.html:2868-2869, 4562-4563, 5868-5873, 6004-6009, 6310-6323, 6348-6351`.

**Reproduced:** I captured the receiver's confirmation for a 14-casualty transfer, changed one pending sender record from P3 to P1 and updated its revision, then passed the original confirmation through the scanner handler. The sender displayed “Transfer confirmed” and marked the changed casualty `accepted`. The batch check compares the receipt with the original transfer, not the current records. Unlike the single QR path, it cannot detect intervening edits, so the sender stops prompting for reassessment even though the receiver has the earlier category.

**Suggested fix:** Save a per-casualty snapshot identifier at generation, excluding handover bookkeeping. On confirmation, mark only unchanged records accepted. Keep reminders active for changed records, identify them and offer to resend them.

## Merging casualty records

### F05. A merged MITT assessment can keep the old TST timer

**High severity, high confidence.** `lib.js:471-481, 505, 535-546, 1395-1413`; `index.html:4296-4303, 5761, 6269`.

**Reproduced:** I merged an existing TST P3 with a MITT P1 for the same UID, reassessed one minute later. Both the single QR and bulk merge returned P1 but retained TST and the old triage timestamp. With the default intervals, the receiver's next check fell at minute 16 rather than the sender's minute 11. The merge fills the tool only when it is empty, although the timer uses that field to select the interval.

**Suggested fix:** When accepting a newer assessment, take the tool, triage time, assessor, reason and action from the assessment that supplied the chosen category. Preserve the original creation details and history. Test the next due time on both phones after a TST-to-MITT handover.

### F06. A denial can silently replace a reported allergy

**High severity, high confidence.** `lib.js:448-455, 487-489, 1222-1226`; `index.html:5658-5660, 5691-5695`.

**Reproduced:** With “no penicillin allergy” locally and “penicillin” incoming for the same UID, both merge paths retained just the denial and raised no allergy conflict. The helper treats a case-insensitive substring as a duplicate. The inverse order also favours the longer denial.

**Suggested fix:** Deduplicate only complete, equivalent entries. Preserve different wording with its origin and flag conflicting statements for review rather than inferring agreement from a substring.

### F07. A non-dead casualty can retain a time of death

**Medium severity, high confidence.** `lib.js:427-433, 471-481, 493-502, 1491`; `index.html:4300-4303, 5738-5745, 6559`.

**Reproduced:** I chose to keep a local P3 against an incoming DEAD record with a recorded time. The result was P3 with a time of death. Accepting an incoming P3 over a local DEAD record also left the old time. The merge handles `tod` as ordinary text independently of the category decision, whereas local re-triage clears it. The register exports both values.

**Suggested fix:** Remove `tod` from the generic text merge. Apply it only for a final DEAD category, keep corrections in the history and enforce the same rule on every import path.

### F08. A casualty moved to the clearing station can still count as in the field

**Medium severity, high confidence.** `lib.js:39-45, 494-505, 542-559, 1222-1226`; `index.html:4850-4864, 5790`.

**Reproduced:** On a receiving phone outside the casualty clearing station (CCS), merge a field record with a newer copy marked at CCS. In both merge paths I got the sector “Casualty clearing station” but `atCcs: false`, no arrival time and a calculated stage of `field`. The sector can update independently; the merge never takes the explicit CCS fields. An explicit false overrides the sector label.

**Suggested fix:** Merge `atCcs`, `ccsAt` and the corresponding edit time together. Respect a later explicit undo, distinguish missing data from false and flag ambiguous moves for review.

### F09. A single-casualty QR loses the evacuation time

**Medium severity, high confidence.** `index.html:4838-4842, 5167-5172, 6816-6824`; `lib.js:170-173, 279-283, 344-349, 2256, 2286-2292`.

**Reproduced:** I recorded a P1 departure at minute 10 and a subsequent edit at minute 25. After encoding and validating a single-casualty QR, the evacuated flag survived but `evacAt` did not. The calculated P1 time on scene changed from 10 to 25 minutes because the debrief fell back to the last edit time.

**Suggested fix:** Give the departure timestamp its own compact field and restore it on decode. For older records with no time, distinguish an estimate from an observed departure in the debrief.

## Incident forms and small screens

### F10. Clearing the incident restores the previous METHANE form

**Medium severity, high confidence.** `index.html:2773, 2884-2888, 3474-3478, 6692-6701, 6779-6781`.

**Reproduced:** I saved a METHANE report with location “Exercise North”, ran the incident clear routine and waited for its reload. The log and report history were empty, but the location was still “Exercise North”. The clear routine deletes the storage item, then `saveState()` immediately writes it back from the unchanged form. It can therefore be submitted as part of the next exercise.

**Suggested fix:** Reset every METHANE control before saving the cleared state and prevent closing-page handlers from rewriting the old draft. Test both the form and the report history after a full reload.

### F11. Updating a rough count deletes the rest of the casualty estimate

**Medium severity, high confidence.** `index.html:2448-2450, 6805-6812`; `lib.js:2336-2340`.

**Reproduced:** I entered “two trapped” in METHANE N, added a walking casualty and inserted the rough count. The single-line input stripped the intended newline, joining the text as “0)two trapped”. After another tally and a second insertion, “two trapped” disappeared. The handler replaces the entire field whenever it starts with “Rough count”.

**Suggested fix:** Store the calculated tally separately from the operator's text and combine them for display or export. If both must share a field, use a multiline control and replace only the generated line.

### F12. The confirmation button covers part of a multi-part QR on a small screen

**Medium severity, high confidence.** `index.html:523, 527-530, 1813-1832, 5109, 6031`.

**Reproduced:** In a 320 × 568 CSS-pixel touch viewport, I opened a multi-part handover of 14 casualties. At scroll position zero the sticky action row overlapped the QR by about 59 pixels. A hit test 25 pixels above the bottom of the QR returned the confirmation button, not the canvas. At 360 × 568 the same point was on the canvas. The obstruction is verified; camera decoding was not tested.

**Suggested fix:** On short screens, put the actions in normal flow or reserve their measured height outside the QR area. Size the canvas against both available dimensions. Test that the complete code and white border are unobstructed at 320 × 568, including when buttons wrap.

### F13. Signing out in wall display hides the sign-in form

**Low severity, high confidence.** `commander.js:76-86, 109-116, 220-227, 289`; `commander.html:464`.

**Reproduced:** I opened the local commander demo in wall display and signed out without switching back. Both the dashboard and the sign-in card had computed display `none`. The sign-out handler removes the card's hidden class but leaves the wall rule active. Selecting “Normal view” brought the form back. The initial connection error path also calls this sign-out handler.

**Suggested fix:** Exit wall display before showing the sign-in card or an initial connection error. Test sign-out directly from wall display, rather than switching back first as in `tests/e2e.js:2240-2242`.

## Areas not checked

- Security vulnerability discovery, including access-control and Firebase rule analysis, credential handling, XSS, injection and privacy leak testing. This is not a security assessment.
- Production services, deployed configuration, live Netlify or Firebase behaviour, the Firestore emulator and real incident data.
- Payment processing and personal account sign-in. I found no such user journeys in this checkout. The commander's incident-code flow is distinct.
- Physical Android and iOS devices, the packaged Android app, actual camera scanning, NFC, GPS accuracy, speech recognition and operating-system storage eviction.
- Clinical validation against national guidance, external integrations and an exhaustive review of every route or dependency.
