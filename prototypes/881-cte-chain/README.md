PROTOTYPE for issue #881 — throwaway, never merge

Question: does a SQL "stage pipeline" (each stage = one CTE: `WITH s1 AS (...), s2 AS (...) SELECT * FROM sN`) hold up on a real PostgreSQL?

Run (needs Node >= 24; first `npm install` in this folder only, ~640 MB unpacked PG binaries, ~250 MB download):

    cd prototypes/881-cte-chain
    npm install
    node run.mjs            # both PG 15 and the latest major (19.0)
    node run.mjs 15         # PG 15.20 only
    node run.mjs latest     # PG 19.0 only

It starts an embedded-postgres server per version (ports 54881/54882, data dirs `data-*`, gitignored, deleted at the end), creates the scratch database `prototype_881_wipe_me`, seeds it (150k orders), runs checks 1-9 and prints PASS/FAIL/INFO with evidence. Captured runs: `output-15.txt`, `output-latest.txt`. Verdicts and recommendations: `FINDINGS.md`.

Files: `compile.mjs` (stage -> CTE compiler, span blame, protocol-level describe), `run.mjs` (seed + checks).
