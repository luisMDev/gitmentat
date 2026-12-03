import { Crown, FlaskConical, Globe, Layers, Tag, type LucideIcon } from "lucide-react";
import { ROLE_META, type RefRole } from "../roles.ts";
import { cn } from "../lib/utils.ts";

export const ROLE_ICON: Record<RefRole, LucideIcon> = {
  main: Crown,
  development: FlaskConical,
  staging: Layers,
  production: Globe,
  release: Tag,
};

/**
 * The one visual identity of a key ref role: solid role color, icon and a
 * short label (so it never relies on color alone). Used in the branch list,
 * the key refs strip, graph labels and the detail panel.
 */
export function RoleBadge({ role, className, iconOnly = false }: { role: RefRole; className?: string; iconOnly?: boolean }) {
  const Icon = ROLE_ICON[role];
  const meta = ROLE_META[role];
  return (
    <span className={cn("role-badge", "role-" + role, iconOnly && "is-icon", className)} title={meta.title} aria-label={meta.title}>
      <Icon aria-hidden="true" strokeWidth={2.4} />
      {iconOnly ? null : <span>{meta.label}</span>}
    </span>
  );
}
