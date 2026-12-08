// Agent Skills, see https://agentskills.io: folders such as skills/pdf in the file storage with a SKILL.md,
// whose instructions the model loads when a task needs them.
import { useEffect, useState } from "react";
import { parse, YAMLError } from "yaml";
import { z } from "zod";

import {
  baseName,
  fileRevision,
  joinPath,
  listPaths,
  parentPath,
  readBlob,
  useFileRevision,
} from "@/lib/files";
import type { Settings } from "@/lib/settings";
import { errorMessage } from "@/lib/utils";

export interface Skill {
  // the name of the folder
  name: string;
  description: string;
  // the instructions of SKILL.md without the frontmatter
  body: string;
}

/** A problem with a SKILL.md that skips its skill, see the translations of the issues. */
interface SkillIssue {
  path: string;
  issue: "loadFailed" | "invalidYaml" | "noDescription";
  details?: string;
}

interface SkillCatalog {
  // sorted by name, so that the tool definitions stay a stable part of the cached prompt prefix
  skills: ReadonlyMap<string, Skill>;
  issues: readonly SkillIssue[];
}

const skillsFolder = "skills";
const manifestName = "SKILL.md";
// Other fields such as the name, which the folder gives, are ignored.
const frontmatterSchema = z.object({ description: z.string().trim().min(1) });

/** Splits SKILL.md into the YAML between the --- lines that start it and the body after them. */
function splitFrontmatter(text: string): { yaml: string; body: string } | undefined {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");

  if (lines[0]?.trimEnd() !== "---" || end === -1) {
    return undefined;
  }

  return {
    yaml: lines.slice(1, end).join("\n"),
    body: lines
      .slice(end + 1)
      .join("\n")
      .trim(),
  };
}

/** Parses the skill of a SKILL.md, or why it is skipped instead. */
function parseSkill(name: string, path: string, text: string): Skill | SkillIssue {
  let parts: ReturnType<typeof splitFrontmatter>;
  let data: unknown;

  try {
    parts = splitFrontmatter(text);
    data = parts && parse(parts.yaml);
  } catch (error) {
    return {
      path,
      issue: error instanceof YAMLError ? "invalidYaml" : "loadFailed",
      details: errorMessage(error),
    };
  }

  const frontmatter = frontmatterSchema.safeParse(data);

  if (parts === undefined || !frontmatter.success) {
    return { path, issue: "noDescription" };
  }

  return { name, description: frontmatter.data.description, body: parts.body };
}

// the parsed SKILL.md files by path, which are only read again after they changed
let parsed = new Map<string, { lastModified: number; size: number; result: Skill | SkillIssue }>();

/** The skills in the skills folder, sorted by name since the listing is sorted by path. */
async function loadCatalog(): Promise<SkillCatalog> {
  // a missing folder holds no skills
  const entries = await listPaths(skillsFolder, 2).catch(() => []);
  const manifests = entries.flatMap(({ path, kind }) => {
    const folder = parentPath(path);
    return kind === "file" && baseName(path) === manifestName && parentPath(folder) === skillsFolder
      ? [{ name: baseName(folder), path }]
      : [];
  });
  const next: typeof parsed = new Map();
  const results = await Promise.all(
    manifests.map(async ({ name, path }): Promise<Skill | SkillIssue> => {
      try {
        const file = await readBlob(path);
        const { lastModified, size } = file;
        const cached = parsed.get(path);
        const entry =
          cached?.lastModified === lastModified && cached.size === size
            ? cached
            : { lastModified, size, result: parseSkill(name, path, await file.text()) };
        next.set(path, entry);
        return entry.result;
      } catch (error) {
        return { path, issue: "loadFailed", details: errorMessage(error) };
      }
    }),
  );
  parsed = next;
  return {
    skills: new Map(
      results.flatMap((result) => ("issue" in result ? [] : [[result.name, result]])),
    ),
    issues: results.filter((result) => "issue" in result),
  };
}

// the catalog of the latest revision of the files, loaded again only after they changed
let latest: { revision: number; catalog: Promise<SkillCatalog> } | undefined;

/** The skills of the files if the skill tools are enabled. */
export function enabledSkillCatalog({ skillTools }: Pick<Settings, "skillTools">) {
  return skillTools ? skillCatalog() : undefined;
}

/** The skills of the files, which requests wait for. */
export function skillCatalog(): Promise<SkillCatalog> {
  if (latest?.revision !== fileRevision()) {
    latest = { revision: fileRevision(), catalog: loadCatalog() };
  }

  return latest.catalog;
}

const emptyCatalog: SkillCatalog = { skills: new Map(), issues: [] };

/** The skills for the interface, which only loads them if enabled. */
export function useSkillCatalog(enabled: boolean): SkillCatalog {
  const revision = useFileRevision();
  const [catalog, setCatalog] = useState(emptyCatalog);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let current = true;

    const load = async () => {
      const next = await skillCatalog();

      if (current) {
        setCatalog(next);
      }
    };

    void load();
    return () => {
      current = false;
    };
  }, [enabled, revision]);

  return enabled ? catalog : emptyCatalog;
}

/** The instructions of a skill in the framing that the standard suggests. */
export function skillContent(skill: Skill): string {
  return [
    `<skill_content name=${JSON.stringify(skill.name)}>`,
    skill.body,
    "",
    `The skill's files are in the folder ${joinPath(skillsFolder, skill.name)} of the browser's file storage, ` +
      "and relative paths in this skill refer to that folder.",
    "</skill_content>",
  ].join("\n");
}
