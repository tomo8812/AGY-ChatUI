import { z } from "zod/v4";

export const TableSchema = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.any())),
  columnAlignment: z.array(z.union([z.literal("auto"),z.literal("right")])).optional(),
});

export type TableProps = z.infer<typeof TableSchema>;
