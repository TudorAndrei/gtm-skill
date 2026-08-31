# Data contract

Produce a matched pair of UTF-8 artifacts in the same directory:

- `enriched.csv` for ordinary review and downstream import;
- `enriched.evidence.json` for identity decisions, provenance, timestamps, conflicts, and limitations.

The CSV is the convenient view. The JSON is the audit record. They must describe the same rows and logical values after applying documented sensitive-data redactions and CSV serialization transforms.

## Fields to enrich

When the user names fields, form the effective field list as `legal_name` followed by the user's fields in their order, without duplicates. Store this effective list in JSON `request.fields` and emit every field in both outputs. Public professional B2B contact fields are allowed. Decline credentials, CNP/government identifiers, birth dates, home/private contacts, health data, and similarly sensitive personal fields.

When no field list is supplied, use this Standard Romanian Company Profile:

| Field | Meaning |
| --- | --- |
| `legal_name` | Current registered legal name, preserving authoritative spelling and diacritics. |
| `cui` | Romanian CUI as a digit string without `RO`; retain the original source spelling in provenance. |
| `registration_number` | ONRC registration number exactly as reported; keep traditional and newer compact formats opaque. |
| `jurisdiction` | `RO` for the Romanian registration jurisdiction unless authoritative evidence establishes otherwise. |
| `entity_type` | Legal form reported by ONRC/ANAF or another authoritative source. |
| `entity_status` | Status and wording supported by the registry, with its date context. Do not turn it into a broader risk judgment. |
| `registration_date` | Official registration date as `YYYY-MM-DD`. |
| `vat_status` | Boolean ANAF VAT-registration state at the lookup date. |
| `e_factura_status` | Boolean RO e-Factura registry state at the lookup date. |
| `caen_code` | Four-digit primary CAEN code as a string. |
| `caen_name` | Official description corresponding to the supported CAEN code/version. |
| `registered_address` | Public registered/social-seat business address. Label a fiscal domicile separately rather than silently substituting it. |
| `registered_city` | City/locality from the supported registered/social-seat address. |
| `registered_county` | County from the supported registered/social-seat address. |
| `official_website` | Canonical organization homepage supported as official. |
| `official_domain` | Lowercase registrable domain derived from the supported official website; mark it as derived. |
| `description` | Short factual paraphrase of what the organization does. Do not copy marketing prose. |
| `public_emails` | One address or array of work/role addresses literally observed on a verified official or authoritative public page. Named work mailboxes are allowed. |
| `public_phones` | One number or array of public business phone numbers literally observed in supporting evidence. |
| `contact_page` | Verified absolute URL of the most useful public contact page. |
| `key_contacts` | Array of public professional contact objects with `name` plus role/title/department and optional observed work email, business phone, profile/source URL. |
| `latest_revenue` | Latest supported company revenue as a plain numeric amount in the stated currency; not GMV, funding, or group revenue unless that is the resolved entity. |
| `latest_net_profit` | Signed net result for the same entity/year/currency; represent a reported net loss as a negative numeric string. |
| `latest_revenue_year` | Shared fiscal/calendar reporting year for the latest financial and employee facts. The field name is retained for compatibility. |
| `latest_revenue_currency` | ISO 4217 currency code corresponding to the reported revenue/net result. |
| `employee_count` | Non-negative integer for the average employee count from the same supported reporting period. |

## `enriched.csv`

Keep all source columns first and in their original order, including public business contacts and business addresses. Preserve row count, order, and duplicates, subject to the sensitive-data and CSV-safety rules below. Append:

1. `signal_row_id` — stable run-local ID such as `row-000001`;
2. `signal_resolution` — one of `confirmed`, `probable`, `ambiguous`, `unresolved`, or `not-organization`;
3. `signal_resolution_note` — short human-readable reason;
4. one `enriched_<field>` column per requested/default field, in the requested order.

Always append `enriched_legal_name` so reviewers can see which entity was selected. It appears once because `legal_name` is always in the effective field list.

Never deduplicate, sort, merge, or discard original rows. Research duplicate entities once if useful, but emit every occurrence. The output data-row count must equal the extracted input-row count. Leave unavailable or inapplicable enrichment cells empty; explain why in the JSON rather than inserting `N/A`, `unknown`, or a guess.

Preserve public professional names/roles, work emails, business phones, professional profiles, and registered/business addresses. Replace obvious credentials, CNP/government identifiers, birth dates, home/private contacts, and similarly sensitive source cells with `[redacted-sensitive-data]`; record column/path, row ID, and reason—not the original value—in `run.redactions`. If a row is a bare natural person with no supported registered-business capacity, preserve its position but replace identifying source cells with `[redacted-natural-person]`, set `not-organization`, and omit `input_name` from the JSON. PFA/II/IF rows are registered economic operators when official context supports that status and must not be rejected merely because their legal name contains a person's name.

Neutralize CSV formula injection in every original and appended cell. After leading whitespace, if a value begins with `=`, `+`, `-`, or `@`, prefix the serialized CSV value with an apostrophe and record the row ID, column, and `prefix_apostrophe` transform in `run.csv_sanitized_cells`. The JSON retains the safe logical business value; equality checks remove only the explicitly recorded serialization prefix. Do not retain a logical value when sensitive-data redaction applies.

If an appended header collides with an original header, suffix only the appended header with `__signal` and record the actual column name in the JSON `csv_columns` map. Use valid RFC 4180 quoting and UTF-8 encoding.

## `enriched.evidence.json`

Use this shape. Add optional keys when helpful, but do not remove the required semantics.

```json
{
  "schema_version": "1.0",
  "generated_at": "2026-08-30T12:34:56Z",
  "input": {
    "type": "file|paste|url",
    "reference": "path, conversation description, or URL",
    "retrieved_at": "2026-08-30T12:00:00Z",
    "list_locator": "sheet/table/list/page locator",
    "company_name_field": "source column or list item",
    "row_count": 1
  },
  "request": {
    "profile": "standard|custom",
    "fields": ["legal_name", "official_domain"]
  },
  "csv_columns": {
    "legal_name": "enriched_legal_name",
    "official_domain": "enriched_official_domain"
  },
  "rows": [
    {
      "row_id": "row-000001",
      "source_position": 1,
      "input_name": "Example Legal Name Ltd",
      "source_record": {
        "locator": "table 1, row 1",
        "context": {
          "list_claim": "Listed in the source category as published",
          "as_of": null
        },
        "provenance": [
          {
            "url": "https://source.example/company-list",
            "source_type": "input_source",
            "publisher": "Example publisher",
            "title": "Example company list",
            "locator": "table 1, row 1",
            "observed_value": "Example Legal Name Ltd",
            "relationship": "supports",
            "retrieved_at": "2026-08-30T12:00:00Z"
          }
        ]
      },
      "resolution": {
        "state": "confirmed",
        "resolved_legal_name": "Example Legal Name Ltd",
        "jurisdiction": "GB",
        "registration_id": "01234567",
        "rationale": "Unique authoritative registry match supported by the source context.",
        "provenance": [
          {
            "url": "https://registry.example/record/01234567",
            "source_type": "official_registry",
            "publisher": "Example registry",
            "title": "Company record",
            "locator": "Company identity",
            "observed_value": "Example Legal Name Ltd — 01234567",
            "relationship": "supports",
            "retrieved_at": "2026-08-30T12:08:00Z"
          }
        ],
        "candidates": []
      },
      "fields": {
        "legal_name": {
          "value": "Example Legal Name Ltd",
          "status": "supported",
          "as_of": null,
          "retrieved_at": "2026-08-30T12:08:00Z",
          "provenance": [
            {
              "url": "https://registry.example/record/01234567",
              "source_type": "official_registry",
              "publisher": "Example registry",
              "title": "Company record",
              "locator": "Company identity",
              "observed_value": "Example Legal Name Ltd",
              "relationship": "supports",
              "retrieved_at": "2026-08-30T12:08:00Z"
            }
          ],
          "note": null
        },
        "official_domain": {
          "value": "example.com",
          "status": "derived",
          "as_of": null,
          "retrieved_at": "2026-08-30T12:10:00Z",
          "provenance": [
            {
              "url": "https://example.com/legal",
              "source_type": "official_site",
              "publisher": "Example Legal Name Ltd",
              "title": "Legal notice",
              "locator": "Company details section",
              "observed_value": "https://www.example.com/",
              "relationship": "supports",
              "retrieved_at": "2026-08-30T12:10:00Z"
            }
          ],
          "note": "Registrable domain derived from the supported official website."
        }
      },
      "limitations": []
    }
  ],
  "run": {
    "resolution_counts": {
      "confirmed": 1,
      "probable": 0,
      "ambiguous": 0,
      "unresolved": 0,
      "not-organization": 0
    },
    "source_failures": [],
    "warnings": [],
    "redactions": [],
    "csv_sanitized_cells": []
  }
}
```

Use ISO 8601 UTC timestamps ending in `Z`. `retrieved_at` is when the agent actually observed the source; never backfill it from a publication date. `as_of` is the date, year, or fiscal period the source assigns to the fact and may be `null`.

Each requested/default field must have a JSON field object even when its CSV cell is empty. Use one of these field statuses:

- `supported` — directly supported by appropriate evidence;
- `derived` — deterministic transformation of supported evidence, described in `note`;
- `conflicted` — credible sources disagree; the value must be `null`. If the user supplied a source-priority rule that resolves the conflict, use `supported` and retain the contrary evidence instead;
- `not_found` — checked sources did not support a value;
- `not_applicable` — the field does not apply to this row/entity.

Every `confirmed` or `probable` resolution requires `resolution.provenance`. Every ambiguous candidate requires its own provenance inside `resolution.candidates`. Every non-null field value requires at least one provenance item. Each provenance item must contain at least one of: a public `url`; a stable `tool_result_reference`; or an `input_reference` plus locator for a local file or pasted row. Prefer repository-relative file references and non-sensitive paste labels. Include a public record URL too when a dedicated result exposes one. Use provenance relationship `supports`, `contradicts`, or `checked`. For a failed or fruitless search, list the specific sources actually checked or put the retrieval failure in `run.source_failures`; do not suggest that the entire web was searched.

A populated claim requires at least one provenance item with relationship `supports`; `checked` and `contradicts` records provide context but cannot support the value by themselves. Every value in `public_emails` and `public_phones`, and every name/email/phone in `key_contacts`, must occur literally in at least one supporting `observed_value` from the verified official website or an authoritative regulator, public registry, public authority, or official document. When the URL is not on the verified official domain, give that provenance an explicit `source_type` such as `regulator`, `public_registry`, `public_authority`, or `official_document`. A directory, search snippet, or AI summary is not final contact evidence.

For `ambiguous` rows, put the plausible candidates and their distinguishing evidence in `resolution.candidates`. Each candidate contains `legal_name`, `jurisdiction`, `registration_id`, `rationale`, and `provenance`; unknown identity values are `null`, while provenance is required. Keep entity-specific enrichment values empty unless the value is demonstrably shared by every remaining candidate. For `unresolved` and `not-organization` rows, enrichment values are normally empty.

## Normalization

- Use ISO 3166-1 alpha-2 for country values. Use an ISO 3166-2 code for subnational jurisdiction when one exists; otherwise retain the authoritative jurisdiction label and explain it in the field note.
- Serialize `cui` as 1–10 digits without the `RO` prefix. Preserve the source spelling separately in provenance and never turn CUI `0` from a bulk snapshot into a valid identity.
- Preserve `registration_number` and sidecar `resolution.registration_id` as strings exactly as issued. Do not strip leading zeroes, modernize ONRC formats, or silently add/remove prefixes.
- Use a real Gregorian `YYYY-MM-DD` date for `registration_date` (reject rollover values such as `2026-02-31`), a four-character digit string for `caen_code`, booleans for `vat_status`/`e_factura_status`, and a non-negative integer for `employee_count`.
- Serialize `latest_revenue` as an ungrouped non-negative decimal string and `latest_net_profit` as an ungrouped signed decimal string, with no currency symbol or exponent. Preserve reported unit/scaling in provenance. Use ISO 4217 for `latest_revenue_currency` and a four-digit year for `latest_revenue_year`.
- Use an absolute supported URL for `official_website` and `contact_page`, and a lowercase IDNA/ASCII registrable domain without scheme, path, port, or `www.` for `official_domain`.
- Serialize `public_emails` and `public_phones` as a single string or array of strings. Serialize `key_contacts` as an array of objects; each object requires `name` plus at least one of `role`, `title`, or `department`, and may include observed `email`, `phone`, `profile_url`, and `source_url`.
