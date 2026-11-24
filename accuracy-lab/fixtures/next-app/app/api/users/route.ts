import { listUsers } from "../../../lib/db";

export function GET(): unknown {
  return listUsers();
}
