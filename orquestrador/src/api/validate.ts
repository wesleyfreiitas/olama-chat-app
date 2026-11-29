import { zValidator } from '@hono/zod-validator';
import type { ZodType } from 'zod';
import { HttpError } from '../lib/errors';

/** zValidator com a resposta de erro padrão da API. */
export const validate = <T extends ZodType>(target: 'json' | 'query', schema: T) =>
  zValidator(target, schema, (result) => {
    if (!result.success) {
      const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      throw new HttpError(400, 'validation_error', issues.map((i) => `${i.path || 'corpo'}: ${i.message}`).join('; '), { issues });
    }
  });
