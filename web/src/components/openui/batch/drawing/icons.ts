import { icons, type LucideIcon } from "lucide-react";

export type IconName = keyof typeof icons;

// Accept Lucide's PascalCase and kebab-case names, plus older OpenUI names.
const key = (name: string) => name.replace(/[-_ ]/g, "").toLowerCase();
const registry = new Map<string, LucideIcon>(
  Object.entries(icons).map(([name, icon]) => [key(name), icon]),
);
registry.set("warning", icons.TriangleAlert);
registry.set("error", icons.CircleX);
registry.set("close", icons.X);
registry.set("edit", icons.Pencil);

export const hasDrawingIcon = (name: unknown): boolean => typeof name === "string" && registry.has(key(name));

export function resolveIcon(name: string): LucideIcon {
  return registry.get(key(typeof name === "string" ? name : "")) ?? icons.CircleQuestionMark;
}
