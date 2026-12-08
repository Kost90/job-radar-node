import { isDeepStrictEqual } from 'node:util';
import {
  type AttributeValue,
  ConditionalCheckFailedException,
  DeleteItemCommand,
  type DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  TransactionCanceledException,
  TransactWriteItemsCommand,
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

type CallKind = 'update' | 'transact' | 'put' | 'delete' | 'get' | 'query';

/** A cancelled transaction, with one reason code per item. */
export const cancelled = (...codes: string[]) =>
  new TransactionCanceledException({
    message: `Transaction cancelled, please refer cancellation reasons for specific reasons [${codes.join(', ')}]`,
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  });

const KEY_ATTRIBUTES = new Set(['kind', 'id']);

/** DynamoDB adds decimals exactly; ten places are plenty for the 5-decimal costs. */
const addNumbers = (a: string | undefined, b: string | undefined): AttributeValue => ({
  N: String(Number((Number(a ?? 0) + Number(b)).toFixed(10))),
});

/**
 * Conditions of `attribute_not_exists(#a)`, `#a = :v`, `#a <= :v` and `#a < :v`, joined by OR, and by AND (which binds
 * tighter) with optional parentheses around an AND group. An absent attribute fails every comparison, as in DynamoDB.
 */
function conditionHolds(
  expression: string,
  existing: Item | undefined,
  names: Record<string, string>,
  values: Record<string, AttributeValue>,
) {
  const test = (term: string) => {
    const absent = /^attribute_not_exists\((#\w+)\)$/.exec(term);
    if (absent) return existing?.[names[absent[1] as string] as string] === undefined;
    const c = /^(#\w+) (<=|<|=) (:\w+)$/.exec(term);
    if (!c) throw new Error(`unsupported condition ${expression}`);
    const current = existing?.[names[c[1] as string] as string];
    const wanted = values[c[3] as string];
    if (current === undefined) return false;
    if (c[2] === '=') return isDeepStrictEqual(current, wanted);
    if (current.S === undefined || wanted?.S === undefined) throw new Error('only strings are ordered here');
    return c[2] === '<=' ? current.S <= wanted.S : current.S < wanted.S;
  };
  return expression
    .split(' OR ')
    .map((group) => (/^\(.* AND .*\)$/.test(group) ? group.slice(1, -1) : group).split(' AND ').map(test))
    .some((group) => group.every(Boolean));
}

/**
 * Just enough of DynamoDB for the dashboard store, and as strict as DynamoDB about the requests:
 * - UpdateItem with `SET #a = :v, #b = if_not_exists(#b, :w)` and an optional `REMOVE #c`, or with `ADD #a :v, #b :w`;
 *   a condition (see conditionHolds) that does not hold fails with ConditionalCheckFailedException;
 * - TransactWriteItems of Updates on different items: every condition first, then all the writes or none;
 * - placeholders must all be defined and used, SET and REMOVE must not share an attribute, keys are never updated;
 * - PutItem and DeleteItem, with the same conditions; GetItem; Query on the hash key (optionally `AND #id >= :from`), paged by `pageSize`.
 *
 * With `lag`, reads without `ConsistentRead` see a replica that only catches up on `sync()`, the way an eventually
 * consistent read can miss a write made just before it. `seed()` writes to both. `failNext()` makes the next calls of
 * one kind fail before they change anything.
 */
export function fakeDynamo(opts: { pageSize?: number; lag?: boolean } = {}) {
  const { pageSize = 2, lag = false } = opts;
  const items = new Map<string, Item>();
  let replica = new Map<string, Item>();
  const keyOf = (k: Item) => `${k.kind?.S}|${k.id?.S}`;
  const calls: string[] = [];
  const queries: QueryCommand['input'][] = [];
  const failures = new Map<string, Error[]>();

  /** Checks the request and its condition; nothing is written until commit(). */
  const prepare = (
    input: Pick<
      UpdateItemCommand['input'],
      'Key' | 'UpdateExpression' | 'ConditionExpression' | 'ExpressionAttributeNames' | 'ExpressionAttributeValues'
    >,
  ) => {
    const {
      Key = {},
      UpdateExpression = '',
      ConditionExpression,
      ExpressionAttributeNames: names = {},
      ExpressionAttributeValues: values = {},
    } = input;
    checkPlaceholders([UpdateExpression, ConditionExpression], names, values);
    const existing = items.get(keyOf(Key));
    const ok = !ConditionExpression || conditionHolds(ConditionExpression, existing, names, values);
    const item: Item = { ...(existing ?? Key) };
    const commit = () => {
      items.set(keyOf(Key), item);
    };

    if (UpdateExpression.startsWith('ADD ')) {
      for (const clause of UpdateExpression.slice(4).split(', ')) {
        const m = /^(#\w+) (:\w+)$/.exec(clause);
        if (!m) throw new Error(`unsupported clause ${clause}`);
        const name = names[m[1] as string] as string;
        if (KEY_ATTRIBUTES.has(name)) throw invalid(`cannot update key attribute ${name}`);
        item[name] = addNumbers(item[name]?.N, values[m[2] as string]?.N);
      }
      return { ok, commit };
    }

    const parts = /^SET (.*?)(?: REMOVE (.*))?$/.exec(UpdateExpression);
    if (!parts) throw new Error(`unsupported update ${UpdateExpression}`);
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
    return { ok, commit };
  };

  const conditionFailed = () =>
    new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

  const update = (input: UpdateItemCommand['input']) => {
    const { ok, commit } = prepare(input);
    if (!ok) throw conditionFailed();
    commit();
  };

  /** PutItem and DeleteItem: the condition is checked against the item at `key`. */
  const checkCondition = (
    key: Item,
    input: Pick<
      PutItemCommand['input'],
      'ConditionExpression' | 'ExpressionAttributeNames' | 'ExpressionAttributeValues'
    >,
  ) => {
    const {
      ConditionExpression: condition,
      ExpressionAttributeNames: names = {},
      ExpressionAttributeValues: values = {},
    } = input;
    checkPlaceholders([condition], names, values);
    if (condition && !conditionHolds(condition, items.get(keyOf(key)), names, values)) throw conditionFailed();
  };

  const transact = (input: TransactWriteItemsCommand['input']) => {
    const updates = (input.TransactItems ?? []).map((t) => {
      if (!t.Update) throw new Error('only Update is supported in a transaction');
      return t.Update;
    });
    if (new Set(updates.map((u) => keyOf(u.Key ?? {}))).size !== updates.length) {
      throw invalid('Transaction request cannot include multiple operations on one item');
    }
    const prepared = updates.map(prepare);
    if (prepared.some((p) => !p.ok)) {
      throw cancelled(...prepared.map((p) => (p.ok ? 'None' : 'ConditionalCheckFailed')));
    }
    for (const p of prepared) p.commit();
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
      const call = (kind: CallKind) => {
        calls.push(kind);
        const failure = failures.get(kind)?.shift();
        if (failure) throw failure;
      };
      if (command instanceof UpdateItemCommand) {
        call('update');
        update(command.input);
        return {};
      }
      if (command instanceof TransactWriteItemsCommand) {
        call('transact');
        transact(command.input);
        return {};
      }
      if (command instanceof PutItemCommand) {
        call('put');
        const item = command.input.Item ?? {};
        checkCondition(item, command.input);
        items.set(keyOf(item), item);
        return {};
      }
      if (command instanceof DeleteItemCommand) {
        call('delete');
        const key = command.input.Key ?? {};
        checkCondition(key, command.input);
        items.delete(keyOf(key));
        return {};
      }
      if (command instanceof GetItemCommand) {
        call('get');
        const source = lag && !command.input.ConsistentRead ? replica : items;
        return { Item: source.get(keyOf(command.input.Key ?? {})) };
      }
      if (command instanceof QueryCommand) {
        call('query');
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
    failNext(kind: CallKind, ...errors: Error[]) {
      failures.set(kind, [...(failures.get(kind) ?? []), ...errors]);
    },
    sync() {
      replica = new Map(items);
    },
  };
}
