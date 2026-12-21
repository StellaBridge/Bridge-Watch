/**
 * Audit Retention Job with Cold Storage Archival (#1268)
 * 
 * Archives audit records to immutable cold storage (e.g., S3 Glacier, GCS Archive)
 * before purging from the hot database per retention policy.
 * 
 * Compliance: SOC2, GDPR Article 17 (right to erasure with archival requirements)
 */

import { createHash } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { createGzip } from 'zlib';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { stat, unlink } from 'fs/promises';
import { getDatabase } from '../database/connection.js';
import { logger } from '../utils/logger.js';

interface AuditRecord {
  id: string;
  tenant_id: string;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: Record<string, any>;
  ip_address: string | null;
  user_agent: string | null;
  created_at: Date;
}

interface ArchiveManifest {
  archive_id: string;
  storage_provider: 'S3_GLACIER' | 'GCS_ARCHIVE' | 'AZURE_COLD';
  archive_uri: string;
  record_count: number;
  earliest_timestamp: Date;
  latest_timestamp: Date;
  compressed_size_bytes: number;
  checksum_sha256: string;
  archived_at: Date;
}

/**
 * Query audit records older than retention policy cutoff
 * @param retentionDays - Records older than this are eligible for archival
 * @returns Array of audit records to archive
 */
async function queryRecordsForArchival(
  retentionDays: number,
  batchSize = 10000
): Promise<AuditRecord[]> {
  const db = getDatabase();
  const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const rows = await db<AuditRecord>('audit_logs')
    .select('*')
    .where('created_at', '<', cutoffDate)
    .orderBy('created_at', 'asc')
    .limit(batchSize);

  logger.info(
    { retentionDays, cutoffDate: cutoffDate.toISOString(), count: rows.length },
    'Queried audit records eligible for archival'
  );
  return rows;
}

/**
 * Export audit records to GZIP-compressed NDJSON format
 * @param records - Audit records to export
 * @returns Path to compressed file and checksum
 */
async function exportToCompressedNDJSON(
  records: AuditRecord[]
): Promise<{ filePath: string; checksum: string; sizeBytes: number }> {
  const filePath = join(tmpdir(), `audit-archive-${Date.now()}.ndjson.gz`);
  const gzip = createGzip({ level: 9 });
  const writeStream = createWriteStream(filePath);
  const source = Readable.from(records.map((record) => `${JSON.stringify(record)}\n`));

  await pipeline(source, gzip, writeStream);

  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const readStream = createReadStream(filePath);
    readStream.on('data', (chunk) => hash.update(chunk));
    readStream.on('end', resolve);
    readStream.on('error', reject);
  });

  const { size: sizeBytes } = await stat(filePath);
  const checksum = hash.digest('hex');

  logger.info(
    { filePath, recordCount: records.length, sizeBytes, checksum },
    'Exported audit records to compressed NDJSON'
  );

  return { filePath, checksum, sizeBytes };
}

/**
 * Upload compressed archive to cold storage with Object Lock
 * @param filePath - Path to compressed archive file
 * @param manifest - Archive manifest metadata
 * @returns Cold storage URI
 */
async function uploadToColdStorage(
  filePath: string,
  manifest: Omit<ArchiveManifest, 'archive_uri' | 'archived_at'>
): Promise<string> {
  const bucket = process.env.AUDIT_ARCHIVE_BUCKET;
  if (!bucket) {
    throw new Error('AUDIT_ARCHIVE_BUCKET environment variable is required for cold storage upload');
  }

  const key = `audit-archives/${manifest.archive_id}.ndjson.gz`;
  const retentionYears = parseInt(process.env.AUDIT_OBJECT_LOCK_YEARS || '7', 10);
  const retainUntil = new Date(Date.now() + retentionYears * 365 * 24 * 60 * 60 * 1000);

  const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
  const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });

  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: createReadStream(filePath),
      StorageClass: 'GLACIER',
      ObjectLockMode: 'COMPLIANCE',
      ObjectLockRetainUntilDate: retainUntil,
      ServerSideEncryption: 'AES256',
      Metadata: {
        'archive-id': manifest.archive_id,
        'checksum-sha256': manifest.checksum_sha256,
        'record-count': String(manifest.record_count),
      },
    })
  );

  const archiveUri = `s3://${bucket}/${key}`;
  logger.info({ archiveId: manifest.archive_id, archiveUri }, 'Uploaded audit archive to cold storage');
  return archiveUri;
}

/**
 * Store archive manifest in migration tracking table
 * @param manifest - Archive manifest with URI and timestamp
 */
async function storeArchiveManifest(manifest: ArchiveManifest): Promise<void> {
  const db = getDatabase();
  await db('hot_cold_migration_manifest').insert({
    archive_id: manifest.archive_id,
    storage_provider: manifest.storage_provider,
    archive_uri: manifest.archive_uri,
    record_count: manifest.record_count,
    earliest_timestamp: manifest.earliest_timestamp,
    latest_timestamp: manifest.latest_timestamp,
    compressed_size_bytes: manifest.compressed_size_bytes,
    checksum_sha256: manifest.checksum_sha256,
    archived_at: manifest.archived_at,
  });

  logger.info(
    { archiveId: manifest.archive_id, archiveUri: manifest.archive_uri },
    'Stored archive manifest'
  );
}

/**
 * Delete archived audit records from hot storage
 * @param recordIds - IDs of records to delete
 * @returns Number of records deleted
 */
async function purgeArchivedRecords(recordIds: string[]): Promise<number> {
  if (recordIds.length === 0) return 0;

  const db = getDatabase();
  const deletedCount = await db('audit_logs').whereIn('id', recordIds).del();

  logger.info({ deletedCount }, 'Purged archived audit records from hot storage');
  return deletedCount;
}

/**
 * Main audit retention job with cold storage archival
 * Runs daily to archive and purge old audit records
 */
export async function runAuditRetentionJob(): Promise<void> {
  const RETENTION_DAYS = parseInt(process.env.AUDIT_RETENTION_DAYS || '90', 10);
  const BATCH_SIZE = 10000;
  let tempFilePath: string | undefined;
  
  logger.info({ retentionDays: RETENTION_DAYS, batchSize: BATCH_SIZE }, 'Starting audit retention job');
  
  try {
    // Step 1: Query records eligible for archival
    const records = await queryRecordsForArchival(RETENTION_DAYS, BATCH_SIZE);
    
    if (records.length === 0) {
      logger.info('No records eligible for archival');
      return;
    }
    
    logger.info({ count: records.length }, 'Found records for archival');
    
    // Step 2: Export to compressed NDJSON
    const { filePath, checksum, sizeBytes } = await exportToCompressedNDJSON(records);
    tempFilePath = filePath;
    
    // Step 3: Create archive manifest
    const archiveId = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const manifest: Omit<ArchiveManifest, 'archive_uri' | 'archived_at'> = {
      archive_id: archiveId,
      storage_provider: 'S3_GLACIER',
      record_count: records.length,
      earliest_timestamp: records[0].created_at,
      latest_timestamp: records[records.length - 1].created_at,
      compressed_size_bytes: sizeBytes,
      checksum_sha256: checksum,
    };
    
    // Step 4: Upload to cold storage with Object Lock
    const archiveUri = await uploadToColdStorage(filePath, manifest);
    
    // Step 5: Store manifest in migration tracking table
    await storeArchiveManifest({
      ...manifest,
      archive_uri: archiveUri,
      archived_at: new Date(),
    });
    
    // Step 6: Delete archived records from hot storage
    const recordIds = records.map((r) => r.id);
    const deletedCount = await purgeArchivedRecords(recordIds);
    
    logger.info(
      { archivedCount: records.length, deletedCount, archiveId },
      'Audit retention job completed'
    );
  } catch (error) {
    logger.error({ err: error }, 'Audit retention job failed');
    throw error;
  } finally {
    if (tempFilePath) {
      await unlink(tempFilePath).catch(() => {});
    }
  }
}

// For BullMQ job integration
export const auditRetentionJobHandler = async () => {
  await runAuditRetentionJob();
};
