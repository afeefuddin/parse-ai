import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { S3Config } from './config.js';

export interface PdfStorage {
  getObject(key: string): Promise<Uint8Array>;
}

export function createS3Client(config: S3Config): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // MinIO serves buckets by path, not by virtual-host subdomain.
    forcePathStyle: true,
  });
}

export function createS3Storage(client: S3Client, bucket: string): PdfStorage {
  return {
    async getObject(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!res.Body) throw new Error(`object ${key} has no body`);
      return res.Body.transformToByteArray();
    },
  };
}
