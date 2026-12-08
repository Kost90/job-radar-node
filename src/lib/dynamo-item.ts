import type { AttributeValue } from '@aws-sdk/client-dynamodb';

/**
 * A DynamoDB item as plain JSON values (S → string, N → number, BOOL → boolean, L → array, M → object,
 * NULL → null), ready for a Zod schema. Sets and binary are not used by this project: they become undefined,
 * so a schema that expects them fails loudly.
 */
export function plainItem(item: Record<string, AttributeValue>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, plainValue(v)]));
}

function plainValue(v: AttributeValue): unknown {
  if (v.S !== undefined) return v.S;
  if (v.N !== undefined) return Number(v.N);
  if (v.BOOL !== undefined) return v.BOOL;
  if (v.NULL !== undefined) return null;
  if (v.L !== undefined) return v.L.map(plainValue);
  if (v.M !== undefined) return plainItem(v.M);
  return undefined;
}
