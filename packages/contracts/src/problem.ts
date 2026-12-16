import { z } from 'zod';

export const fieldViolationSchema = z.object({
  path: z.string(),
  code: z.string(),
  message: z.string(),
});

export const problemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.string(),
  instance: z.string(),
  correlationId: z.string().optional(),
  violations: z.array(fieldViolationSchema).optional(),
});

export type ProblemDetails = z.infer<typeof problemDetailsSchema>;
