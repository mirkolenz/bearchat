// Agent Skills, see https://agentskills.io: folders such as skills/pdf in the file storage with a SKILL.md,
// which the system prompt lists like the instructions of MCP servers, and which the model reads with the file tools.
import { useEffect, useState } from "react";
import { parse } from "yaml";
import { z } from "zod";

import { fileRevision, listPaths, readFile, useFileRevision } from "@/lib/files";
import { baseName, parentPath } from "@/lib/paths";
import type { Settings } from "@/lib/settings";

export interface Skill {
  // the name of the folder
  name: string;
  path: string;
  description?: string;
}

const skillsFolder = "skills";
const manifestName = "SKILL.md";
// Other fields such as the name, which the folder gives, are ignored.
const frontmatterSchema = z.object({ description: z.string().trim().min(1) });

/** The description in the YAML frontmatter that starts a SKILL.md, undefined if it has none. */
function skillDescription(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");

  if (lines[0]?.trimEnd() !== "---" || end === -1) {
    return undefined;
  }

  try {
    return frontmatterSchema.safeParse(parse(lines.slice(1, end).join("\n"))).data?.description;
  } catch {
    return undefined;
  }
}

/** The skills in the skills folder, sorted by name since the listing is sorted by path. */
async function loadSkills(): Promise<Skill[]> {
  // a missing folder holds no skills
  const entries = await listPaths(skillsFolder, 2).catch(() => []);
  const manifests = entries.filter(
    ({ path, kind }) =>
      kind === "file" &&
      baseName(path) === manifestName &&
      parentPath(parentPath(path)) === skillsFolder,
  );
  return Promise.all(
    manifests.map(async ({ path }) => ({
      name: baseName(parentPath(path)),
      path,
      description: skillDescription(await readFile(path).catch(() => "")),
    })),
  );
}

// the skills of the latest revision of the files, loaded again only after they changed
let latest: { revision: number; skills: Promise<Skill[]> } | undefined;

/** The skills of the files, which the model only reads with the file tools, so they need both. */
function listSkills({ skillTools, fileTools }: Pick<Settings, "skillTools" | "fileTools">) {
  if (!skillTools || !fileTools) {
    return Promise.resolve([]);
  }

  if (latest?.revision !== fileRevision()) {
    latest = { revision: fileRevision(), skills: loadSkills() };
  }

  return latest.skills;
}

/**
 * The part of the system prompt that lists the skills, empty if there are none.
 * It only changes with the skills, so servers keep reusing the cached prompt prefix.
 */
export async function skillInstructions(settings: Settings): Promise<string> {
  const skills = await listSkills(settings);

  if (skills.length === 0) {
    return "";
  }

  return [
    "Skills are folders in the file storage with instructions for specific tasks.",
    "Before working on a task that matches a skill, read its SKILL.md with the file tools and follow it.",
    "Relative paths in a skill refer to its folder.",
    "<skills>",
    ...skills.map(({ name, path, description }) =>
      [`- ${name} (${path})`, description].filter(Boolean).join(": "),
    ),
    "</skills>",
  ].join("\n");
}

/** The skills for the interface, which loads them again after the files changed. */
export function useSkills(settings: Pick<Settings, "skillTools" | "fileTools">): Skill[] {
  const revision = useFileRevision();
  const { skillTools, fileTools } = settings;
  const [skills, setSkills] = useState<Skill[]>([]);

  useEffect(() => {
    let current = true;

    const load = async () => {
      const next = await listSkills({ skillTools, fileTools });

      if (current) {
        setSkills(next);
      }
    };

    void load();
    return () => {
      current = false;
    };
  }, [skillTools, fileTools, revision]);

  return skills;
}
