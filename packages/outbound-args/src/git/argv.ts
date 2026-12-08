import { z } from "zod";

export const ArgvSchema: z.ZodType<readonly string[]> = z.array(z.string()).readonly();

export type EnvRecord = Readonly<Record<string, string | undefined>>;
