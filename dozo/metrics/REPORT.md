# Code measurement (`make olcum`)

Written by `dozo/metrics/report.mjs` at commit 2872aa6dc; do not edit. Target: both fork scores >= 90.

| Set | Quality | Readability |
| --- | --- | --- |
| fork (dozo/ and dozo-* files) | 94.2 | 97.4 |
| whole repository | 90.3 | 96.0 |

Fork: every file dozo/NOTICE lists as a Dozo file. Whole repository: every file git lists. Code files are
TypeScript and JavaScript outside the directories biome.jsonc leaves out; source files are code files that are
not tests (`*.test.*`, `*.spec.*`, `*.test-support.*`).

## How the scores are computed

Each sub-measure is turned into 0-100 as the table says. A composite is the weighted mean of its group:
`quality = sum(weight x score) / sum(weight)` over the quality rows, the same for readability. A
sub-measure with nothing in scope (score n/a) drops out and the remaining weights are used. Thresholds
are the tools' own defaults or a published rating, never tuned to this repository. The last line of
`make olcum` shows the fork composites rounded down.

| Sub-measure | Group | Weight | Tool | 0-100 | Threshold (source) |
| --- | --- | --- | --- | --- | --- |
| types | quality | 25 | tsrs (each package's `check` tsconfig, branded tree) | share of type-checked files with no type error | 0 errors: the type checker's own pass/fail |
| lint | quality | 15 | Biome, the repository's biome.jsonc | share of code files with no lint error or warning | the rules and severities biome.jsonc sets |
| tests | quality | 20 | Vitest and node --test | passed / (passed + failed); skipped tests are reported, not scored | every test passes |
| lineCoverage | quality | 10 | V8 coverage (Vitest, node --test) | covered lines / lines, in percent | the percentage itself |
| branchCoverage | quality | 10 | V8 coverage (Vitest, node --test) | covered branches / branches, in percent | the percentage itself |
| security | quality | 10 | pnpm audit (whole lockfile; same value for both sets) | rating A-E by the worst advisory, scored 100/75/50/25/0 | SonarQube security rating: A none, B low, C moderate, D high, E critical |
| shell | quality | 5 | shellcheck 0.11 | share of *.sh files with no finding | shellcheck's default severity (style and up) |
| checks | quality | 5 | `pnpm checks` (scripts/checks; same value for both sets) | passed / (passed + failed) | every check passes |
| complexity | readability | 30 | eslint-plugin-sonarjs cognitive-complexity | share of functions with cognitive complexity <= 15 | 15: the rule's default (SonarSource) |
| functionLength | readability | 15 | ESLint max-lines-per-function | share of functions of <= 50 lines | 50: the rule's default |
| fileLength | readability | 10 | ESLint max-lines | share of source files of <= 300 lines | 300: the rule's default |
| duplication | readability | 20 | jscpd (min 50 tokens, 5 lines: its defaults) | duplicated lines / lines of source, rated A-E and scored 100/75/50/25/0 | SonarQube duplication rating: A < 3 %, B < 5, C < 10, D < 20, E from 20 |
| deadCode | readability | 10 | knip (unused files, exports, types, members) | share of source files with no knip finding | knip's defaults plus the entry points it cannot see (dozo/metrics/knip.config.mjs) |
| format | readability | 15 | Biome formatter and import sorting | share of code files Biome would not rewrite | the repository's biome.jsonc |

## Baseline values

| Sub-measure | Fork | Fork raw | All | All raw |
| --- | --- | --- | --- | --- |
| types | 100.0 | files 1329, dirty 0, findings 0 | 99.9 | files 6855, dirty 7, findings 9 |
| lint | 98.3 | files 1499, dirty 25, findings 62 | 99.4 | files 7017, dirty 41, findings 100 |
| tests | 100.0 | passed 8524, failed 0, skipped 481 | 99.9 | passed 42589, failed 35, skipped 2225 |
| lineCoverage | 98.7 | covered 25960, total 26309 | 84.0 | covered 135771, total 161642 |
| branchCoverage | 97.0 | covered 17521, total 18065 | 78.8 | covered 116359, total 147671 |
| security | 50.0 | info 0, low 2, moderate 6, high 0, critical 0, rating C | 50.0 | info 0, low 2, moderate 6, high 0, critical 0, rating C |
| shell | 100.0 | files 57, dirty 0, findings 0 | 85.6 | files 118, dirty 17, findings 41 |
| checks | 96.7 | passed 175, failed 6, skipped 0 | 96.7 | passed 175, failed 6, skipped 0 |
| complexity | 99.1 | functions 7611, over 70, max 72 | 98.0 | functions 47101, over 937, max 386 |
| functionLength | 96.7 | functions 7611, over 249, max 482 | 95.0 | functions 47101, over 2367, max 1435 |
| fileLength | 89.8 | files 716, dirty 73, findings 34281 | 83.8 | files 3787, dirty 614, findings 349479 |
| duplication | 100.0 | lines 93451, duplicated 1186, percent 1.27, rating A | 100.0 | lines 655580, duplicated 8479, percent 1.29, rating A |
| deadCode | 92.2 | files 716, dirty 56, findings 74 | 89.5 | files 3787, dirty 399, findings 545 |
| format | 99.9 | files 1499, dirty 1, findings 1 | 100.0 | files 7017, dirty 3, findings 3 |

Cognitive complexity per function (functions in each bucket):

| Set | 0 | 1-5 | 6-10 | 11-15 | 16-25 | >25 |
| --- | --- | --- | --- | --- | --- | --- |
| fork | 4565 | 2592 | 301 | 83 | 44 | 26 |
| all | 26540 | 16786 | 2077 | 761 | 516 | 421 |

Tracked, not scored: web startup bundle 834 kB of its 880 kB budget (scripts/checks/bundle-size.mjs).

## Fork sub-measures under 90: the five jobs worth the most

Points are the sub-measure's own gain from fixing that one item; its weight carries it into the composite.

### security (50.0)

- ajv (moderate): +4.2
- yaml (moderate): +4.2
- uuid (moderate): +4.2
- ts-deepmerge (moderate): +4.2
- glob (moderate): +4.2

### fileLength (89.8)

- packages/testkit/src/dozo-isolation-exemptions.ts (998): +0.1
- dozo/brand/lib.mjs (984): +0.1
- packages/auth/src/dozo-hosted-login.ts (813): +0.1
- packages/core/src/dozo-relay-host.ts (792): +0.1
- packages/core/src/dozo-teach-playbook.ts (759): +0.1

## Known limits

- Upstream's tests run on the unbranded tree, the fork's dozo-* tests on the branded one (as `gate.sh unit`); a fork test's unbranded result is dropped.
- Tests that need Postgres, a desktop or a network service skip themselves here as they do in upstream's unit job; they count as skipped.
- Coverage of dozo/ scripts counts only the modules a dozo/ test loads (Node's coverage lists no others). Upstream's coverage counts every source file next to its tests, loaded or not.
- The type checker does not see dozo/e2e (Playwright compiles it); `make e2e` does.
- knip runs on the unbranded tree. dozo/metrics/knip.config.mjs adds the entry points it cannot see: dozo/ scripts started from a shell script or an HTML page, and the files a brand rule requires (imported only in the branded tree). knip does not report the unused exports of an entry file, so those of a brand-required file are not counted.
- `pnpm audit` and `pnpm checks` cover the whole repository: both sets get the same value.
