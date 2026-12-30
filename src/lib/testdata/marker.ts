import type { Schema } from 'mongoose';

/**
 * Synthetic-data marking.
 *
 * Every record the development seed creates carries `isTestData: true` plus the
 * batch it came from. Three properties make the marker trustworthy enough to
 * delete on:
 *
 * 1. **Server-controlled.** No validation schema in `src/lib/validation` accepts
 *    any of these fields, so no registration, profile or administrative API can
 *    set or clear one. They are written only by the seed script.
 * 2. **Immutable.** Mongoose rejects a write to an immutable path under
 *    `strict: 'throw'`, so a genuine record can never be relabelled as
 *    synthetic — nor the reverse — by any later update, including an aggregation
 *    pipeline update or a direct `$set`.
 * 3. **Absent by default.** A genuine record stores `isTestData: false`, and a
 *    record written before this field existed has no value at all. The deletion
 *    path matches on `isTestData: true` exactly, so neither can be swept up.
 *
 * The marker is a *development* convenience. Production safety does not rest on
 * it: the seed refuses to run outside `development` against a database named
 * anything but the approved development database.
 */

/**
 * The one batch the development seed writes.
 *
 * Fixed rather than generated, so re-running the seed recognises its own work
 * instead of accumulating a new batch each time.
 */
export const TEST_DATA_BATCH_ID = 'gymmy-dev-batch-001';

/** Which process wrote the record. Recorded so a reader can find the source. */
export const TEST_DATA_SEED_SOURCE = 'scripts/seed-test-data.ts';

/** Which part of the synthetic fixture a record belongs to. */
export const TEST_DATA_CATEGORIES = [
  'member',
  'administrator',
  'enrollment',
  'workout',
  'subscription',
  'payment',
  'trial',
  'enquiry',
  'admin_note',
] as const;
export type TestDataCategory = (typeof TEST_DATA_CATEGORIES)[number];

export interface ITestDataMarker {
  /** True only for records written by the development seed. */
  isTestData: boolean;
  /** Which seed run produced the record; null on genuine records. */
  testDataBatchId: string | null;
  /** Which script wrote it; null on genuine records. */
  testDataSeedSource: string | null;
  /** Which part of the fixture it belongs to; null on genuine records. */
  testDataCategory: TestDataCategory | null;
}

/**
 * Schema fragment to spread into every model a seeded record can own.
 *
 * `immutable` is the load-bearing part: it is what makes the marker safe to
 * delete on. `index` on `isTestData` keeps the management queries bounded.
 */
export function testDataFields() {
  return {
    isTestData: {
      type: Boolean,
      required: true,
      default: false,
      immutable: true,
      index: true,
    },
    testDataBatchId: {
      type: String,
      default: null,
      immutable: true,
      trim: true,
      maxlength: 64,
    },
    testDataSeedSource: {
      type: String,
      default: null,
      immutable: true,
      trim: true,
      maxlength: 120,
    },
    testDataCategory: {
      type: String,
      enum: [...TEST_DATA_CATEGORIES, null],
      default: null,
      immutable: true,
    },
  } as const;
}

/**
 * Declares the marker fields on a schema that already exists.
 *
 * Used by the models rather than spreading the fragment inline, so the field
 * definitions live in exactly one place and every marked collection indexes the
 * flag the same way.
 */
export function applyTestDataFields(schema: Schema): void {
  schema.add(testDataFields());
}

/** The only value the deletion path will act on. */
export const TEST_DATA_FILTER = { isTestData: true } as const;
