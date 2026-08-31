import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREPARE = join(REPO_ROOT, '.agents', 'skills', 'signal-obscura', 'scripts', 'prepare-dataset.mjs');
const EXPORT = join(REPO_ROOT, '.agents', 'skills', 'signal-obscura', 'scripts', 'export-dataset.mjs');
const RETRIEVED_AT = '2026-08-30T12:34:56Z';

const STANDARD_FIELDS = [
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

async function makeTempDir(t, label) {
  const directory = await mkdtemp(join(tmpdir(), `signal-obscura-${label}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function writeText(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value, 'utf8');
}

async function writeJson(path, value) {
  await writeText(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function runCli(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function expectSuccess(result, label) {
  assert.ifError(result.error);
  assert.equal(
    result.status,
    0,
    `${label} should succeed.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
}

function expectFailure(result, label) {
  assert.ifError(result.error);
  assert.notEqual(
    result.status,
    0,
    `${label} should fail, but exited successfully.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
}

function urlEvidence(overrides = {}) {
  return {
    url: 'https://registry.example/companies/acme',
    retrieved_at: RETRIEVED_AT,
    relationship: 'supports',
    observed_value: 'Acme Legal Ltd',
    ...overrides,
  };
}

function fact(value, evidence = [urlEvidence()], overrides = {}) {
  return {
    value,
    evidence,
    ...overrides,
  };
}

function makeWorklist({
  rawName = 'Acme Ltd',
  original = { company_name: 'Acme Ltd' },
  columns = Object.keys(original).map((key, index) => ({ key, source_header: key, index: index + 1 })),
} = {}) {
  return {
    schema_version: '1.0',
    kind: 'signal-obscura-worklist',
    created_at: RETRIEVED_AT,
    input: {
      type: 'file',
      file: 'fixture.csv',
      source_url: null,
      format: 'csv',
      name_column: 'company_name',
      fetched_at: RETRIEVED_AT,
    },
    columns,
    rows: [
      {
        row_id: 'row_000001',
        entity_id: 'ent_acme',
        raw_name: rawName,
        prepare_status: 'ready',
        source_position: { record: 2 },
        original,
      },
    ],
    entities: [
      {
        entity_id: 'ent_acme',
        raw_name: rawName,
        normalized_name: rawName.toLowerCase(),
        aliases: [rawName],
        row_ids: ['row_000001'],
      },
    ],
  };
}

function confirmedResolution({
  entityId = 'ent_acme',
  legalName = 'Acme Legal Ltd',
  evidence = [urlEvidence()],
  facts = {},
  extra = {},
} = {}) {
  return {
    entity_id: entityId,
    status: 'confirmed',
    legal_name: legalName,
    rationale: 'The authoritative identity record supports this organization.',
    evidence,
    facts,
    ...extra,
  };
}

async function writeExportInputs(directory, enrichment, worklist = makeWorklist()) {
  const worklistPath = join(directory, 'worklist.json');
  const enrichmentPath = join(directory, 'enrichment.json');
  await writeJson(worklistPath, worklist);
  await writeJson(enrichmentPath, enrichment);
  return { worklistPath, enrichmentPath };
}

function evidencePathFor(csvPath) {
  return csvPath.toLowerCase().endsWith('.csv')
    ? `${csvPath.slice(0, -4)}.evidence.json`
    : `${csvPath}.evidence.json`;
}

function exportRun(paths, outputPath, extraArgs = []) {
  return runCli(EXPORT, [
    '--worklist', paths.worklistPath,
    '--enrichment', paths.enrichmentPath,
    '--output', outputPath,
    ...extraArgs,
  ]);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n') {
      row.push(field.endsWith('\r') ? field.slice(0, -1) : field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

test('prepare preserves internal blank TXT rows and their physical positions', async (t) => {
  const directory = await makeTempDir(t, 'txt-blanks');
  const inputPath = join(directory, 'companies.txt');
  const outputPath = join(directory, 'worklist.json');
  await writeText(inputPath, 'Alpha Spirits Ltd\n\nBeta Drinks Ltd\n\n');

  const result = runCli(PREPARE, ['--input', inputPath, '--output', outputPath]);
  expectSuccess(result, 'TXT preparation');

  const worklist = await readJson(outputPath);
  assert.equal(worklist.rows.length, 3, 'one internal blank line should remain as a source row');
  assert.equal(worklist.rows[1].entity_id, null);
  assert.equal(worklist.rows[1].prepare_status, 'missing_name');
  assert.equal(worklist.rows[1].source_position.line, 2);
  assert.equal(worklist.rows[1].original, '');
  assert.equal(worklist.rows[2].source_position.line, 3);
});

test('prepare keeps row 1 in headerless multi-column CSV input', async (t) => {
  const directory = await makeTempDir(t, 'headerless-csv');
  const inputPath = join(directory, 'companies.csv');
  const outputPath = join(directory, 'worklist.json');
  await writeText(inputPath, 'RO,Alpha Spirits SRL,active\nBG,Beta Drinks AD,active\n');

  const result = runCli(PREPARE, [
    '--input', inputPath,
    '--name-column', '2',
    '--output', outputPath,
  ]);
  expectSuccess(result, 'headerless CSV preparation');

  const worklist = await readJson(outputPath);
  assert.equal(worklist.rows.length, 2);
  assert.equal(worklist.rows[0].raw_name, 'Alpha Spirits SRL');
  assert.equal(worklist.rows[0].source_position.record, 1);
  assert.ok(Object.values(worklist.rows[0].original).includes('RO'));
  assert.ok(Object.values(worklist.rows[0].original).includes('Alpha Spirits SRL'));
});

test('prepare does not merge the same name across conflicting row jurisdictions', async (t) => {
  const directory = await makeTempDir(t, 'jurisdictions');
  const inputPath = join(directory, 'licensees.csv');
  const outputPath = join(directory, 'worklist.json');
  await writeText(inputPath, 'company_name,jurisdiction\nTwin Trade Ltd,RO\nTwin Trade Ltd,BG\n');

  const result = runCli(PREPARE, ['--input', inputPath, '--output', outputPath]);
  expectSuccess(result, 'jurisdiction-aware preparation');

  const worklist = await readJson(outputPath);
  assert.equal(worklist.rows.length, 2);
  assert.equal(worklist.entities.length, 2);
  assert.notEqual(worklist.rows[0].entity_id, worklist.rows[1].entity_id);
  assert.match(JSON.stringify(worklist.entities[0].source_identity_hints), /RO/);
  assert.match(JSON.stringify(worklist.entities[1].source_identity_hints), /BG/);
});

test('prepare preserves B2B contacts and registered addresses while redacting sensitive data', async (t) => {
  const directory = await makeTempDir(t, 'prepare-redaction');
  const inputPath = join(directory, 'nested.json');
  const outputPath = join(directory, 'worklist.json');
  const input = [{
    company: {
      legal_name: 'Safe Spirits SRL',
      contact_name: 'Jane Popescu',
      contact: { email: 'jane.popescu@example.test', phone: '+40 21 555 0101' },
      registered_address: '17 Business Lane',
      cnp: '1900101223344',
      home_address: '9 Private Lane',
    },
    profile: {
      personal: { email: 'private.person@example.test' },
      home: { street: '11 Nested Private Lane', city: 'Cluj', postcode: '400001' },
    },
    credentials: { api_key: 'must-not-survive' },
    notes: 'Reach jane.popescu@example.test after the event',
    audit_note: 'CNP: 1900101223344',
  }];
  await writeJson(inputPath, input);

  const result = runCli(PREPARE, [
    '--input', inputPath,
    '--name-column', 'company.legal_name',
    '--output', outputPath,
  ]);
  expectSuccess(result, 'nested JSON preparation');

  const worklist = await readJson(outputPath);
  const serialized = JSON.stringify(worklist);
  assert.equal(worklist.rows[0].raw_name, 'Safe Spirits SRL');
  assert.match(serialized, /Jane Popescu/);
  assert.match(serialized, /jane\.popescu@example\.test/);
  assert.match(serialized, /17 Business Lane/);
  assert.doesNotMatch(serialized, /1900101223344/);
  assert.doesNotMatch(serialized, /9 Private Lane/);
  assert.doesNotMatch(serialized, /private\.person@example\.test/);
  assert.doesNotMatch(serialized, /11 Nested Private Lane/);
  assert.doesNotMatch(serialized, /must-not-survive/);
  assert.equal(worklist.rows[0].original.company.contact_name, 'Jane Popescu');
  assert.equal(worklist.rows[0].original.company.contact.email, 'jane.popescu@example.test');
  assert.equal(worklist.rows[0].original.company.registered_address, '17 Business Lane');
  assert.equal(worklist.rows[0].original.company.cnp, '[REDACTED]');
  assert.equal(worklist.rows[0].original.company.home_address, '[REDACTED]');
  assert.equal(worklist.rows[0].original.profile.personal.email, '[REDACTED]');
  assert.equal(worklist.rows[0].original.profile.home.street, '[REDACTED]');
  assert.equal(worklist.rows[0].original.profile.home.city, '[REDACTED]');
  assert.equal(worklist.rows[0].original.profile.home.postcode, '[REDACTED]');
  assert.equal(worklist.rows[0].original.credentials.api_key, '[REDACTED]');
  assert.equal(worklist.rows[0].original.notes, 'Reach jane.popescu@example.test after the event');
  assert.equal(worklist.rows[0].original.audit_note, '[REDACTED]');
});

test('prepare refuses existing outputs unless --overwrite is explicit', async (t) => {
  const directory = await makeTempDir(t, 'prepare-overwrite');
  const inputPath = join(directory, 'companies.txt');
  const outputPath = join(directory, 'worklist.json');
  await writeText(inputPath, 'Acme Ltd\n');
  await writeText(outputPath, 'sentinel');

  const refused = runCli(PREPARE, ['--input', inputPath, '--output', outputPath]);
  expectFailure(refused, 'prepare without overwrite permission');
  assert.equal(await readFile(outputPath, 'utf8'), 'sentinel');

  const replaced = runCli(PREPARE, ['--input', inputPath, '--output', outputPath, '--overwrite']);
  expectSuccess(replaced, 'prepare with overwrite permission');
  assert.equal((await readJson(outputPath)).rows.length, 1);

  const samePath = runCli(PREPARE, [
    '--input', inputPath,
    '--output', inputPath,
    '--overwrite',
  ]);
  expectFailure(samePath, 'prepare with identical input and output paths');
  assert.equal(await readFile(inputPath, 'utf8'), 'Acme Ltd\n');
});

test('export redacts every identifying value for not-organization and empty-entity rows', async (t) => {
  const directory = await makeTempDir(t, 'natural-person');
  const worklist = makeWorklist({
    rawName: 'Alice Privateperson',
    original: {
      company_name: 'Alice Privateperson',
      note: 'sole trader applicant',
      metadata: { email: 'alice.private@example.test' },
    },
  });
  worklist.rows.push({
    row_id: 'row_000002',
    entity_id: null,
    raw_name: '',
    prepare_status: 'missing_name',
    source_position: { record: 3 },
    original: {
      company_name: '',
      note: 'Bob Otherperson',
      metadata: { email: 'bob.other@example.test' },
    },
  });
  const enrichment = {
    request: { fields: ['legal_name'] },
    resolutions: [{
      entity_id: 'ent_acme',
      status: 'not-organization',
      rationale: 'Alice Privateperson is a natural person.',
      evidence: [],
      facts: {},
    }],
  };
  const paths = await writeExportInputs(directory, enrichment, worklist);
  const outputPath = join(directory, 'enriched.csv');

  const result = exportRun(paths, outputPath);
  expectSuccess(result, 'not-organization export');

  const csv = await readFile(outputPath, 'utf8');
  const sidecar = await readJson(evidencePathFor(outputPath));
  const combined = `${csv}\n${JSON.stringify(sidecar)}`;
  for (const secret of [
    'Alice Privateperson',
    'Bob Otherperson',
    'alice.private@example.test',
    'bob.other@example.test',
    'sole trader applicant',
  ]) {
    assert.doesNotMatch(combined, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  }
  assert.match(csv, /\[redacted-natural-person\]/i);
  assert.deepEqual(sidecar.run.resolution_counts, {
    confirmed: 0,
    probable: 0,
    ambiguous: 0,
    unresolved: 0,
    'not-organization': 2,
  });
  for (const row of sidecar.rows) {
    assert.equal(Object.hasOwn(row, 'input_name'), false);
    for (const provenance of row.source_record.provenance) {
      assert.equal(Object.hasOwn(provenance, 'observed_value'), false);
    }
  }
});

test('export rejects ambiguous resolutions with fewer than two evidenced candidates', async (t) => {
  const directory = await makeTempDir(t, 'ambiguous');
  const enrichment = {
    request: { fields: ['legal_name'] },
    resolutions: [{
      entity_id: 'ent_acme',
      status: 'ambiguous',
      legal_name: null,
      rationale: 'One candidate was supplied, which cannot express ambiguity.',
      evidence: [],
      candidates: [{
        legal_name: 'Acme One Ltd',
        jurisdiction: 'GB',
        registration_id: '00000001',
        rationale: 'A plausible name match.',
        provenance: [urlEvidence({ observed_value: 'Acme One Ltd' })],
      }],
      facts: {},
    }],
  };
  const paths = await writeExportInputs(directory, enrichment);
  const result = exportRun(paths, join(directory, 'enriched.csv'));
  expectFailure(result, 'single-candidate ambiguous export');
});

test('export requires supports evidence for non-null facts and confirmed identities', async (t) => {
  const directory = await makeTempDir(t, 'support-relationships');
  const checkedFact = {
    request: { fields: ['industry'] },
    resolutions: [{
      entity_id: 'ent_acme',
      status: 'unresolved',
      legal_name: null,
      rationale: 'The identity could not be resolved.',
      evidence: [],
      facts: {
        industry: fact('Distribution', [urlEvidence({ relationship: 'checked' })]),
      },
    }],
  };
  const checkedPaths = await writeExportInputs(join(directory, 'checked'), checkedFact);
  expectFailure(
    exportRun(checkedPaths, join(directory, 'checked', 'enriched.csv')),
    'fact supported only by checked evidence',
  );

  const contradictedIdentity = {
    request: { fields: ['legal_name'] },
    resolutions: [confirmedResolution({
      evidence: [urlEvidence({ relationship: 'contradicts' })],
    })],
  };
  const contradictedPaths = await writeExportInputs(join(directory, 'contradicted'), contradictedIdentity);
  expectFailure(
    exportRun(contradictedPaths, join(directory, 'contradicted', 'enriched.csv')),
    'confirmed identity supported only by contradicting evidence',
  );
});

test('export honors explicit custom fields without widening them from extra facts', async (t) => {
  const directory = await makeTempDir(t, 'custom-fields');
  const enrichment = {
    request: { fields: ['industry'] },
    resolutions: [confirmedResolution({
      facts: {
        industry: fact('Beverage distribution'),
        description: fact('A deliberately unrequested extra fact.'),
      },
    })],
  };
  const paths = await writeExportInputs(directory, enrichment);
  const outputPath = join(directory, 'enriched.csv');

  const result = exportRun(paths, outputPath);
  expectSuccess(result, 'explicit custom-field export');

  const sidecar = await readJson(evidencePathFor(outputPath));
  const [headers] = parseCsv(await readFile(outputPath, 'utf8'));
  assert.equal(sidecar.request.profile, 'custom');
  assert.deepEqual(sidecar.request.fields, ['legal_name', 'industry']);
  assert.ok(headers.includes('enriched_legal_name'));
  assert.ok(headers.includes('enriched_industry'));
  assert.ok(!headers.includes('enriched_description'));
  assert.equal(Object.hasOwn(sidecar.rows[0].fields, 'description'), false);
});

test('an explicit complete Standard Company Profile is still classified as standard', async (t) => {
  const directory = await makeTempDir(t, 'standard-profile');
  const facts = Object.fromEntries(
    STANDARD_FIELDS
      .filter((fieldName) => !['legal_name', 'jurisdiction'].includes(fieldName))
      .map((fieldName) => [fieldName, null]),
  );
  const enrichment = {
    request: { fields: STANDARD_FIELDS },
    resolutions: [confirmedResolution({
      facts,
      extra: {
        jurisdiction: 'GB',
        registration_id: '01234567',
      },
    })],
  };
  const paths = await writeExportInputs(directory, enrichment);
  const outputPath = join(directory, 'enriched.csv');

  const result = exportRun(paths, outputPath);
  expectSuccess(result, 'explicit standard-profile export');

  const sidecar = await readJson(evidencePathFor(outputPath));
  assert.equal(sidecar.request.profile, 'standard');
  assert.deepEqual(sidecar.request.fields, STANDARD_FIELDS);
});

test('public B2B contacts accept named work contacts and require literal supporting evidence', async (t) => {
  const directory = await makeTempDir(t, 'business-contacts');
  const acceptedMailbox = 'jane.popescu@relay-mail.example';
  const acceptedPhone = '+40 21 555 0101';
  const officialWebsite = fact('https://www.acme.example/', [urlEvidence({
    url: 'https://www.acme.example/legal',
    observed_value: 'https://www.acme.example/',
  })]);
  const positive = {
    request: { fields: ['official_website', 'public_emails', 'public_phones', 'key_contacts'] },
    resolutions: [confirmedResolution({
      facts: {
        official_website: officialWebsite,
        public_emails: fact([acceptedMailbox], [urlEvidence({
          url: 'https://www.acme.example/contact',
          source_type: 'official_site',
          observed_value: `Jane Popescu, Sales Director — ${acceptedMailbox} — ${acceptedPhone}`,
        })]),
        public_phones: fact([acceptedPhone], [urlEvidence({
          url: 'https://www.acme.example/contact',
          source_type: 'official_site',
          observed_value: `Jane Popescu, Sales Director — ${acceptedMailbox} — ${acceptedPhone}`,
        })]),
        key_contacts: fact([{
          name: 'Jane Popescu',
          title: 'Sales Director',
          email: acceptedMailbox,
          phone: acceptedPhone,
          profile_url: 'https://www.acme.example/team/jane-popescu',
        }], [urlEvidence({
          url: 'https://www.acme.example/team/jane-popescu',
          source_type: 'official_site',
          observed_value: `Jane Popescu, Sales Director — ${acceptedMailbox} — ${acceptedPhone}`,
        })]),
      },
    })],
  };
  const paths = await writeExportInputs(directory, positive);
  const positiveOutput = join(directory, 'accepted.csv');
  expectSuccess(exportRun(paths, positiveOutput), 'named public business contacts with official-site evidence');
  const positiveSidecar = await readJson(evidencePathFor(positiveOutput));
  assert.deepEqual(positiveSidecar.rows[0].fields.public_emails.value, [acceptedMailbox]);
  assert.deepEqual(positiveSidecar.rows[0].fields.public_phones.value, [acceptedPhone]);
  assert.equal(positiveSidecar.rows[0].fields.key_contacts.value[0].name, 'Jane Popescu');

  const failures = [
    {
      label: 'mailbox absent from observed value',
      mutate(record) {
        record.resolutions[0].facts.public_emails.evidence[0].observed_value = 'Sales team contact page';
      },
    },
    {
      label: 'mailbox evidence is not a supports record',
      mutate(record) {
        record.resolutions[0].facts.public_emails.evidence[0].relationship = 'checked';
      },
    },
    {
      label: 'mailbox evidence is an unauthoritative directory',
      mutate(record) {
        record.resolutions[0].facts.public_emails.evidence[0].url = 'https://directory.example/acme';
        record.resolutions[0].facts.public_emails.evidence[0].source_type = 'directory';
      },
    },
  ];

  for (const [index, failure] of failures.entries()) {
    const record = structuredClone(positive);
    failure.mutate(record);
    const casePath = join(directory, `rejected-${index}.json`);
    await writeJson(casePath, record);
    const result = runCli(EXPORT, [
      '--worklist', paths.worklistPath,
      '--enrichment', casePath,
      '--output', join(directory, `rejected-${index}.csv`),
    ]);
    expectFailure(result, failure.label);
  }
});

test('export rejects sensitive personal identifiers while allowing public professional data', async (t) => {
  const directory = await makeTempDir(t, 'sensitive-fields');
  const accepted = {
    request: { fields: ['contact_name', 'contact_title', 'linkedin_profile'] },
    resolutions: [confirmedResolution({
      facts: {
        contact_name: fact('Jane Popescu', [urlEvidence({ observed_value: 'Jane Popescu — Procurement Director' })]),
        contact_title: fact('Procurement Director', [urlEvidence({ observed_value: 'Jane Popescu — Procurement Director' })]),
        linkedin_profile: fact('https://www.linkedin.com/in/jane-popescu', [urlEvidence({
          url: 'https://www.acme.example/team',
          observed_value: 'Jane Popescu — Procurement Director — https://www.linkedin.com/in/jane-popescu',
        })]),
      },
    })],
  };
  const acceptedPaths = await writeExportInputs(join(directory, 'accepted'), accepted);
  expectSuccess(
    exportRun(acceptedPaths, join(directory, 'accepted', 'enriched.csv')),
    'public professional contact fields',
  );

  const rejected = {
    request: { fields: ['cnp'] },
    resolutions: [confirmedResolution({ facts: { cnp: fact('1900101223344') } })],
  };
  const rejectedPaths = await writeExportInputs(join(directory, 'rejected'), rejected);
  expectFailure(
    exportRun(rejectedPaths, join(directory, 'rejected', 'enriched.csv')),
    'government personal identifier',
  );

  const nested = {
    request: { fields: ['contact_bundle'] },
    resolutions: [confirmedResolution({
      facts: {
        contact_bundle: fact({ personal: { email: 'private.person@example.test' } }),
      },
    })],
  };
  const nestedPaths = await writeExportInputs(join(directory, 'nested'), nested);
  expectFailure(
    exportRun(nestedPaths, join(directory, 'nested', 'enriched.csv')),
    'nested private contact semantics',
  );

  const nestedAddress = {
    request: { fields: ['contact_bundle'] },
    resolutions: [confirmedResolution({
      facts: {
        contact_bundle: fact({ profile: { home: { street: '11 Private Lane', postcode: '400001' } } }),
      },
    })],
  };
  const nestedAddressPaths = await writeExportInputs(join(directory, 'nested-address'), nestedAddress);
  expectFailure(
    exportRun(nestedAddressPaths, join(directory, 'nested-address', 'enriched.csv')),
    'structured private home address',
  );

  const embedded = {
    request: { fields: ['description'] },
    resolutions: [confirmedResolution({
      facts: {
        description: fact('Public company description', [urlEvidence({ observed_value: 'CNP: 1900101223344' })]),
      },
    })],
  };
  const embeddedPaths = await writeExportInputs(join(directory, 'embedded'), embedded);
  expectFailure(
    exportRun(embeddedPaths, join(directory, 'embedded', 'enriched.csv')),
    'embedded CNP in evidence',
  );
});

test('Romanian identifiers and dates reject zero CUIs, numeric registration numbers, and rollover dates', async (t) => {
  const directory = await makeTempDir(t, 'romanian-values');
  const positive = {
    request: { fields: ['cui', 'registration_number', 'registration_date'] },
    resolutions: [confirmedResolution({
      facts: {
        cui: fact('14399840'),
        registration_number: fact('J40/3724/2002'),
        registration_date: fact('2002-02-07'),
      },
    })],
  };
  const paths = await writeExportInputs(directory, positive);
  expectSuccess(exportRun(paths, join(directory, 'accepted.csv')), 'valid Romanian identifiers and date');

  const failures = [
    ['zero CUI', (record) => { record.resolutions[0].facts.cui.value = '0'; }],
    ['numeric registration number', (record) => { record.resolutions[0].facts.registration_number.value = 1234; }],
    ['rollover registration date', (record) => { record.resolutions[0].facts.registration_date.value = '2026-02-31'; }],
  ];
  for (const [index, [label, mutate]] of failures.entries()) {
    const record = structuredClone(positive);
    mutate(record);
    const enrichmentPath = join(directory, `invalid-${index}.json`);
    await writeJson(enrichmentPath, record);
    expectFailure(runCli(EXPORT, [
      '--worklist', paths.worklistPath,
      '--enrichment', enrichmentPath,
      '--output', join(directory, `invalid-${index}.csv`),
    ]), label);
  }
});

test('revenue tuples and official-domain derivation are validated together', async (t) => {
  const directory = await makeTempDir(t, 'standard-values');
  const filingEvidence = [urlEvidence({
    url: 'https://registry.example/companies/acme/filing-2025',
    observed_value: 'Revenue 1234.50 EUR for 2025',
  })];
  const positive = {
    request: {
      fields: [
        'official_website',
        'official_domain',
        'latest_revenue',
        'latest_revenue_year',
        'latest_revenue_currency',
      ],
    },
    resolutions: [confirmedResolution({
      facts: {
        official_website: fact('https://shop.acme.example/', [urlEvidence({
          url: 'https://shop.acme.example/legal',
          observed_value: 'https://shop.acme.example/',
        })]),
        official_domain: fact('acme.example', [urlEvidence({
          url: 'https://shop.acme.example/legal',
          observed_value: 'https://shop.acme.example/',
        })], {
          status: 'derived',
          note: 'Registrable domain derived from the supported official website.',
        }),
        latest_revenue: fact('1234.50', filingEvidence),
        latest_revenue_year: fact('2025', filingEvidence),
        latest_revenue_currency: fact('EUR', filingEvidence),
      },
    })],
  };
  const paths = await writeExportInputs(directory, positive);
  const positiveOutput = join(directory, 'accepted.csv');
  expectSuccess(exportRun(paths, positiveOutput), 'valid revenue/domain export');
  const sidecar = await readJson(evidencePathFor(positiveOutput));
  assert.equal(sidecar.rows[0].fields.latest_revenue.value, '1234.50');
  assert.equal(sidecar.rows[0].fields.latest_revenue_year.value, '2025');
  assert.equal(sidecar.rows[0].fields.latest_revenue_currency.value, 'EUR');
  assert.equal(sidecar.rows[0].fields.official_domain.status, 'derived');

  const failures = [
    ['numeric revenue', (record) => { record.resolutions[0].facts.latest_revenue.value = 1234.5; }],
    ['invalid revenue year', (record) => { record.resolutions[0].facts.latest_revenue_year.value = 'FY2025'; }],
    ['invalid revenue currency', (record) => { record.resolutions[0].facts.latest_revenue_currency.value = 'eur'; }],
    ['missing revenue year', (record) => { record.resolutions[0].facts.latest_revenue_year = null; }],
    ['non-derived official domain', (record) => { record.resolutions[0].facts.official_domain.status = 'supported'; }],
    ['official domain unrelated to website', (record) => { record.resolutions[0].facts.official_domain.value = 'other.example'; }],
  ];
  for (const [index, [label, mutate]] of failures.entries()) {
    const record = structuredClone(positive);
    mutate(record);
    const enrichmentPath = join(directory, `invalid-${index}.json`);
    await writeJson(enrichmentPath, record);
    const result = runCli(EXPORT, [
      '--worklist', paths.worklistPath,
      '--enrichment', enrichmentPath,
      '--output', join(directory, `invalid-${index}.csv`),
    ]);
    expectFailure(result, label);
  }
});

test('CSV formulas are neutralized while the sidecar retains safe logical values', async (t) => {
  const directory = await makeTempDir(t, 'formula-safety');
  const worklist = makeWorklist({
    original: {
      company_name: 'Acme Ltd',
      context: '  =2+2',
    },
  });
  const enrichment = {
    request: { fields: ['industry'] },
    resolutions: [confirmedResolution({
      facts: {
        industry: fact('@SUM(1,1)', [urlEvidence({ observed_value: '@SUM(1,1)' })]),
      },
    })],
  };
  const paths = await writeExportInputs(directory, enrichment, worklist);
  const outputPath = join(directory, 'enriched.csv');

  expectSuccess(exportRun(paths, outputPath), 'formula-safe export');
  const csvRows = parseCsv(await readFile(outputPath, 'utf8'));
  const sidecar = await readJson(evidencePathFor(outputPath));
  const headers = csvRows[0];
  const row = csvRows[1];
  assert.equal(row[headers.indexOf('context')], "'  =2+2");
  assert.equal(row[headers.indexOf('enriched_industry')], "'@SUM(1,1)");
  assert.equal(sidecar.rows[0].source_record.context.original.context, '  =2+2');
  assert.equal(sidecar.rows[0].fields.industry.value, '@SUM(1,1)');
  assert.deepEqual(
    new Set(sidecar.run.csv_sanitized_cells.map((entry) => entry.column)),
    new Set(['context', 'enriched_industry']),
  );
});

test('URL, tool-result, and input-reference provenance forms are accepted and preserved', async (t) => {
  const directory = await makeTempDir(t, 'provenance');
  const enrichment = {
    request: { fields: ['url_claim', 'tool_claim', 'input_claim'] },
    resolutions: [confirmedResolution({
      facts: {
        url_claim: fact('url value', [{
          url: 'https://regulator.example/record/1',
          retrieved_at: RETRIEVED_AT,
          observed_value: 'url value',
        }]),
        tool_claim: fact('tool value', [{
          tool_result_reference: 'registry-tool-result-123',
          retrieved_at: RETRIEVED_AT,
          observed_value: 'tool value',
        }]),
        input_claim: fact('input value', [{
          input_reference: 'fixtures/licensees.csv',
          locator: 'row 2, category column',
          retrieved_at: RETRIEVED_AT,
          observed_value: 'input value',
        }]),
      },
    })],
  };
  const paths = await writeExportInputs(directory, enrichment);
  const outputPath = join(directory, 'enriched.csv');

  expectSuccess(exportRun(paths, outputPath), 'multi-form provenance export');
  const sidecar = await readJson(evidencePathFor(outputPath));
  const fields = sidecar.rows[0].fields;
  assert.equal(fields.url_claim.provenance[0].url, 'https://regulator.example/record/1');
  assert.equal(fields.tool_claim.provenance[0].tool_result_reference, 'registry-tool-result-123');
  assert.equal(fields.input_claim.provenance[0].input_reference, 'fixtures/licensees.csv');
  assert.equal(fields.input_claim.provenance[0].locator, 'row 2, category column');
  for (const fieldName of ['url_claim', 'tool_claim', 'input_claim']) {
    assert.equal(fields[fieldName].provenance[0].relationship, 'supports');
  }
});

test('source semantics and recovered failures propagate into the evidence sidecar', async (t) => {
  const directory = await makeTempDir(t, 'source-metadata');
  const worklist = makeWorklist();
  worklist.input.file = 'fixtures/licensed-distributors.csv';
  worklist.input.source_url = 'https://regulator.example/licensed-distributors';
  worklist.input.list_claim = 'Organizations listed by the regulator as licensed distributors';
  const enrichment = {
    request: { fields: ['legal_name'] },
    run: {
      warnings: ['A legacy endpoint failed before the current endpoint succeeded.'],
      source_failures: [{
        source: 'legacy registry endpoint',
        error: 'HTTP 404',
        retrieved_at: RETRIEVED_AT,
      }],
    },
    resolutions: [confirmedResolution()],
  };
  const paths = await writeExportInputs(directory, enrichment, worklist);
  const outputPath = join(directory, 'enriched.csv');

  expectSuccess(exportRun(paths, outputPath), 'source-metadata export');
  const sidecar = await readJson(evidencePathFor(outputPath));
  assert.equal(sidecar.input.reference, 'fixtures/licensed-distributors.csv');
  assert.equal(sidecar.input.source_url, 'https://regulator.example/licensed-distributors');
  assert.equal(
    sidecar.rows[0].source_record.context.list_claim,
    'Organizations listed by the regulator as licensed distributors',
  );
  assert.deepEqual(sidecar.run.source_failures, [{
    source: 'legacy registry endpoint',
    error: 'HTTP 404',
    retrieved_at: RETRIEVED_AT,
  }]);
  assert.ok(sidecar.run.warnings.includes('A legacy endpoint failed before the current endpoint succeeded.'));
});

test('export refuses either existing artifact unless --overwrite is explicit', async (t) => {
  const directory = await makeTempDir(t, 'export-overwrite');
  const enrichment = {
    request: { fields: ['legal_name'] },
    resolutions: [confirmedResolution()],
  };
  const paths = await writeExportInputs(directory, enrichment);
  const outputPath = join(directory, 'enriched.csv');
  const evidencePath = evidencePathFor(outputPath);

  await writeText(evidencePath, 'evidence-sentinel');
  const evidenceOnlyRefusal = exportRun(paths, outputPath);
  expectFailure(evidenceOnlyRefusal, 'export when only evidence destination exists');
  assert.equal(await readFile(evidencePath, 'utf8'), 'evidence-sentinel');
  await rm(evidencePath);

  expectSuccess(exportRun(paths, outputPath), 'initial export');
  await writeText(outputPath, 'csv-sentinel');
  await writeText(evidencePath, 'evidence-sentinel');

  const pairRefusal = exportRun(paths, outputPath);
  expectFailure(pairRefusal, 'export when both destinations exist');
  assert.equal(await readFile(outputPath, 'utf8'), 'csv-sentinel');
  assert.equal(await readFile(evidencePath, 'utf8'), 'evidence-sentinel');

  const replacement = exportRun(paths, outputPath, ['--overwrite']);
  expectSuccess(replacement, 'export with overwrite permission');
  assert.match(await readFile(outputPath, 'utf8'), /signal_resolution/);
  assert.equal((await readJson(evidencePath)).kind, 'signal-obscura-evidence');
});
