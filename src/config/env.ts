import 'dotenv/config';
import { z } from 'zod';

const timeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (24h)');

const timeZone = z.string().refine((value) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'must be a valid IANA time zone, e.g. Asia/Kolkata');

const corsOrigins = z
  .string()
  .min(1, 'is required')
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .url()
          .refine(
            (origin) => new URL(origin).origin === origin,
            'must be a bare origin (no path, no trailing slash)',
          ),
      )
      .min(1),
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z
      .string()
      .regex(/^postgres(ql)?:\/\//, 'must start with postgres:// or postgresql://'),
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_EXPIRES_IN_HOURS: z.coerce.number().int().min(1).max(24).default(8),
    CORS_ORIGIN: corsOrigins,
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    OFFICE_TIMEZONE: timeZone.default('UTC'),
    SHIFT_START: timeOfDay.default('09:00'),
    SHIFT_END: timeOfDay.default('17:00'),
    GRACE_MINUTES: z.coerce.number().int().min(0).max(120).default(10),
  })
  .superRefine((value, ctx) => {
    if (value.SHIFT_START >= value.SHIFT_END) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SHIFT_END'],
        message: 'must be later than SHIFT_START',
      });
    }
    // SameSite=None is only accepted by browsers together with Secure, which we set only in production.
    if (value.COOKIE_SAMESITE === 'none' && value.NODE_ENV !== 'production') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SAMESITE'],
        message: '"none" is only allowed in production (needs Secure cookies over HTTPS)',
      });
    }
    if (value.NODE_ENV === 'production' && value.JWT_SECRET.startsWith('change-me')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message: 'must not be the placeholder value in production',
      });
    }
  });

const result = envSchema.safeParse(process.env);

if (!result.success) {
  // Print variable names and messages only, never the values (they may be secrets).
  console.error('Invalid environment configuration:');
  for (const issue of result.error.issues) {
    console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = result.data;