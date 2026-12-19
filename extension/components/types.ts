import { z } from 'zod';
import type { Permissions } from 'webextension-polyfill';

// === Capture Entry ===
export { CaptureEntrySchema } from '@second-brain/shared/schemas';
export type { CaptureEntry } from '@second-brain/shared';

// === Dwell Record ===
export interface DwellRecord {
  url: string;
  title: string;
  tabId: number;
  startTime: number;
}

// === Blocklist Config ===
export const BlocklistConfigSchema = z.object({
  google: z.array(z.string()),
  banking: z.array(z.string()),
  social: z.array(z.string()),
  auth: z.array(z.string()),
  custom: z.array(z.string()).default([]),
});
export type BlocklistConfig = z.infer<typeof BlocklistConfigSchema>;

export const DwellTimestampsSchema = z.record(z.string(), z.object({
  url: z.string(),
  title: z.string(),
  startTime: z.number(),
})).default({}).catch({});

// === Storage Schema ===
export const StorageStateSchema = z.object({
  automaticCapture: z.boolean().default(false),
  blocklist: z.array(z.string()).default([]),
  lastCaptureTimestamp: z.number().default(0),
  lastExportTimestamp: z.number().optional(),
  syncError: z.string().optional(),
  syncFailures: z.number().int().nonnegative().optional(),
  syncRetryAt: z.number().optional(),
  dwellTimestamps: DwellTimestampsSchema,
});
export type StorageState = z.infer<typeof StorageStateSchema>;

// === Constants ===
export const DWELL_THRESHOLD_MS = 5000;
export const AUTOMATIC_CAPTURE_PERMISSIONS = { permissions: ['tabs', 'webNavigation'] } satisfies Permissions.Permissions;
export const TODAY_KEY_FORMAT = 'YYYY-MM-DD';
