# Input sources

The live scan uses the city pages in `sources.json`.

| City | Public source | First retrieved |
| --- | --- | --- |
| Popești-Leordeni | <https://primăria-popești-leordeni.ro/primarie/urbanism/ac-2026> | 2026-08-28 |
| Oradea | <https://oradea.ro/urbanism/acte-de-urbanism-emise/autorizatii/> | 2026-08-28 |

Company enrichment uses these public sources.

| Use | Public source | Retrieved |
| --- | --- | --- |
| Current company identity and status | <https://webservicesp.anaf.ro/api/PlatitorTvaRest/v9/tva> with [ANAF v9 field documentation](https://static.anaf.ro/static/10/Anaf/Informatii_R/Servicii_web/doc_WS_V9.txt) | 2026-08-28 |
| ANAF fallback method | [ANAF asynchronous v8 documentation](https://static.anaf.ro/static/10/Anaf/Informatii_R/Servicii_web/doc_WS_Async_V8.txt) | 2026-08-28 |
| Annual financial statements | <https://webservicesp.anaf.ro/bilant> with [ANAF balance-sheet API v1 documentation](https://static.anaf.ro/static/10/Anaf/Informatii_R/doc_WS_Bilant_V1.txt) | 2026-08-28 |
| Liquidity interpretation | [ABC Training Consulting general liquidity guide](https://abctrainingconsulting.ro/lichiditatea-generala/) | 2026-08-28 |
| Reviewed CUI and website evidence | URLs stored with each item in `company-identities.json` | 2026-08-28 |

The live ANAF v9 request returned all six representative companies on 2026-08-28. The annual financial service returned a 2025 statement for all six. A direct test of the asynchronous status fallback returned an empty network reply. The scanner reports an enrichment limit when both status methods fail and reports a separate financial-data limit when the annual service fails.

The general liquidity guide uses current assets divided by current liabilities. The ANAF annual response used here gives current assets and total debt, but it does not separate current liabilities. The report therefore uses current assets divided by total debt as a conservative review proxy. It does not present the result as the standard general liquidity ratio or a credit rating.

The files under `evals/` are small public excerpts used to test exclusion and review behavior. The insufficient-evidence excerpt is permit 50 from the Popești-Leordeni source. The single-home excerpt is permit 49 from the same source. The unresolved-company excerpt is permit 1018 from the Oradea source. All three were retrieved on 2026-08-28.
