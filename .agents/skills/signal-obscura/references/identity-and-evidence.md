# Identity and evidence

Resolve the legal organization before enriching it. Similar names, trade names, branches, subsidiaries, and parent companies are different candidates until evidence links them.

## Evidence order

Prefer sources according to the claim being made:

1. Use an available dedicated registry, regulator, filings, or company-data tool when it directly covers the field and jurisdiction. Inspect its scope, schema, freshness, and cost before relying on it.
2. Use public authoritative sources: company registries, tax/business registers, regulators, licensing authorities, securities filings, and government publications.
3. Use the verified official company website for its domain, factual description, public business contacts, professional team/representative details, and company-published location or history. A legal notice, terms page, privacy notice, or imprint can also corroborate a registered identity.
4. Use reputable secondary sources for candidate discovery, context, or independent corroboration when primary coverage is missing.

Do not treat search-result snippets, generated summaries, domain-registration privacy data, or unverified directories as final evidence. Professional social profiles can support the profile URL, displayed name/title, and current public professional context, but not legal identity, tax status, or an email that is absent from the page. A source can be authoritative for one field and weak for another: an official site can support its contacts but usually cannot prove current registry status by itself.

Dedicated calls that incur or may incur a charge require explicit user approval. Prefer free connected tools and public authoritative pages when they can support the field.

## Resolve each row

1. Preserve the raw input name. Create query variants only for research: normalize case and whitespace, recognize legal-form punctuation, and try documented transliterations or former names when context supports them.
2. Derive constraints from the input and source page, including jurisdiction, locality, regulator, license or authorization number, industry, website, and dates.
3. Find candidates. Keep branches, parents, subsidiaries, franchisees, and similarly named entities separate.
4. Compare strong identifiers first: CUI/registration ID, jurisdiction, authoritative legal name, regulator/license ID, locality/county, public registered-business address, and an official-domain linkage. Never use or retain a home/private address as an identity shortcut. Use CAEN/industry and name similarity as supporting signals, not substitutes for identity.
5. Record contradictions, decisive identity provenance, and one resolution state. Do not use a numerical confidence score to conceal a missing decisive fact.
6. Enrich fields only for the selected entity. Re-evaluate the resolution if later field research reveals a conflict.

Name-only similarity is not enough to confirm an entity when the jurisdiction is unknown or multiple plausible matches exist. A dropped suffix, diacritic change, or transliteration may be harmless, but only when other evidence ties the variants together. Never attach a parent's revenue or domain to a subsidiary without an explicit relationship and the requested field definition allowing it.

## Resolution states

### `confirmed`

Use when evidence identifies one legal entity without a material competing candidate. Typical support is an authoritative registry or regulator match on jurisdiction plus legal name/registration ID, or source context combined with an official legal notice and authoritative record. Explain the decisive signals.

### `probable`

Use when one candidate is materially stronger and at least two independent signals agree, but a decisive identifier, jurisdiction, or authoritative lookup is unavailable. Populate well-supported fields, keep the state visible, and describe what would confirm it.

### `ambiguous`

Use when two or more candidates remain plausible or credible sources conflict on identity. List the candidates and distinguishing evidence. Do not choose the most famous company and do not blend candidate fields.

### `unresolved`

Use when no candidate has enough support, the input name is too incomplete, or required sources could not be accessed. State the sources actually checked and the missing discriminator.

### `not-organization`

Use only when the row clearly contains no organization or registered economic operator, such as a blank/header, product, place/category label, or bare natural person. Do not research a private individual or repeat that person's identifying value in the output. PFA, II, and IF records are business operators when official evidence establishes that capacity; do not mark them `not-organization` solely because the legal name contains a person's name. A brand with no supported legal-entity link is `unresolved`, not categorically `not-organization`. Do not use this state merely because an organization is nonprofit, public-sector, inactive, or outside the expected industry.

## Accept field evidence

For every non-null value:

- cite the exact public URL or dedicated-tool result reference;
- record publisher/source type, page or record title, a useful locator, observed value, and actual retrieval timestamp;
- record `as_of` separately for time-sensitive facts such as entity status, employee count, and revenue;
- use evidence appropriate to the field and retain material contradictions;
- paraphrase descriptions rather than copying source prose;
- label deterministic transformations, such as deriving a registrable domain from a supported official website.

Put evidence supporting the entity decision in `resolution.provenance`; a narrative rationale alone is insufficient. For an ambiguous row, give each candidate its own provenance so a reviewer can distinguish them. Public professional names/roles, work contacts, professional profiles, and registered-business addresses may remain in locators and observed values. Redact credentials, CNP/government identifiers, dates of birth, home/private contacts, and similarly sensitive data.

Prefer the most recent authoritative value without erasing older contradictory evidence. When sources refer to different fiscal years, legal entities, currencies, or consolidation levels, they are not interchangeable. Keep revenue as reported for the resolved entity, preserve its year and currency, and do not silently convert currencies or units.

An official website/domain must be linked to the legal entity by strong evidence such as a registry record, regulator listing, company legal notice, or consistent cross-linking plus identity details. A directory link or matching brand name alone is insufficient.

Accept `public_emails`, `public_phones`, and `key_contacts` when a verified official or authoritative public page presents them as business/professional data. Named work mailboxes and role inboxes are both valid. Cite the exact page and retain every accepted email, phone, and contact name literally in supporting `observed_value`. A mailbox domain may differ from the website domain when the verified page publishes it. A regulator/registry contact must retain that source's semantics (for example, “tax domicile phone”) and should be corroborated before treating it as the best commercial contact. Exclude private/home contacts and values copied only from SERP snippets or generated summaries.

If the user asks for inferred work emails, keep them in a separate custom field such as `inferred_work_emails`, mark the fact `derived`, cite the observed domain pattern and professional identity, and state whether any non-contact validation was performed. Never label an inferred address as found or observed, and never send a message to validate it as part of enrichment.

When evidence is absent, blocked, stale beyond usefulness, or contradictory, leave the CSV cell empty and use `not_found` or `conflicted` in the JSON. “Not found” means only that the documented sources were checked; it is never a claim that no value exists.

## Final consistency check

- One input row maps to one resolution state and, at most, one selected legal entity.
- `confirmed` rows show the decisive identity evidence; `probable` rows show the remaining gap; ambiguous rows retain all plausible candidates.
- Every populated CSV field has provenance and matches the JSON logical value after only the documented redaction or CSV-safety serialization transform.
- Every time-sensitive field has retrieval time and, where supplied by the source, an `as_of` date or period.
- No value crosses from a parent, subsidiary, branch, similarly named entity, or historical record without an explicit supported basis.
- Every public business contact retains its professional context and literal supporting evidence; sensitive private data is absent.
