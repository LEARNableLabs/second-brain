import { z } from 'zod';

export const SAVED_PASSAGE_LIMIT = 1500;
export const SavedPassageSchema = z.object({
  text: z.string().trim().min(1).max(SAVED_PASSAGE_LIMIT),
  savedAt: z.number().int().nonnegative(),
});

export const CaptureEntrySchema = z.object({
  url: z.string().url(),
  title: z.string(),
  domain: z.string(),
  timestamp: z.number(),
  source: z.enum(['live', 'backfill', 'manual']),
  passage: SavedPassageSchema.optional(),
});
export type CaptureEntry = z.infer<typeof CaptureEntrySchema>;

export const PROCESSING_STATUSES = ['captured', 'content_fetched', 'curated', 'written'] as const;
export type ProcessingStatus = typeof PROCESSING_STATUSES[number];

export const CONTENT_TYPES = ['article', 'paper', 'general'] as const;
export type ContentType = typeof CONTENT_TYPES[number];

export interface ExtractedContent {
  title: string;
  body: string;
  contentType: ContentType;
  wordCount: number;
  extractedAt: number;
}
