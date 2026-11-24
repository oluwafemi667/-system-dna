import { util } from "@/lib/util";
import { nope } from "@/missing";

export function app(): string {
  return util() + String(nope);
}
