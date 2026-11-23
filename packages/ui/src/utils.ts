/** Join class names, dropping falsy values. Tailwind classes here never conflict, so no merge step. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
