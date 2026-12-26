# Fixes for the second-opinion reviews (EM Evidence, Major Incident Triage)

26 December 2026. Starting point: v0.29.0, revision `6277972`.

This session committed, pushed, merged and deployed nothing. Another session working in the same folder committed these changes locally at 08:29 UTC (`0738f8f`), before the last browser test run. That commit holds an unfinished copy of this report and misses one later correction to `tests/e2e.js` (test S01). The app code is the same.

This covers every finding in `docs/perplexity-review-astra.md` (F01 to F13) and `docs/perplexity-security-neon.md` (1 to 13, written here as S01 to S13).

- There were no critical findings. All 26 were confirmed in the code, at least in part. The only sub-point with no fault was the voice dictation guard in S08, which the review itself called correct.
- 18 are fixed in this folder (F01 to F13, S01, S06, S07, S09, S13).
- S05 is fixed in this folder but **has no effect until you publish the rules yourself**.
- Six are partly fixed, with the rest left for you (S02, S04, S08, S10, S11, S12).
- S03 is not changed: it is a design decision.
- No doses, thresholds, triage rules, reassessment intervals or guideline wording were changed.

## Do these before or at release

1. **Publish the database rules separately.** `firestore.rules` refuses all direct access from phones and browsers. Deploying the site does not publish it. Publishing replaces whatever rules are live for that database, so first check that no other app uses the same project and database. The live rules were not looked at. The file has not been run in the Firestore emulator; the test only checks its text.
2. **Raise the version.** `APP_VERSION`, the `CACHE_NAME` in `sw.js`, `package.json` and the Android version were not changed. Without a new cache name, installed phones may keep running the old copy.
3. **Check all three Firestore settings are present in Netlify.** If only some are set, live sharing now stops with an error (503), where before it quietly used Netlify Blobs.
4. **Approve the privacy notice wording** (S09) and update its date and version line, which still say 30 October 2026 and v0.17.5.

## Review findings (F01 to F13)

"Confidence" is how sure I am that the fault was real and that the fix deals with it.

| ID | Severity | Result | What changed | Files | Test added | Confidence |
|---|---|---|---|---|---|---|
| F01 | High | Fixed | The confirmation code appears only after the casualties are stored. If saving fails, the phone says so and offers Try again or Stop. Scanning again does not add anyone twice. | `index.html` | e2e F01 | High |
| F02 | High | Fixed | The backup is kept until the database has saved it. Casualties held in both places are merged, and METHANE reports, wipe records and audit rows come back too. | `index.html` | e2e F02 | High |
| F03 | High | Fixed | Only the copy of the app opened last can save. An older copy says it is not saving and offers a reload. | `index.html` | e2e F03 | High in Chrome; medium on iPhone (not tested there) |
| F04 | High | Fixed | Each sent transfer remembers what was sent for each casualty. If one has changed since, its reminders stay on when the old confirmation is scanned. | `index.html` | e2e F04 | High |
| F05 | High | Fixed | When an incoming assessment is used, its tool, time, assessor and reason come with it, so both phones have the same next check. The intervals are unchanged. | `lib.js` | lib F05 | High |
| F06 | High | Fixed | "Penicillin" and "no penicillin allergy" are both kept and flagged to check. Neither can replace the other. | `lib.js`, `index.html` | lib F06, e2e F06 | High |
| F07 | Medium | Fixed | Only a casualty whose final category is Dead keeps a time of death. | `lib.js` | lib F07 | High |
| F08 | Medium | Fixed | Moves to the casualty clearing station are merged by time, and a later undo wins. | `lib.js`, `index.html` | lib F08 | High |
| F09 | Medium | Fixed | The single-casualty QR code carries the departure time. The debrief says when a time is estimated. | `lib.js` | lib F09 | High |
| F10 | Medium | Fixed | Clearing the phone also empties the METHANE form. | `index.html` | e2e F10, F11 | High |
| F11 | Medium | Fixed | A new rough count replaces only the old count text. The N box is now three lines tall so that typed text can be seen. | `index.html` | e2e F10, F11 | High |
| F12 | Medium | Fixed | On short screens the buttons sit below the QR code. Before, they covered up to 154 px of it. | `index.html` | e2e F12 (seven screen sizes) | High for the overlap; scanning with a real camera not tested |
| F13 | Low | Fixed | Signing out leaves the wall display, so the sign-in form shows. | `commander.js` | e2e F13, S12 | High |

### Limits to know about

- **F03:** an edit made in the older copy is not saved. The person is told and can export it. Two different browsers, or a browser and an installed app with separate storage, are still separate records.
- **F08:** if two phones disagree and neither has a time, the casualty is not flagged for checking.
- **F12:** on a phone held sideways (for example 568 x 320) the multi-part QR code is taller than the screen, so it cannot all be seen at once. This was already so. Holding the phone upright avoids it.

## Security findings (S01 to S13)

| ID | Severity | Result | What changed | Files | Test added | Confidence |
|---|---|---|---|---|---|---|
| S01 | High | Fixed | A real phone always asks before joining from a demo link, and the link never turns position sharing on. | `demo-phone.js` | e2e S01 | High |
| S02 | High | Part fixed; owner decision | A phone holding only the triagers' PIN can no longer claim to be the incident commander. | `netlify/lib/incident-core.js` | incident-core S02 | High |
| S03 | Medium | Owner decision | None. View-only access with the triagers' PIN is documented and intended. | None | None | High |
| S04 | Medium | Part fixed; owner decision | Partly set Firestore settings stop with a 503. The log names the missing settings, never their values. | `netlify/lib/pick-store.mjs`, `netlify/functions/incident.mjs` | firestore-store S04, S10 | High |
| S05 | Medium | Fixed in this folder only; **publish separately** | Added rules that refuse all direct access. | `firestore.rules` | lib S07, S05 (text check only) | High that the file was missing; the live position is unknown |
| S06 | Medium | Fixed | Location history keeps only known fields at a set length. Injury marks are capped at 60. | `lib.js` | lib S06 | High |
| S07 | Medium | Fixed | The site no longer serves `docs/`, the README, package files or config. | `_redirects` | lib S07, S05 | High for the rules; not checked on a live deploy |
| S08 | Medium | Part fixed; owner decision | A training phone joining a real incident (or the reverse) is refused before it is listed. Older app versions can still join and check for themselves, as now. | `netlify/lib/incident-core.js`, `index.html` | incident-core S08, e2e S01 | High |
| S09 | Medium | Fixed; wording needs your approval | The map export uses https. The privacy notice now covers map services, map tiles and how long attempt counts are kept. | `lib.js`, `privacy.html` | lib S09 (map export only) | High on the facts; not legal advice |
| S10 | Medium | Part fixed; owner decision | Every live-sharing reply carries security headers. | `netlify/functions/incident.mjs` | firestore-store S04, S10 | High |
| S11 | Low | Part fixed; owner decision | The hourly cap on starting incidents holds across server copies, and the counts are cleared. | `netlify/lib/incident-core.js` | incident-core S11 | High |
| S12 | Low | Part fixed; owner decision | After Sign out, a reload no longer signs the commander screen back in on that tab. | `commander.js` | e2e F13, S12 | High |
| S13 | Low | Fixed | A transfer that unpacks to more than 32 MB is refused. Device codes may only hold letters, digits, - and _. | `lib.js`, `netlify/lib/incident-core.js` | lib S13, incident-core S13 | High |

## Decisions for you

1. **S02: may any joined phone change or void another phone's casualty, move the clearing station or replace the METHANE report?** This is deliberate now, and an existing test expects it. Limiting it would stop colleagues correcting each other's records.
2. **S03: should the triagers' PIN show every casualty and position?** A narrower view would change how teams use the commander screen.
3. **S04: should live sharing stop when no Firestore settings are present at all?** It still uses Netlify Blobs then, as documented. I suggest stopping unless a setting such as `ALLOW_BLOBS_FALLBACK=1` is present, but test deploys may rely on the current behaviour.
4. **S08: should the server enforce the P1 Hold and clinician-only rules?** At present only the app does. This is a clinical and product rule, so I left it.
5. **S10: remove the `X-Incident-Store` header?** The README uses it to check where data is held. Removing `'unsafe-inline'` would need a large rewrite of `index.html`. Narrower camera, microphone and location permissions on pages that do not need them are optional.
6. **S11: set `RATE_LIMIT_SALT` in Netlify if it is not set.** Addresses are hashed without a salt until then. I could not see whether it is set. I also left the reply for ended incidents ahead of the attempt limit, because swapping them could hold up real phones that share one address, and left the older all-at-once read for older apps.
7. **S12: keep PINs on the phone?** They are needed to reconnect without typing them again. Clearing the phone's device keys as well would stop it rejoining the same incident under its own code.

## Tests and build

Final run on the finished code, 26 December 2026:

| Check | Before the fixes | After the fixes |
|---|---|---|
| `tests/lib.test.js` | 164 passed | 173 passed, 0 failed |
| `tests/incident-core.test.js` | 79 passed | 83 passed, 0 failed |
| `tests/firestore-store.test.js` | 7 and 79 passed | 8 and 83 passed, 0 failed |
| `tests/load.test.js` | Passed | Passed |
| `tests/syntax-compat.js` (older iPhones) | Passed | Passed |
| Inline script check from the GitHub workflow | Not run | Passed |
| `tests/e2e.js` (browser) | 144 passed | 153 passed, 0 failed |

- **New tests:** all 23 new tests were also run on the original code, and each one failed there.
- **Existing tests:** one in `tests/incident-core.test.js` was updated to send the commander's access key, as the app does (S02).
- **Build:** the site has no build step (`netlify.toml` only prints "no build step"), so there was nothing to build.
- **Browser used:** the installed Google Chrome, because the browser version pinned by the project was not on this machine.

## Not checked

- Live services, live Firestore rules and permissions, and Netlify settings.
- Real phones, cameras and iPhone Safari. Browser tests ran in desktop Chrome with simulated phones.
- The Android build, which runs only in GitHub Actions. Nothing in `android/` was changed.
- No file named WMCARE was found in this folder, and none was touched.
