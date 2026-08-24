import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  NOTIFY_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(3000),
  // 0.0.0.0 por defecto (necesario dentro de un contenedor Docker); en un
  // despliegue bare-metal detrás de nginx se fija a 127.0.0.1 para que el
  // proceso no quede alcanzable directamente desde fuera.
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export const env = schema.parse(process.env);
export type Env = z.infer<typeof schema>;
