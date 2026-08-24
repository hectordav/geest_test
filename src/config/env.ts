import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  NOTIFY_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export const env = schema.parse(process.env);
export type Env = z.infer<typeof schema>;
