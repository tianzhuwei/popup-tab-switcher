# Offline ranking evaluation

E1 evaluates an explicitly selected C3 diagnostics export on this computer. It does not open Chrome, search for exports, read extension storage, call a model, or change ranking policy.

```sh
npm run evaluate:ranking -- --input /absolute/export.jsonl
npm run evaluate:ranking -- --input /absolute/export.jsonl --output /absolute/report.json --markdown /absolute/report.md
```

Input accepts one diagnostic JSON package (including pretty-printed JSON), or JSONL with one package per nonblank line. Both sharing and explicit full-local exports are supported. The limit is 50 MB (50,000,000 bytes) and 5,000 records **before deduplication**. JSON arrays and arbitrary record formats are not supported. Invalid JSONL reports the physical line number and a generic error code, without echoing input content.

Use **one export per run**. Sharing pseudonyms are salted per export; combining different exports cannot reliably identify duplicate decisions. Mixed sharing cohorts or modes are rejected. Consolidation across full-local exports should be done separately only when identity/version compatibility is understood.

All paths must be absolute. JSON goes to stdout unless `--output` is supplied. `--markdown` adds a human-readable report. Both reports contain aggregates, not page titles, domains, URLs, or record identifiers. Existing outputs require `--force`; the input can never be an output, including through a hard link or symbolic link. Output symbolic links are refused. Output directories must already exist. Errors return a nonzero exit code. Duplicate flags, missing values, positional arguments, and unknown flags are rejected.

Compare paired actual/MRU Top 1, Top 3, and MRR because those rows use the same confirmed ordinary-target decisions and the same ordinary rows. Protected targets are excluded from ordinary rank metrics. Model comparisons use the exact prediction referenced by the confirmation presentation, with evidence that it was ready before both that presentation and the choice; other linked predictions do not substitute for it. Inspect model-pool recall and its denominator before interpreting conditional model ranks.

The report also includes protected-target shares, actual presentation prediction availability, unknown/exclusion counts, interaction summaries, and recorded elapsed-time/input-token distributions over unique inferences. Conflicting inference records are counted separately and excluded from those distributions. Percentiles use nearest rank. These summaries do not establish provider latency or monetary cost. JSON includes UTC day, version, and provider breakdowns; provider groups use the confirmation presentation's provider, or `none`/`unknown` where applicable.

These are observational diagnostics, not an unbiased accuracy estimate or proof of a causal improvement. Small samples are unstable, and E1 sets no accuracy target. Missing evidence remains unknown rather than zero; a rendered-list receipt does not prove that a row was visible. Synthetic checks validate calculations and file handling, not live Chrome behavior.
