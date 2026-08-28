# Representative input

`sources.json` is the source registry for the live scan. The user does not edit it for each run. `company-identities.json` contains reviewed CUI and website evidence for companies that appeared in the representative scan. Source URLs and retrieval dates are in `SOURCES.md`.

The initial date is different for each city because the two sites publish data at different rates. After the first successful run, the scanner uses its local state file and checks for permit IDs that it has not seen.

When a new permit company is not in `company-identities.json`, the skill asks a research subagent to find its CUI and official website. The main agent checks the research evidence before it changes this file. The final scan verifies the CUI and legal name with ANAF and gets the latest available annual financial statement.
