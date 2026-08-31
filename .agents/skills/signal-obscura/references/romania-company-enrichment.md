# Romanian company resolution and ANAF enrichment

Checked against official ONRC, Ministry of Finance, ANAF, and data.gov.ro sources on 2026-08-30. Interfaces and snapshot names can change; discover the newest package at run time and retain the exact URL and retrieval date used.

## The important limitation

ANAF does **not** publish a supported API that accepts a legal name and returns a CUI. Its public company/tax endpoint accepts CUIs. Resolve a name to one or more candidate CUIs first, then use ANAF to verify each candidate.

Use this sequence:

```text
raw legal name + source context
        ↓
candidate CUIs from ONRC snapshot, MF name search, or SERP discovery
        ↓
ANAF v9 name/CUI/status verification
        ↓
ANAF annual accounts + official website/contact enrichment
```

## Name to CUI: preferred bulk route

ONRC publishes periodic company snapshots through the official data.gov.ro catalogue. Discover the newest package instead of hardcoding a dated download:

```http
GET https://data.gov.ro/api/3/action/package_search?fq=organization:onrc&rows=100&sort=metadata_modified%20desc
```

Choose the newest package titled `Firme înregistrate la Registrul Comerțului...`, then retrieve its resource metadata:

```http
GET https://data.gov.ro/api/3/action/package_show?id=<package-name>
```

As of the check date, the latest package was [`firme-08-07-2026`](https://data.gov.ro/dataset/firme-08-07-2026). Its `OD_FIRME.CSV` resource was about 690 MB, UTF-8 with BOM, caret-delimited, and not DataStore-enabled. The header began:

```text
DENUMIRE^CUI^COD_INMATRICULARE^DATA_INMATRICULARE^EUID^FORMA_JURIDICA^ADR_TARA^ADR_JUDET^ADR_LOCALITATE^...^WEB^TARA_FIRMA_MAMA
```

Download once, store the snapshot date and attribution, and build a local index. Do not download it once per input row. Stream large files rather than loading the full file into memory.

The checked ONRC snapshot declared CC BY 4.0. Re-check the current package licence and preserve ONRC/data.gov.ro attribution before redistributing a derived snapshot.

Candidate matching order:

1. Preserve the raw input name exactly.
2. Try an exact Unicode/case-insensitive match after NFKC normalization, trimming, and whitespace collapse.
3. Only for candidate generation, try punctuation/diacritic variants and normalized legal-form spelling such as `S.R.L.` ↔ `SRL`. Never replace the raw or authoritative name with the research normalization.
4. Reject `CUI=0` as unusable for ANAF lookup.
5. When several candidates remain, use source county/locality, legal form, ONRC number, EUID, CAEN/activity, authorization/licence number, and date context. Do not choose the first or most famous result.
6. Send each surviving CUI to ANAF v9 and compare its returned `denumire`, `nrRegCom`, locality/county, legal form, and CAEN to the source context.

Companion ONRC resources include status and authorized-CAEN files. Join `OD_STARE_FIRMA` and `OD_CAEN_AUTORIZAT` to `OD_FIRME` by `COD_INMATRICULARE`, not CUI. Decode status codes with `N_STARE_FIRMA`; for authorized CAEN, retain the CAEN version and use the corresponding nomenclature. Discover the newest package titled `Nomenclatoare utilizate...`, and store every package/resource URL and snapshot date in provenance.

ONRC does not currently publish a supported live name-search API. The periodic bulk snapshot is the official automated name-to-CUI route. MyPortal/RECOM is interactive and may involve paid documents; old WSDL or procurement references to `searchCompaniesByName` are not a current public endpoint.

Some ONRC companion files contain legal-representative names together with birth dates or birthplaces. Do not ingest those resources by default. If a professional representative is genuinely needed, retain only the public professional fact required for the task and exclude birth data and other sensitive identifiers.

## Name to CUI: low-volume fallbacks

For a few names, web/SERP discovery is often faster than indexing the full ONRC file. Search exact variants such as:

```text
"EXEMPLU DISTRIBUTION SRL" CUI
"EXEMPLU DISTRIBUTION SRL" "cod fiscal"
"EXEMPLU DISTRIBUTION SRL" Cluj CUI
"EXEMPLU DISTRIBUTION SRL" contact
```

Treat a result or snippet only as a candidate. Extract the candidate CUI from the target page, normalize it, and verify it against ANAF. Prefer an official company legal page, regulator record, public procurement record, or public register over an unaudited directory.

The Ministry of Finance also exposes a human HTML [name-and-county search](https://mfinante.gov.ro/info-pj-selectie-nume-si-judet) whose embedded form is currently `https://mfinante.gov.ro/apps/agentinume.html?pagina=domenii`. County is mandatory, the name must contain at least two characters, and the form returns at most 100 matches. Never treat a capped broad result as exhaustive. When county is unknown, obtain it from the source context or repeat the search across plausible counties and preserve that limitation. Its POST action contains a dynamic session ID, so do not hardcode it or treat the form as a stable JSON API. Use it manually or as a low-volume fallback. The MF CUI detail form uses a CAPTCHA and is not suitable for unattended enrichment.

## Normalize a CUI for API calls

- Retain the source spelling separately, including an `RO` VAT prefix when present.
- For ANAF requests, trim whitespace, remove a leading case-insensitive `RO`, and require 1–10 decimal digits.
- Send `cui` as a JSON number to v9 and as a digit-only query value to `/bilant`.
- Do not treat `notFound` as “not registered for VAT.” `notFound` means the CUI itself was not returned. A found record with `scpTVA: false` means it was not VAT-registered on the query date.
- Enforce the lookup date as `YYYY-MM-DD` and not later than today even though the live service has accepted future dates.

## ANAF v9 taxpayer/VAT lookup

Official documentation: [ANAF `PlatitorTvaRest` v9](https://static.anaf.ro/static/10/Anaf/Informatii_R/Servicii_web/doc_WS_V9.txt).

```http
POST https://webservicesp.anaf.ro/api/PlatitorTvaRest/v9/tva
Content-Type: application/json
```

```json
[
  {"cui": 14399840, "data": "2026-08-30"}
]
```

Keyless `curl` example:

```bash
curl -sS -X POST \
  "https://webservicesp.anaf.ro/api/PlatitorTvaRest/v9/tva" \
  -H "Content-Type: application/json" \
  -d '[{"cui":14399840,"data":"2026-08-30"}]'
```

The official limits are 100 CUIs per request and one request per second per client. Batch up to 100 unique CUIs, cache by `(cui, query_date)`, wait at least one second between requests, and retry transient failures with bounded backoff.

Read `found[]` and `notFound[]` rather than relying on root `cod`/`message`; the live response currently omits those documented root fields. When every requested CUI is absent, v9 can return HTTP 404 with a useful `{"found":[],"notFound":[...]}` body, so parse the documented body before classifying a non-2xx response as transport failure. The standalone e-Factura lookup has the same documented all-not-found 404 behavior.

Parsers must tolerate empty strings, `null`, arrays, and shape changes. In particular, live v9 has returned `inregistrare_scop_Tva.perioade_TVA` as an array although an official example depicts an object, and has included the undocumented `date_generale.data_inreg_Reg_RO_e_Factura`. Preserve unknown fields in raw evidence; do not make them part of a stable output contract without validation.

Useful mappings:

| Output field | v9 path / interpretation |
| --- | --- |
| `legal_name` | `date_generale.denumire` |
| `cui` | `date_generale.cui`, serialized as digits |
| `registration_number` | `date_generale.nrRegCom` |
| `entity_type` | `date_generale.forma_juridica`; retain `forma_organizare` in evidence when useful |
| `entity_status` | `date_generale.stare_inregistrare` only |
| `registration_date` | `date_generale.data_inregistrare` |
| `vat_status` | `inregistrare_scop_Tva.scpTVA` at the supplied date |
| `e_factura_status` | `date_generale.statusRO_e_Factura` at the supplied date |
| `caen_code` | `date_generale.cod_CAEN`, serialized as a four-character string |
| `registered_address` | formatted from `adresa_sediu_social` (the registered/social seat) |
| `registered_city` | `adresa_sediu_social.sdenumire_Localitate` |
| `registered_county` | `adresa_sediu_social.sdenumire_Judet` |
| contact candidate | `date_generale.telefon`; preserve its ANAF “tax domicile phone” semantics and corroborate when possible |

Keep fiscal inactivity (`stare_inactiv.statusInactivi` and its dates) and radiation (`stare_inactiv.dataRadiere`) separate from company-registration state. Do not collapse them into `entity_status`. Likewise, `date_generale.adresa` is the fiscal-domicile address, not the registered/social seat; store it separately as a custom `tax_domicile_address` when needed and never use it as a silent fallback for `registered_address`.

Use the standalone [RO e-Factura registry API documentation](https://static.anaf.ro/static/10/Anaf/Informatii_R/Servicii_web/docV1.txt) only when richer e-Factura enrolment details are needed. Its endpoint is `POST https://webservicesp.anaf.ro/api/registruroefactura/v1/interogare`, with the same request shape and published limits.

## ANAF annual accounts

Official documentation: [ANAF annual-accounts service](https://static.anaf.ro/static/10/Anaf/Informatii_R/doc_WS_Bilant_V1.txt).

```http
GET https://webservicesp.anaf.ro/bilant?an=2025&cui=14399840
```

The response contains `an`, `cui`, `deni`, `caen`, `den_caen`, and an `i[]` indicator array:

```json
{
  "indicator": "I13",
  "val_indicator": 8706154345,
  "val_den_indicator": "Cifra de afaceri neta"
}
```

Rules:

- One CUI/year per call and at most one request per second.
- Validate a plausible four-digit year client-side.
- An HTTP 200 response with blank `deni` and an empty `i[]` means no result for that CUI/year; it is not a zero-filled statement.
- The old document mentions 2014–2019, but the live service returned 2025 data on the check date. Record observed coverage rather than copying that stale range as a current limitation.
- Indicator sets vary by entity and statement type. Match normalized `val_den_indicator` labels, not fixed `I` numbers.

Common mappings for ordinary companies:

- `Cifra de afaceri neta` → `latest_revenue`.
- `Profit net` → positive `latest_net_profit`.
- `Pierdere neta` → negative `latest_net_profit`; if both profit and loss are positive, mark the fact conflicted instead of guessing.
- `Numar mediu de salariati` → `employee_count`.
- response `an` → `latest_revenue_year`.
- response `den_caen` → `caen_name` when the same response supports the resolved entity/year.

Use `RON` for `latest_revenue_currency` only when the selected official filing/reporting instructions establish that unit. Otherwise leave currency unavailable and explain the gap. Never attach group figures to a subsidiary or silently convert currencies/units.

For large annual-account runs, prefer the Ministry of Finance bulk packages on data.gov.ro and join them by CUI. Discover the current `situatii_financiare_<year>` package, choose the correct statement-type resource, and use its companion indicator map. For large CUI-to-taxpayer identity/tax-status runs, also discover the newest official MF identification dataset; on the check date it was [`date_de_identificare_platitori_actualizate_iunie_2026`](https://data.gov.ro/dataset/date_de_identificare_platitori_actualizate_iunie_2026), with CUI, name, address, taxpayer-state, tax/VAT flags, dates, and public contact fields. These resources are not necessarily DataStore-enabled and their redistribution metadata can differ, so inspect current package terms before publishing a derived dataset.

## Evidence and precedence

- ONRC snapshot → candidate identity and snapshot fields, with package date.
- ANAF v9 → live taxpayer/tax/VAT/inactivity/e-Factura observations for the supplied date.
- ANAF `/bilant` → public financial indicators for the returned year.
- Current ONRC RECOM/InfoCert document → formal current registry proof when the user needs it and approves any fee.
- Official company site → website relationship and public business contacts after the entity link is verified.

A current ANAF observation outranks an older bulk snapshot for tax state. A current ONRC certificate outranks snapshots for formal registry facts. Keep contradictory historical evidence rather than silently overwriting it.
