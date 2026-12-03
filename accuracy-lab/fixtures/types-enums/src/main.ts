import type { Id } from "./types";
import { Color } from "./types";
import * as util from "./util";

export function main(id: Id): number {
  return Color.Red + util.f() + id.length;
}
