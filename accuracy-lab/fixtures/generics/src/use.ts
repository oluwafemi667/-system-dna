import { identity, Box } from "./g";

export function use(): number {
  const b = new Box<number>(identity(1));
  return b.get();
}
