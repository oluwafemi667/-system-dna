declare const anything: any;

export async function main(name: string): Promise<number> {
  const m = await import("./lazy");
  const n = await import(name);
  anything.go();
  return m.lazy() + (n as { x: number }).x;
}
