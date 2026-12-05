import { HeadObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';

/** Where data/dashboard.json is published. The ETag makes the write conditional: two rebuilds never interleave. */
export interface DashboardObjects {
  /** The current ETag, or undefined before the first upload. */
  etag(): Promise<string | undefined>;
  /** Writes only if the object is still at `etag` (or still absent): otherwise a ConflictError. */
  put(body: string, etag: string | undefined): Promise<void>;
}

/** Another rebuild uploaded since this one read the ETag. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

const statusOf = (err: unknown) => (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
const nameOf = (err: unknown) => (err instanceof Error ? err.name : undefined);

export function s3Objects(opts: {
  client: Pick<S3Client, 'send'>;
  bucket: string;
  key: string;
  /** browsers and CloudFront keep the file this long (docs/dashboard.md) */
  cacheControl?: string;
  timeoutMs?: number;
}): DashboardObjects {
  const { client, bucket, key, cacheControl = 'max-age=300', timeoutMs = 10_000 } = opts;
  const signal = () => ({ abortSignal: AbortSignal.timeout(timeoutMs) });
  return {
    async etag() {
      try {
        return (await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), signal())).ETag;
      } catch (err) {
        if (nameOf(err) === 'NotFound' || statusOf(err) === 404) return undefined;
        if (statusOf(err) === 403) {
          // S3 hides a missing key behind 403 from a caller without s3:ListBucket: the usual cause before the first upload
          throw new Error(
            `HeadObject s3://${bucket}/${key}: 403 (missing key without s3:ListBucket on the bucket, or no s3:GetObject)`,
            { cause: err },
          );
        }
        throw err;
      }
    },
    async put(body, etag) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: 'application/json',
            CacheControl: cacheControl,
            ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
          }),
          signal(),
        );
      } catch (err) {
        // 412: the ETag moved (or the object appeared); 409: a concurrent conditional write; 404: deleted since
        const status = statusOf(err);
        if (status === 412 || status === 409 || (status === 404 && etag)) {
          throw new ConflictError(`s3://${bucket}/${key} changed during the rebuild (HTTP ${status})`);
        }
        throw err;
      }
    },
  };
}
