import { cn } from "@/lib/utils";

type Props = { skills: string[]; className?: string };

/** the job's matched skills as chips (DESIGN.md 2: skill chip); renders nothing without skills */
export function SkillChips({ skills, className }: Props) {
  if (skills.length === 0) return null;
  return (
    <ul aria-label="Matched skills" className={cn("flex flex-wrap gap-1.5", className)}>
      {skills.map((skill) => (
        <li
          key={skill}
          className="inline-flex h-[22px] items-center rounded-xs bg-primary-tint px-2 text-xs font-medium text-primary-tint-foreground"
        >
          {skill}
        </li>
      ))}
    </ul>
  );
}
