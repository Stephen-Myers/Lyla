import { z } from 'zod';

/**
 * Response schemas for the Lyla Local Plugin API v1. They are deliberately
 * lenient about extra or missing optional fields, and strict about what Lyla
 * needs to act safely. A response that fails these is reported as malformed.
 */

const nullableString = z.string().nullable().optional();
const nullableNumber = z.number().nullable().optional();

export const errorEnvelopeSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string().default(''),
  }),
});

export const successEnvelopeSchema = z.object({
  ok: z.literal(true),
  data: z.unknown(),
});

export const healthSchema = z.object({
  service: z.string().optional(),
  application_version: z.string().optional(),
  api_version: z.string(),
  status: z.string().optional(),
  timestamp: z.string().optional(),
});

export const capabilitiesSchema = z.object({
  api_version: z.string().optional(),
  application_version: z.string().optional(),
  modes: z.array(z.string()).default([]),
  features: z.record(z.union([z.boolean(), z.string()])).default({}),
  unsupported: z.array(z.string()).default([]),
});

/** null means "not set" for these informational fields; treat it like a missing field. */
const optionalBool = z.boolean().nullish().transform((v) => v ?? undefined);
const boolOr = (fallback: boolean) =>
  z.preprocess((v) => (v === null ? undefined : v), z.boolean().default(fallback));
const stringOr = (fallback: string) =>
  z.preprocess((v) => (v === null ? undefined : v), z.string().default(fallback));

export const runSnapshotSchema = z.object({
  active: boolOr(false),
  state: stringOr('idle'),
  run_id: nullableString,
  mode: nullableString,
  goal: nullableString,
  profile_code: nullableString,
  dry_run: optionalBool,
  step_through: optionalBool,
  current_step: nullableNumber,
  started_at: nullableString,
  outcome: nullableString,
  steps: nullableNumber,
  elapsed_seconds: nullableNumber,
  stop_reason: nullableString,
  error: nullableString,
  finished_at: nullableString,
});

export type RunSnapshot = z.infer<typeof runSnapshotSchema> & { last_run?: RunSnapshot | null };

const runWithLastSchema: z.ZodType<RunSnapshot> = runSnapshotSchema.extend({
  last_run: z.lazy(() => runSnapshotSchema.nullable()).optional(),
}) as z.ZodType<RunSnapshot>;

export const statusSchema = z.object({
  application: z.object({ name: z.string().optional(), version: z.string().optional() }).optional(),
  integration: z.record(z.unknown()).optional(),
  // run and possible_stuck are always present in v1; requiring them catches a malformed payload.
  run: runWithLastSchema.nullable(),
  emulator: z
    .object({
      backend: nullableString,
      connected: boolOr(false),
      running: optionalBool,
      paused: optionalBool,
      has_game: optionalBool,
      game_title: nullableString,
      game_code: nullableString,
      frame: nullableNumber,
      error: nullableString,
    })
    .nullable()
    .optional(),
  possible_stuck: z.boolean(),
  latest_loop_warning: z.unknown().optional(),
});

export const profileSchema = z.object({
  game_code: z.string(),
  game_title: z.string().default(''),
  goal: z.string().default(''),
  mode: z.string().default('team'),
  max_steps: nullableNumber,
  max_seconds: nullableNumber,
  notes: z.string().optional(),
  created_at: nullableString,
  updated_at: nullableString,
});

export const profilesSchema = z.object({ profiles: z.array(profileSchema) });

export const screenshotSchema = z.object({
  mime_type: z.string().regex(/^image\/(png|jpeg|webp|gif)$/),
  image_base64: z.string().min(1).regex(/^[A-Za-z0-9+/=\s]+$/),
  captured_at: z.string().default(''),
  width: nullableNumber,
  height: nullableNumber,
  source: z.string().optional(),
});

export const historyRunSchema = z.object({
  id: z.union([z.number(), z.string()]),
  started_at: nullableString,
  finished_at: nullableString,
  mode: nullableString,
  goal: nullableString,
  game_title: nullableString,
  game_code: nullableString,
  dry_run: optionalBool,
  outcome: nullableString,
  steps: nullableNumber,
  elapsed_seconds: nullableNumber,
  stop_reason: nullableString,
});

export const historySchema = z.object({ runs: z.array(historyRunSchema) });

export const eventSchema = z.object({
  id: z.number().int().nonnegative(),
  timestamp: z.string().default(''),
  type: z.string(),
  level: z.string().default('INFO'),
  message: z.string().default(''),
  data: z.record(z.unknown()).default({}),
});

export const eventsSchema = z.object({
  events: z.array(eventSchema),
  next_cursor: z.number().int().nonnegative(),
  latest_cursor: z.number().int().nonnegative().optional(),
  generation: z.number().int().optional(),
  has_more: boolOr(false),
  cursor_expired: boolOr(false),
});

export const runControlSchema = z.object({
  accepted: optionalBool,
  released: optionalBool,
  run: runSnapshotSchema.nullable().optional(),
});

export const messageResultSchema = z.object({
  queued: z.boolean(),
  message: z.string().optional(),
});

export type Health = z.infer<typeof healthSchema>;
export type Capabilities = z.infer<typeof capabilitiesSchema>;
export type Status = z.infer<typeof statusSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type Screenshot = z.infer<typeof screenshotSchema>;
export type HistoryRun = z.infer<typeof historyRunSchema>;
export type EmulatorEvent = z.infer<typeof eventSchema>;
export type EventsPage = z.infer<typeof eventsSchema>;
export type RunControl = z.infer<typeof runControlSchema>;
export type MessageResult = z.infer<typeof messageResultSchema>;
