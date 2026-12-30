/** Whether the list of messages takes this filter, before a call asks for it. */
export function isFilter(value: unknown): boolean {
  return typeof value === "object" && value !== null && !("text" in value);
}
