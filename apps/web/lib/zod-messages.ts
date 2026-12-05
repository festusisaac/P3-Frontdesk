import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';

/**
 * Plain, British-English messages for the shared zod schemas in the browser. Schemas that set their
 * own message (e.g. the phone format) keep it.
 */
export const friendlyErrors: z.ZodErrorMap = (issue, ctx) => {
  if (issue.message) return { message: issue.message };
  // A schema's own message (invalid_type_error, required_error) arrives as ctx.defaultError.
  if (ctx.defaultError !== z.defaultErrorMap(issue, { ...ctx, defaultError: '' }).message) return { message: ctx.defaultError };
  switch (issue.code) {
    case z.ZodIssueCode.invalid_type:
      if (issue.received === 'undefined' || issue.received === 'null' || issue.received === 'nan') return { message: 'This is required.' };
      return { message: 'This doesn’t look right.' };
    case z.ZodIssueCode.too_small:
      if (issue.type === 'string') return { message: Number(issue.minimum) <= 1 ? 'This is required.' : `Use at least ${issue.minimum} characters.` };
      if (issue.type === 'number') return { message: `Must be ${issue.minimum} or more.` };
      if (issue.type === 'array') return { message: `Choose at least ${issue.minimum}.` };
      break;
    case z.ZodIssueCode.too_big:
      if (issue.type === 'string') return { message: `Use ${issue.maximum} characters or fewer.` };
      if (issue.type === 'number') return { message: `Must be ${issue.maximum} or less.` };
      break;
    case z.ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'Enter a valid email address.' };
      if (issue.validation === 'url') return { message: 'Enter a full web address, starting with https://' };
      if (issue.validation === 'datetime') return { message: 'Choose a date and time.' };
      break;
    case z.ZodIssueCode.not_multiple_of:
      return { message: 'Use a whole number.' };
  }
  return { message: ctx.defaultError };
};

z.setErrorMap(friendlyErrors); // for schemas built in this app

/**
 * react-hook-form resolver with the friendly messages. The shared schemas come from a CommonJS
 * build, so they use a different zod instance than this file and the global error map above
 * doesn't reach them; passing errorMap to each parse does.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const formResolver = ((schema: any) => zodResolver(schema, { errorMap: friendlyErrors } as z.ParseParams)) as typeof zodResolver;
