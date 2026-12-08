import { TriangleAlertIcon } from "lucide-react";

import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { t } from "@/i18n";
import { useSkillCatalog } from "@/lib/skills";

/** The available skills, followed by the problems that skip skills. */
export function SkillList() {
  const { skills, issues } = useSkillCatalog(true);

  if (skills.size === 0 && issues.length === 0) {
    return null;
  }

  return (
    <ItemGroup className="gap-2">
      {Array.from(skills.values(), (skill) => (
        <Item key={skill.name} variant="outline" size="xs">
          <ItemContent className="min-w-0">
            <ItemTitle>{skill.name}</ItemTitle>
            <ItemDescription>{skill.description}</ItemDescription>
          </ItemContent>
        </Item>
      ))}
      {issues.map((issue) => (
        <Item key={`${issue.path} ${issue.issue}`} variant="muted" size="xs">
          <ItemMedia variant="icon">
            <TriangleAlertIcon />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="font-mono text-xs break-all">{issue.path}</ItemTitle>
            <ItemDescription>
              {t(($) => $.skills.issues[issue.issue], { details: issue.details ?? "" })}
            </ItemDescription>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}
