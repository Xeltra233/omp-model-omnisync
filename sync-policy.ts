export function shouldApplyToRole(role: string | undefined): boolean {
  return role === undefined || role === "default";
}
