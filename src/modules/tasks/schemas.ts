import { z } from 'zod';

export const createTaskSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().nullable().optional(),
  })
  .strict();

export const assignTaskSchema = z
  .object({
    userIds: z
      .array(z.number().int().positive())
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'userIds must not contain duplicates',
      }),
  })
  .strict();

export const completeTaskSchema = z
  .object({
    userId: z.number().int().positive(),
  })
  .strict();

export const listTasksQuerySchema = z.object({
  status: z.enum(['open', 'archived']).optional(),
});
