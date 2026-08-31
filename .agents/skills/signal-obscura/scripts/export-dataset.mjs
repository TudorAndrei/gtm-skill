#!/usr/bin/env node

import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, extname, resolve } from 'node:path';
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';

const WORKLIST_KIND = 'signal-obscura-worklist';
const EVIDENCE_KIND = 'signal-obscura-evidence';
const SCHEMA_VERSION = '1.0';
const MAX_JSON_BYTES = 50 * 1024 * 1024;
const RESOLUTION_STATUSES = new Set([
  'confirmed',
  'probable',
  'ambiguous',
  'unresolved',
  'not_organization',
]);
const EVIDENCED_RESOLUTION_STATUSES = new Set(['confirmed', 'probable']);
const FIELD_STATUSES = new Set(['supported', 'derived', 'conflicted', 'not_found', 'not_applicable']);
const SENSITIVE_DATA_KEYS = new Set([
  'date_of_birth', 'birth_date', 'dob',
  'cnp', 'personal_numeric_code', 'national_id', 'national_id_number',
  'personal_id', 'personal_id_number', 'passport', 'passport_number',
  'identity_card', 'identity_card_number', 'id_card_number',
  'home_address', 'personal_address', 'residential_address',
  'home_phone', 'personal_phone', 'personal_email', 'private_email',
  'password', 'password_hash', 'passcode', 'pin', 'api_key', 'secret',
  'access_token', 'refresh_token', 'session_token', 'private_key',
  'card_number', 'credit_card', 'cvv', 'bank_account_credentials',
  'medical_record', 'health_data', 'religion', 'political_affiliation',
]);
const PUBLIC_EMAIL_FACTS = new Set(['public_emails', 'public_role_email', 'role_email']);
const AUTHORITATIVE_CONTACT_SOURCE_TYPES = new Set([
  'official_site', 'official_website', 'company_site', 'company_website',
  'regulator', 'regulatory_record', 'public_registry', 'government_registry',
  'government_record', 'public_authority', 'official_document',
]);

const DEFAULT_FIELDS = [
  'legal_name',
  'cui',
  'registration_number',
  'jurisdiction',
  'entity_type',
  'entity_status',
  'registration_date',
  'vat_status',
  'e_factura_status',
  'caen_code',
  'caen_name',
  'registered_address',
  'registered_city',
  'registered_county',
  'official_website',
  'official_domain',
  'description',
  'public_emails',
  'public_phones',
  'contact_page',
  'key_contacts',
  'latest_revenue',
  'latest_net_profit',
  'latest_revenue_year',
  'latest_revenue_currency',
  'employee_count',
];
const SIGNAL_COLUMNS = ['signal_row_id', 'signal_resolution', 'signal_resolution_note'];
const GENERIC_NOT_ORGANIZATION_RATIONALE = 'The source row was classified as not an organization; identifying values were withheld.';
const NATURAL_PERSON_REDACTION = '[redacted-natural-person]';
const SENSITIVE_DATA_REDACTION = '[redacted-sensitive-data]';
const SENSITIVE_SOURCE_HEADERS = new Set([...SENSITIVE_DATA_KEYS]);

const HELP = `Validate enrichment and export an evidence-backed flat CSV plus JSON sidecar.

Usage:
  node export-dataset.mjs --worklist <worklist.json> --enrichment <enrichment.json> --output <enriched.csv> [options]

Required:
  --worklist <path>        JSON created by prepare-dataset.mjs.
  --enrichment <path>      Resolution/enrichment JSON described below.
  --output <path>          Destination CSV.

Options:
  --evidence-output <path> Override the sidecar path. By default, enriched.csv
                           produces enriched.evidence.json beside it.
  --overwrite              Replace both output artifacts if either already exists.
                           Without this flag, existing output is never overwritten.
  -h, --help               Show this help.

Enrichment schema:
  {
    "request": { "fields": ["legal_name", "industry"] },
    "resolutions": [
      {
        "entity_id": "ent_...",
        "status": "confirmed | probable | ambiguous | unresolved | not-organization",
        "legal_name": "Canonical legal name or null",
        "confidence": 0.95,
        "rationale": "Required short identity-resolution reason",
        "evidence": [
          { "url": "https://...", "retrieved_at": "YYYY-MM-DDTHH:MM:SSZ", "relationship": "supports", "observed_value": "Canonical legal name" }
        ],
        "facts": {
          "industry": {
            "value": "Beverage distribution",
            "confidence": "high",
            "status": "supported",
            "evidence": [{ "url": "https://...", "retrieved_at": "YYYY-MM-DDTHH:MM:SSZ", "relationship": "supports", "observed_value": "Beverage distribution" }]
          }
        },
        "notes": "optional limitations"
      }
    ]
  }

The top-level value may also be the resolutions array itself. canonical_name or
resolved_name may be used instead of legal_name; resolution_evidence may be used
instead of evidence. Each worklist entity must occur exactly once. confirmed and
probable resolutions require supporting provenance. Probable resolutions require
two independent supporting sources. Provenance uses a public URL, stable
tool_result_reference, or input_reference plus locator and a retrieval date. Every
resolution requires rationale (notes is accepted as an alias); ambiguous
resolutions require at least two candidates with their own supporting provenance and
must not select an entity. Every non-null fact requires its own supporting evidence.
For confirmed/probable entities, every effective requested field must be explicitly
attempted (use a null fact with not_found/conflicted/not_applicable when unavailable).
Fact values may be scalars, arrays, or objects, but must be wrapped as
{value, evidence}. Public B2B contact data is allowed, including named professional
contacts, work email addresses, business phone numbers, professional profile URLs,
and registered-office addresses. public_emails (plus the legacy public_role_email
and role_email aliases), public_phones, and key_contacts must be literally observed
on the verified official website or an authoritative regulator, registry, authority,
or official document. Credentials, government identity numbers, birth dates, home/private contact
details, and other sensitive personal data are rejected or redacted. The optional top-level source object may
set list_claim, as_of, list_locator, publisher, and title; run may provide validated
warnings[] and source_failures[].

CSV behavior:
  Every original worklist row is retained. Original columns come first, followed by
  signal_row_id, signal_resolution, signal_resolution_note, then one
  enriched_<field> column per effective field. With no request.fields, the Standard
  Company Profile is used. With request.fields, only that effective list (plus
  legal_name) is emitted; unrequested facts are not appended. An explicit Standard
  field set still has profile "standard".
  Object/array values are JSON-encoded in their cell. To prevent spreadsheet formula execution, serialized
  cells beginning (after any whitespace) with =, +, -, or @ receive a leading apostrophe
  in CSV only; privacy-safe logical originals remain in the evidence JSON. The evidence JSON
  contains source metadata, every source row, resolution/fact/evidence record,
  status counts, and coverage metrics.

Example:
  node export-dataset.mjs --worklist worklist.json --enrichment enrichment.json --output enriched.csv
`;

class CliError extends Error {}

function fail(message) {
  throw new CliError(message);
}

function parseArgs(argv) {
  const valueOptions = new Set(['--worklist', '--enrichment', '--output', '--evidence-output']);
  const flagOptions = new Set(['--overwrite']);
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      result.help = true;
      continue;
    }
    if (!token.startsWith('--')) fail(`Unexpected positional argument: ${token}`);
    const equalsAt = token.indexOf('=');
    const option = equalsAt === -1 ? token : token.slice(0, equalsAt);
    if (flagOptions.has(option)) {
      if (equalsAt !== -1) fail(`${option} does not take a value.`);
      const key = option.slice(2).replaceAll('-', '_');
      if (Object.hasOwn(result, key)) fail(`Option supplied more than once: ${option}`);
      result[key] = true;
      continue;
    }
    if (!valueOptions.has(option)) fail(`Unknown option: ${option}`);
    const key = option.slice(2).replaceAll('-', '_');
    if (Object.hasOwn(result, key)) fail(`Option supplied more than once: ${option}`);
    let value;
    if (equalsAt !== -1) {
      value = token.slice(equalsAt + 1);
    } else {
      index += 1;
      if (index >= argv.length || argv[index].startsWith('--')) fail(`Missing value for ${option}`);
      value = argv[index];
    }
    if (!value) fail(`Empty value for ${option}`);
    result[key] = value;
  }
  return result;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertLocalPath(value, label) {
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(value)) fail(`${label} must be a local file path.`);
  return resolve(value);
}

async function readJson(path, label) {
  let fileStat;
  try {
    fileStat = await stat(path);
  } catch (error) {
    fail(`Cannot read ${label} ${path}: ${error?.message ?? String(error)}`);
  }
  if (!fileStat.isFile()) fail(`${label} is not a file: ${path}`);
  if (fileStat.size > MAX_JSON_BYTES) fail(`${label} is larger than the ${MAX_JSON_BYTES / 1024 / 1024} MiB limit.`);
  let bytes;
  try {
    bytes = await readFile(path);
  } catch (error) {
    fail(`Cannot read ${label} ${path}: ${error?.message ?? String(error)}`);
  }
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, ''));
  } catch (error) {
    fail(`${label} is not valid JSON: ${error.message}`);
  }
  return { value, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function defaultEvidencePath(outputPath) {
  const extension = extname(outputPath);
  const stem = extension ? basename(outputPath, extension) : basename(outputPath);
  return resolve(dirname(outputPath), `${stem}.evidence.json`);
}

function normalizeStatus(value, context) {
  if (typeof value !== 'string' || !value.trim()) fail(`${context}.status must be a non-empty string.`);
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!RESOLUTION_STATUSES.has(normalized)) {
    fail(`${context}.status "${value}" is unsupported. Allowed: confirmed, probable, ambiguous, unresolved, not-organization`);
  }
  return normalized;
}

function outputStatus(value) {
  return value === 'not_organization' ? 'not-organization' : value;
}

function normalizeConfidence(value, context) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 1) fail(`${context} numeric confidence must be between 0 and 1.`);
    return value;
  }
  if (typeof value === 'string' && ['low', 'medium', 'high'].includes(value.trim().toLowerCase())) {
    return value.trim().toLowerCase();
  }
  fail(`${context} confidence must be 0..1 or low, medium, or high.`);
}

function normalizeSensitiveKey(key) {
  return String(key).replace(/([a-z\d])([A-Z])/g, '$1_$2').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function isProhibitedSensitivePath(path) {
  const normalized = path.map(normalizeSensitiveKey).filter(Boolean).join('_');
  return SENSITIVE_DATA_KEYS.has(normalized)
    || /(^|_)(password|passcode|api_key|secret|access_token|refresh_token|session_token|private_key|cvv)($|_)/.test(normalized)
    || /(^|_)(cnp|date_of_birth|birth_date|passport_number|identity_card_number|national_id_number)($|_)/.test(normalized)
    || /(^|_)(home|personal|private|residential)(?:_[a-z0-9]+)*_(address|street|city|locality|county|state|province|postcode|postal_code|zip|house_number|building|apartment|email|phone|mobile|telephone)($|_)/.test(normalized)
    || /(^|_)(medical_record|health_data|religion|political_affiliation)($|_)/.test(normalized);
}

function isProhibitedSensitiveKey(key) {
  return isProhibitedSensitivePath([key]);
}

function obviousSensitiveStringReason(value) {
  if (/\bCNP\s*(?::|=|nr\.?\s*)?\s*[1-9]\d{12}\b/iu.test(value)) return 'government personal identifier';
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u.test(value)) return 'private key';
  if (/\b(?:password|passcode|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|session[ _-]?token|private[ _-]?key|secret)\s*[:=]\s*(?!\[?redacted\b)\S{4,}/iu.test(value)) {
    return 'credential';
  }
  return null;
}

function assertNoSensitiveData(value, context = 'enrichment', seen = new Set(), semanticPath = []) {
  if (typeof value === 'string') {
    const reason = obviousSensitiveStringReason(value);
    if (reason) fail(`${context} contains an obvious ${reason} and is outside this exporter.`);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveData(item, `${context}[${index}]`, seen, semanticPath));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const childSemanticPath = [...semanticPath, key];
    if (isProhibitedSensitivePath(childSemanticPath)) {
      fail(`${context}.${key} is sensitive personal or credential data and is outside this exporter.`);
    }
    assertNoSensitiveData(child, `${context}.${key}`, seen, childSemanticPath);
  }
}

function emailAddressesFrom(value, context) {
  const addresses = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some((item) => typeof item !== 'string')) {
    fail(`${context}.value must be an email string or a non-empty array of email strings.`);
  }
  return addresses.map((address, index) => {
    const trimmed = address.trim().toLowerCase();
    const match = /^([a-z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(trimmed);
    if (!match) fail(`${context}.value${addresses.length > 1 ? `[${index}]` : ''} is not a valid email address.`);
    return { address: trimmed, domain: match[2].toLowerCase() };
  });
}

function contactStringsFrom(value, context, label) {
  const values = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(values) || values.length === 0 || values.some((item) => typeof item !== 'string' || !item.trim())) {
    fail(`${context}.value must be a ${label} string or a non-empty array of ${label} strings.`);
  }
  return values.map((item) => item.trim());
}

function assertLiteralSupportingEvidence(values, evidence, context) {
  for (const value of values) {
    const hasLiteralEvidence = evidence.some((record) => record.relationship === 'supports'
      && typeof record.observed_value === 'string'
      && record.observed_value.toLowerCase().includes(value.toLowerCase()));
    if (!hasLiteralEvidence) {
      fail(`${context} must include supporting evidence whose observed_value contains ${value} literally.`);
    }
  }
}

function authoritativeContactEvidence(evidence, facts) {
  const website = facts.get('official_website')?.value;
  const officialHost = typeof website === 'string'
    ? new URL(website).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    : null;
  const officialDomain = facts.get('official_domain')?.value ?? null;
  return supportingEvidence(evidence).filter((record) => {
    const sourceType = record.source_type ? normalizeSensitiveKey(record.source_type) : null;
    if (sourceType && AUTHORITATIVE_CONTACT_SOURCE_TYPES.has(sourceType)) return true;
    if (!record.url) return false;
    const host = new URL(record.url).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    if (officialHost && host === officialHost) return true;
    return typeof officialDomain === 'string' && (host === officialDomain || host.endsWith(`.${officialDomain}`));
  });
}

function assertAuthoritativeContactEvidence(values, fact, facts, context) {
  const authoritative = authoritativeContactEvidence(fact.evidence, facts);
  if (authoritative.length === 0) {
    fail(`${context} requires supporting evidence from the verified official website, a regulator, public registry, public authority, or official document.`);
  }
  assertLiteralSupportingEvidence(values, authoritative, context);
}

function isValidCalendarDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText] = match;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return false;
  return date.getUTCFullYear() === Number(yearText)
    && date.getUTCMonth() + 1 === Number(monthText)
    && date.getUTCDate() === Number(dayText);
}

function validateKeyContacts(value, context) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    fail(`${context}.value must be a non-empty array of at most 100 public professional contact objects.`);
  }
  for (const [index, contact] of value.entries()) {
    const itemContext = `${context}.value[${index}]`;
    if (!isPlainObject(contact)) fail(`${itemContext} must be an object.`);
    if (typeof contact.name !== 'string' || !contact.name.trim()) fail(`${itemContext}.name is required.`);
    if (![contact.role, contact.title, contact.department].some((item) => typeof item === 'string' && item.trim())) {
      fail(`${itemContext} requires role, title, or department.`);
    }
    if (contact.email !== undefined && contact.email !== null) emailAddressesFrom(contact.email, `${itemContext}.email`);
    if (contact.phone !== undefined && contact.phone !== null) contactStringsFrom(contact.phone, `${itemContext}.phone`, 'phone');
    for (const key of ['profile_url', 'source_url']) {
      if (contact[key] !== undefined && contact[key] !== null) normalizeHttpUrl(contact[key], `${itemContext}.${key}`);
    }
    assertNoSensitiveData(contact, itemContext);
  }
}

function validateStandardFactValue(name, value, context) {
  const normalizedName = normalizeSensitiveKey(name);
  if (['official_website', 'contact_page'].includes(normalizedName)) {
    normalizeHttpUrl(value, `${context}.value`);
  } else if (normalizedName === 'official_domain') {
    if (typeof value !== 'string' || value !== value.toLowerCase() || value.startsWith('www.')
        || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)) {
      fail(`${context}.value must be a lowercase domain without scheme, path, port, or www.`);
    }
  } else if (['jurisdiction', 'hq_country'].includes(normalizedName)) {
    if (typeof value !== 'string' || !/^[A-Z]{2}$/.test(value)) fail(`${context}.value must be an ISO 3166-1 alpha-2 code.`);
  } else if (['founded_year', 'latest_revenue_year'].includes(normalizedName)) {
    if (!/^\d{4}$/.test(String(value))) fail(`${context}.value must be a four-digit year.`);
  } else if (normalizedName === 'registration_date') {
    if (typeof value !== 'string' || !isValidCalendarDate(value)) {
      fail(`${context}.value must be a valid YYYY-MM-DD date.`);
    }
  } else if (normalizedName === 'latest_revenue') {
    if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) {
      fail(`${context}.value must be an ungrouped non-negative decimal string without a symbol or exponent.`);
    }
  } else if (normalizedName === 'latest_net_profit') {
    if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)) {
      fail(`${context}.value must be an ungrouped signed decimal string without a symbol or exponent.`);
    }
  } else if (normalizedName === 'latest_revenue_currency') {
    if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) fail(`${context}.value must be an ISO 4217 currency code.`);
  } else if (normalizedName === 'employee_range') {
    if (typeof value !== 'string' || !/^(?:\d+-\d+|\d+|\d+\+|<=\d+)$/.test(value)) {
      fail(`${context}.value must use N-M, N+, <=N, or N.`);
    }
  } else if (normalizedName === 'employee_count') {
    if (!Number.isInteger(value) || value < 0) fail(`${context}.value must be a non-negative integer.`);
  } else if (normalizedName === 'cui') {
    if (typeof value !== 'string' || !/^(?!0+$)\d{1,10}$/.test(value)) fail(`${context}.value must be a positive Romanian CUI containing 1-10 digits without the RO prefix.`);
  } else if (normalizedName === 'caen_code') {
    if (typeof value !== 'string' || !/^\d{4}$/.test(value)) fail(`${context}.value must be a four-digit CAEN code string.`);
  } else if (['vat_status', 'e_factura_status'].includes(normalizedName)) {
    if (typeof value !== 'boolean') fail(`${context}.value must be boolean.`);
  } else if (['registration_id', 'registration_number'].includes(normalizedName) && typeof value !== 'string') {
    fail(`${context}.value must be a string so prefixes and leading zeroes are preserved.`);
  }
}

function normalizeHttpUrl(value, context) {
  if (typeof value !== 'string' || !value.trim()) fail(`${context} must be a non-empty URL string.`);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail(`${context} must be a valid absolute http(s) URL.`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) fail(`${context} must use http:// or https://.`);
  if (parsed.username || parsed.password) fail(`${context} must not contain embedded credentials.`);
  return parsed.href;
}

function normalizeDate(value, context) {
  if (typeof value !== 'string') fail(`${context} must be an ISO 8601 UTC timestamp ending in Z.`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) || Number.isNaN(Date.parse(value))) {
    fail(`${context} must be an ISO 8601 UTC timestamp ending in Z.`);
  }
  return value;
}

function optionalShortString(value, context, maxLength = 2_000) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(`${context} must be a string when supplied.`);
  if (value.length > maxLength) fail(`${context} exceeds ${maxLength} characters.`);
  return value;
}

function normalizeEvidence(value, context) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`${context} must be an array.`);
  return value.map((record, index) => {
    const itemContext = `${context}[${index}]`;
    if (!isPlainObject(record)) fail(`${itemContext} must be an object.`);
    const dateValue = record.retrieved_at ?? record.accessed_at ?? record.date;
    const normalized = {
      retrieved_at: normalizeDate(dateValue, `${itemContext}.retrieved_at`),
    };
    if (record.url !== undefined && record.url !== null) {
      normalized.url = normalizeHttpUrl(record.url, `${itemContext}.url`);
    }
    const title = optionalShortString(record.title, `${itemContext}.title`, 500);
    const publisher = optionalShortString(record.publisher, `${itemContext}.publisher`, 300);
    const quote = optionalShortString(record.quote, `${itemContext}.quote`, 2_000);
    const note = optionalShortString(record.note, `${itemContext}.note`, 2_000);
    if (title !== null) normalized.title = title;
    if (publisher !== null) normalized.publisher = publisher;
    if (quote !== null) normalized.quote = quote;
    if (note !== null) normalized.note = note;
    for (const [key, maximum] of [
      ['source_type', 100],
      ['locator', 500],
      ['observed_value', 2_000],
      ['input_reference', 500],
      ['tool_result_reference', 500],
    ]) {
      const optional = optionalShortString(record[key], `${itemContext}.${key}`, maximum);
      if (optional !== null) normalized[key] = optional;
    }
    if (!normalized.url && !normalized.tool_result_reference
        && !(normalized.input_reference && normalized.locator)) {
      fail(`${itemContext} requires a public URL, a stable tool_result_reference, or input_reference plus locator.`);
    }
    if (record.relationship !== undefined) {
      if (!['supports', 'contradicts', 'checked'].includes(record.relationship)) {
        fail(`${itemContext}.relationship must be supports, contradicts, or checked.`);
      }
      normalized.relationship = record.relationship;
    } else {
      normalized.relationship = 'supports';
    }
    if (record.supports !== undefined) {
      if (!Array.isArray(record.supports) || record.supports.some((item) => typeof item !== 'string')) {
        fail(`${itemContext}.supports must be an array of strings.`);
      }
      normalized.supports = [...record.supports];
    }
    for (const [key, item] of Object.entries(normalized)) assertNoSensitiveData(item, `${itemContext}.${key}`);
    return normalized;
  });
}

function supportingEvidence(evidence) {
  return evidence.filter((record) => record.relationship === 'supports');
}

function evidenceSourceKey(record) {
  if (record.publisher?.trim()) return `publisher:${record.publisher.trim().toLowerCase()}`;
  if (record.url) return `host:${new URL(record.url).hostname.toLowerCase().replace(/^www\./, '')}`;
  if (record.tool_result_reference) return `tool:${record.tool_result_reference}`;
  return `input:${record.input_reference}`;
}

function normalizeFact(name, record, context) {
  const normalizedKey = normalizeSensitiveKey(name);
  const isPublicEmail = PUBLIC_EMAIL_FACTS.has(normalizedKey);
  if (!/^[a-z][a-z0-9_]*$/.test(name) || ['__proto__', 'prototype', 'constructor'].includes(name)
      || isProhibitedSensitiveKey(normalizedKey)) {
    fail(`${context} is not an allowed lower_snake_case public business fact name.`);
  }
  if (record === null) {
    return { value: null, confidence: null, status: 'not_found', as_of: null, retrieved_at: null, evidence: [], note: null };
  }
  if (!isPlainObject(record) || !Object.hasOwn(record, 'value')) {
    fail(`${context} must be null or an object shaped as {value, evidence, confidence?, status?}.`);
  }
  if (record.evidence !== undefined && record.provenance !== undefined) {
    fail(`${context} must use evidence or provenance, not both.`);
  }
  const evidence = normalizeEvidence(record.evidence ?? record.provenance, `${context}.evidence`);
  if (record.value !== null && record.value !== undefined && evidence.length === 0) {
    fail(`${context} has a non-null value but no evidence URL/date.`);
  }
  if (record.value !== null && record.value !== undefined && supportingEvidence(evidence).length === 0) {
    fail(`${context} has a non-null value but no provenance item with relationship supports.`);
  }
  if (record.value !== null && record.value !== undefined) {
    if (isPublicEmail) emailAddressesFrom(record.value, context);
    if (normalizedKey === 'public_phones') contactStringsFrom(record.value, context, 'phone');
    if (normalizedKey === 'key_contacts') validateKeyContacts(record.value, context);
    assertNoSensitiveData(record.value, `${context}.value`);
    validateStandardFactValue(name, record.value, context);
  }
  const status = record.status === undefined || record.status === null
    ? (record.value === null || record.value === undefined ? 'not_found' : 'supported')
    : optionalShortString(record.status, `${context}.status`, 100)?.toLowerCase().replace(/[\s-]+/g, '_');
  if (!FIELD_STATUSES.has(status)) {
    fail(`${context}.status must be supported, derived, conflicted, not_found, or not_applicable.`);
  }
  if (['conflicted', 'not_found', 'not_applicable'].includes(status) && record.value !== null && record.value !== undefined) {
    fail(`${context} status ${status} requires value null.`);
  }
  const note = optionalShortString(record.note ?? record.notes, `${context}.note`, 2_000);
  let asOf = record.as_of ?? null;
  if (asOf !== null && !['string', 'number'].includes(typeof asOf)) fail(`${context}.as_of must be a string, number, or null.`);
  if (asOf !== null) asOf = String(asOf);
  const retrievedAt = record.retrieved_at === undefined || record.retrieved_at === null
    ? (evidence[0]?.retrieved_at ?? null)
    : normalizeDate(record.retrieved_at, `${context}.retrieved_at`);
  const result = {
    value: record.value ?? null,
    confidence: normalizeConfidence(record.confidence, `${context}.confidence`),
    status,
    as_of: asOf,
    retrieved_at: retrievedAt,
    evidence,
    note,
  };
  return result;
}

function chooseCanonicalName(resolution, context) {
  const values = [resolution.legal_name, resolution.canonical_name, resolution.resolved_name, resolution.resolved_legal_name]
    .filter((value) => value !== undefined && value !== null && value !== '');
  if (values.some((value) => typeof value !== 'string')) fail(`${context} legal/canonical/resolved name must be a string or null.`);
  const distinct = [...new Set(values)];
  if (distinct.length > 1) fail(`${context} supplies conflicting legal_name/canonical_name/resolved_name/resolved_legal_name values.`);
  return distinct[0] ?? null;
}

function normalizeStringArray(value, context, maximumItems = 100) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maximumItems || value.some((item) => typeof item !== 'string')) {
    fail(`${context} must be an array of at most ${maximumItems} strings.`);
  }
  value.forEach((item, index) => assertNoSensitiveData(item, `${context}[${index}]`));
  return [...value];
}

function normalizeTopLevelMetadata(enrichment) {
  if (Array.isArray(enrichment)) return { source: {}, run: { warnings: [], source_failures: [] } };
  const sourceValue = enrichment.source ?? {};
  const runValue = enrichment.run ?? {};
  if (!isPlainObject(sourceValue)) fail('enrichment.source must be an object.');
  if (!isPlainObject(runValue)) fail('enrichment.run must be an object.');
  for (const key of Object.keys(runValue)) if (!['warnings', 'source_failures'].includes(key)) fail(`enrichment.run.${key} is unsupported.`);
  const allowedSource = new Set(['list_claim', 'as_of', 'list_locator', 'publisher', 'title']);
  for (const key of Object.keys(sourceValue)) if (!allowedSource.has(key)) fail(`enrichment.source.${key} is unsupported.`);
  const source = {};
  for (const [key, maximum] of [['list_claim', 2_000], ['list_locator', 500], ['publisher', 300], ['title', 500]]) {
    const normalized = optionalShortString(sourceValue[key], `enrichment.source.${key}`, maximum);
    if (normalized !== null) {
      assertNoSensitiveData(normalized, `enrichment.source.${key}`);
      source[key] = normalized;
    }
  }
  if (sourceValue.as_of !== undefined && sourceValue.as_of !== null) {
    if (!['string', 'number'].includes(typeof sourceValue.as_of)) fail('enrichment.source.as_of must be a string, number, or null.');
    source.as_of = String(sourceValue.as_of);
  } else source.as_of = null;
  const warnings = normalizeStringArray(runValue.warnings, 'enrichment.run.warnings');
  const failuresValue = runValue.source_failures ?? [];
  if (!Array.isArray(failuresValue) || failuresValue.length > 100) fail('enrichment.run.source_failures must be an array of at most 100 items.');
  const sourceFailures = failuresValue.map((item, index) => {
    const context = `enrichment.run.source_failures[${index}]`;
    if (typeof item === 'string') {
      if (!item.trim() || item.length > 2_000) fail(`${context} must be a non-empty string of at most 2000 characters.`);
      assertNoSensitiveData(item, context);
      return item;
    }
    if (!isPlainObject(item)) fail(`${context} must be a string or object.`);
    const allowed = new Set(['source', 'source_type', 'publisher', 'title', 'url', 'locator', 'reason', 'error', 'retrieved_at']);
    for (const key of Object.keys(item)) if (!allowed.has(key)) fail(`${context}.${key} is unsupported.`);
    const result = {};
    for (const key of allowed) {
      if (item[key] === undefined || item[key] === null) continue;
      result[key] = key === 'url' ? normalizeHttpUrl(item[key], `${context}.url`)
        : key === 'retrieved_at' ? normalizeDate(item[key], `${context}.retrieved_at`)
          : optionalShortString(item[key], `${context}.${key}`, 2_000);
      assertNoSensitiveData(result[key], `${context}.${key}`);
    }
    if (!result.reason && !result.error) fail(`${context} requires reason or error.`);
    return result;
  });
  return { source, run: { warnings, source_failures: sourceFailures } };
}

function normalizeCandidates(value, context) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`${context} must be an array.`);
  return value.map((candidate, index) => {
    const candidateContext = `${context}[${index}]`;
    if (!isPlainObject(candidate)) fail(`${candidateContext} must be an object.`);
    const legalName = optionalShortString(candidate.legal_name, `${candidateContext}.legal_name`, 1_000);
    const jurisdiction = optionalShortString(candidate.jurisdiction, `${candidateContext}.jurisdiction`, 200);
    const registrationId = optionalShortString(candidate.registration_id, `${candidateContext}.registration_id`, 300);
    const rationale = optionalShortString(candidate.rationale, `${candidateContext}.rationale`, 3_000);
    const provenance = normalizeEvidence(candidate.provenance ?? candidate.evidence, `${candidateContext}.provenance`);
    if (!rationale?.trim()) fail(`${candidateContext}.rationale is required.`);
    if (provenance.length === 0) fail(`${candidateContext} requires provenance with a URL and retrieval date.`);
    if (supportingEvidence(provenance).length === 0) fail(`${candidateContext} requires supporting provenance.`);
    if (legalName === null && registrationId === null) fail(`${candidateContext} requires legal_name or registration_id.`);
    for (const [key, item] of Object.entries({ legal_name: legalName, jurisdiction, registration_id: registrationId, rationale })) {
      if (item !== null) assertNoSensitiveData(item, `${candidateContext}.${key}`);
    }
    return { legal_name: legalName, jurisdiction, registration_id: registrationId, rationale, provenance };
  });
}

function normalizeResolution(resolution, index) {
  const context = `resolutions[${index}]`;
  if (!isPlainObject(resolution)) fail(`${context} must be an object.`);
  if (typeof resolution.entity_id !== 'string' || !resolution.entity_id.trim()) fail(`${context}.entity_id must be a non-empty string.`);
  const status = normalizeStatus(resolution.status ?? resolution.state, context);
  const resolutionEvidenceKeys = ['evidence', 'resolution_evidence', 'provenance'].filter((key) => resolution[key] !== undefined);
  if (resolutionEvidenceKeys.length > 1) {
    fail(`${context} must use only one of evidence, resolution_evidence, or provenance.`);
  }
  const evidence = normalizeEvidence(resolution[resolutionEvidenceKeys[0]], `${context}.evidence`);
  let legalName = chooseCanonicalName(resolution, context);
  let resolutionJurisdiction = optionalShortString(resolution.jurisdiction, `${context}.jurisdiction`, 200);
  let resolutionRegistrationId = optionalShortString(resolution.registration_id, `${context}.registration_id`, 300);
  const identityAttempts = new Set();
  if (['legal_name', 'canonical_name', 'resolved_name', 'resolved_legal_name'].some((key) => Object.hasOwn(resolution, key))) identityAttempts.add('legal_name');
  if (Object.hasOwn(resolution, 'jurisdiction')) identityAttempts.add('jurisdiction');
  if (Object.hasOwn(resolution, 'registration_id')) identityAttempts.add('registration_id');
  if ((EVIDENCED_RESOLUTION_STATUSES.has(status) || legalName !== null
      || resolutionJurisdiction !== null || resolutionRegistrationId !== null) && evidence.length === 0) {
    fail(`${context} has an evidenced resolution state or non-null identity fact but no resolution evidence URL/date.`);
  }
  if (resolution.facts !== undefined && resolution.fields !== undefined) fail(`${context} must use facts or fields, not both.`);
  const factsValue = resolution.facts ?? resolution.fields ?? {};
  if (!isPlainObject(factsValue)) fail(`${context}.facts must be an object.`);
  const facts = new Map();
  for (const [name, fact] of Object.entries(factsValue)) {
    facts.set(name, normalizeFact(name, fact, `${context}.facts.${name}`));
  }
  for (const [name, topValue] of Object.entries({ legal_name: legalName, jurisdiction: resolutionJurisdiction, registration_id: resolutionRegistrationId })) {
    const fact = facts.get(name);
    if (fact) identityAttempts.add(name);
    if (topValue !== null && fact && fact.value !== topValue) {
      fail(`${context} supplies conflicting top-level ${name} and facts.${name} values.`);
    }
  }
  legalName ??= facts.get('legal_name')?.value ?? null;
  resolutionJurisdiction ??= facts.get('jurisdiction')?.value ?? null;
  resolutionRegistrationId ??= facts.get('registration_id')?.value ?? null;
  if (resolutionRegistrationId !== null) validateStandardFactValue('registration_id', resolutionRegistrationId, `${context}.registration_id`);
  if (EVIDENCED_RESOLUTION_STATUSES.has(status) && supportingEvidence(evidence).length === 0) {
    fail(`${context} requires at least one resolution provenance item with relationship supports.`);
  }
  if (status === 'probable') {
    const independent = new Set(supportingEvidence(evidence).map(evidenceSourceKey));
    if (independent.size < 2) fail(`${context} is probable and requires two independent supporting sources.`);
  }
  const publicEmailFacts = ['public_emails', 'public_role_email', 'role_email'].filter((name) => facts.has(name));
  if (publicEmailFacts.length > 1) fail(`${context}.facts must supply only one public email field or legacy alias.`);
  const publicEmailFact = facts.get(publicEmailFacts[0]);
  if (publicEmailFact?.value !== null && publicEmailFact?.value !== undefined) {
    const addresses = emailAddressesFrom(publicEmailFact.value, `${context}.facts.public_emails`);
    assertAuthoritativeContactEvidence(
      addresses.map(({ address }) => address),
      publicEmailFact,
      facts,
      `${context}.facts.public_emails`,
    );
  }
  const publicPhoneFact = facts.get('public_phones');
  if (publicPhoneFact?.value !== null && publicPhoneFact?.value !== undefined) {
    const phones = contactStringsFrom(publicPhoneFact.value, `${context}.facts.public_phones`, 'phone');
    assertAuthoritativeContactEvidence(phones, publicPhoneFact, facts, `${context}.facts.public_phones`);
  }
  const keyContactsFact = facts.get('key_contacts');
  if (keyContactsFact?.value !== null && keyContactsFact?.value !== undefined) {
    const literals = keyContactsFact.value.flatMap((contact) => [
      contact.name,
      ...(contact.email ? (Array.isArray(contact.email) ? contact.email : [contact.email]) : []),
      ...(contact.phone ? (Array.isArray(contact.phone) ? contact.phone : [contact.phone]) : []),
    ]);
    assertAuthoritativeContactEvidence(literals, keyContactsFact, facts, `${context}.facts.key_contacts`);
  }
  if (status === 'not_organization' && (legalName !== null || resolutionJurisdiction !== null
      || resolutionRegistrationId !== null || [...facts.values()].some((fact) => fact.value !== null))) {
    fail(`${context} is not-organization and must not carry organization identity or enrichment values.`);
  }
  const rationale = optionalShortString(resolution.rationale ?? resolution.notes ?? resolution.note, `${context}.rationale`, 5_000);
  const candidates = normalizeCandidates(resolution.candidates, `${context}.candidates`);
  const limitations = normalizeStringArray(resolution.limitations, `${context}.limitations`);
  if (status === 'ambiguous' && candidates.length < 2) fail(`${context} is ambiguous and requires at least two evidenced candidates.`);
  if (status !== 'ambiguous' && candidates.length > 0) fail(`${context} may supply candidates only when status is ambiguous.`);
  if (status === 'not_organization' && evidence.length > 0) fail(`${context} is not-organization and must not retain resolution provenance.`);
  if (['ambiguous', 'unresolved', 'not_organization'].includes(status)
      && (legalName !== null || resolutionJurisdiction !== null || resolutionRegistrationId !== null
        || [...facts.values()].some((fact) => fact.value !== null))) {
    fail(`${context} status ${outputStatus(status)} must not carry a selected identity or non-null entity-specific facts.`);
  }
  if (EVIDENCED_RESOLUTION_STATUSES.has(status) && legalName === null) fail(`${context} must select a supported legal_name.`);
  if (!rationale?.trim()) fail(`${context}.rationale (or notes) is required.`);
  for (const [key, item] of Object.entries({ legal_name: legalName, jurisdiction: resolutionJurisdiction, registration_id: resolutionRegistrationId, rationale })) {
    if (item !== null) assertNoSensitiveData(item, `${context}.${key}`);
  }
  return {
    entity_id: resolution.entity_id,
    status,
    legal_name: legalName,
    confidence: normalizeConfidence(resolution.confidence, `${context}.confidence`),
    evidence,
    facts,
    rationale,
    candidates,
    limitations,
    jurisdiction: resolutionJurisdiction,
    registration_id: resolutionRegistrationId,
    identity_attempts: identityAttempts,
  };
}

function validateWorklist(value) {
  if (!isPlainObject(value)) fail('Worklist root must be an object.');
  if (value.kind !== WORKLIST_KIND) fail(`Worklist kind must be "${WORKLIST_KIND}".`);
  if (!Array.isArray(value.entities) || !Array.isArray(value.rows)) fail('Worklist must contain entities[] and rows[].');
  if (value.entities.length === 0) fail('Worklist contains no entities.');

  const entities = new Map();
  for (const [index, entity] of value.entities.entries()) {
    if (!isPlainObject(entity) || typeof entity.entity_id !== 'string' || !entity.entity_id) {
      fail(`worklist.entities[${index}] has no valid entity_id.`);
    }
    if (entities.has(entity.entity_id)) fail(`Duplicate worklist entity_id: ${entity.entity_id}`);
    if (typeof entity.raw_name !== 'string' || !entity.raw_name.trim()) fail(`worklist.entities[${index}].raw_name must be non-blank.`);
    if (!Array.isArray(entity.row_ids)) fail(`worklist.entities[${index}].row_ids must be an array.`);
    entities.set(entity.entity_id, entity);
  }

  const rows = new Map();
  for (const [index, row] of value.rows.entries()) {
    if (!isPlainObject(row) || typeof row.row_id !== 'string' || !row.row_id) fail(`worklist.rows[${index}] has no valid row_id.`);
    if (rows.has(row.row_id)) fail(`Duplicate worklist row_id: ${row.row_id}`);
    if (row.entity_id !== null && row.entity_id !== undefined && !entities.has(row.entity_id)) {
      fail(`worklist.rows[${index}] references unknown entity_id ${row.entity_id}.`);
    }
    if (!Object.hasOwn(row, 'original')) fail(`worklist.rows[${index}] does not preserve original.`);
    rows.set(row.row_id, row);
  }

  for (const entity of entities.values()) {
    const expected = [...rows.values()].filter((row) => row.entity_id === entity.entity_id).map((row) => row.row_id).sort();
    const declared = [...entity.row_ids].sort();
    if (expected.length !== declared.length || expected.some((rowId, index) => rowId !== declared[index])) {
      fail(`Worklist row mapping is inconsistent for entity ${entity.entity_id}.`);
    }
  }
  return { entities, rows };
}

function validateResolutions(enrichment, worklistEntities) {
  const topLevelMetadata = normalizeTopLevelMetadata(enrichment);
  const source = Array.isArray(enrichment) ? enrichment : enrichment?.resolutions;
  if (!Array.isArray(source)) fail('Enrichment must be a resolutions array or an object containing resolutions[].');
  const resolutions = new Map();
  source.forEach((record, index) => {
    const normalized = normalizeResolution(record, index);
    if (!worklistEntities.has(normalized.entity_id)) fail(`Resolution references unknown entity_id: ${normalized.entity_id}`);
    if (resolutions.has(normalized.entity_id)) fail(`Entity ${normalized.entity_id} has more than one resolution.`);
    resolutions.set(normalized.entity_id, normalized);
  });
  const missing = [...worklistEntities.keys()].filter((entityId) => !resolutions.has(entityId));
  if (missing.length > 0) {
    const sample = missing.slice(0, 10).join(', ');
    fail(`Missing one resolution for ${missing.length} worklist entities: ${sample}${missing.length > 10 ? ', ...' : ''}`);
  }

  let explicitFields = null;
  if (!Array.isArray(enrichment) && enrichment.request?.fields !== undefined) {
    if (!Array.isArray(enrichment.request.fields) || enrichment.request.fields.some((field) => typeof field !== 'string')) {
      fail('enrichment.request.fields must be an array of lower_snake_case strings.');
    }
    explicitFields = enrichment.request.fields;
  }
  const requested = explicitFields ? [...explicitFields] : [...DEFAULT_FIELDS];
  const effectiveFields = [];
  const addField = (field) => {
    const canonical = ['role_email', 'public_role_email'].includes(field) ? 'public_emails' : field;
    if (!/^[a-z][a-z0-9_]*$/.test(canonical)) fail(`Requested field "${field}" must be lower_snake_case.`);
    if (isProhibitedSensitiveKey(canonical)) {
      fail(`Requested field "${field}" is sensitive personal or credential data and is prohibited.`);
    }
    if (!effectiveFields.includes(canonical)) effectiveFields.push(canonical);
  };
  addField('legal_name');
  requested.forEach(addField);
  const standardOnly = effectiveFields.every((field) => DEFAULT_FIELDS.includes(field))
    && DEFAULT_FIELDS.every((field) => effectiveFields.includes(field));
  for (const resolution of resolutions.values()) {
    if (EVIDENCED_RESOLUTION_STATUSES.has(resolution.status)) {
      for (const field of effectiveFields) {
        const attempted = ['legal_name', 'jurisdiction', 'registration_id'].includes(field)
          ? resolution.identity_attempts.has(field)
          : field === 'public_emails'
            ? ['public_emails', 'public_role_email', 'role_email'].some((name) => resolution.facts.has(name))
            : resolution.facts.has(field);
        if (!attempted) fail(`Entity ${resolution.entity_id} is ${resolution.status} but did not explicitly attempt requested field ${field}.`);
      }
    }
    const website = resolution.facts.get('official_website');
    const domain = resolution.facts.get('official_domain');
    if (domain?.value !== null && domain?.value !== undefined) {
      if (domain.status !== 'derived') fail(`Entity ${resolution.entity_id} official_domain must have status derived.`);
      if (!website?.value || website.status !== 'supported') fail(`Entity ${resolution.entity_id} official_domain requires a supported official_website.`);
      const hostname = new URL(website.value).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
      if (hostname !== domain.value && !hostname.endsWith(`.${domain.value}`)) {
        fail(`Entity ${resolution.entity_id} official_domain is not derived from official_website.`);
      }
    }
    const revenue = resolution.facts.get('latest_revenue');
    const netProfit = resolution.facts.get('latest_net_profit');
    const revenueYear = resolution.facts.get('latest_revenue_year');
    const revenueCurrency = resolution.facts.get('latest_revenue_currency');
    const employeeCount = resolution.facts.get('employee_count');
    const hasRevenue = revenue?.value !== null && revenue?.value !== undefined;
    const hasNetProfit = netProfit?.value !== null && netProfit?.value !== undefined;
    const hasEmployeeCount = employeeCount?.value !== null && employeeCount?.value !== undefined;
    if (hasRevenue) {
      if (typeof revenue.value !== 'string') fail(`Entity ${resolution.entity_id} latest_revenue must be a string.`);
    }
    if ((hasRevenue || hasNetProfit) && (!revenueYear?.value || !revenueCurrency?.value)) {
      fail(`Entity ${resolution.entity_id} revenue or net profit requires non-null latest_revenue_year and latest_revenue_currency facts.`);
    }
    if (hasEmployeeCount && !revenueYear?.value) {
      fail(`Entity ${resolution.entity_id} employee_count requires latest_revenue_year so its reporting period is explicit.`);
    }
    if (!hasRevenue && !hasNetProfit && !hasEmployeeCount
        && ((revenueYear?.value !== null && revenueYear?.value !== undefined)
          || (revenueCurrency?.value !== null && revenueCurrency?.value !== undefined))) {
      fail(`Entity ${resolution.entity_id} financial year/currency must not be populated without revenue, net profit, or employee count.`);
    }
  }
  return { resolutions, effectiveFields, profile: standardOnly ? 'standard' : 'custom', topLevelMetadata };
}

function serializeCellValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function csvCell(value, context, sanitizedCells) {
  let text = serializeCellValue(value);
  if (/^[\s\uFEFF]*[=+\-@]/u.test(text)) {
    text = `'${text}`;
    sanitizedCells.push({
      row_id: context.rowId,
      column: context.column,
      transform: 'prefix_apostrophe',
    });
  }
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function factValue(resolution, name) {
  return resolution.facts.get(name)?.value ?? null;
}

function outputRowId(rowId) {
  return rowId.replace(/^row_/, 'row-');
}

function isSensitiveSourceHeader(key) {
  const normalized = normalizeSensitiveKey(key);
  return SENSITIVE_SOURCE_HEADERS.has(normalized) || isProhibitedSensitiveKey(normalized);
}

function originalColumnSpecs(worklist) {
  const keys = [];
  const seen = new Set();
  if (Array.isArray(worklist.columns)) {
    for (const column of worklist.columns) {
      if (isPlainObject(column) && typeof column.key === 'string' && !seen.has(column.key)) {
        seen.add(column.key);
        keys.push(column.key);
      }
    }
  }
  for (const row of worklist.rows) {
    if (isPlainObject(row.original)) {
      for (const key of Object.keys(row.original)) {
        if (!seen.has(key)) {
          seen.add(key);
          keys.push(key);
        }
      }
    } else if (!seen.has('$value')) {
      seen.add('$value');
      keys.push('$value');
    }
  }

  const usedHeaders = new Set();
  return keys.map((key) => {
    const base = key === '$value' ? 'source_value' : key;
    let output = base;
    let suffix = 2;
    while (usedHeaders.has(output)) {
      output = `${base}__${suffix}`;
      suffix += 1;
    }
    usedHeaders.add(output);
    return { key, output, redact: isSensitiveSourceHeader(key) };
  });
}

function fieldValue(resolution, field) {
  if (field === 'legal_name') return resolution.legal_name ?? factValue(resolution, 'legal_name');
  if (field === 'jurisdiction') return resolution.jurisdiction ?? factValue(resolution, 'jurisdiction');
  if (field === 'registration_id') return resolution.registration_id ?? factValue(resolution, 'registration_id');
  if (field === 'public_emails') {
    return factValue(resolution, 'public_emails')
      ?? factValue(resolution, 'public_role_email')
      ?? factValue(resolution, 'role_email');
  }
  return factValue(resolution, field);
}

function appendHeader(base, occupied) {
  let actual = base;
  let suffix = 2;
  if (occupied.has(actual)) actual = `${base}__signal`;
  while (occupied.has(actual)) {
    actual = `${base}__signal_${suffix}`;
    suffix += 1;
  }
  occupied.add(actual);
  return actual;
}

function hasMaterialValue(value) {
  if (value === null || value === undefined || value === '') return false;
  if (Array.isArray(value)) return value.some(hasMaterialValue);
  if (isPlainObject(value)) return Object.values(value).some(hasMaterialValue);
  return true;
}

function redactNestedOriginal(value, rowId, column, path, redactions, semanticPath = []) {
  if (typeof value === 'string' && obviousSensitiveStringReason(value)) {
    redactions.push({ row_id: rowId, column, path, reason: 'embedded sensitive personal identifier or credential' });
    return SENSITIVE_DATA_REDACTION;
  }
  if (Array.isArray(value)) return value.map((item, index) => redactNestedOriginal(item, rowId, column, `${path}[${index}]`, redactions, semanticPath));
  if (!isPlainObject(value)) return value;
  const output = {};
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    const childSemanticPath = [...semanticPath, key];
    if (isProhibitedSensitivePath(childSemanticPath) && hasMaterialValue(child)) {
      output[key] = SENSITIVE_DATA_REDACTION;
      redactions.push({ row_id: rowId, column, path: childPath, reason: 'nested sensitive personal or credential source field' });
    } else {
      output[key] = redactNestedOriginal(child, rowId, column, childPath, redactions, childSemanticPath);
    }
  }
  return output;
}

function safeOriginalRecord(row, originalSpecs, redactions, redactAll = false) {
  const values = [];
  const record = {};
  const publicRowId = outputRowId(row.row_id);
  for (const spec of originalSpecs) {
    const raw = spec.key === '$value'
      ? (isPlainObject(row.original) ? row.original.$value : row.original)
      : (isPlainObject(row.original) ? row.original[spec.key] : null);
    if (redactAll && hasMaterialValue(raw)) {
      values.push(NATURAL_PERSON_REDACTION);
      record[spec.output] = NATURAL_PERSON_REDACTION;
      redactions.push({
        row_id: publicRowId,
        column: spec.output,
        reason: 'identifying source value from a not-organization row',
      });
    } else if (spec.redact && hasMaterialValue(raw)) {
      values.push(SENSITIVE_DATA_REDACTION);
      record[spec.output] = SENSITIVE_DATA_REDACTION;
      redactions.push({
        row_id: publicRowId,
        column: spec.output,
        reason: 'sensitive personal or credential source column',
      });
    } else {
      const safe = redactNestedOriginal(raw, publicRowId, spec.output, spec.output, redactions, [spec.key]);
      values.push(safe);
      record[spec.output] = safe;
    }
  }
  return { values, record };
}

function makeCsv(worklist, resolutions, effectiveFields) {
  const originalSpecs = originalColumnSpecs(worklist);
  const occupiedHeaders = new Set(originalSpecs.map((spec) => spec.output));
  const signalHeaders = Object.fromEntries(SIGNAL_COLUMNS.map((name) => [name, appendHeader(name, occupiedHeaders)]));
  const csvColumns = {};
  for (const field of effectiveFields) csvColumns[field] = appendHeader(`enriched_${field}`, occupiedHeaders);
  const headers = [
    ...originalSpecs.map((spec) => spec.output),
    ...SIGNAL_COLUMNS.map((name) => signalHeaders[name]),
    ...effectiveFields.map((field) => csvColumns[field]),
  ];
  const outputRows = [headers];
  const rowIds = [null];
  const redactions = [];
  const sourceRecords = new Map();

  for (const row of worklist.rows) {
    const resolution = row.entity_id === null || row.entity_id === undefined ? null : resolutions.get(row.entity_id);
    const isNotOrganization = !resolution || resolution.status === 'not_organization';
    const safe = safeOriginalRecord(row, originalSpecs, redactions, isNotOrganization);
    sourceRecords.set(row.row_id, safe.record);
    const publicRowId = outputRowId(row.row_id);
    if (row.entity_id === null || row.entity_id === undefined) {
      outputRows.push([
        ...safe.values,
        publicRowId,
        'not-organization',
        GENERIC_NOT_ORGANIZATION_RATIONALE,
        ...effectiveFields.map(() => ''),
      ]);
      rowIds.push(publicRowId);
      continue;
    }

    outputRows.push([
      ...safe.values,
      publicRowId,
      outputStatus(resolution.status),
      resolution.status === 'not_organization' ? GENERIC_NOT_ORGANIZATION_RATIONALE : (resolution.rationale ?? ''),
      ...effectiveFields.map((field) => fieldValue(resolution, field) ?? ''),
    ]);
    rowIds.push(publicRowId);
  }

  const sanitizedCells = [];
  const csv = `${outputRows.map((row, rowIndex) => row.map((value, columnIndex) => csvCell(
    value,
    { rowId: rowIds[rowIndex], column: headers[columnIndex] },
    sanitizedCells,
  )).join(',')).join('\r\n')}\r\n`;
  return {
    csv,
    csvColumns: {
      signal_row_id: signalHeaders.signal_row_id,
      signal_resolution: signalHeaders.signal_resolution,
      signal_resolution_note: signalHeaders.signal_resolution_note,
      ...csvColumns,
    },
    redactions,
    sanitizedCells,
    sourceRecords,
    originalSpecs,
  };
}

function percentage(numerator, denominator) {
  if (denominator === 0) return null;
  return Number(((numerator / denominator) * 100).toFixed(2));
}

function factForRequestedField(resolution, field) {
  if (resolution.status === 'not_organization') {
    return {
      value: null,
      status: 'not_applicable',
      as_of: null,
      retrieved_at: null,
      provenance: [],
      note: GENERIC_NOT_ORGANIZATION_RATIONALE,
      confidence: null,
    };
  }
  const resolutionIdentityValue = field === 'legal_name'
    ? resolution.legal_name
    : field === 'jurisdiction'
      ? resolution.jurisdiction
      : field === 'registration_id'
        ? resolution.registration_id
        : null;
  if (resolutionIdentityValue !== null) {
    return {
      value: resolutionIdentityValue,
      status: 'supported',
      as_of: null,
      retrieved_at: resolution.evidence[0]?.retrieved_at ?? null,
      provenance: resolution.evidence,
      note: null,
      confidence: resolution.confidence,
    };
  }
  const fact = field === 'public_emails'
    ? (resolution.facts.get('public_emails') ?? resolution.facts.get('public_role_email') ?? resolution.facts.get('role_email'))
    : resolution.facts.get(field);
  if (fact) {
    return {
      value: fact.value,
      status: fact.status,
      as_of: fact.as_of,
      retrieved_at: fact.retrieved_at,
      provenance: fact.evidence,
      note: fact.note,
      confidence: fact.confidence,
    };
  }
  const notApplicable = resolution.status === 'not_organization';
  return {
    value: null,
    status: notApplicable ? 'not_applicable' : 'not_found',
    as_of: null,
    retrieved_at: null,
    provenance: [],
    note: notApplicable
      ? 'The source row was not resolved as an organization.'
      : 'No supported value was supplied in the enrichment record.',
    confidence: null,
  };
}

function sourceLocator(position) {
  if (!position || typeof position !== 'object') return position === null || position === undefined ? null : String(position);
  if (position.table !== undefined && position.row !== undefined) return `table ${position.table}, row ${position.row}`;
  if (position.line !== undefined) return `line ${position.line}`;
  if (position.json_pointer !== undefined) return `JSON ${position.json_pointer}`;
  if (position.record !== undefined) return `record ${position.record}`;
  return JSON.stringify(position);
}

function inputProvenance(worklist, row, locator, sourceMetadata, redactObserved = false) {
  const retrievedAt = worklist.input?.fetched_at ?? worklist.created_at ?? null;
  const record = {
    source_type: 'input_source',
    locator,
    relationship: 'supports',
    retrieved_at: retrievedAt,
  };
  if (!redactObserved && row.raw_name !== null && row.raw_name !== undefined) record.observed_value = row.raw_name;
  if (worklist.input?.source_url) record.url = worklist.input.source_url;
  record.input_reference = worklist.input?.file ?? 'supplied input';
  if (sourceMetadata.publisher) record.publisher = sourceMetadata.publisher;
  if (sourceMetadata.title) record.title = sourceMetadata.title;
  return [record];
}

function emptyRowFields(effectiveFields) {
  return Object.fromEntries(effectiveFields.map((field) => [field, {
    value: null,
    status: 'not_applicable',
    as_of: null,
    retrieved_at: null,
    provenance: [],
    note: GENERIC_NOT_ORGANIZATION_RATIONALE,
    confidence: null,
  }]));
}

function makeEvidenceSidecar(worklist, resolutions, request, csvData, metadata) {
  const generatedAt = new Date().toISOString();
  const runId = `run_${createHash('sha256').update(`${metadata.worklistSha256}\0${metadata.enrichmentSha256}`).digest('hex').slice(0, 16)}`;
  const sourceMetadata = {
    list_claim: metadata.topLevelMetadata.source.list_claim ?? worklist.input?.list_claim,
    as_of: metadata.topLevelMetadata.source.as_of ?? worklist.input?.as_of ?? null,
    list_locator: metadata.topLevelMetadata.source.list_locator ?? worklist.input?.list_locator,
    publisher: metadata.topLevelMetadata.source.publisher ?? worklist.input?.publisher,
    title: metadata.topLevelMetadata.source.title ?? worklist.input?.title,
  };
  for (const [key, maximum] of [['list_claim', 2_000], ['list_locator', 500], ['publisher', 300], ['title', 500]]) {
    if (sourceMetadata[key] === undefined || sourceMetadata[key] === null) continue;
    sourceMetadata[key] = optionalShortString(sourceMetadata[key], `worklist.input.${key}`, maximum);
    assertNoSensitiveData(sourceMetadata[key], `worklist.input.${key}`);
  }
  if (sourceMetadata.as_of !== null && sourceMetadata.as_of !== undefined) {
    if (!['string', 'number'].includes(typeof sourceMetadata.as_of)) fail('worklist.input.as_of must be a string, number, or null.');
    sourceMetadata.as_of = String(sourceMetadata.as_of);
  } else sourceMetadata.as_of = null;
  const resolutionCounts = {
    confirmed: 0,
    probable: 0,
    ambiguous: 0,
    unresolved: 0,
    'not-organization': 0,
  };
  let nonNullFieldClaims = 0;
  let nonNullFieldClaimsWithEvidence = 0;
  let confirmedOrProbableRows = 0;
  let confirmedOrProbableRowsWithEvidence = 0;

  const rows = worklist.rows.map((row) => {
    const publicRowId = outputRowId(row.row_id);
    const locator = sourceLocator(row.source_position);
    const resolution = row.entity_id === null || row.entity_id === undefined ? null : resolutions.get(row.entity_id);
    const isNotOrganization = !resolution || resolution.status === 'not_organization';
    const sourceRecord = {
      locator,
      context: {
        list_claim: sourceMetadata.list_claim
          ?? (isNotOrganization ? 'The source row was preserved without retaining identifying values.' : 'The organization name appeared in the supplied source list.'),
        as_of: sourceMetadata.as_of,
        original: csvData.sourceRecords.get(row.row_id),
      },
      provenance: inputProvenance(worklist, row, locator, sourceMetadata, isNotOrganization),
    };

    if (row.entity_id === null || row.entity_id === undefined) {
      resolutionCounts['not-organization'] += 1;
      const output = {
        row_id: publicRowId,
        source_position: row.source_position ?? null,
        source_record: sourceRecord,
        resolution: {
          state: 'not-organization',
          resolved_legal_name: null,
          jurisdiction: null,
          registration_id: null,
          rationale: GENERIC_NOT_ORGANIZATION_RATIONALE,
          provenance: [],
          candidates: [],
        },
        fields: emptyRowFields(request.fields),
        limitations: ['The row was not processed as an organization.'],
      };
      return output;
    }

    const state = outputStatus(resolution.status);
    resolutionCounts[state] += 1;
    if (EVIDENCED_RESOLUTION_STATUSES.has(resolution.status)) {
      confirmedOrProbableRows += 1;
      if (resolution.evidence.length > 0) confirmedOrProbableRowsWithEvidence += 1;
    }
    const fields = {};
    for (const field of request.fields) {
      fields[field] = factForRequestedField(resolution, field);
      if (fields[field].value !== null) {
        nonNullFieldClaims += 1;
        if (fields[field].provenance.length > 0) nonNullFieldClaimsWithEvidence += 1;
      }
    }
    const output = {
      row_id: publicRowId,
      source_position: row.source_position ?? null,
      source_record: sourceRecord,
      resolution: {
        state,
        resolved_legal_name: resolution.legal_name,
        jurisdiction: resolution.jurisdiction ?? factValue(resolution, 'jurisdiction'),
        registration_id: resolution.registration_id ?? factValue(resolution, 'registration_id'),
        rationale: resolution.status === 'not_organization' ? GENERIC_NOT_ORGANIZATION_RATIONALE : resolution.rationale,
        confidence: resolution.confidence,
        provenance: resolution.evidence,
        candidates: resolution.candidates,
      },
      fields,
      limitations: resolution.status === 'not_organization' ? ['The row was not processed as an organization.'] : resolution.limitations,
    };
    if (resolution.status !== 'not_organization') output.input_name = row.raw_name;
    return output;
  });

  const sourceRowsWithEntity = worklist.rows.filter((row) => row.entity_id !== null && row.entity_id !== undefined).length;
  const warnings = [...metadata.topLevelMetadata.run.warnings];
  if (sourceRowsWithEntity < worklist.rows.length) {
    warnings.push(`${worklist.rows.length - sourceRowsWithEntity} source row(s) had no organization name and were emitted as not-organization.`);
  }
  if (csvData.redactions.length > 0) warnings.push('Sensitive personal or credential source cells were redacted.');

  return {
    schema_version: SCHEMA_VERSION,
    kind: EVIDENCE_KIND,
    generated_at: generatedAt,
    input: {
      type: worklist.input?.type ?? 'file',
      reference: worklist.input?.file ?? null,
      source_url: worklist.input?.source_url ?? worklist.input?.final_url ?? null,
      retrieved_at: worklist.input?.fetched_at ?? worklist.created_at ?? null,
      list_locator: sourceMetadata.list_locator ?? `${worklist.input?.format ?? 'unknown'} input`,
      company_name_field: worklist.input?.name_column ?? null,
      row_count: worklist.rows.length,
      source_metadata: worklist.input ?? null,
    },
    request,
    csv_columns: csvData.csvColumns,
    rows,
    run: {
      run_id: runId,
      artifacts: {
        worklist_file: basename(metadata.worklistPath),
        worklist_sha256: metadata.worklistSha256,
        enrichment_file: basename(metadata.enrichmentPath),
        enrichment_sha256: metadata.enrichmentSha256,
        output_csv: basename(metadata.outputPath),
        evidence_output: basename(metadata.evidencePath),
      },
      resolution_counts: resolutionCounts,
      counts: {
        source_rows: worklist.rows.length,
        source_rows_with_entity: sourceRowsWithEntity,
        source_rows_without_entity: worklist.rows.length - sourceRowsWithEntity,
        unique_entities: resolutions.size,
        unique_entity_resolutions: resolutions.size,
        requested_fields: request.fields.length,
        non_null_field_claims: nonNullFieldClaims,
      },
      coverage: {
        unique_entities_with_exactly_one_resolution: resolutions.size,
        unique_entity_resolution_percent: percentage(resolutions.size, resolutions.size),
        confirmed_or_probable_rows: confirmedOrProbableRows,
        confirmed_or_probable_rows_with_provenance: confirmedOrProbableRowsWithEvidence,
        confirmed_or_probable_provenance_percent: percentage(confirmedOrProbableRowsWithEvidence, confirmedOrProbableRows),
        non_null_field_claims: nonNullFieldClaims,
        non_null_field_claims_with_provenance: nonNullFieldClaimsWithEvidence,
        non_null_field_provenance_percent: percentage(nonNullFieldClaimsWithEvidence, nonNullFieldClaims),
      },
      source_failures: metadata.topLevelMetadata.run.source_failures,
      warnings,
      redactions: csvData.redactions,
      csv_sanitized_cells: csvData.sanitizedCells,
    },
    privacy: {
      scope: 'public company and professional B2B data',
      policy: 'Public professional contacts, business phone numbers, work email addresses, professional profiles, and registered-office details are allowed with provenance. Credentials, government identity numbers, birth dates, home/private contact details, and sensitive personal data are rejected or redacted.',
    },
  };
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    fail(`Could not inspect destination ${path}: ${error?.message ?? String(error)}`);
  }
}

async function removeIfPresent(path) {
  try { await unlink(path); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
}

async function writeArtifactPair(csvPath, csv, evidencePath, evidence, overwrite) {
  await mkdir(dirname(csvPath), { recursive: true });
  await mkdir(dirname(evidencePath), { recursive: true });
  const existing = [await exists(csvPath), await exists(evidencePath)];
  if (!overwrite && existing.some(Boolean)) {
    fail(`Output already exists (${existing[0] ? csvPath : evidencePath}). Use --overwrite to replace the artifact pair.`);
  }
  const token = `${process.pid}-${randomUUID()}`;
  const csvTemp = resolve(dirname(csvPath), `.${basename(csvPath)}.${token}.tmp`);
  const evidenceTemp = resolve(dirname(evidencePath), `.${basename(evidencePath)}.${token}.tmp`);
  let linkedCsv = false;
  let linkedEvidence = false;
  try {
    await writeFile(csvTemp, csv, { encoding: 'utf8', flag: 'wx' });
    await writeFile(evidenceTemp, evidence, { encoding: 'utf8', flag: 'wx' });
    if (overwrite) {
      await removeIfPresent(csvPath);
      await removeIfPresent(evidencePath);
      await rename(evidenceTemp, evidencePath);
      await rename(csvTemp, csvPath);
    } else {
      await link(evidenceTemp, evidencePath);
      linkedEvidence = true;
      await link(csvTemp, csvPath);
      linkedCsv = true;
    }
  } catch (error) {
    if (linkedCsv) await removeIfPresent(csvPath);
    if (linkedEvidence) await removeIfPresent(evidencePath);
    fail(`Could not write output artifact pair: ${error?.message ?? String(error)}`);
  } finally {
    await removeIfPresent(csvTemp);
    await removeIfPresent(evidenceTemp);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!options.worklist) fail('Missing required option --worklist.');
  if (!options.enrichment) fail('Missing required option --enrichment.');
  if (!options.output) fail('Missing required option --output.');

  const worklistPath = assertLocalPath(options.worklist, '--worklist');
  const enrichmentPath = assertLocalPath(options.enrichment, '--enrichment');
  const outputPath = assertLocalPath(options.output, '--output');
  const evidencePath = options.evidence_output
    ? assertLocalPath(options.evidence_output, '--evidence-output')
    : defaultEvidencePath(outputPath);
  const distinctPaths = new Set([worklistPath, enrichmentPath, outputPath, evidencePath].map((path) => path.toLowerCase()));
  if (distinctPaths.size !== 4) fail('Worklist, enrichment, CSV output, and evidence output must be four different paths.');

  const worklistFile = await readJson(worklistPath, 'worklist');
  const enrichmentFile = await readJson(enrichmentPath, 'enrichment');
  const { entities } = validateWorklist(worklistFile.value);
  const validated = validateResolutions(enrichmentFile.value, entities);
  const request = { profile: validated.profile, fields: validated.effectiveFields };
  const csvData = makeCsv(worklistFile.value, validated.resolutions, validated.effectiveFields);
  const sidecar = makeEvidenceSidecar(worklistFile.value, validated.resolutions, request, csvData, {
    worklistPath,
    enrichmentPath,
    outputPath,
    evidencePath,
    worklistSha256: worklistFile.sha256,
    enrichmentSha256: enrichmentFile.sha256,
    topLevelMetadata: validated.topLevelMetadata,
  });

  // Validation and serialization finish before either destination is touched.
  await writeArtifactPair(outputPath, csvData.csv, evidencePath, `${JSON.stringify(sidecar, null, 2)}\n`, Boolean(options.overwrite));
  process.stdout.write(`Exported ${worklistFile.value.rows.length} rows for ${validated.resolutions.size} entities -> ${outputPath}\n`);
  process.stdout.write(`Evidence sidecar -> ${evidencePath}\n`);
  process.stdout.write(`Resolution statuses: ${Object.entries(sidecar.run.resolution_counts).map(([status, count]) => `${status}=${count}`).join(', ')}\n`);
}

main().catch((error) => {
  const message = error instanceof CliError ? error.message : `Unexpected failure: ${error?.stack ?? error}`;
  process.stderr.write(`export-dataset: ERROR: ${message}\nRun with --help for usage.\n`);
  process.exitCode = 1;
});
