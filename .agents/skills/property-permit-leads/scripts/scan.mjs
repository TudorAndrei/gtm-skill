#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ANAF_API_URL = "https://webservicesp.anaf.ro/api/PlatitorTvaRest/v9/tva";
const ANAF_DOCS_URL = "https://static.anaf.ro/static/10/Anaf/Informatii_R/Servicii_web/doc_WS_V9.txt";
const ANAF_ASYNC_API_URL = "https://webservicesp.anaf.ro/AsynchWebService/api/v8/ws/tva";
const ANAF_ASYNC_RESULT_URL = "https://webservicesp.anaf.ro/AsynchWebService/api/v7/ws/tva";
const ANAF_ASYNC_DOCS_URL = "https://static.anaf.ro/static/10/Anaf/Informatii_R/Servicii_web/doc_WS_Async_V8.txt";
const ANAF_FINANCIAL_API_URL = "https://webservicesp.anaf.ro/bilant";
const ANAF_FINANCIAL_DOCS_URL = "https://static.anaf.ro/static/10/Anaf/Informatii_R/doc_WS_Bilant_V1.txt";
const LIQUIDITY_GUIDE_URL = "https://abctrainingconsulting.ro/lichiditatea-generala/";
const FINANCIAL_LOOKBACK_YEARS = 3;
let lastFinancialRequestAt = 0;
const args = parseArgs(process.argv.slice(2));
const root = process.cwd();
const sourcesPath = path.resolve(root, args.sources ?? "demo/input/sources.json");
const identitiesPath = path.resolve(root, args.identities ?? "demo/input/company-identities.json");
const outputPath = path.resolve(root, args.output ?? "demo/output/leads.html");
const statePath = path.resolve(root, args.state ?? ".permit-leads-state.json");
const templatePath = fileURLToPath(new URL("../assets/report-template.html", import.meta.url));
const retrievedAt = new Date().toISOString();

const registry = JSON.parse(await readFile(sourcesPath, "utf8"));
const identities = await readJsonOr(identitiesPath, { companies: [] });
const identityIndex = new Map((identities.companies ?? []).map((item) => [companyKey(item.company), item]));
const state = await readJsonOr(statePath, { sources: {} });
const stats = { rows: 0, newRows: 0, noCompany: 0, projectMismatch: 0, ready: 0, needsReview: 0, statusExcluded: 0 };
const candidates = [];
const sourceErrors = [];

for (const source of registry.sources.filter((item) => item.enabled !== false)) {
  const saved = state.sources[source.id];
  const since = saved?.last_scanned_at ? subtractDays(saved.last_scanned_at.slice(0, 10), 2) : source.initial_since;
  const seen = new Set(saved?.seen_ids ?? []);
  const scannedIds = [];

  try {
    const rows = await loadRows(source, since);
    stats.rows += rows.length;
    for (const row of rows) {
      const permitDate = parsePermitDate(row.permit);
      if (!permitDate) continue;
      const id = `${source.id}:${clean(row.permit)}`;
      scannedIds.push(id);
      const inWindow = !saved?.last_scanned_at ? permitDate > source.initial_since : permitDate >= since;
      if (!inWindow || seen.has(id)) continue;
      stats.newRows += 1;

      const company = extractCompany(row.applicant);
      if (!company) {
        stats.noCompany += 1;
        continue;
      }
      const project = classifyProject(row.description);
      if (!project) {
        stats.projectMismatch += 1;
        continue;
      }
      candidates.push({
        id,
        city: source.city,
        company,
        permit: clean(row.permit),
        permitDate,
        address: clean(row.address) || "Address not stated",
        description: clean(row.description),
        project,
        sourceUrl: source.url,
        retrievedAt,
      });
    }

    if (!args.noState) {
      state.sources[source.id] = {
        last_scanned_at: retrievedAt,
        seen_ids: [...new Set([...(saved?.seen_ids ?? []), ...scannedIds])].slice(-1000),
      };
    }
  } catch (error) {
    sourceErrors.push(`${source.city}: ${error.message}`);
  }
}

const { leads, errors: enrichmentErrors, financialWarnings } = await enrichCandidates(candidates, identityIndex);
leads.sort((a, b) => b.permitDate.localeCompare(a.permitDate) || a.company.localeCompare(b.company));
for (const lead of leads) {
  if (lead.screening.status === "ready") stats.ready += 1;
  else if (lead.screening.status === "excluded") stats.statusExcluded += 1;
  else stats.needsReview += 1;
}

const template = await readFile(templatePath, "utf8");
const html = render(template, registry, leads, stats, sourceErrors, enrichmentErrors, financialWarnings, retrievedAt);
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, html);
await writeFile(outputPath.replace(/\.html$/i, ".json"), JSON.stringify({
  retrieved_at: retrievedAt,
  stats,
  source_errors: sourceErrors,
  enrichment_errors: enrichmentErrors,
  financial_warnings: financialWarnings,
  leads,
}, null, 2));
const stateDeferred = stats.needsReview > 0 || enrichmentErrors.length > 0;
if (!args.noState && !stateDeferred) await writeFile(statePath, JSON.stringify(state, null, 2));

console.log(`Checked ${registry.sources.filter((item) => item.enabled !== false).length} sources.`);
console.log(`Found ${leads.length} new matching company permits: ${stats.ready} ready, ${stats.needsReview} need review, ${stats.statusExcluded} excluded by company status.`);
console.log(`Excluded ${stats.noCompany} rows without a clear company and ${stats.projectMismatch} rows outside the project filter.`);
if (sourceErrors.length) console.log(`Source errors: ${sourceErrors.join(" | ")}`);
if (enrichmentErrors.length) console.log(`Enrichment limits: ${enrichmentErrors.join(" | ")}`);
if (financialWarnings.length) console.log(`Financial data limits: ${financialWarnings.join(" | ")}`);
if (!args.noState && stateDeferred) console.log("Scan state was not changed because company review is incomplete.");
console.log(`Report: ${path.relative(root, outputPath)}`);

async function enrichCandidates(items, index) {
  const errors = [];
  const financialWarnings = [];
  const cuis = [...new Set(items.map((item) => index.get(companyKey(item.company))?.cui).filter(Boolean).map(Number))];
  const records = new Map();
  const financials = new Map();
  for (let start = 0; start < cuis.length; start += 100) {
    const batch = cuis.slice(start, start + 100);
    try {
      const result = await fetchAnafBatch(batch);
      for (const record of result.payload.found ?? []) {
        record.evidence = { name: result.sourceName, url: result.sourceUrl };
        records.set(Number(record.date_generale?.cui), record);
      }
      if (result.payload.notFound?.length) errors.push(`ANAF did not find ${result.payload.notFound.length} mapped CUI value(s).`);
    } catch (error) {
      errors.push(`ANAF status check failed: ${error.message}`);
    }
    if (start + 100 < cuis.length) await delay(1000);
  }

  for (const cui of cuis.filter((value) => records.has(value))) {
    try {
      const financialData = await fetchLatestFinancials(cui);
      if (financialData) financials.set(cui, financialData);
    } catch (error) {
      financialWarnings.push(`CUI ${cui}: ${error.message}`);
    }
  }

  return {
    errors,
    financialWarnings,
    leads: items.map((item) => screenCandidate(item, index.get(companyKey(item.company)), records, financials)),
  };
}

async function fetchLatestFinancials(cui) {
  const latestCompletedYear = new Date(retrievedAt).getUTCFullYear() - 1;
  for (let offset = 0; offset < FINANCIAL_LOOKBACK_YEARS; offset += 1) {
    const year = latestCompletedYear - offset;
    const payload = await fetchFinancialYear(cui, year);
    const financialData = parseFinancialReport(payload);
    if (financialData) return financialData;
  }
  return null;
}

async function fetchFinancialYear(cui, year) {
  const wait = Math.max(0, 1050 - (Date.now() - lastFinancialRequestAt));
  if (wait) await delay(wait);
  lastFinancialRequestAt = Date.now();

  const url = new URL(ANAF_FINANCIAL_API_URL);
  url.searchParams.set("an", String(year));
  url.searchParams.set("cui", String(cui));
  const response = await fetch(url, {
    headers: { "user-agent": "Stock.estate permit lead scanner/1.0" },
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`ANAF annual financial statement returned HTTP ${response.status}`);
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("ANAF annual financial statement returned invalid JSON");
  }
}

function parseFinancialReport(payload) {
  if (!payload || !Array.isArray(payload.i)) return null;
  const indicators = payload.i.map((item) => ({
    label: normalize(item.val_den_indicator).replace(/[^A-Z0-9]+/g, " ").trim(),
    value: numberOrNull(item.val_indicator),
  }));
  const valueFor = (test) => indicators.find((item) => test(item.label))?.value ?? null;
  const turnover = valueFor((label) => label === "CIFRA DE AFACERI NETA");
  const currentAssets = valueFor((label) => label.startsWith("ACTIVE CIRCULANTE TOTAL"));
  const totalDebt = valueFor((label) => label === "DATORII" || label.startsWith("DATORII "));
  const netProfit = valueFor((label) => label === "PROFIT NET");
  const netLoss = valueFor((label) => label === "PIERDERE NETA");
  const employees = valueFor((label) => label === "NUMAR MEDIU DE SALARIATI");
  const netResult = netProfit === null && netLoss === null ? null : (netProfit ?? 0) - (netLoss ?? 0);
  if ([turnover, currentAssets, totalDebt, netResult, employees].every((value) => value === null)) return null;
  const risk = assessFinancialRisk(currentAssets, totalDebt);
  return {
    year: Number(payload.an),
    turnover,
    netResult,
    currentAssets,
    totalDebt,
    employees,
    risk,
    sourceName: "ANAF annual financial statements API v1",
    sourceUrl: ANAF_FINANCIAL_DOCS_URL,
    riskMethodName: "General liquidity interpretation guide",
    riskMethodUrl: LIQUIDITY_GUIDE_URL,
  };
}

function assessFinancialRisk(currentAssets, totalDebt) {
  if (currentAssets === null || totalDebt === null || totalDebt < 0) {
    return { level: "unknown", label: "Insufficient data", coverage: null, reason: "ANAF does not provide both current assets and total debt." };
  }
  if (totalDebt === 0) {
    if (currentAssets === 0) return { level: "unknown", label: "Insufficient data", coverage: null, reason: "ANAF reports no current assets and no debt." };
    return { level: "lower", label: "Lower liquidity concern", coverage: null, reason: "ANAF reports current assets and no debt." };
  }
  const coverage = currentAssets / totalDebt;
  if (coverage < 1) return { level: "higher", label: "Higher liquidity concern", coverage, reason: `Current assets cover ${formatRatio(coverage)} of reported total debt.` };
  if (coverage < 1.5) return { level: "monitor", label: "Monitor liquidity", coverage, reason: `Current assets cover ${formatRatio(coverage)} of reported total debt.` };
  return { level: "lower", label: "Lower liquidity concern", coverage, reason: `Current assets cover ${formatRatio(coverage)} of reported total debt.` };
}

async function fetchAnafBatch(cuis) {
  const body = JSON.stringify(cuis.map((cui) => ({ cui, data: retrievedAt.slice(0, 10) })));
  try {
    const response = await fetch(ANAF_API_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Stock.estate permit lead scanner/1.0" },
      body,
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload.found) && !Array.isArray(payload.notFound)) throw new Error("invalid response schema");
    return { payload, sourceName: "ANAF taxpayer registry API v9", sourceUrl: ANAF_DOCS_URL };
  } catch (syncError) {
    const request = await fetch(ANAF_ASYNC_API_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Stock.estate permit lead scanner/1.0" },
      body,
      signal: AbortSignal.timeout(12000),
    });
    if (!request.ok) throw new Error(`synchronous check failed (${syncError.message}); asynchronous request returned HTTP ${request.status}`);
    const accepted = await request.json();
    if (!accepted.correlationId) throw new Error(`synchronous check failed (${syncError.message}); asynchronous request returned no correlation ID`);
    await delay(2100);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const url = new URL(ANAF_ASYNC_RESULT_URL);
      url.searchParams.set("id", accepted.correlationId);
      const response = await fetch(url, { headers: { "user-agent": "Stock.estate permit lead scanner/1.0" }, signal: AbortSignal.timeout(12000) });
      if (response.ok) {
        const payload = await response.json();
        if (Array.isArray(payload.found) || Array.isArray(payload.notFound)) {
          return { payload, sourceName: "ANAF asynchronous taxpayer registry API v8", sourceUrl: ANAF_ASYNC_DOCS_URL };
        }
      }
      if (attempt < 3) await delay(2000);
    }
    throw new Error(`synchronous check failed (${syncError.message}); asynchronous result was not ready`);
  }
}

function screenCandidate(item, identity, records, financials) {
  if (!identity?.cui) {
    return {
      ...item,
      companyData: null,
      screening: { status: "needs-review", reason: "No reviewed CUI evidence matches this company name.", checkedAt: retrievedAt },
    };
  }

  const baseData = {
    cui: Number(identity.cui),
    identitySourceName: identity.source_name,
    identitySourceUrl: identity.source_url,
    identityCheckedAt: identity.checked_at,
    websiteUrl: identity.website_url ?? null,
    websiteSourceUrl: identity.website_source_url ?? null,
    contactEmail: identity.contact_email ?? null,
    financialData: financials.get(Number(identity.cui)) ?? null,
  };
  const record = records.get(Number(identity.cui));
  if (!record) {
    return {
      ...item,
      companyData: baseData,
      screening: { status: "needs-review", reason: "The official ANAF status result is not available.", checkedAt: retrievedAt },
    };
  }

  const general = record.date_generale ?? {};
  const fiscal = record.stare_inactiv ?? {};
  const companyData = {
    ...baseData,
    officialName: clean(general.denumire),
    registrationState: clean(general.stare_inregistrare) || "Not stated",
    registeredAt: clean(general.data_inregistrare) || "Not stated",
    caen: clean(general.cod_CAEN) || "Not stated",
    vatRegistered: Boolean(record.inregistrare_scop_Tva?.scpTVA),
    statusSourceName: record.evidence?.name ?? "ANAF taxpayer registry",
    statusSourceUrl: record.evidence?.url ?? ANAF_DOCS_URL,
  };

  let screening;
  if (companyKey(item.company) !== companyKey(general.denumire)) {
    screening = { status: "needs-review", reason: `The ANAF legal name does not exactly match the permit company name (${companyData.officialName}).`, checkedAt: retrievedAt };
  } else if (fiscal.dataRadiere) {
    screening = { status: "excluded", reason: `ANAF reports a removal date of ${clean(fiscal.dataRadiere)}.`, checkedAt: retrievedAt };
  } else if (fiscal.statusInactivi) {
    screening = { status: "excluded", reason: "ANAF reports the company as fiscally inactive.", checkedAt: retrievedAt };
  } else if (!/^INREGISTRAT\b/i.test(general.stare_inregistrare ?? "")) {
    screening = { status: "needs-review", reason: `ANAF does not give a clear registered state (${companyData.registrationState}).`, checkedAt: retrievedAt };
  } else {
    screening = {
      status: "ready",
      reason: "The CUI and legal name match. ANAF reports a registered company that is not fiscally inactive or removed.",
      checkedAt: retrievedAt,
    };
  }
  return { ...item, companyData, screening };
}

async function loadRows(source, since) {
  if (source.fixture) return parseRows(await readFile(path.resolve(root, source.fixture), "utf8"));
  if (source.parser === "single-table") return parseRows(await fetchText(source.url));
  if (source.parser === "paged-table") {
    const rows = [];
    const maxPages = source.max_pages ?? 12;
    for (let page = 1; page <= maxPages; page += 1) {
      const url = new URL(source.url);
      url.searchParams.set("_page", String(page));
      const pageRows = parseRows(await fetchText(url.href));
      if (!pageRows.length) break;
      rows.push(...pageRows);
      const dates = pageRows.map((row) => parsePermitDate(row.permit)).filter(Boolean).sort();
      if (dates.length && dates[0] <= since) break;
    }
    return rows;
  }
  throw new Error(`unknown parser '${source.parser}'`);
}

async function fetchText(url) {
  const response = await fetch(url, { headers: { "user-agent": "Stock.estate permit lead scanner/1.0" }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response.text();
}

function parseRows(html) {
  const rows = [];
  for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...match[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => clean(cell[1]));
    if (cells.length >= 4 && parsePermitDate(cells[0])) rows.push({ permit: cells[0], applicant: cells[1], address: cells[2], description: cells[3] });
  }
  return rows;
}

function extractCompany(value) {
  let name = clean(value).replace(/\s+(?:REPREZ(?:ENTAT)?|REPREZ\.|REPREZENTATA)\b[\s\S]*$/i, "");
  name = name.replace(/^S\.?C\.?\s+/i, "").trim();
  const legalEntity = /\bS\.?\s*R\.?\s*L\.?\b|\bS\.?\s*A\.?\b|\bSNC\b|\bSCS\b|\bRA\b/i.test(name);
  if (!legalEntity || name === "/") return null;
  return name;
}

function classifyProject(value) {
  const text = normalize(value);
  if (!/\bCONSTRUIR/.test(text)) return null;
  const residential = /LOCUINT|APARTAMENT/.test(text);
  const mixed = residential && /FUNCTIUNE MIXTA|SPATI[U ]+COMERCIAL|BIROURI/.test(text);
  const multi = /LOCUINTE COLECTIVE|BLOC(?:URI| DE LOCUINTE)?|APARTAMENTE|ANSAMBLU[^.]{0,80}LOCUINTE|(?:[2-9]\d*|DOUA|TREI|PATRU|CINCI|SASE|SAPTE|OPT|NOUA)\s+(?:IMOBILE|LOCUINTE|CORPURI)/.test(text);
  if (mixed) return { type: "Mixed-use", reason: "The permit text states residential and commercial or office use." };
  if (multi) return { type: "Multi-unit residential", reason: "The permit text states collective housing, apartments, a block, a housing complex, or multiple homes." };
  return null;
}

function parsePermitDate(value) {
  const match = clean(value).match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (!match) return null;
  return `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
}

function render(template, registry, items, counts, sourceErrors, enrichmentErrors, financialWarnings, timestamp) {
  const sourceCount = registry.sources.filter((item) => item.enabled !== false).length;
  const summary = [metric(counts.ready, "ready for outreach review"), metric(counts.needsReview, "need company review"), metric(sourceCount, "municipal sources checked")].join("");
  const noticeParts = ["The status filter checks exact company identity, fiscal inactivity, and removal in the ANAF registry. It does not check insolvency, court cases, owners, or general reputation."];
  if (counts.noCompany) noticeParts.push(`${counts.noCompany} ${counts.noCompany === 1 ? "new row had" : "new rows had"} no clear legal entity and ${counts.noCompany === 1 ? "was" : "were"} excluded as insufficient company evidence.`);
  if (counts.projectMismatch) noticeParts.push(`${counts.projectMismatch} company ${counts.projectMismatch === 1 ? "permit was" : "permits were"} outside the project filter.`);
  if (counts.statusExcluded) noticeParts.push(`${counts.statusExcluded} matching ${counts.statusExcluded === 1 ? "company was" : "companies were"} excluded by company status.`);
  if (sourceErrors.length) noticeParts.push(`Permit retrieval errors: ${sourceErrors.join(" | ")}`);
  if (enrichmentErrors.length) noticeParts.push(`Company enrichment limits: ${enrichmentErrors.join(" | ")}`);
  if (financialWarnings.length) noticeParts.push(`Financial data limits: ${financialWarnings.join(" | ")}`);
  const notice = `<aside class="notice"><p>${escapeHtml(noticeParts.join(" "))}</p></aside>`;
  const sections = [
    renderSection("Ready for outreach review", "Identity and basic status checks passed. Review the permit and email before contact.", items.filter((item) => item.screening.status === "ready"), "ready"),
    renderSection("Needs company review", "Do not contact these companies until the missing or conflicting evidence is resolved.", items.filter((item) => item.screening.status === "needs-review"), "review"),
    renderSection("Excluded by company status", "No email action is available for these companies.", items.filter((item) => item.screening.status === "excluded"), "excluded"),
  ].filter(Boolean).join("");
  const content = sections || `<div class="empty"><h2>No new matching permits</h2><p>The scan completed. Check the retrieval notice and exclusion counts above.</p></div>`;
  return template
    .replace("{{RUN_META}}", `Retrieved ${escapeHtml(timestamp)}<br>${sourceCount} configured sources`)
    .replace("{{SUMMARY}}", summary)
    .replace("{{NOTICE}}", notice)
    .replace("{{LEADS}}", content);
}

function renderSection(title, description, items, kind) {
  if (!items.length) return "";
  return `<section class="lead-group ${kind}" aria-labelledby="${kind}-title"><div class="section-head"><div><h2 id="${kind}-title">${escapeHtml(title)}</h2><p>${escapeHtml(description)}</p></div><strong>${items.length}</strong></div><div class="lead-list">${items.map(renderLead).join("")}</div></section>`;
}

function metric(value, label) {
  return `<div class="metric"><strong>${value}</strong><span>${escapeHtml(label)}</span></div>`;
}

function renderLead(lead) {
  const data = lead.companyData;
  const subject = `Finanțare pentru proiectul autorizat ${lead.permit}`;
  const body = `Bună ziua,\n\nAm observat autorizația ${lead.permit} emisă pentru ${lead.company}, pentru proiectul din ${lead.address}.\n\nStock.estate este o platformă de finanțare pentru proiecte imobiliare. Dorim să aflăm dacă analizați surse de finanțare pentru acest proiect. Dacă este relevant, putem programa o discuție.\n\nCu respect,\nEchipa Stock.estate`;
  const recipient = data?.contactEmail ?? "";
  const mailto = `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const emailAction = lead.screening.status === "ready"
    ? `<a class="button" href="${escapeHtml(mailto)}">Prepare email</a><span class="action-note">${recipient ? `To ${escapeHtml(recipient)}` : "Recipient not verified"}</span>`
    : `<span class="button disabled" aria-disabled="true">Email withheld</span>`;
  const companyBlock = data ? `<dl class="company-data"><div><dt>CUI</dt><dd>${escapeHtml(data.cui)}</dd></div><div><dt>ANAF state</dt><dd>${escapeHtml(data.registrationState ?? "Not available")}</dd></div><div><dt>Registered</dt><dd>${escapeHtml(data.registeredAt ?? "Not available")}</dd></div><div><dt>CAEN</dt><dd>${escapeHtml(data.caen ?? "Not available")}</dd></div><div><dt>VAT</dt><dd>${data.vatRegistered ? "Registered" : "Not registered"}</dd></div></dl>` : `<p class="company-missing">No reviewed CUI evidence is available for this company.</p>`;
  const financialBlock = renderFinancialSignal(data?.financialData);
  const identityLink = data?.identitySourceUrl ? `<a href="${escapeHtml(data.identitySourceUrl)}">CUI evidence: ${escapeHtml(data.identitySourceName)}</a>` : "";
  const statusLink = data?.statusSourceUrl ? `<a href="${escapeHtml(data.statusSourceUrl)}">Status evidence: ${escapeHtml(data.statusSourceName)}</a>` : "";
  const financialLink = data?.financialData?.sourceUrl ? `<a href="${escapeHtml(data.financialData.sourceUrl)}">Financial evidence: ${escapeHtml(data.financialData.sourceName)}</a>` : "";
  const riskMethodLink = data?.financialData?.riskMethodUrl ? `<a href="${escapeHtml(data.financialData.riskMethodUrl)}">Risk method: ${escapeHtml(data.financialData.riskMethodName)}</a>` : "";
  const websiteEvidenceLink = data?.websiteSourceUrl ? `<a href="${escapeHtml(data.websiteSourceUrl)}">Website evidence</a>` : "";
  const websiteLink = data?.websiteUrl ? `<a class="button secondary" href="${escapeHtml(data.websiteUrl)}">Company website</a>` : "";
  return `<article class="lead"><div class="permit-spine"><span>Permit</span><strong>${escapeHtml(lead.permit.split("/")[0].trim())}</strong><time datetime="${escapeHtml(lead.permitDate)}">${escapeHtml(lead.permitDate)}</time></div><div class="lead-body"><div class="lead-head"><div><h3>${escapeHtml(lead.company)}</h3><p class="address">${escapeHtml(lead.city)} · ${escapeHtml(lead.address)}</p></div><div class="tags"><span class="tag">${escapeHtml(lead.project.type)}</span><span class="tag status-${escapeHtml(lead.screening.status)}">${escapeHtml(statusLabel(lead.screening.status))}</span></div></div><p class="description">${escapeHtml(lead.description)}</p>${companyBlock}${financialBlock}<p class="screening"><strong>Company check:</strong> ${escapeHtml(lead.screening.reason)}</p><p class="evidence"><span><strong>Fit:</strong> ${escapeHtml(lead.project.reason)}</span><span><strong>Permit confidence:</strong> High</span><a href="${escapeHtml(lead.sourceUrl)}">Municipal permit source</a>${identityLink}${statusLink}${financialLink}${riskMethodLink}${websiteEvidenceLink}<span>Checked ${escapeHtml(lead.screening.checkedAt)}</span></p><div class="actions">${emailAction}<a class="button secondary" href="${escapeHtml(lead.sourceUrl)}">Review permit source</a>${websiteLink}</div></div></article>`;
}

function renderFinancialSignal(financial) {
  if (!financial) return `<section class="financial-signal unavailable" aria-label="ANAF financial signal"><div class="financial-head"><strong>ANAF financial signal</strong><span>No annual statement found in the last ${FINANCIAL_LOOKBACK_YEARS} completed years</span></div></section>`;
  const metrics = [
    ["Net turnover", formatRon(financial.turnover)],
    ["Net result", formatNetResult(financial.netResult)],
    ["Current assets", formatRon(financial.currentAssets)],
    ["Total debt", formatRon(financial.totalDebt)],
    ["Average employees", financial.employees === null ? "Not stated" : String(financial.employees)],
  ].map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("");
  return `<section class="financial-signal risk-${escapeHtml(financial.risk.level)}" aria-label="ANAF financial signal for ${escapeHtml(financial.year)}"><div class="financial-head"><strong>Financial risk flag: ${escapeHtml(financial.risk.label)}</strong><span>Fiscal year ${escapeHtml(financial.year)} · RON</span></div><dl class="financial-data">${metrics}</dl><p>${escapeHtml(financial.risk.reason)} This uses current assets divided by total debt as a conservative review proxy because this ANAF report does not separate current liabilities. It is not a credit rating.</p></section>`;
}

function formatRon(value) {
  if (value === null) return "Not stated";
  return `${new Intl.NumberFormat("ro-RO", { maximumFractionDigits: 0 }).format(value)} RON`;
}

function formatNetResult(value) {
  if (value === null) return "Not stated";
  if (value < 0) return `${formatRon(Math.abs(value))} loss`;
  if (value > 0) return `${formatRon(value)} profit`;
  return "0 RON";
}

function formatRatio(value) { return `${value.toFixed(2)}x`; }

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function statusLabel(status) {
  if (status === "ready") return "Status check passed";
  if (status === "excluded") return "Excluded";
  return "Needs review";
}

function companyKey(value) {
  return normalize(value).replace(/[^A-Z0-9]+/g, " ").replace(/^S C\s+/, "").replace(/\bS R L\b/g, "SRL").replace(/\bS A\b/g, "SA").trim();
}

function clean(value) {
  return decodeEntities(String(value ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function decodeEntities(value) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_, token) => {
    if (token[0] === "#") {
      const hex = token[1]?.toLowerCase() === "x";
      return String.fromCodePoint(Number.parseInt(token.slice(hex ? 2 : 1), hex ? 16 : 10));
    }
    return named[token.toLowerCase()] ?? `&${token};`;
  });
}

function normalize(value) {
  return clean(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function subtractDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function delay(milliseconds) { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }

async function readJsonOr(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function parseArgs(values) {
  const parsed = {};
  for (let index = 0; index < values.length; index += 1) {
    const key = values[index];
    if (key === "--no-state") parsed.noState = true;
    else if (key.startsWith("--")) parsed[key.slice(2).replace(/-([a-z])/g, (_, char) => char.toUpperCase())] = values[++index];
  }
  return parsed;
}
