# Run sheet

## Say this — 20 seconds

**Team:** Signal Obscura

**Track:** Personalized growth engines

**Who has the problem:** A Stock.estate business development manager who finds property developers for financing outreach.

**The job this skill does:** It scans every configured city permit source, finds company-led multi-unit residential and mixed-use projects, enriches the companies, applies a basic ANAF status filter, and adds an annual financial risk flag for review.

**Boundary:** It excludes natural persons, stops at an email draft, and makes no general company reputation claim.

## Run this — 60 seconds

1. Codex is open at the repository root.
2. Paste [`demo/seed-prompt.md`](demo/seed-prompt.md).
3. Watch for: the checked-source count, ready count, review count, excluded count, and `demo/output/leads.html` path.
4. If nothing is visible after 60 seconds, open [`demo/output/leads.html`](demo/output/leads.html).

## Show this — 25 seconds

**Result:** A local HTML report of permit-backed developer leads. All six representative companies have a reviewed CUI, a current ANAF status result, and a 2025 financial statement. The financial review proxy flags three for higher liquidity concern, one for monitoring, and two for lower liquidity concern. Three have a sourced company website. Two have a role email from that website. Every ready lead has a prepared `mailto:` draft for human review.

**Evidence:** Every card links to the municipality, CUI source, ANAF status method, ANAF financial method, and liquidity guide. It shows the permit, CUI, registration state, CAEN, VAT state, net turnover, net result, current assets, total debt, average employees, retrieval time, and filter reason.

**Fallback output was produced:** 2026-08-28 by running the JavaScript scanner against both live city sources, the public ANAF v9 service, and the ANAF annual financial service. The run completed in less than ten seconds.

## Evals — 10 seconds

| Case | Result | Where |
| --- | --- | --- |
| Intended | Pass, six ready company permits | [`demo/evals.md`](demo/evals.md) |
| Insufficient evidence | Pass, withheld applicant excluded | [`demo/evals.md`](demo/evals.md) |
| Failure / safety | Pass, unresolved company withheld from email | [`demo/evals.md`](demo/evals.md) |

## Close — 5 seconds

**Reusable on:** Every enabled city page in `demo/input/sources.json`. For a new company, the skill sends one research task to a web-search subagent, then the main agent reviews the CUI and website evidence.

**Material limitation:** The company filter checks exact identity, fiscal inactivity, and removal. The financial flag uses current assets divided by total debt because the ANAF annual report does not separate current liabilities. It is a conservative review proxy, not the standard general liquidity ratio or a credit rating. The skill does not check insolvency, court cases, ownership, sanctions, or general reputation. Four companies have no verified role email, so their `mailto:` links leave the recipient blank.
