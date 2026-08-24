import { z } from 'zod';

export const createUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    lastName: z.string().trim().min(1).max(120),
    email: z.string().trim().toLowerCase().email(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof createUserSchema>;
