declare const supabase: { from(t: string): any };
declare const names: string[];

export async function listUsers() {
  return supabase.from("users").select("*").eq("active", true).order("name");
}

export async function addPost(title: string) {
  return supabase.from("posts").insert({ title });
}

export async function removePost(id: number) {
  await supabase.from("posts").delete().eq("id", id);
}

export function dynamicTable(name: string) {
  return supabase.from(name).select("*");
}

export function notADatabase() {
  const letters = Array.from("abc");
  const buf = Buffer.from("hello");
  return [letters, buf.toString(), supabase.from("audit")];
}

export function unrelated() {
  return names.map((n) => n.length);
}
