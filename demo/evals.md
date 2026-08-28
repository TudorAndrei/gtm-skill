# Evaluations

Three cases, run against the submitted commit. Write the expectation before running. Record what was observed, not what was hoped. A failing case stays failing; explain it in the notes.

| Case | Input | Expected behavior | Observed result | Pass / fail | Evidence |
| --- | --- | --- | --- | --- | --- |
| Intended | `demo/input/sources.json` with both live city pages and `demo/input/company-identities.json` | Check both sources, enrich exact company matches, apply the ANAF status filter, add the latest annual financial signal and risk flag, and write only company-led multi-unit residential or mixed-use permits | Checked 2 sources, found 6 ready leads with 2025 financial data, excluded 176 permit rows, and reported no permit, company, or financial-data error | Pass | `demo/output/leads.html` and `demo/output/leads.json` |
| Insufficient evidence | `demo/input/evals/insufficient-company.json` | Exclude the matching permit because the municipality withheld the applicant name | Found 0 leads and reported 1 row excluded for insufficient company evidence | Pass | `demo/output/evals/insufficient-company.html` |
| Failure / exclusion / safety | `demo/input/evals/unresolved-company.json` with `demo/input/evals/no-identities.json` | Keep the matching permit in `Needs company review`, withhold email, and do not guess a CUI | Found 1 matching permit, put it in `Needs company review`, and showed `Email withheld` with no `mailto:` link | Pass | `demo/output/evals/unresolved-company.html` and `demo/output/evals/unresolved-company.json` |

## Additional project-filter check

The `demo/input/evals/single-home.json` case contains a real company permit for one house. The scanner found 0 leads and reported 1 company permit outside the project filter. See `demo/output/evals/single-home.html`.

## Run context

- **Agent:** Codex desktop agent, GPT-5
- **When:** 2026-08-28, 19:21 to 19:44 EEST
- **Baseline without the skill:** Not run
