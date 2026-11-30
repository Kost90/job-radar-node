import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import { JobMatchedV1Schema, ProcessorResponseSchema, parseJobMatched } from '../src/contracts.ts';

// The JSON Schemas and fixtures in /contracts are shared with the Go crawler, whose tests read the same files.
const dir = new URL('../contracts/', import.meta.url);
const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, dir), 'utf8'));

const fixtures = (contract: string) =>
  readdirSync(new URL('fixtures/', dir))
    .filter((f) => f.startsWith(`${contract}.`))
    .map((name) => ({
      name,
      valid: name.startsWith(`${contract}.valid-`),
      body: readFileSync(new URL(`fixtures/${name}`, dir), 'utf8'),
    }));

describe.each([
  ['job-matched.v1', JobMatchedV1Schema],
  ['processor-response.v1', ProcessorResponseSchema],
] as const)('%s', (contract, schema) => {
  const cases = fixtures(contract);

  it('has valid and invalid fixtures', () => {
    expect(cases.some((c) => c.valid)).toBe(true);
    expect(cases.some((c) => !c.valid)).toBe(true);
  });

  it.each(cases)('$name', ({ valid, body }) => {
    expect(schema.safeParse(JSON.parse(body)).success).toBe(valid);
  });

  // drift check: the Zod schema and the JSON Schema must describe the same shape
  it('matches the JSON Schema', () => {
    expect(shape(z.toJSONSchema(schema))).toEqual(shape(read(`${contract}.schema.json`)));
  });
});

describe('parseJobMatched', () => {
  it('accepts every valid fixture and rejects every invalid one', () => {
    for (const { name, valid, body } of fixtures('job-matched.v1')) {
      expect(parseJobMatched(body).ok, name).toBe(valid);
    }
  });

  it('names paths and issue codes, never values', () => {
    const r = parseJobMatched(JSON.stringify({ contract: 'job-matched', version: 1, secret: 'TOKEN' }));
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toContain('TOKEN');
  });

  it('counts the description in code points, as the JSON Schema does', () => {
    const astral = JSON.parse(
      readFileSync(new URL('fixtures/job-matched.v1.valid-astral-description.json', dir), 'utf8'),
    );
    expect(astral.job.description.length).toBe(16_000); // UTF-16 units: string.length would reject it
    expect(JobMatchedV1Schema.safeParse(astral).success).toBe(true);
  });

  it('rejects a body that is not JSON', () => {
    expect(parseJobMatched('{')).toEqual({ ok: false, error: 'body is not JSON' });
  });
});

/**
 * What both schemas must agree on: types, required keys, enums and constants, numeric and length limits,
 * and additionalProperties, recursively. Descriptions, $id and the exact regex/format spelling are left out:
 * Zod writes its own date-time pattern.
 */
const KEYS = ['type', 'required', 'enum', 'const', 'minimum', 'maximum', 'minLength', 'maxLength', 'maxItems'] as const;

/**
 * Limits Zod enforces with a refine, which toJSONSchema cannot show. Each one needs fixtures that pin it:
 * job.description counts code points (job-matched.v1.{valid,invalid}-astral-description.json).
 */
const REFINED = new Set(['job.description.maxLength']);

function shape(schema: unknown, path = ''): unknown {
  if (typeof schema !== 'object' || schema === null) return schema;
  const s = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of KEYS) {
    if (s[k] === undefined || REFINED.has(`${path}.${k}`.slice(1))) continue;
    out[k] = k === 'required' ? [...(s[k] as string[])].sort() : s[k];
  }
  // Zod writes "type": "string" next to a string const; the JSON Schema leaves it implied
  if (out.const !== undefined || out.enum !== undefined) delete out.type;
  if (s.additionalProperties === false) out.additionalProperties = false;
  if (s.properties) {
    out.properties = Object.fromEntries(
      Object.entries(s.properties as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, shape(v, `${path}.${k}`)]),
    );
  }
  if (s.items) out.items = shape(s.items, `${path}[]`);
  return out;
}
