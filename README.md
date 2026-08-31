# Signal Obscura

Signal Obscura is a Romanian-first Codex skill for the awkward list that has the companies you care about and almost nothing else.

Give `$signal-obscura` a CSV, spreadsheet, JSON file, pasted list, PDF, or public web page containing company/economic-operator names. It resolves Romanian legal names to CUIs, verifies them through ONRC/ANAF, enriches official and web facts, discovers public B2B contacts, and returns the original rows plus an audit trail for every populated value.

```text
$signal-obscura Enrich the companies in distributors.csv.
```

```text
$signal-obscura This obscure regulator page lists liquor distributors. Preserve its rows, add the standard company profile, and write the results locally: https://example.gov/distributors
```

The common case needs only an input. A custom request can name fields, jurisdiction hints, a row limit, or an output directory.

## Default result

Without a custom field list, the skill attempts a Standard Romanian Company Profile:

- legal name, CUI, ONRC number, legal form/status, registration date, and registered location;
- VAT, RO e-Factura, and CAEN facts from official Romanian sources;
- official website/domain, description, and contact page;
- public role and named-work emails, business phones, and named professional contacts with titles;
- latest supported revenue, signed net result, reporting year/currency, and average employee count.

It writes two local artifacts:

- `enriched.csv` — every safe original row in the same order, with enrichment columns appended;
- `enriched.evidence.json` — resolution decisions, field-level sources, observation dates, conflicts, limitations, and run coverage.

“Fully enriched” means every requested field was attempted and its coverage is reported. It does not mean that missing facts are guessed.

## Matching model

The skill keeps five explicit outcomes: `confirmed`, `probable`, `ambiguous`, `unresolved`, and `not-organization`. A name-only match does not become confirmed merely because one search result looks plausible.

Legal-entity resolution is separate from website and brand resolution. The preferred automated path is ONRC open data for name-to-CUI candidates, ANAF v9 for live CUI verification, and the company's legal notice or an equivalent source for its website relationship. Each populated fact carries its own evidence and retrieval time.

Public professional contact discovery is part of the product: named people in business roles, work email addresses, business phones, professional profiles, role inboxes, and business addresses are allowed with literal provenance. Credentials, CNPs, birth dates, home/private contacts, and similarly sensitive data remain out of scope. The skill never sends outreach and stops at local reviewable files.

## Skill files

- Current entry skill: [`.agents/skills/signal-obscura/SKILL.md`](.agents/skills/signal-obscura/SKILL.md)
- Output contract: [`.agents/skills/signal-obscura/references/data-contract.md`](.agents/skills/signal-obscura/references/data-contract.md)
- Source extraction: [`.agents/skills/signal-obscura/references/source-handling.md`](.agents/skills/signal-obscura/references/source-handling.md)
- Identity and evidence: [`.agents/skills/signal-obscura/references/identity-and-evidence.md`](.agents/skills/signal-obscura/references/identity-and-evidence.md)
- Romanian name-to-CUI, ONRC, and ANAF guide: [`.agents/skills/signal-obscura/references/romania-company-enrichment.md`](.agents/skills/signal-obscura/references/romania-company-enrichment.md)
- Firecrawl/TinyFish website and contact guide: [`.agents/skills/signal-obscura/references/web-research-and-contacts.md`](.agents/skills/signal-obscura/references/web-research-and-contacts.md)

The dependency-free helpers under `.agents/skills/signal-obscura/scripts/` normalize common sparse datasets and validate/export evidence-backed results. Run either script with `--help` for its current interface. Run `node --test tests/signal-obscura-scripts.test.mjs` for the offline regression suite.

## Examples

`examples/input/` contains two deliberately different shapes:

- a permit-derived CSV with company names and source context;
- a small public excerpt of ANCOM's HTML list of authorized postal providers.

These are used to verify that the enrichment model is not tied to construction permits.

## Hackathon origin

This repository began as `property-permit-leads`, an entry that shared second place at the Build with Codex GTM Skillathon in București on 28 August 2026. That version scanned Romanian municipal construction permits for Stock.estate, verified companies through ANAF, and produced a financing-lead report.

The submitted skill, source registry, genuine outputs, evaluations, run sheet, and submission manifest remain under `.agents/skills/property-permit-leads/`, `demo/`, `DEMO.md`, and `submission.json`. They are preserved as the working proof and as one source-specific predecessor of the general skill.

## Licence

MIT. See [`LICENSE`](LICENSE).
