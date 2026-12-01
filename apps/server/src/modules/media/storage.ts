// Where uploaded files live: a local folder served at /uploads (development and small installs), or S3 / MinIO
// when S3_BUCKET is set. The AWS SDK is loaded only in S3 mode.
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Config } from '../../config.ts';

export type Stored = { key: string; url: string };

export interface Storage {
  put(key: string, body: Buffer, mime: string): Promise<Stored>;
  remove(key: string): Promise<void>;
}

export function localStorage(config: Config): Storage {
  const root = resolve(config.uploadsDir);
  return {
    async put(key, body) {
      const path = join(root, key);
      if (!path.startsWith(root)) throw new Error('bad key');
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, body);
      return { key, url: `${config.publicUrl}/uploads/${key}` };
    },
    async remove(key) {
      const path = join(root, key);
      if (path.startsWith(root)) await unlink(path).catch(() => {});
    },
  };
}

export async function s3Storage(config: Config): Promise<Storage> {
  const s3 = config.s3!;
  const sdk = await import('@aws-sdk/client-s3');
  const client = new sdk.S3Client({
    region: s3.region, endpoint: s3.endpoint, forcePathStyle: !!s3.endpoint,
    credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
  });
  const base = s3.publicUrl || (s3.endpoint ? `${s3.endpoint.replace(/\/$/, '')}/${s3.bucket}` : `https://${s3.bucket}.s3.${s3.region}.amazonaws.com`);
  return {
    async put(key, body, mime) {
      await client.send(new sdk.PutObjectCommand({ Bucket: s3.bucket, Key: key, Body: body, ContentType: mime, CacheControl: 'public, max-age=31536000, immutable' }));
      return { key, url: `${base}/${key}` };
    },
    async remove(key) {
      await client.send(new sdk.DeleteObjectCommand({ Bucket: s3.bucket, Key: key })).catch(() => {});
    },
  };
}

let current: Promise<Storage> | null = null;
export const storageFor = (config: Config) => (current ??= config.s3 ? s3Storage(config) : Promise.resolve(localStorage(config)));
