import { HeadObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { ConflictError, s3Objects } from '../src/dashboard/objects.ts';

const s3Error = (name: string, httpStatusCode: number) =>
  Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });

const objectsWith = (send: (command: unknown) => Promise<unknown>) => {
  const spy = vi.fn(async (command: unknown, options?: { abortSignal?: AbortSignal }) => {
    if (!options?.abortSignal) throw new Error('every call needs a timeout');
    return send(command);
  });
  const objects = s3Objects({
    client: { send: spy } as unknown as Pick<S3Client, 'send'>,
    bucket: 'job-radar-web-x',
    key: 'data/dashboard.json',
  });
  return { objects, spy };
};

describe('s3Objects', () => {
  it('reads the ETag, and none before the first upload', async () => {
    expect(await objectsWith(async () => ({ ETag: '"abc"' })).objects.etag()).toBe('"abc"');
    expect(await objectsWith(async () => Promise.reject(s3Error('NotFound', 404))).objects.etag()).toBeUndefined();
  });

  it('names the likely cause of a 403: a missing key without s3:ListBucket', async () => {
    const err = await objectsWith(async () => Promise.reject(s3Error('Forbidden', 403)))
      .objects.etag()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      'HeadObject s3://job-radar-web-x/data/dashboard.json: 403 (missing key without s3:ListBucket on the bucket, or no s3:GetObject)',
    );
    expect((err as Error).cause).toMatchObject({ name: 'Forbidden' });
  });

  it('passes other HeadObject errors on', async () => {
    await expect(objectsWith(async () => Promise.reject(s3Error('SlowDown', 503))).objects.etag()).rejects.toThrow(
      'SlowDown',
    );
  });

  it.each([
    ['the first upload', undefined, { IfNoneMatch: '*' }],
    ['a later upload', '"abc"', { IfMatch: '"abc"' }],
  ])('makes %s conditional', async (_, etag, condition) => {
    const { objects, spy } = objectsWith(async () => ({}));
    await objects.put('{"a":1}', etag);
    const command = spy.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect((command as PutObjectCommand).input).toEqual({
      Bucket: 'job-radar-web-x',
      Key: 'data/dashboard.json',
      Body: '{"a":1}',
      ContentType: 'application/json',
      CacheControl: 'max-age=300',
      ...condition,
    });
  });

  it.each([
    ['412 Precondition Failed', s3Error('PreconditionFailed', 412), '"abc"'],
    ['412 on the first upload', s3Error('PreconditionFailed', 412), undefined],
    ['409 ConditionalRequestConflict', s3Error('ConditionalRequestConflict', 409), '"abc"'],
    ['404: deleted since the ETag was read', s3Error('NoSuchKey', 404), '"abc"'],
  ])('turns %s into a ConflictError', async (_, err, etag) => {
    const { objects } = objectsWith(async (c) => (c instanceof HeadObjectCommand ? {} : Promise.reject(err)));
    await expect(objects.put('{}', etag)).rejects.toThrow(ConflictError);
  });

  it('passes other PutObject errors on', async () => {
    const { objects } = objectsWith(async () => Promise.reject(s3Error('AccessDenied', 403)));
    await expect(objects.put('{}', undefined)).rejects.toThrow('AccessDenied');
  });
});
