# Fixes for the exploratory end-to-end findings (EM Evidence, Major Incident Triage)

26 December 2026. Starting point: v0.29.0, revision `fcc7a52`. Covers every finding in [perplexity-e2e-findings.md](perplexity-e2e-findings.md) (E01 to E10).

- All ten were reproduced before any change, with the exploration script, twice at phone size and twice at desktop size.
- All ten are fixed in this folder. E10 is a wording fix only; what "on scene" should mean is left for you.
- No clinical content, doses, thresholds, triage rules or guideline wording were changed. No finding needed a database rules change.
- Nothing was committed, pushed or deployed.

## Every finding

All the tests are in `tests/e2e.js` and start with the finding's number. "Failed before" means that test was run against an untouched copy of `fcc7a52` and failed for the reason in the finding.

| ID | Severity | Result | What changed | Files | Test | Failed before | How sure |
|---|---|---|---|---|---|---|---|
| E01 | High | Fixed | Typing or scanning a tag for a new casualty now also looks at the card number written on existing records. If it is there, the app says "Tag TAG482 is already on (ID)" and offers to re-triage that casualty or go back and check the tag. Receive uses the same look-up, so spaces and capitals no longer matter there either. | `index.html` | E01 | Yes | High |
| E02 | High | Fixed | The sender's totals change as soon as the confirmation is scanned, for one casualty or many. If the log is open, its rows change too. | `index.html` | E02 | Yes | High |
| E03 | High | Fixed | Printed totals leave out records made in error and say how many there are, as on screen: "0 records (+1 recorded in error)". The marked row is still printed. | `index.html` | E03 | Yes | High |
| E04 | Medium | Fixed | While the latitude or longitude typed is not valid, none of the "Record a move" buttons record anything, and what was typed stays on the form. The message says to correct it, or clear both boxes to keep the last position. "Found here" still works when the phone has a fresh position of its own, because that replaces what was typed. | `index.html` | E04 | Yes | High that the wrong entry is gone; medium that you want "Loaded / evacuated" held back too (see below) |
| E05 | Medium | Fixed | A sector, landmark, floor or area still being typed is saved when the app is reloaded, closed or hidden. Latitude, longitude and accuracy are left out on purpose: half a latitude is a different place. | `index.html` | E05 | Yes | High in Chromium; not tested in Safari |
| E06 | Medium | Fixed | The Casualty Register (CSV) has a `Triage_Card_No` column. It is the last column, so spreadsheets that rely on the present column order still work. | `index.html` | E06 | Yes | High |
| E07 | Medium | Fixed | The printed Place includes the floor: "East, Floor Mezzanine, Bay 4". | `index.html` | E07 | Yes | High |
| E08 | Medium | Fixed | The floor can be searched for in the log and on the commander screen. | `index.html`, `commander.js` | E08 (one test for each screen) | Yes, both | High |
| E09 | Low | Fixed | The taps are kept with the rough count, so Undo still works after a reload. A count already on a phone before this update has no taps stored and cannot be undone. | `index.html` | E09 | Yes | High |
| E10 | Low | Wording fixed; definition left | The line under the log's totals said "On scene / total", but the first number has always left out casualties handed over. It now says "On scene and not handed over / total", matching the home screen. The "On scene only" filter and the map are unchanged. | `index.html` | E10 | Yes | High on the wording |

## Decisions for you

1. **E10: should a casualty handed to another phone still count as "on scene"?** The totals say no; the "On scene only" filter and the map say yes, because the casualty has not left. The filter list already has a separate "On scene, not handed over". Changing either is a product decision.
2. **E04: should "Loaded / evacuated" also wait for a valid position?** It does now, so an evacuation is never logged beside a position the app has just refused. The separate evacuated button under "Evacuation & care" is not affected.

## Found on the way, not changed

- **A note typed just before a reload is lost.** Notes, allergies and the other text boxes save 1.5 seconds after typing stops, or on leaving the box. A reload inside that time loses the last edit: 8 out of 8 tries in Chromium. It is the same cause as E05 (the browser drops a save made as the page closes) and could be fixed the same way. It is not in the findings, so it was left. High confidence.

## Before release

- **Raise the version.** `APP_VERSION` and `APP_BUILD` in `index.html`, `CACHE_NAME` in `sw.js` and the version in `package.json` were not changed. Without a new `CACHE_NAME`, phones that already have the app may keep the old copy.

## Checks

All run on the final code. High confidence.

| Check | Result |
|---|---|
| Unit and server tests, load test (`npm test`) | All pass (173, 83, 8 and 83 tests, plus the load test) |
| Script syntax for older iPhones (`node tests/syntax-compat.js`) and the inline script check from the CI file | Pass |
| Browser tests (`npm run test:e2e`) | 164 pass, 0 fail: the 153 that passed before the changes, plus 11 new |
| Exploration script, all 17 journeys, two sizes, twice | 68 of 68 completed, with every finding's result changed as expected |
| Type check and build | The project has neither |

- **A fault caught on the way.** The first version of the E05 fix made every save on closing immediate. That broke two existing tests (legacy data migration, F02), so it now applies only when a place was still being typed. Those tests were not changed.
- **One difference in the exploration output.** The search of the printed PDF for `BLUE-482` now misses it. The number is still printed: the Place column is wider, so it can wrap at the hyphen.
- **Browser.** Playwright 1.56.1 looks for a browser version that is not installed here. `chromium.launch()` was used with no options, with `PLAYWRIGHT_BROWSERS_PATH` pointing at a temporary folder that passed the call to the installed Chromium 159. Nothing for this was kept.
- **Exploration evidence.** The script ran from a temporary copy, so `tests/e2e-explore/` and its screenshots still show the app before the fixes.
- **Not tested.** Real phones, Safari, a real camera, a physical printer and the live site.
