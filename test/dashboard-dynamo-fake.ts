import {
  type AttributeValue,
  ConditionalCheckFailedException,
  type DynamoDBClient,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';

type Item = Record<string, AttributeValue>;

/** DynamoDB's answer to a malformed request (the SDK's ValidationException). */
const invalid = (message: string) => Object.assign(new Error(message), { name: 'ValidationException' });

/**
 * DynamoDB rejects a request that defines a placeholder it does not use, or uses one it does not define.
 */
function checkPlaceholders(
  expressions: (string | undefined)[],
  names: Record<string, string> = {},
  values: Record<string, AttributeValue> = {},
) {
  const text = expressions.filter(Boolean).join(' ');
  const usedNames = new Set(text.match(/#\w+/g) ?? []);
  const usedValues = new Set(text.match(/:\w+/g) ?? []);
  for (const n of Object.keys(names)) if (!usedNames.has(n)) throw invalid(`unused expression attribute name ${n}`);
  for (const v of Object.keys(values)) if (!usedValues.has(v)) throw invalid(`unused expression attribute value ${v}`);
  for (const n of usedNames) if (!(n in names)) throw invalid(`undefined expression attribute name ${n}`);
  for (const v of usedValues) if (!(v in values)) throw invalid(`undefined expression attribute value ${v}`);
}

const KEY_ATTRIBUTES = new Set(['kind', 'id']);

/**
 * Just enough of DynamoDB for the dashboard store, and as strict as DynamoDB about the requests:
 * - UpdateItem with `SET #a = :v, #b = if_not_exists(#b, :w)`, an optional `REMOVE #c`, and the condition
 *   `attribute_not_exists(#m) OR #m <= :m` (or `<`), failing with ConditionalCheckFailedException;
 * - placeholders must all be defined and used, SET and REMOVE must not share an attribute, keys are never updated;
 * - PutItem; Query on the hash key (optionally `AND #id >= :from`), paged by `pageSize`.
 *
 * With `lag`, reads without `ConsistentRead` see a replica that only catches up on `sync()`, the way an eventually
 * consistent read can miss a write made just before it. `seed()` writes to both.
 */
export function fakeDynamo(opts: { pageSize?: number; lag?: boolean } = {}) {
  const { pageSize = 2, lag = false } = opts;
  const items = new Map<string, Item>();
  let replica = new Map<string, Item>();
  const keyOf = (k: Item) => `${k.kind?.S}|${k.id?.S}`;
  const calls: string[] = [];
  const queries: QueryCommand['input'][] = [];

  const update = (input: UpdateItemCommand['input']) => {
    const {
      Key = {},
      UpdateExpression = '',
      ConditionExpression,
      ExpressionAttributeNames: names = {},
      ExpressionAttributeValues: values = {},
    } = input;
    checkPlaceholders([UpdateExpression, ConditionExpression], names, values);
    const existing = items.get(keyOf(Key));
    if (ConditionExpression) {
      const c = /^attribute_not_exists\((#\w+)\) OR (#\w+) (<=|<) (:\w+)$/.exec(ConditionExpression);
      if (!c) throw new Error(`unsupported condition ${ConditionExpression}`);
      if (names[c[1] as string] !== names[c[2] as string]) throw new Error('the condition must test one attribute');
      const current = existing?.[names[c[2] as string] as string]?.S;
      const next = values[c[4] as string]?.S as string;
      const ok = current === undefined || (c[3] === '<=' ? current <= next : current < next);
      if (!ok) throw new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });
    }
    const parts = /^SET (.*?)(?: REMOVE (.*))?$/.exec(UpdateExpression);
    if (!parts) throw new Error(`unsupported update ${UpdateExpression}`);
    const item: Item = { ...(existing ?? Key) };
    const setNames = new Set<string>();
    for (const clause of (parts[1] as string).split(/, (?=#)/)) {
      const m = /^(#\w+) = (?:if_not_exists\((#\w+), (:\w+)\)|(:\w+))$/.exec(clause);
      if (!m) throw new Error(`unsupported clause ${clause}`);
      const name = names[m[1] as string] as string;
      if (m[2] !== undefined && names[m[2]] !== name) throw new Error('if_not_exists must test the attribute it sets');
      if (KEY_ATTRIBUTES.has(name)) throw invalid(`cannot update key attribute ${name}`);
      if (setNames.has(name)) throw invalid(`two document paths overlap: ${name}`);
      setNames.add(name);
      const value = values[(m[3] ?? m[4]) as string] as AttributeValue;
      if (m[3] === undefined || item[name] === undefined) item[name] = value;
    }
    for (const placeholder of parts[2]?.split(', ') ?? []) {
      const name = names[placeholder] as string;
      if (setNames.has(name)) throw invalid(`two document paths overlap: ${name}`);
      delete item[name];
    }
    items.set(keyOf(Key), item);
  };

  const query = (input: QueryCommand['input']) => {
    queries.push(input);
    checkPlaceholders([input.KeyConditionExpression], input.ExpressionAttributeNames, input.ExpressionAttributeValues);
    const k = /^#kind = :kind(?: AND #id >= :from)?$/.exec(input.KeyConditionExpression ?? '');
    if (!k) throw new Error(`unsupported key condition ${input.KeyConditionExpression}`);
    const source = lag && !input.ConsistentRead ? replica : items;
    const kind = input.ExpressionAttributeValues?.[':kind']?.S;
    const from = input.ExpressionAttributeValues?.[':from']?.S;
    const all = [...source.values()]
      .filter((i) => i.kind?.S === kind && (from === undefined || String(i.id?.S) >= from))
      .sort((a, b) => String(a.id?.S).localeCompare(String(b.id?.S)));
    const start = input.ExclusiveStartKey
      ? all.findIndex((i) => keyOf(i) === keyOf(input.ExclusiveStartKey as Item)) + 1
      : 0;
    const page = all.slice(start, start + pageSize);
    const more = start + pageSize < all.length;
    return { Items: page, LastEvaluatedKey: more ? { kind: page.at(-1)?.kind, id: page.at(-1)?.id } : undefined };
  };

  const client = {
    async send(command: unknown, options?: { abortSignal?: AbortSignal }) {
      if (!options?.abortSignal) throw new Error('every call needs a timeout');
      if (command instanceof UpdateItemCommand) {
        calls.push('update');
        update(command.input);
        return {};
      }
      if (command instanceof PutItemCommand) {
        calls.push('put');
        const item = command.input.Item ?? {};
        items.set(keyOf(item), item);
        return {};
      }
      if (command instanceof QueryCommand) {
        calls.push('query');
        return query(command.input);
      }
      throw new Error('unexpected command');
    },
  } as unknown as Pick<DynamoDBClient, 'send'>;

  return {
    client,
    items,
    calls,
    queries,
    seed(item: Item) {
      items.set(keyOf(item), item);
      replica.set(keyOf(item), item);
    },
    sync() {
      replica = new Map(items);
    },
  };
}
