#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { basename, dirname, extname, resolve } from 'node:path';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';

const KIND = 'signal-obscura-worklist';
const SCHEMA_VERSION = '1.0';
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const USER_AGENT = 'Signal-Obscura-Dataset-Preparer/1.0 (+https://github.com/TudorAndrei/gtm-skill)';

const HELP = `Prepare an organization-name source as a deduplicated Signal Obscura worklist.

Usage:
  node prepare-dataset.mjs --input <path-or-url> --output <worklist.json> [options]

Required:
  --input <value>          Local CSV, TSV, JSON, TXT, or simple HTML file, or an
                           http(s) URL serving one of those formats.
  --output <path>          Destination JSON worklist.

Options:
  --name-column <value>    Company-name header, JSON dotted path, or 1-based
                           tabular column number. Common headers are auto-detected.
  --source-url <url>       Public source URL recorded with the worklist. Defaults
                           to --input when --input is an http(s) URL.
  --jurisdiction <text>    Source jurisdiction, such as "RO" or "Cluj, Romania".
  --list-claim <text>      Plain-language meaning of inclusion in the source list,
                           retained verbatim in input.list_claim.
  --max-rows <integer>     Include only the first N source data rows (1..1000000).
  --overwrite              Replace an existing --output file. By default the
                           command fails rather than overwriting it.
  -h, --help               Show this help.

Accepted JSON shapes:
  * an array of objects;
  * an array of company-name strings;
  * an object whose rows/data/items/results/companies/entities property is an array;
  * one flat object (treated as one row).

Behavior:
  Included row positions and source originals are retained. Public B2B contacts,
  work emails, business phones, named professional contacts, and business addresses
  are preserved. Obvious credentials, government identity numbers, birth dates,
  home/private contacts, and other sensitive personal values are recursively redacted.
  Blank-name rows remain in rows[] with entity_id null. Entity deduplication joins
  only exact normalized names whose source jurisdiction and authoritative company-
  registration/tax-ID hints also agree. Legal suffixes, punctuation, and accents are
  not removed.

Output shape:
  {schema_version, kind, created_at, input, deduplication, columns,
   rows:[{row_id, entity_id, raw_name, prepare_status, source_position, original}],
   entities:[{entity_id, raw_name, normalized_name, aliases, row_ids,
   source_identity_hints}], privacy}

Remote limits:
  URLs are fetched read-only with a 20 second timeout and a 25 MiB limit. Pages that
  need JavaScript or do not contain a simple HTML <table> fail clearly; extract them
  with a browser and rerun this command on the saved CSV/JSON instead.

Examples:
  node prepare-dataset.mjs --input permits.csv --output worklist.json
  node prepare-dataset.mjs --input https://example.org/licensees.html --output worklist.json --jurisdiction GB --list-claim "Authorized licensees"
  node prepare-dataset.mjs --input companies.json --name-column company.legal_name --output worklist.json --max-rows 200
`;

const COMMON_NAME_HEADERS = new Map([
  ['company', 100],
  ['company name', 110],
  ['legal name', 120],
  ['legal entity', 110],
  ['legal entity name', 125],
  ['entity', 90],
  ['entity name', 110],
  ['business', 80],
  ['business name', 110],
  ['registered name', 115],
  ['corporate name', 110],
  ['firm', 80],
  ['firm name', 105],
  ['organization', 80],
  ['organization name', 110],
  ['organisation', 80],
  ['organisation name', 110],
  ['operator', 75],
  ['operator name', 100],
  ['economic operator', 105],
  ['licensee', 100],
  ['licence holder', 105],
  ['license holder', 105],
  ['permit holder', 105],
  ['authorization holder', 105],
  ['authorisation holder', 105],
  ['applicant company', 100],
  ['applicant organisation', 100],
  ['name', 45],
  ['denumire', 105],
  ['denumirea', 105],
  ['denumire firma', 115],
  ['denumirea firmei', 115],
  ['denumire societate', 120],
  ['denumirea societatii', 120],
  ['denumire companie', 120],
  ['nume companie', 115],
  ['societate', 90],
  ['operator economic', 115],
  ['denumire operator economic', 125],
  ['titular autorizatie', 105],
  ['titularul autorizatiei', 105],
  ['persoana juridica', 115],
  ['denumirea persoanei juridice', 130],
  ['raison sociale', 120],
  ['denomination sociale', 120],
  ['nom entreprise', 110],
  ['razon social', 120],
  ['nombre empresa', 110],
  ['firmenname', 115],
  ['unternehmen', 90],
  ['ragione sociale', 120],
  ['denominazione', 110],
  ['razao social', 120],
  ['bedrijfsnaam', 115],
  ['nazwa firmy', 115],
  ['nazwa podmiotu', 115],
]);

const SENSITIVE_HEADERS = new Set([
  'date of birth', 'birth date', 'dob',
  'cnp', 'personal numeric code', 'national id', 'national id number',
  'passport number', 'identity card number', 'id card number',
  'home address', 'personal address', 'residential address',
  'home phone', 'personal phone', 'personal email', 'private email',
  'password', 'password hash', 'passcode', 'pin', 'api key', 'secret',
  'access token', 'refresh token', 'session token', 'private key',
  'card number', 'credit card', 'cvv', 'bank account credentials',
  'medical record', 'health data', 'religion', 'political affiliation',
]);

const JURISDICTION_HEADERS = new Set([
  'jurisdiction', 'registration jurisdiction', 'country', 'country code',
  'country of registration', 'incorporation country', 'registered country',
  'state', 'province', 'region', 'county', 'judet',
]);

const REGISTRATION_ID_HEADERS = new Set([
  'registration id', 'registration number', 'registration no', 'registration code',
  'company id', 'company number', 'company registration id', 'company registration number',
  'business registration id', 'business registration number', 'registry id', 'registry number',
  'trade register number', 'trade registry number', 'commercial register number',
  'numar registrul comertului', 'nr registrul comertului', 'numar registru comert',
]);

const TAX_ID_HEADERS = new Set([
  'tax id', 'tax number', 'tax identification number', 'tax registration number',
  'vat', 'vat id', 'vat number', 'vat registration number', 'fiscal code',
  'cui', 'cif', 'cui cif', 'cod fiscal', 'cod unic de inregistrare',
]);

const EMAIL_PATTERN = /[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?)+/giu;

class CliError extends Error {}

function fail(message) {
  throw new CliError(message);
}

function parseArgs(argv) {
  const valueOptions = new Set([
    '--input',
    '--output',
    '--name-column',
    '--source-url',
    '--jurisdiction',
    '--list-claim',
    '--max-rows',
  ]);
  const booleanOptions = new Set(['--overwrite']);
  const result = {};

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      result.help = true;
      continue;
    }
    if (!token.startsWith('--')) {
      fail(`Unexpected positional argument: ${token}`);
    }

    const equalsAt = token.indexOf('=');
    const option = equalsAt === -1 ? token : token.slice(0, equalsAt);
    if (!valueOptions.has(option) && !booleanOptions.has(option)) {
      fail(`Unknown option: ${option}`);
    }
    const key = option.slice(2).replaceAll('-', '_');
    if (Object.hasOwn(result, key)) {
      fail(`Option supplied more than once: ${option}`);
    }

    if (booleanOptions.has(option)) {
      if (equalsAt !== -1) fail(`${option} does not take a value.`);
      result[key] = true;
      continue;
    }

    let value;
    if (equalsAt !== -1) {
      value = token.slice(equalsAt + 1);
    } else {
      index += 1;
      if (index >= argv.length || argv[index].startsWith('--')) {
        fail(`Missing value for ${option}`);
      }
      value = argv[index];
    }
    if (value.length === 0) {
      fail(`Empty value for ${option}`);
    }
    result[key] = value;
  }

  return result;
}

function parsePositiveInteger(value, label, maximum = Number.MAX_SAFE_INTEGER) {
  if (!/^[1-9]\d*$/.test(value ?? '')) {
    fail(`${label} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > maximum) {
    fail(`${label} must be between 1 and ${maximum}.`);
  }
  return parsed;
}

function normalizeHttpUrl(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail(`${label} must be a valid absolute http(s) URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(`${label} must use http:// or https://.`);
  }
  if (parsed.username || parsed.password) {
    fail(`${label} must not contain embedded credentials.`);
  }
  return parsed.href;
}

function looksLikeHttpUrl(value) {
  return /^https?:\/\//i.test(value);
}

function decodeBuffer(buffer, contentType = '') {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset).decode(buffer).replace(/^\uFEFF/, '');
    } catch {
      // Unknown charset: UTF-8 is the safest deterministic fallback.
    }
  }
  return new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
}

async function loadInput(input) {
  if (looksLikeHttpUrl(input)) {
    const requestedUrl = normalizeHttpUrl(input, '--input');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(requestedUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'text/csv, text/tab-separated-values, application/json, text/plain, text/html;q=0.9, */*;q=0.1',
          'User-Agent': USER_AGENT,
        },
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      if (error?.name === 'AbortError') {
        fail(`Timed out after ${FETCH_TIMEOUT_MS / 1000} seconds fetching ${requestedUrl}`);
      }
      fail(`Could not fetch ${requestedUrl}: ${error?.message ?? String(error)}`);
    }

    if (!response.ok) {
      clearTimeout(timer);
      fail(`Fetch failed for ${requestedUrl}: HTTP ${response.status} ${response.statusText}`.trim());
    }
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_INPUT_BYTES) {
      clearTimeout(timer);
      fail(`Remote input is larger than the ${MAX_INPUT_BYTES / 1024 / 1024} MiB limit.`);
    }
    const chunks = [];
    let receivedBytes = 0;
    if (!response.body) {
      clearTimeout(timer);
      fail(`Fetch returned no response body for ${requestedUrl}`);
    }
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        receivedBytes += value.byteLength;
        if (receivedBytes > MAX_INPUT_BYTES) {
          await reader.cancel();
          fail(`Remote input is larger than the ${MAX_INPUT_BYTES / 1024 / 1024} MiB limit.`);
        }
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      if (error instanceof CliError) throw error;
      if (error?.name === 'AbortError') {
        fail(`Timed out after ${FETCH_TIMEOUT_MS / 1000} seconds fetching ${requestedUrl}`);
      }
      fail(`Could not read response body from ${requestedUrl}: ${error?.message ?? String(error)}`);
    } finally {
      clearTimeout(timer);
    }
    const bytes = Buffer.concat(chunks, receivedBytes);
    const contentType = response.headers.get('content-type') ?? '';
    return {
      text: decodeBuffer(bytes, contentType),
      bytes,
      contentType,
      extension: extname(new URL(response.url).pathname).toLowerCase(),
      descriptor: {
        type: 'url',
        file: basename(new URL(response.url).pathname) || 'remote-input',
        requested_url: requestedUrl,
        final_url: response.url,
        fetched_at: new Date().toISOString(),
      },
    };
  }

  if (/^[a-z][a-z\d+.-]*:\/\//i.test(input)) {
    fail('--input supports only local paths and http(s) URLs.');
  }
  const inputPath = resolve(input);
  let inputStat;
  try {
    inputStat = await stat(inputPath);
  } catch (error) {
    fail(`Cannot read input file ${input}: ${error?.message ?? String(error)}`);
  }
  if (!inputStat.isFile()) {
    fail(`Input is not a file: ${input}`);
  }
  if (inputStat.size > MAX_INPUT_BYTES) {
    fail(`Input is larger than the ${MAX_INPUT_BYTES / 1024 / 1024} MiB limit.`);
  }
  let bytes;
  try {
    bytes = await readFile(inputPath);
  } catch (error) {
    fail(`Cannot read input file ${input}: ${error?.message ?? String(error)}`);
  }
  return {
    text: decodeBuffer(bytes),
    bytes,
    contentType: '',
    extension: extname(inputPath).toLowerCase(),
    localPath: inputPath,
    descriptor: {
      type: 'file',
      file: basename(inputPath),
    },
  };
}

function detectFormat({ text, extension, contentType }) {
  const byExtension = {
    '.csv': 'csv',
    '.tsv': 'tsv',
    '.json': 'json',
    '.txt': 'txt',
    '.html': 'html',
    '.htm': 'html',
  }[extension];
  if (byExtension) return byExtension;

  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  if (mediaType === 'text/csv' || mediaType === 'application/csv') return 'csv';
  if (mediaType === 'text/tab-separated-values') return 'tsv';
  if (mediaType === 'application/json' || mediaType.endsWith('+json')) return 'json';
  if (mediaType === 'text/html' || mediaType === 'application/xhtml+xml') return 'html';
  if (mediaType && !mediaType.startsWith('text/') && mediaType !== 'application/octet-stream') {
    fail(`Unsupported input content type: ${mediaType}`);
  }

  const sample = text.trimStart();
  if (sample.startsWith('{') || sample.startsWith('[')) return 'json';
  if (/<(?:!doctype\s+html|html|table)\b/i.test(sample.slice(0, 20_000))) return 'html';
  const firstLine = sample.split(/\r?\n/, 1)[0] ?? '';
  if (firstLine.includes('\t')) return 'tsv';
  if (firstLine.includes(',') || firstLine.includes(';')) return 'csv';
  return 'txt';
}

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let atFieldStart = true;
  let endedWithRecordBreak = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    endedWithRecordBreak = false;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (character === delimiter) {
      row.push(field);
      field = '';
      atFieldStart = true;
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      atFieldStart = true;
      endedWithRecordBreak = true;
    } else {
      field += character;
      atFieldStart = false;
    }
  }

  if (quoted) {
    fail('Malformed delimited input: an opened quoted field is never closed.');
  }
  if (!endedWithRecordBreak || row.length > 0 || field.length > 0) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length > 0 && rows.at(-1).every((value) => value.trim() === '')) rows.pop();
  return rows;
}

function delimiterScore(rows) {
  const widths = rows.slice(0, 25).map((row) => row.length).filter((width) => width > 0);
  const frequencies = new Map();
  for (const width of widths) frequencies.set(width, (frequencies.get(width) ?? 0) + 1);
  let modeWidth = 0;
  let modeCount = 0;
  for (const [width, count] of frequencies) {
    if (count > modeCount || (count === modeCount && width > modeWidth)) {
      modeWidth = width;
      modeCount = count;
    }
  }
  return (modeWidth > 1 ? 10_000 : 0) + modeCount * 100 + modeWidth;
}

function detectCsvDelimiter(text) {
  const candidates = [',', ';', '\t'];
  let best = { delimiter: ',', score: -1 };
  for (const delimiter of candidates) {
    const rows = parseDelimited(text, delimiter);
    const score = delimiterScore(rows);
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

function normalizeHeader(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function headerScore(value) {
  const normalized = normalizeHeader(value);
  if (!normalized) return 0;
  const exact = COMMON_NAME_HEADERS.get(normalized);
  if (exact) return exact;
  if (/\b(company|business|organisation|organization|entity|firma|firm|societat|societate|operator)\b/.test(normalized)
      && /\b(name|legal|registered|denumire|nume|nom|nombre|nazwa)\b/.test(normalized)) {
    return 85;
  }
  return 0;
}

function uniqueColumnKeys(headers) {
  const used = new Set();
  return headers.map((header, index) => {
    const base = String(header ?? '').trim() || `column_${index + 1}`;
    let key = base;
    let suffix = 2;
    while (used.has(key)) {
      key = `${base}__${suffix}`;
      suffix += 1;
    }
    used.add(key);
    return key;
  });
}

function selectNameColumn(columns, requested) {
  if (requested) {
    if (/^[1-9]\d*$/.test(requested)) {
      const index = Number(requested) - 1;
      if (!columns[index]) fail(`--name-column ${requested} is outside the ${columns.length} available columns.`);
      return columns[index].key;
    }
    const exact = columns.filter((column) => column.key === requested || column.source_header === requested);
    if (exact.length === 1) return exact[0].key;
    const folded = columns.filter((column) =>
      column.key.toLowerCase() === requested.toLowerCase()
      || column.source_header.toLowerCase() === requested.toLowerCase());
    if (folded.length === 1) return folded[0].key;
    const normalizedRequest = normalizeHeader(requested);
    const normalized = columns.filter((column) =>
      normalizeHeader(column.key) === normalizedRequest
      || normalizeHeader(column.source_header) === normalizedRequest);
    if (normalized.length === 1) return normalized[0].key;
    if (folded.length > 1 || normalized.length > 1) {
      fail(`--name-column is ambiguous: ${requested}`);
    }
    fail(`Could not find --name-column "${requested}". Available columns: ${columns.map((column) => column.key).join(', ')}`);
  }

  const scored = columns
    .map((column, index) => ({ column, index, score: Math.max(headerScore(column.key), headerScore(column.source_header)) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index);
  if (scored.length === 0) {
    fail(`Could not auto-detect a company-name column. Use --name-column. Available columns: ${columns.map((column) => column.key).join(', ')}`);
  }
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    fail(`Multiple columns look like company names (${scored.filter((item) => item.score === scored[0].score).map((item) => item.column.key).join(', ')}). Use --name-column.`);
  }
  return scored[0].column.key;
}

function tableFromMatrix(matrix, requestedNameColumn, forceHeader = false) {
  if (!Array.isArray(matrix) || matrix.length === 0) fail('The input contains no data rows.');
  const widest = Math.max(...matrix.map((row) => row.length));
  if (widest === 0) fail('The input contains no columns.');

  const first = matrix[0];
  const firstLooksLikeHeader = first.some((value) => headerScore(value) > 0);
  const hasHeader = forceHeader || firstLooksLikeHeader || Boolean(requestedNameColumn && !/^[1-9]\d*$/.test(requestedNameColumn));
  const headers = hasHeader
    ? Array.from({ length: widest }, (_, index) => first[index] ?? `column_${index + 1}`)
    : Array.from({ length: widest }, (_, index) => index === 0 ? 'company_name' : `column_${index + 1}`);
  const keys = uniqueColumnKeys(headers);
  const columns = keys.map((key, index) => ({
    key,
    source_header: hasHeader ? String(headers[index]) : null,
    index: index + 1,
  }));
  const dataRows = hasHeader ? matrix.slice(1) : matrix;
  const records = dataRows.map((values) => {
    const original = Object.create(null);
    for (let index = 0; index < widest; index += 1) original[keys[index]] = values[index] ?? '';
    return original;
  });
  const nameColumn = selectNameColumn(columns, requestedNameColumn);
  return {
    records,
    columns,
    nameColumn,
    hasHeader,
    getName: (record) => record[nameColumn],
    sourcePositions: records.map((_, index) => ({ record: index + (hasHeader ? 2 : 1) })),
  };
}

function decodeHtmlEntities(value) {
  const named = new Map([
    ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', '\u00a0'],
  ]);
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const number = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isInteger(number) && number >= 0 && number <= 0x10ffff) {
        try { return String.fromCodePoint(number); } catch { return match; }
      }
      return match;
    }
    return named.get(entity.toLowerCase()) ?? match;
  });
}

function htmlCellText(fragment) {
  return decodeHtmlEntities(fragment
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[^]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\r\n?/g, '\n')
    .trim();
}

function containsEmail(value) {
  EMAIL_PATTERN.lastIndex = 0;
  return EMAIL_PATTERN.test(value);
}

function safeHtmlHrefs(fragment) {
  const hrefs = [];
  const seen = new Set();
  const anchorPattern = /<a\b([^>]*)>/gi;
  for (const anchorMatch of fragment.matchAll(anchorPattern)) {
    const attributeMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(anchorMatch[1]);
    if (!attributeMatch) continue;
    const href = decodeHtmlEntities(attributeMatch[1] ?? attributeMatch[2] ?? attributeMatch[3] ?? '').trim();
    if (!href || href.length > 2_000 || /[\u0000-\u001f\u007f]/.test(href) || containsEmail(href)) continue;
    if (/^(?:javascript|data|vbscript|file|mailto|tel):/i.test(href) || href.startsWith('#')) continue;
    if (/^[a-z][a-z\d+.-]*:/i.test(href) && !/^https?:/i.test(href)) continue;
    if (/^https?:/i.test(href) || href.startsWith('//')) {
      try {
        const parsed = new URL(href.startsWith('//') ? `https:${href}` : href);
        if (parsed.username || parsed.password) continue;
      } catch {
        continue;
      }
    }
    if (!seen.has(href)) {
      seen.add(href);
      hrefs.push(href);
    }
  }
  return hrefs;
}

function addHtmlHrefColumns(table, parsedRows) {
  const dataRows = table.hasHeader ? parsedRows.slice(1) : parsedRows;
  const usedKeys = new Set(table.columns.map((column) => column.key));
  const hrefKeys = new Map();
  for (let cellIndex = 0; cellIndex < table.columns.length; cellIndex += 1) {
    if (!dataRows.some((row) => (row.cells[cellIndex]?.hrefs.length ?? 0) > 0)) continue;
    const base = `${table.columns[cellIndex].key}__href`;
    let key = base;
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${base}__${suffix}`;
      suffix += 1;
    }
    usedKeys.add(key);
    hrefKeys.set(cellIndex, key);
  }
  if (hrefKeys.size === 0) return table;

  const columns = [];
  for (let cellIndex = 0; cellIndex < table.columns.length; cellIndex += 1) {
    columns.push({ ...table.columns[cellIndex], index: columns.length + 1 });
    const hrefKey = hrefKeys.get(cellIndex);
    if (hrefKey) {
      columns.push({
        key: hrefKey,
        source_header: null,
        index: columns.length + 1,
        derived_from: table.columns[cellIndex].key,
        semantic_role: 'source_href',
      });
    }
  }

  const records = table.records.map((record, rowIndex) => {
    const augmented = Object.create(null);
    for (let cellIndex = 0; cellIndex < table.columns.length; cellIndex += 1) {
      const key = table.columns[cellIndex].key;
      augmented[key] = record[key];
      const hrefKey = hrefKeys.get(cellIndex);
      if (hrefKey) {
        const hrefs = dataRows[rowIndex]?.cells[cellIndex]?.hrefs ?? [];
        augmented[hrefKey] = hrefs.length <= 1 ? (hrefs[0] ?? null) : hrefs;
      }
    }
    return augmented;
  });
  return { ...table, columns, records };
}

function parseHtmlTable(text, requestedNameColumn) {
  const tableMatches = [...text.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi)];
  if (tableMatches.length === 0) {
    fail('HTML input contains no simple <table>. The page may require JavaScript; extract it with a browser and rerun on saved CSV/JSON.');
  }

  const candidates = [];
  const parseErrors = [];
  for (const [tableIndex, tableMatch] of tableMatches.entries()) {
    const parsedRows = [];
    for (const rowMatch of tableMatch[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
      const cells = [...rowMatch[1].matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)];
      if (cells.length === 0) continue;
      parsedRows.push({
        cells: cells.map((cell) => ({ text: htmlCellText(cell[3]), hrefs: safeHtmlHrefs(cell[3]) })),
        values: cells.map((cell) => htmlCellText(cell[3])),
        hasHeaderCells: cells.some((cell) => cell[1].toLowerCase() === 'th'),
      });
    }
    if (parsedRows.length === 0) continue;
    try {
      const table = tableFromMatrix(
        parsedRows.map((row) => row.values),
        requestedNameColumn,
        parsedRows[0].hasHeaderCells,
      );
      candidates.push({ parsedRows, tableIndex: tableIndex + 1, table });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      parseErrors.push(`table ${tableIndex + 1}: ${error.message}`);
    }
  }
  if (candidates.length === 0) {
    const detail = parseErrors.length > 0 ? ` ${parseErrors.join(' | ')}` : '';
    fail(`HTML tables were found, but none contained a uniquely usable company-name column.${detail}`);
  }
  if (candidates.length > 1) {
    fail(`HTML contains multiple plausible organization tables (${candidates.map((candidate) => candidate.tableIndex).join(', ')}); extract the intended table before running the preparer.`);
  }
  const selected = candidates[0];
  const table = addHtmlHrefColumns(selected.table, selected.parsedRows);
  table.sourcePositions = table.sourcePositions.map((position) => ({ table: selected.tableIndex, row: position.record }));
  return table;
}

function getByDottedPath(object, path) {
  if (object !== null && typeof object === 'object' && !Array.isArray(object) && Object.hasOwn(object, path)) {
    return object[path];
  }
  let current = object;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    if (Object.hasOwn(current, segment)) {
      current = current[segment];
      continue;
    }
    const matches = Object.keys(current).filter((key) => key.toLowerCase() === segment.toLowerCase());
    if (matches.length !== 1) return undefined;
    current = current[matches[0]];
  }
  return current;
}

function extractJsonArray(parsed) {
  if (Array.isArray(parsed)) return { records: parsed, pointer: '' };
  if (parsed === null || typeof parsed !== 'object') fail('JSON input must contain an array or object.');
  const arrayKeys = Object.keys(parsed).filter((key) => Array.isArray(parsed[key]));
  const plausibleKeys = arrayKeys.filter((key) => {
    const nonNull = parsed[key].filter((value) => value !== null);
    if (nonNull.length === 0) return false;
    const scalarRows = nonNull.every((value) => ['string', 'number'].includes(typeof value));
    const objectRows = nonNull.every((value) => typeof value === 'object' && !Array.isArray(value));
    return scalarRows || objectRows;
  });
  if (plausibleKeys.length === 1) {
    const key = plausibleKeys[0];
    return { records: parsed[key], pointer: `/${key}` };
  }
  if (plausibleKeys.length > 1) {
    fail(`JSON has multiple plausible top-level row arrays (${plausibleKeys.join(', ')}); extract the intended array before running the preparer.`);
  }
  if (arrayKeys.length === 1) {
    const key = arrayKeys[0];
    return { records: parsed[key], pointer: `/${key}` };
  }
  if (arrayKeys.length > 1) {
    fail(`JSON has multiple top-level arrays (${arrayKeys.join(', ')}) and none is uniquely usable; extract the intended rows array.`);
  }
  return { records: [parsed], pointer: '' };
}

function parseJson(text, requestedNameColumn) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    fail(`Invalid JSON: ${error.message}`);
  }
  const extracted = extractJsonArray(parsed);
  const records = extracted.records;
  if (records.length === 0) fail('JSON row array is empty.');

  const nonNullRecords = records.filter((value) => value !== null);
  const allScalars = nonNullRecords.every((value) => ['string', 'number'].includes(typeof value));
  const allObjects = nonNullRecords.every((value) => typeof value === 'object' && !Array.isArray(value));
  if (!allScalars && !allObjects) {
    fail('JSON rows must be consistently strings/numbers/null or consistently objects/null.');
  }
  if (allScalars) {
    if (requestedNameColumn && !['1', 'value', '$value'].includes(requestedNameColumn.toLowerCase())) {
      fail('For a JSON array of names, --name-column may only be 1, value, or $value.');
    }
    return {
      records,
      columns: [{ key: '$value', source_header: null, index: 1 }],
      nameColumn: '$value',
      getName: (record) => record,
      sourcePositions: records.map((_, index) => ({
        json_index: index,
        json_pointer: `${extracted.pointer}/${index}`,
      })),
    };
  }

  const keyOrder = [];
  const seen = new Set();
  for (const record of records) {
    if (record === null) continue;
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        keyOrder.push(key);
      }
    }
  }
  const columns = keyOrder.map((key, index) => ({ key, source_header: key, index: index + 1 }));
  let nameColumn;
  if (requestedNameColumn?.includes('.')) {
    const foundCount = records.filter((record) => getByDottedPath(record, requestedNameColumn) !== undefined).length;
    if (foundCount === 0) fail(`Could not find JSON dotted path --name-column "${requestedNameColumn}".`);
    nameColumn = requestedNameColumn;
  } else {
    nameColumn = selectNameColumn(columns, requestedNameColumn);
  }
  return {
    records,
    columns,
    nameColumn,
    getName: (record) => getByDottedPath(record, nameColumn),
    sourcePositions: records.map((_, index) => ({
      json_index: index,
      json_pointer: `${extracted.pointer}/${index}`,
    })),
  };
}

function parseTxt(text, requestedNameColumn) {
  if (requestedNameColumn && !['1', 'value', '$value', 'company_name'].includes(requestedNameColumn.toLowerCase())) {
    fail('For TXT input, --name-column may only be 1, value, $value, or company_name.');
  }
  const lines = text.split(/\n/)
    .map((line, index) => ({ value: line.endsWith('\r') ? line.slice(0, -1) : line, line: index + 1 }));
  while (lines.length > 0 && lines.at(-1).value.trim() === '') lines.pop();
  if (lines.length === 0) fail('TXT input contains no rows.');
  if (headerScore(lines[0].value) > 0) lines.shift();
  if (lines.length === 0) fail('TXT input contains a header but no company-name rows.');
  const records = lines.map((record) => record.value);
  return {
    records,
    columns: [{ key: '$value', source_header: null, index: 1 }],
    nameColumn: '$value',
    getName: (record) => record,
    sourcePositions: lines.map((record) => ({ line: record.line })),
  };
}

function parseSource(format, text, requestedNameColumn) {
  if (format === 'json') return parseJson(text, requestedNameColumn);
  if (format === 'txt') return parseTxt(text, requestedNameColumn);
  if (format === 'html') return parseHtmlTable(text, requestedNameColumn);
  const delimiter = format === 'tsv' ? '\t' : detectCsvDelimiter(text);
  const matrix = parseDelimited(text, delimiter);
  const table = tableFromMatrix(matrix, requestedNameColumn);
  return { ...table, delimiter: delimiter === '\t' ? 'tab' : delimiter };
}

function rawNameFrom(value, rowNumber) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    fail(`Company name in source row ${rowNumber} is not a string or number.`);
  }
  const raw = String(value).replaceAll('[REDACTED_EMAIL]', ' ').trim().replace(/\s+/gu, ' ');
  if (!raw || raw === '[REDACTED]') return null;
  if (raw.length > 1_000) fail(`Company name in source row ${rowNumber} exceeds 1000 characters.`);
  return raw;
}

function obviousSensitiveStringReason(value) {
  if (/\bCNP\s*(?::|=|nr\.?\s*)?\s*[1-9]\d{12}\b/iu.test(value)) return 'government_personal_identifier';
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u.test(value)) return 'credential';
  if (/\b(?:password|passcode|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|session[ _-]?token|private[ _-]?key|secret)\s*[:=]\s*(?!\[?redacted\b)\S{4,}/iu.test(value)) {
    return 'credential';
  }
  return null;
}

function sensitiveFieldReason(keyOrPath) {
  const path = Array.isArray(keyOrPath) ? keyOrPath : [keyOrPath];
  const normalized = normalizeHeader(path.join(' '));
  if (SENSITIVE_HEADERS.has(normalized)
      || /\b(password|passcode|api key|secret|access token|refresh token|session token|private key|cvv)\b/.test(normalized)
      || /\b(cnp|date of birth|birth date|passport number|identity card number|national id number)\b/.test(normalized)
      || /(?:^| )(home|personal|private|residential)(?: [a-z0-9]+)* (address|street|city|locality|county|state|province|postcode|postal code|zip|house number|building|apartment|email|phone|mobile|telephone)(?: |$)/.test(normalized)
      || /\b(medical record|health data|religion|political affiliation)\b/.test(normalized)) return 'sensitive_personal_or_credential';
  return null;
}

function sanitizeSourceValue(value, path = [], redactions = []) {
  if (typeof value === 'string') {
    const reason = obviousSensitiveStringReason(value);
    if (!reason) return value;
    redactions.push({ path: path.join('.') || '$value', reason });
    return '[REDACTED]';
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => sanitizeSourceValue(item, [...path, String(index)], redactions));
  }
  if (value !== null && typeof value === 'object') {
    const sanitized = Object.create(null);
    for (const [key, child] of Object.entries(value)) {
      const childPath = [...path, key];
      const reason = sensitiveFieldReason(childPath);
      if (reason) {
        sanitized[key] = '[REDACTED]';
        redactions.push({ path: childPath.join('.'), reason });
      } else {
        sanitized[key] = sanitizeSourceValue(child, childPath, redactions);
      }
    }
    return sanitized;
  }
  return value;
}

function hintCategoryForKey(key) {
  const normalized = normalizeHeader(key);
  if (JURISDICTION_HEADERS.has(normalized)) return 'row_jurisdictions';
  if (REGISTRATION_ID_HEADERS.has(normalized)) return 'registration_ids';
  if (TAX_ID_HEADERS.has(normalized)) return 'tax_ids';
  return null;
}

function collectSourceIdentityHints(value, inputJurisdiction) {
  const raw = { row_jurisdictions: [], registration_ids: [], tax_ids: [] };
  const paths = { row_jurisdictions: [], registration_ids: [], tax_ids: [] };
  const visit = (current, path = []) => {
    if (current === null || current === undefined) return;
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, [...path, String(index)]));
      return;
    }
    if (typeof current !== 'object') return;
    for (const [key, child] of Object.entries(current)) {
      const childPath = [...path, key];
      const category = hintCategoryForKey(key);
      if (category && (typeof child === 'string' || typeof child === 'number')) {
        const display = String(child).normalize('NFKC').trim().replace(/\s+/gu, ' ');
        if (display && display.length <= 500) {
          if (!raw[category].includes(display)) raw[category].push(display);
          const pathLabel = childPath.join('.');
          if (!paths[category].includes(pathLabel)) paths[category].push(pathLabel);
        }
      } else {
        visit(child, childPath);
      }
    }
  };
  visit(value);
  return {
    hints: {
      input_jurisdiction: inputJurisdiction ?? null,
      row_jurisdictions: raw.row_jurisdictions,
      registration_ids: raw.registration_ids,
      tax_ids: raw.tax_ids,
    },
    paths,
  };
}

function normalizeHint(value) {
  return String(value).normalize('NFKC').toLocaleLowerCase('und').trim().replace(/\s+/gu, ' ');
}

function deduplicationKey(normalizedName, hints) {
  return JSON.stringify({
    normalized_name: normalizedName,
    input_jurisdiction: hints.input_jurisdiction ? normalizeHint(hints.input_jurisdiction) : null,
    row_jurisdictions: hints.row_jurisdictions.map(normalizeHint).sort(),
    registration_ids: hints.registration_ids.map(normalizeHint).sort(),
    tax_ids: hints.tax_ids.map(normalizeHint).sort(),
  });
}

function normalizeEntityName(rawName) {
  return rawName.normalize('NFKC').toLocaleLowerCase('und').trim().replace(/\s+/gu, ' ');
}

function entityIdFor(dedupKey, occupied) {
  const digest = createHash('sha256').update(dedupKey, 'utf8').digest('hex');
  for (const length of [16, 24, 32, 64]) {
    const candidate = `ent_${digest.slice(0, length)}`;
    if (!occupied.has(candidate) || occupied.get(candidate) === dedupKey) return candidate;
  }
  fail('Unable to create a collision-free entity ID.');
}

function makeWorklist(parsed, options, inputData, format, sourceUrl) {
  const totalRows = parsed.records.length;
  const includedRecords = options.maxRows ? parsed.records.slice(0, options.maxRows) : parsed.records;
  const rows = [];
  const entities = [];
  const byDeduplicationKey = new Map();
  const occupiedIds = new Map();
  const detectedHintPaths = { row_jurisdictions: new Set(), registration_ids: new Set(), tax_ids: new Set() };
  let redactedValues = 0;
  let blankNameRows = 0;

  includedRecords.forEach((sourceOriginal, index) => {
    const rowNumber = index + 1;
    const redactions = [];
    const original = sanitizeSourceValue(sourceOriginal, [], redactions);
    redactedValues += redactions.length;
    const { hints: sourceIdentityHints, paths: hintPaths } = collectSourceIdentityHints(original, options.jurisdiction);
    for (const category of Object.keys(detectedHintPaths)) {
      hintPaths[category].forEach((path) => detectedHintPaths[category].add(path));
    }
    const rawName = rawNameFrom(parsed.getName(original), rowNumber);
    const normalizedName = rawName === null ? '' : normalizeEntityName(rawName);
    const rowId = `row_${String(rowNumber).padStart(6, '0')}`;
    let entityId = null;

    if (!normalizedName) {
      blankNameRows += 1;
    } else {
      const dedupKey = deduplicationKey(normalizedName, sourceIdentityHints);
      let entity = byDeduplicationKey.get(dedupKey);
      if (!entity) {
        entityId = entityIdFor(dedupKey, occupiedIds);
        occupiedIds.set(entityId, dedupKey);
        entity = {
          entity_id: entityId,
          raw_name: rawName,
          normalized_name: normalizedName,
          aliases: [rawName],
          row_ids: [],
          source_identity_hints: sourceIdentityHints,
        };
        byDeduplicationKey.set(dedupKey, entity);
        entities.push(entity);
      } else {
        entityId = entity.entity_id;
        if (!entity.aliases.includes(rawName)) entity.aliases.push(rawName);
      }
      entity.row_ids.push(rowId);
    }

    rows.push({
      row_id: rowId,
      entity_id: entityId,
      raw_name: rawName,
      prepare_status: entityId ? 'ready' : 'missing_name',
      source_position: parsed.sourcePositions?.[index] ?? { record: rowNumber },
      source_identity_hints: sourceIdentityHints,
      source_redactions: redactions,
      original,
    });
  });

  if (entities.length === 0) fail('No non-blank company names were found in the included rows.');
  const sha256 = createHash('sha256').update(inputData.bytes).digest('hex');
  return {
    schema_version: SCHEMA_VERSION,
    kind: KIND,
    created_at: new Date().toISOString(),
    input: {
      ...inputData.descriptor,
      source_url: sourceUrl ?? null,
      jurisdiction: options.jurisdiction ?? null,
      list_claim: options.list_claim ?? null,
      format,
      media_type: inputData.contentType.split(';', 1)[0] || null,
      sha256,
      bytes: inputData.bytes.length,
      name_column: parsed.nameColumn,
      delimiter: parsed.delimiter ?? null,
      total_rows: totalRows,
      included_rows: includedRecords.length,
      truncated: includedRecords.length < totalRows,
      max_rows: options.maxRows ?? null,
    },
    deduplication: {
      method: 'Exact normalized name plus input/row jurisdiction and source-supplied company-registration/tax-ID hints',
      conservative: true,
      key_components: [
        'normalized_name (NFKC + Unicode lowercase + trim + whitespace collapse)',
        'input jurisdiction',
        'row-level jurisdiction hints',
        'company-registration ID hints',
        'tax-ID hints',
      ],
      hint_semantics: 'Hints are copied from recognized source fields for conservative row grouping; they are not independently verified by this preparer.',
      detected_hint_paths: Object.fromEntries(Object.entries(detectedHintPaths).map(([key, values]) => [key, [...values].sort()])),
      source_rows_with_names: includedRecords.length - blankNameRows,
      unique_entities: entities.length,
      duplicate_rows_joined: includedRecords.length - blankNameRows - entities.length,
      blank_name_rows: blankNameRows,
    },
    columns: parsed.columns,
    rows,
    entities,
    privacy: {
      scope: 'public company and professional B2B data',
      policy: 'The preparer preserves public professional contacts, business emails, business phones, professional names and roles, and business addresses. It recursively redacts obvious credentials, government identity numbers, birth dates, home/private contact details, and sensitive personal data while preserving row positions.',
      redaction_placeholder: '[REDACTED]',
      redacted_values: redactedValues,
    },
  };
}

async function writeJson(path, value, overwrite) {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: overwrite ? 'w' : 'wx' });
  } catch (error) {
    if (error?.code === 'EEXIST') fail(`Output already exists: ${path}. Pass --overwrite to replace it.`);
    fail(`Could not write ${path}: ${error?.message ?? String(error)}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!options.input) fail('Missing required option --input.');
  if (!options.output) fail('Missing required option --output.');
  if (options.max_rows) options.maxRows = parsePositiveInteger(options.max_rows, '--max-rows', 1_000_000);
  if (options.jurisdiction && options.jurisdiction.length > 200) fail('--jurisdiction must be 200 characters or fewer.');
  if (options.list_claim && options.list_claim.length > 2_000) fail('--list-claim must be 2000 characters or fewer.');

  let sourceUrl = null;
  if (options.source_url) sourceUrl = normalizeHttpUrl(options.source_url, '--source-url');
  else if (looksLikeHttpUrl(options.input)) sourceUrl = normalizeHttpUrl(options.input, '--input');

  const outputPath = resolve(options.output);
  const inputData = await loadInput(options.input);
  if (inputData.localPath && inputData.localPath.toLowerCase() === outputPath.toLowerCase()) {
    fail('--output must not overwrite --input.');
  }
  const format = detectFormat(inputData);
  const parsed = parseSource(format, inputData.text, options.name_column);
  const worklist = makeWorklist(parsed, options, inputData, format, sourceUrl);
  await writeJson(outputPath, worklist, options.overwrite === true);
  process.stdout.write(`Prepared ${worklist.rows.length} rows as ${worklist.entities.length} unique entities -> ${outputPath}\n`);
  if (worklist.input.truncated) {
    process.stdout.write(`Included the first ${worklist.input.included_rows} of ${worklist.input.total_rows} rows because of --max-rows.\n`);
  }
  if (worklist.deduplication.blank_name_rows > 0) {
    process.stdout.write(`Retained ${worklist.deduplication.blank_name_rows} blank-name rows with entity_id null.\n`);
  }
}

main().catch((error) => {
  const message = error instanceof CliError ? error.message : `Unexpected failure: ${error?.stack ?? error}`;
  process.stderr.write(`prepare-dataset: ERROR: ${message}\nRun with --help for usage.\n`);
  process.exitCode = 1;
});
