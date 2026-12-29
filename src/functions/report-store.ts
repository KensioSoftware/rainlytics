// Reading source summaries and writing calendar reports in one S3 bucket.

import type * as S3 from "@aws-sdk/client-s3";

import type { ReportDocument } from "../report-document.js";
import type { ReportNotificationManifest } from "../report-notification-manifest.js";
import type { SummaryLookup } from "../rollup-summaries.js";
import { neverComputed } from "../rollup-summaries.js";
import { writeReportNotificationManifest } from "./report-notification-store.js";

const readBatchSize = 50;

/** The S3 operations one report run uses. */
export interface ReportStore {
  readonly read: (keys: readonly string[]) => Promise<readonly SummaryLookup[]>;
  readonly write: (key: string, document: ReportDocument) => Promise<void>;
  readonly writeNotification: (
    key: string,
    manifest: ReportNotificationManifest,
  ) => Promise<"written" | "already-exists">;
  readonly close: () => void;
}

/** Opens the bucket that holds both source summaries and reports. */
export async function openReportStore(bucket: string): Promise<ReportStore> {
  const s3: typeof S3 = await import("@aws-sdk/client-s3");
  const client = new s3.S3Client({});

  return {
    read: async (keys) => readMany(client, s3, bucket, keys),
    write: async (key, document): Promise<void> => {
      await client.send(
        new s3.PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: JSON.stringify(document),
          ContentType: "application/json",
        }),
      );
    },
    writeNotification: async (key, manifest) =>
      writeReportNotificationManifest(client, s3, bucket, key, manifest),
    close: (): void => {
      client.destroy();
    },
  };
}

/** Reads source objects in batches that fit the SDK client's socket pool. */
async function readMany(
  client: S3.S3Client,
  s3: typeof S3,
  bucket: string,
  keys: readonly string[],
): Promise<readonly SummaryLookup[]> {
  const found: SummaryLookup[] = [];

  for (let offset = 0; offset < keys.length; offset += readBatchSize) {
    const batch = keys.slice(offset, offset + readBatchSize);

    // One batch consumes at most the S3 client's default 50 sockets.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batchFound = await Promise.all(
      batch.map(async (key) => read(client, s3, bucket, key)),
    );
    found.push(...batchFound);
  }

  return found;
}

/** One source object, or the explicit missing value. */
async function read(
  client: S3.S3Client,
  s3: typeof S3,
  bucket: string,
  key: string,
): Promise<SummaryLookup> {
  try {
    const found = await client.send(
      new s3.GetObjectCommand({ Bucket: bucket, Key: key }),
    );

    return JSON.parse(
      (await found.Body?.transformToString()) ?? "",
    ) as SummaryLookup;
  } catch (error) {
    const { name } = error as { name?: string };

    if (name === "NoSuchKey" || name === "NotFound") {
      return neverComputed;
    }

    throw error;
  }
}
