import { z } from "zod";
import fs from "node:fs";

export function schema(): unknown {
  fs.readFileSync("x");
  return z.object({});
}
