# make-fun-png-squeeze-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/arunanala65-spec/make-fun-png-squeeze-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/arunanala65-spec/make-fun-png-squeeze-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Squeezes each 1280×720 screenshot into the smallest exact PNG: it picks the cheapest lossless form (palette, grey, grey+alpha, RGB with a transparency key, or RGBA), screens fixed and adaptive row filters, refines the winner with a brute-force per-row filter search, and keeps the smallest level-9 zlib stream. Reads `/input/<id>/image.png`, writes `/output/<id>/image.png`.

On the kit's practice set it answers all 8 instances exactly (every pixel, transparent colours included) for a score of 705,228 of 1,000,000, against 420,399 for the house baseline fixed-paeth 1.0.0 — smaller than the baseline on every instance (0.50×–0.99× its bytes) and smaller than the scale compressor on every instance too (0.89×–0.99×). Two runs write identical bytes. Local grade (`grade-local --driver process`, entry size 22,812 bytes) reproduces the same score byte for byte.

Referral: https://make.fun/r/ce51ph37

## Run it

```sh
node main.ts
```

Local practice run:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ce51ph37&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
