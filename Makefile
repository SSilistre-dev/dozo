# Dozo fork gates. Upstream has no root Makefile; this file is ours. Targets and what they run:
# dozo/docker/README.md. Every target exits 0 on success and 2 on failure.
# Staging overlays the uncommitted and untracked working tree on HEAD (override: DOZO_STAGE_WORKTREE=).
# So a local `make qa` can pass where CI, which stages HEAD only, fails: commit before trusting it.
# olc: fast gate. qa: full gate, re-stages. stage: stage only. up: stage, brand, build, up (re-stages
# every time). down: stop the stack, keeps volumes (no --volumes here; call build.sh down --volumes).
export DOZO_STAGE_WORKTREE ?= 1
.PHONY: olc qa up down stage
olc:
	@dozo/docker/gate.sh olc
qa:
	@dozo/docker/gate.sh qa
stage:
	@dozo/docker/build.sh stage
up:
	@dozo/docker/build.sh all
down:
	@dozo/docker/build.sh down
.PHONY: e2e
# Dozo's own end-to-end suite against the running stack (make up first). Exit 0 pass, 2 failure.
# Not part of qa. See dozo/e2e/README.md.
e2e:
	@dozo/e2e/run.sh
.PHONY: canli
# The safe live smoke run: CANLI_URL=https://... make canli (no default). The owner's standing,
# pre-verified trial account (file outside the repo, DOZO_CANLI_ACCOUNT_FILE, default
# $HOME/.config/dozo/canli-hesap.json; never deleted; without it the account steps are skipped),
# read-only steps. Last line CANLI: PASS|FAIL (n senaryo); exit 0 or 2.
# Report in dozo/.stage/canli/. See dozo/e2e/README.md.
canli:
	@dozo/e2e/canli.sh
.PHONY: token-kiyas
# Offline token benchmark against a fake model; rewrites dozo/metrics/token-baseline.json and ends
# with a TOKEN: line. Optional DOZO_TOKEN_PRICING=<file>. See dozo/metrics/token-kiyas.sh.
token-kiyas:
	@dozo/metrics/token-kiyas.sh
.PHONY: olcum
# Code measurement: writes dozo/metrics/baseline.json and REPORT.md (dozo/metrics/README.md). Not part
# of olc or qa. `make olcum OLCUM_FLAGS=--gate` exits 2 when a fork score fell.
olcum:
	@dozo/metrics/olcum.sh $(OLCUM_FLAGS)
.PHONY: hiz
# Speed measurement through a real browser (Lighthouse and RPC timings); read-only. Overrides:
# HIZ_SITE_URL, HIZ_APP_URL, HIZ_RUNS. Report in dozo/.stage/hiz/<timestamp>/. Last line HIZ: OK|FAIL
# (...); exit 0 or 2. See dozo/metrics/hiz/README.md.
hiz:
	@dozo/metrics/hiz/run.sh
.PHONY: hiz-masaustu
# Cold start of the latest Linux desktop release (AppImage) under Xvfb in Docker: time to window,
# time to painted content, idle RSS and CPU. Last line HIZ-MASAUSTU: OK|FAIL (...); exit 0 or 2.
# See dozo/metrics/hiz/desktop/README.md.
hiz-masaustu:
	@dozo/metrics/hiz/desktop/run.sh
