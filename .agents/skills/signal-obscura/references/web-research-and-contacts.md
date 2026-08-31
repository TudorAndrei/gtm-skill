# Web research, website verification, and B2B contacts

Checked against official Firecrawl and TinyFish documentation on 2026-08-30. Search/fetch products, free tiers, tool names, and limits can change; inspect the current tool/schema before a large run.

## Choose the lightest useful path

| Need | Preferred path |
| --- | --- |
| Find a candidate CUI or website | Available web search, keyless Firecrawl Search, or TinyFish Search |
| Read a known static or rendered page | Direct fetch/browser, keyless Firecrawl Scrape, or TinyFish Fetch |
| Find contact/legal pages on a site | Fetch homepage with links, inspect `robots.txt`/`sitemap.xml`, then fetch selected pages |
| Click, paginate, or reveal dynamic content | Browser or an already connected automation tool; paid calls need approval |
| Crawl/map an entire site | Only when the user asks or the small-page path fails and scope/cost are acceptable |

Use AI to extract and normalize page content, not to invent missing facts. A schema-valid AI result still needs evidence from the fetched page.

## Discovery queries for Romanian companies

Start with exact identity searches and add source context:

```text
"EXEMPLU DISTRIBUTION SRL" CUI
"EXEMPLU DISTRIBUTION SRL" "cod fiscal"
"EXEMPLU DISTRIBUTION SRL" Cluj
"EXEMPLU DISTRIBUTION SRL" site oficial
"14399840" contact
"J40/3724/2002" contact
```

Use `site:` only after a candidate domain appears. Search for legal/contact evidence within it:

```text
site:example.ro "EXEMPLU DISTRIBUTION SRL"
site:example.ro (contact OR echipa OR despre OR termeni OR confidentialitate)
site:example.ro (CUI OR CIF OR "cod fiscal")
```

For TinyFish Search, prefer its `include_domains` and `exclude_domains` parameters once domains are known; `site:`/`-site:` still work there but are deprecated for domain filtering. Keep `site:` for Firecrawl and generic engines where it remains the appropriate query syntax.

Retain query, country/location/language settings, retrieval time, result URL, title, and snippet for candidate-generation provenance. Do not populate final fields from a snippet alone. Fetch the target page and cite its observed content.

## Firecrawl keyless Search and Scrape

Current official docs: [keyless availability and rate limits](https://docs.firecrawl.dev/rate-limits), [Search](https://docs.firecrawl.dev/api-reference/endpoint/search), and [Scrape](https://docs.firecrawl.dev/api-reference/endpoint/scrape).

Firecrawl Cloud currently allows anonymous/keyless Search, Scrape, Parse, and—through REST/CLI/SDK—Interact. Keyless use is free but capped per IP by unpublished daily request and credit limits; handle HTTP 429 and do not rotate identities to evade limits. Map, Crawl, Extract, batch jobs, and Agent require an account/key.

Keyless Romanian search:

```bash
curl -sS -X POST "https://api.firecrawl.dev/v2/search" \
  -H "Content-Type: application/json" \
  -d '{
    "query":"\"EXEMPLU DISTRIBUTION SRL\" CUI contact",
    "limit":5,
    "country":"RO",
    "location":"Bucharest,Romania",
    "highlights":false
  }'
```

Search returns URLs/titles/descriptions by default. Query-relevant Search Highlights are enabled by default and can replace a plain description/snippet with a selected page passage, so set `highlights:false` when you need ordinary descriptions. Neither form is final evidence. To receive page content with results, add `scrapeOptions`, but for entity work it is often clearer to select candidates first and scrape only the promising pages.

Keyless page fetch:

```bash
curl -sS -X POST "https://api.firecrawl.dev/v2/scrape" \
  -H "Content-Type: application/json" \
  -d '{
    "url":"https://candidate.example/contact",
    "formats":["markdown","links"],
    "onlyMainContent":false,
    "maxAge":0,
    "storeInCache":false,
    "location":{"country":"RO","languages":["ro-RO"]}
  }'
```

Use `onlyMainContent:false` on home/contact/legal pages because company identity, emails, phone numbers, and links often live in headers or footers. Use `maxAge:0` for live verification; this bypasses reading cache but a fresh response may still be stored. Add `storeInCache:false` when storage/indexing is undesirable. Firecrawl otherwise accepts a cached Scrape response up to two days old by default. Inspect `data.metadata.statusCode`, `data.metadata.error`, `sourceURL`, and final URL even when `success` is true.

JSON extraction from one page can be requested as a Scrape format:

```json
{
  "url": "https://candidate.example/contact",
  "onlyMainContent": false,
  "maxAge": 0,
  "formats": [
    "markdown",
    {
      "type": "json",
      "prompt": "Extract only public business facts literally present on this page. Return null or [] when absent. Include named people only when the page presents them in a professional company role.",
      "checkPromptInjection": true,
      "schema": {
        "type": "object",
        "properties": {
          "legal_name": {"type": ["string", "null"]},
          "cui": {"type": ["string", "null"]},
          "registration_number": {"type": ["string", "null"]},
          "emails": {"type": "array", "items": {"type": "string"}},
          "phones": {"type": "array", "items": {"type": "string"}},
          "contacts": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {"type": "string"},
                "role": {"type": ["string", "null"]},
                "email": {"type": ["string", "null"]},
                "phone": {"type": ["string", "null"]},
                "profile_url": {"type": ["string", "null"]}
              },
              "required": ["name", "role", "email", "phone", "profile_url"]
            }
          }
        },
        "required": ["legal_name", "cui", "registration_number", "emails", "phones", "contacts"]
      }
    }
  ]
}
```

Cross-check JSON values against the returned Markdown and the source page. Allow `null`/empty arrays; forcing minimum counts can cause fabricated items. `checkPromptInjection:true` is opt-in, costs four additional credits when it runs, and returns HTTP 403 with `SCRAPE_PROMPT_INJECTION_DETECTED` when a page is blocked; plan for that under anonymous limits. If HTML attributes matter, explicitly request `rawHtml` and parse them rather than assuming JSON extraction can see them.

The current hosted keyless MCP URL is:

```text
https://mcp.firecrawl.dev/v2/mcp
```

For Codex, add it with:

```bash
codex mcp add firecrawl --url https://mcp.firecrawl.dev/v2/mcp
```

Without authentication it exposes Search, Scrape, and Parse. To expose the broader tool surface—subject to the current plan, deployment, and team policy—connect through the client-supported OAuth endpoint `https://mcp.firecrawl.dev/v2/mcp-oauth` or store an API key in the MCP client's secret/header configuration. Never put a Firecrawl key in a committed URL, skill file, enrichment artifact, or chat prompt.

## TinyFish Search and Fetch

Current official docs: [MCP integration](https://docs.tinyfish.ai/mcp-integration), [Search API](https://docs.tinyfish.ai/search-api/reference), [Fetch API](https://docs.tinyfish.ai/fetch-api/reference), and [authentication](https://docs.tinyfish.ai/authentication).

TinyFish is not anonymously keyless:

- REST calls require `X-API-Key` and SDKs read `TINYFISH_API_KEY`.
- Search and Fetch are currently free, including at a zero wallet balance, but require a TinyFish account and access.
- MCP/plugin use is “keyless” only in the user-experience sense: OAuth 2.1 handles credentials, but an account is still required.
- Agent automation and Browser sessions cost money; obtain explicit user approval before using them for an enrichment run.

Codex-compatible MCP endpoint:

```text
https://agent.tinyfish.ai/mcp
```

Codex setup:

```bash
codex mcp add tinyfish --url https://agent.tinyfish.ai/mcp
```

Complete the browser OAuth flow on first use; this avoids handling an API key but still requires a TinyFish account.

ChatGPT custom connectors use the distinct endpoint `https://agent.tinyfish.ai/mcp/chatgpt`; do not substitute it for the Codex endpoint above.

When the tools are already connected, use a free discovery/fetch sequence:

```javascript
search({
  query: "\"EXEMPLU DISTRIBUTION SRL\" CUI official website contact",
  location: "RO",
  language: "ro",
  purpose: "Find candidate official websites and legal pages for this exact Romanian entity"
})
```

```javascript
fetch_content({
  urls: ["https://candidate.example/"],
  format: "markdown",
  links: true,
  ttl: 0,
  purpose: "Verify legal identity and locate contact, team, terms, privacy, and legal pages"
})
```

The REST equivalents require `X-API-Key`:

```bash
curl -sS --get "https://api.search.tinyfish.ai" \
  -H "X-API-Key: $TINYFISH_API_KEY" \
  --data-urlencode 'query="EXEMPLU DISTRIBUTION SRL" CUI contact' \
  --data-urlencode 'location=RO' \
  --data-urlencode 'language=ro'
```

```bash
curl -sS -X POST "https://api.fetch.tinyfish.ai" \
  -H "X-API-Key: $TINYFISH_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"urls":["https://candidate.example/"],"format":"markdown","links":true,"ttl":0}'
```

Fetch accepts up to ten URLs and rendered content. Omitting `ttl` accepts any cached entry with no freshness bound; use `ttl:0` for live verification. A request can return HTTP 200 while individual URLs fail, so inspect both `results[]` and `errors[]`. Successful results provide `final_url`; failures provide an error code and, where applicable, `errors[].status`. Do not assume a successful result exposes the origin's HTTP status.

Use paid `run_web_automation` only when ordinary Fetch cannot access a dynamic/public flow. Give it a narrow goal and output schema, stop on login/CAPTCHA, and independently validate its result. TinyFish documents that a `COMPLETED` run does not prove the requested goal actually succeeded.

## Verify the official website before harvesting contacts

Do not attach a domain because its brand resembles the legal name. Establish the relationship using at least one strong signal:

- the page shows the same legal name plus CUI/ONRC number;
- ANAF, ONRC, the source regulator, or another authoritative public record links the domain;
- the site's legal/terms/privacy page names the resolved entity and a corroborating address/identifier;
- consistent cross-linking plus multiple identity facts leaves no material competing entity.

Keep `official_website` separate from `official_domain`, and keep both separate from social or marketplace profiles.

## Find contact pages and contact data

From the verified homepage, inspect returned links and likely paths in this order:

1. visible footer/header and `mailto:` / `tel:` links;
2. `/contact`, `/contacte`, `/contact-us`, `/despre-noi`, `/about`, `/echipa`, `/team`;
3. `/termeni-si-conditii`, `/terms`, `/legal`, `/imprint`, `/privacy`, `/confidentialitate`;
4. `robots.txt` and `sitemap.xml`, then only relevant linked pages;
5. official company professional/social pages when the requested contact field needs them.

Look in visible text, links, structured data/JSON-LD, footer/legal text, and team cards. Preserve the public professional context:

```json
{
  "name": "Jane Popescu",
  "title": "Sales Director",
  "department": "Sales",
  "email": "jane.popescu@example.ro",
  "phone": "+40 21 555 0101",
  "profile_url": "https://example.ro/team/jane-popescu",
  "source_url": "https://example.ro/contact",
  "observed_at": "2026-08-30T12:34:56Z"
}
```

Accept named work contacts when the source presents them in a professional business role. Role inboxes such as `office@` and named work addresses such as `jane.popescu@` are both valid B2B data. Store every accepted email/phone/name literally in supporting `observed_value`; do not use a SERP snippet as final evidence.

Do not mix these categories:

- `public_emails`: addresses literally observed on a verified official or authoritative public page;
- `key_contacts`: publicly presented professional people plus role/title and any observed work contact;
- `inferred_work_emails` (custom, only when requested): guessed from an evidenced domain pattern, marked `derived`, with validation state and no claim that it was found;
- private/home contacts and sensitive identifiers: excluded.

Do not send a test email or call a number to “validate” it. Research and export are read-only unless the user separately asks for outreach.

## Failure and absence semantics

- A search with no result means only that the recorded query returned no useful candidates.
- A fetch failure is a source failure, not proof that the company lacks a site or email.
- A page without an email does not prove no public email exists; record which pages were checked.
- A tool-generated JSON field is not supported until the page text or stable source result corroborates it.
- Preserve redirects, cache settings, geo/language settings, retrieval time, and the tool's result/error outcome. For TinyFish Fetch, retain `errors[].status` when present rather than inventing an upstream status for successful results.
