import make, { named } from "./lib";

export function use(): number {
  return make() + named();
}
