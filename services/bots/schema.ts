import { z } from 'zod';
import { BLOCK_TYPES, HANDLER_TYPES, MAX_SCRIPT_BYTES } from './constants.js';

const handlerSchema: z.ZodType<{ handler: (typeof HANDLER_TYPES)[number]; params: Record<string, unknown> }> = z.lazy(() =>
  z.object({
    handler: z.enum(HANDLER_TYPES),
    params: z.record(z.string(), z.unknown()).default({}),
  })
);

const stepSchema = z.object({
  question: z.array(handlerSchema).max(100).default([]),
  answer: z.array(handlerSchema).max(100).default([]),
  finish: z.array(handlerSchema).max(100).default([]),
});

export const scriptSchema = z
  .array(stepSchema)
  .max(200)
  .superRefine((steps, ctx) => {
    if (Buffer.byteLength(JSON.stringify(steps), 'utf8') > MAX_SCRIPT_BYTES) {
      ctx.addIssue({ code: 'custom', message: `Script exceeds ${MAX_SCRIPT_BYTES} bytes` });
    }
    const checkHandlers = (entries: unknown[], path: (string | number)[], depth: number): void => {
      if (depth > 10) {
        ctx.addIssue({ code: 'custom', path, message: 'Handlers are nested too deeply' });
        return;
      }
      entries.forEach((entry, handlerIndex) => {
        const record = entry as { handler?: unknown; params?: unknown };
        if (!record || typeof record !== 'object' || !(HANDLER_TYPES as readonly string[]).includes(String(record.handler))) {
          ctx.addIssue({ code: 'custom', path: [...path, handlerIndex], message: 'Handler is not valid' });
          return;
        }
        const params = (record.params && typeof record.params === 'object' ? record.params : {}) as Record<string, unknown>;
        if (record.handler === 'goto') {
          const target = Number(params.step);
          if (!Number.isInteger(target) || target < 0 || target >= steps.length) {
            ctx.addIssue({
              code: 'custom',
              path: [...path, handlerIndex, 'params', 'step'],
              message: `goto step must be between 0 and ${Math.max(0, steps.length - 1)}`,
            });
          }
          if (params.block !== undefined && !(BLOCK_TYPES as readonly string[]).includes(String(params.block))) {
            ctx.addIssue({
              code: 'custom',
              path: [...path, handlerIndex, 'params', 'block'],
              message: 'goto block is not valid',
            });
          }
        }
        // condition handlers nest sub-handler lists in params.result — validate
        // those too (including their gotos), not just the top-level step arrays.
        if (Array.isArray(params.result)) {
          checkHandlers(params.result, [...path, handlerIndex, 'params', 'result'], depth + 1);
        }
      });
    };

    steps.forEach((step, index) => {
      for (const block of BLOCK_TYPES) {
        checkHandlers(step[block], [index, block], 0);
      }
    });
  });

export type ParsedScript = z.infer<typeof scriptSchema>;
