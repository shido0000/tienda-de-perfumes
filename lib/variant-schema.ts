import { z } from "zod";

export const variantInputSchema = z.object({
  id: z.string().optional(),
  ml: z.number().int().positive().max(10_000),
  price: z.number().positive().max(100_000_000),
  costCup: z.number().min(0).max(100_000_000).nullable().optional(),
  stock: z.number().int().min(0).max(1_000_000),
  visible: z.boolean().optional(),
});

export const variantsInputSchema = z
  .array(variantInputSchema)
  .max(20)
  .refine((rows) => new Set(rows.map((r) => r.ml)).size === rows.length, {
    message: "No puede haber dos variantes con la misma cantidad de ml.",
  })
  .optional();
