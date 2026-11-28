import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

export interface Storage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Streams a body of unknown length. Holds at most one 5 MB part in memory at a time. */
  putStream(key: string, body: Readable, contentType: string): Promise<void>;
  remove(key: string): Promise<void>;
  ensureBucket(): Promise<void>;
}

export interface S3Config {
  endpoint?: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket: string;
}

export const pdfStorageKey = (documentId: string, versionId: string) => `documents/${documentId}/${versionId}.pdf`;

export function createS3Storage(config: S3Config): Storage & { client: S3Client } {
  const client = new S3Client({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    // MinIO serves buckets by path, not virtual host.
    forcePathStyle: true,
    // Third-party S3 implementations don't all accept the SDK's default flexible checksums.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    ...(config.accessKeyId && config.secretAccessKey
      ? {
          credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        }
      : {}),
  });
  const Bucket = config.bucket;

  return {
    client,
    async put(key, bytes, contentType) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: bytes, ContentType: contentType }));
    },
    async putStream(key, body, contentType) {
      await new Upload({
        client,
        params: { Bucket, Key: key, Body: body, ContentType: contentType },
        queueSize: 1,
      }).done();
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch (err) {
        if (!(err instanceof S3ServiceException) || err.$metadata.httpStatusCode !== 404) throw err;
        try {
          await client.send(new CreateBucketCommand({ Bucket }));
        } catch (createErr) {
          // Another process (worker, seed) may have created it between HEAD and CREATE.
          if (!(createErr instanceof S3ServiceException) || createErr.name !== 'BucketAlreadyOwnedByYou') throw createErr;
        }
      }
    },
  };
}
