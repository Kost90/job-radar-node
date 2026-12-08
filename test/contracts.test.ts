import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as z from 'zod/mini';
import { DashboardV1Schema, JobMatchedV1Schema, ProcessorResponseSchema, parseJobMatched } from '../src/contracts.ts';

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
  ['dashboard.v1', DashboardV1Schema],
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

// A validator may treat "format" as an annotation only, so dashboard.v1's timestamp pattern must hold on its
// own. Calendar validity (02-30) is the one thing left to format: a regex cannot know month lengths.
describe('dashboard.v1 timestamp pattern', () => {
  const defs = (read('dashboard.v1.schema.json') as { $defs: { timestamp: { pattern: string } } }).$defs;
  const pattern = new RegExp(defs.timestamp.pattern, 'u');
  const zod = DashboardV1Schema.shape.generatedAt;

  it.each([
    '2026-12-03T07:02:10Z',
    '2026-12-03T07:02:10.123Z',
    '2026-12-03T23:59:59.123456789+01:00',
    '2026-12-03T00:00:00-00:00',
    '2026-12-03T07:02:10+23:59',
    '2026-12-03t07:02:10z',
    '2026-12-03T23:59:60Z',
    '2026-12-03T24:00:00Z',
    '2026-12-03T07:60:00Z',
    '2026-12-03T07:02:10+24:00',
    '2026-12-03T07:02:10+01:60',
    '2026-12-03T07:02:10+0100',
    '2026-12-03T07:02Z',
    '2026-12-03T07:02:10.Z',
    '2026-12-03T07:02:10',
    '2026-13-03T07:02:10Z',
    '2026-12-32T07:02:10Z',
    '2026-12-00T07:02:10Z',
    '2026-12-03T07:02:10Z\n',
  ])('%j: the pattern alone agrees with Zod', (ts) => {
    expect(pattern.test(ts)).toBe(zod.safeParse(ts).success);
  });
});

/**
 * What both schemas must agree on: types, required keys, enums and constants, formats, numeric and length
 * limits, and additionalProperties, recursively. Descriptions, $id and `pattern` are left out: Zod spells
 * regexes its own way (`^https?:\/\/`). Fixtures pin each pattern instead.
 *
 * Zod counts maxLength in UTF-16 units, JSON Schema in code points: src/contracts.ts limits text with
 * `text()`, which counts code points and prints its maxLength for this comparison.
 */
const KEYS = [
  'type',
  'required',
  'enum',
  'const',
  'format',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'maxItems',
] as const;

/** Keywords that constrain nothing, so they may sit next to $ref or a union. */
const ANNOTATIONS = new Set(['description', 'title', '$comment']);

/**
 * Every keyword shape() reads or skips on purpose. Anything else (uniqueItems, minItems, multipleOf,
 * exclusiveMinimum, allOf, …) would be dropped unseen, so it fails the test until it is compared.
 */
const KNOWN = new Set<string>([...KEYS, ...ANNOTATIONS, 'properties', 'items', 'pattern', '$schema', '$id', '$defs']);

type Node = Record<string, unknown>;

function shape(schema: unknown, path = '', root: Node = schema as Node): unknown {
  if (typeof schema !== 'object' || schema === null) return schema;
  const s = resolve(schema as Node, root, path);

  // a nullable field: one sorted list of alternatives, however each side spells it
  const alternatives = variants(s, root, path);
  if (alternatives.length > 1 || alternatives[0] !== s) {
    const shaped = alternatives.flatMap((a) => {
      const r = shape(a, path, root) as Node;
      return (r.anyOf as unknown[] | undefined) ?? [r];
    });
    return { anyOf: shaped.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
  }

  // additionalProperties is compared only as false; a schema or true there would be dropped
  const unknown = Object.keys(s).filter((k) => !KNOWN.has(k) && !(k === 'additionalProperties' && s[k] === false));
  if (unknown.length) throw new Error(`${path || '(root)'}: ${unknown.join(', ')} is not compared`);

  const out: Node = {};
  for (const k of KEYS) {
    if (s[k] === undefined) continue;
    out[k] = k === 'required' ? [...(s[k] as string[])].sort() : s[k];
  }
  // Zod writes "type": "string" next to a string const; the JSON Schema leaves it implied
  if (out.const !== undefined || out.enum !== undefined) delete out.type;
  if (s.additionalProperties === false) out.additionalProperties = false;
  if (s.properties) {
    out.properties = Object.fromEntries(
      Object.entries(s.properties as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, shape(v, `${path}.${k}`, root)]),
    );
  }
  if (s.items) out.items = shape(s.items, `${path}[]`, root);
  return out;
}

/** Throws on keywords next to `$ref` or a union: shape() would drop them, and with them any drift. */
function onlyAnnotations(s: Node, keywords: string[], path: string) {
  const extra = Object.keys(s).filter((k) => !keywords.includes(k) && !ANNOTATIONS.has(k));
  if (extra.length) {
    throw new Error(`${path || '(root)'}: ${extra.join(', ')} next to ${keywords.join('/')} is not compared`);
  }
}

/** The JSON Schema names shared shapes in $defs; Zod writes them inline. */
function resolve(s: Node, root: Node, path: string): Node {
  if (typeof s.$ref !== 'string') return s;
  onlyAnnotations(s, ['$ref'], path);
  const name = s.$ref.replace(/^#\/\$defs\//, '');
  const def = (root.$defs as Record<string, Node> | undefined)?.[name];
  if (!def) throw new Error(`unresolved $ref ${s.$ref}`);
  return resolve(def, root, path);
}

/**
 * The alternatives a schema allows. `oneOf`/`anyOf`, `"type": ["number", "null"]` and an enum containing
 * null all mean the same thing when the branches cannot overlap, and Zod writes each of them for some
 * nullable. So a union must give each branch a different type. A null branch carries no other keywords:
 * a minimum next to "null" constrains nothing.
 */
function variants(s: Node, root: Node, path: string): Node[] {
  const union = (s.anyOf ?? s.oneOf) as Node[] | undefined;
  if (union) {
    onlyAnnotations(s, ['anyOf', 'oneOf'], path);
    const types = union.map((u) => resolve(u, root, path).type).filter((t) => t !== undefined);
    const kinds = types.flat().map((t) => (t === 'integer' ? 'number' : t));
    if (new Set(kinds).size !== kinds.length) throw new Error(`${path}: union branches may overlap`);
    return union;
  }
  if (Array.isArray(s.type)) return s.type.map((t) => (t === 'null' ? { type: 'null' } : { ...s, type: t }));
  if (Array.isArray(s.enum) && s.enum.includes(null)) {
    return [{ ...s, enum: s.enum.filter((v) => v !== null) }, { type: 'null' }];
  }
  return [s];
}
