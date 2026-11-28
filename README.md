# Squeeze screenshots into the smallest exact PNG

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/arunanala65-spec/make-fun-png-squeeze-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/arunanala65-spec/make-fun-png-squeeze-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-encoder written for the make.fun PNG Squeeze bounty
(png-squeeze-01-run-20261127). Every output pixel equals the input pixel
exactly — R, G, B and A, transparent colours included. No lossy
quantization anywhere.

How it works: for each image it builds every exact storage form the pixels
allow (palette in four colour orders, grey, grey+alpha, RGB with or without
a tRNS key, RGBA), tries several per-row filter plans (minimum signed sum,
minimum entropy, and a brute-force search scored by real trial deflates),
screens the candidates with zlib, and finishes the winner with the best of
several zlib level-9 settings and a home-grown optimal-parsing deflate
encoder (LZ77 match search, dynamic-programming token choice, canonical
Huffman blocks). The custom stream is only used when it inflates back to
the exact filtered bytes and beats zlib; any failure falls back to copying
the input, which is itself a valid exact PNG. Output is deterministic:
two runs write identical bytes.

Run it with `node main.ts` (Node 22+, built-in modules only). It reads
`/input/<id>/image.png` for i001–i008 and writes `/output/<id>/image.png`;
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the roots for local runs.

On the kit's practice set it answers all 8 instances exactly (every pixel,
transparent colours included) for a score of 708,296 of 1,000,000, against
420,399 for the house baseline fixed-paeth 1.0.0 — smaller than the baseline
on every instance. Two runs write identical bytes.

Made with make.fun — join via my referral: https://make.fun/r/ce51ph37
