import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { ChatMessage } from "@/lib/chat";
import { type Skill, skillContent } from "@/lib/skills";
import { toolCalls } from "@/lib/tools/calls";

export const skillToolName = "skill";
const callSchema = z.object({ name: z.string() });

/**
 * The skills that the messages loaded, in order and without duplicates,
 * including those that a checkpoint among them carries.
 */
export function loadedSkills(messages: readonly ChatMessage[]): string[] {
  const names = [
    ...messages.flatMap((message) => message.metadata?.skills ?? []),
    ...toolCalls(messages, skillToolName, callSchema).flatMap(({ part, input }) =>
      part.state === "output-available" ? [input.name] : [],
    ),
  ];
  return [...new Set(names)];
}

/**
 * The tool that loads skills, whose description holds the catalog, omitted if there are none.
 * A skill that is loaded already is not loaded again, see loadedSkills.
 */
export function createSkillTools(
  skills: ReadonlyMap<string, Skill>,
  loaded: readonly string[],
): ToolSet {
  if (skills.size === 0) {
    return {};
  }

  const active = new Set(loaded);
  return {
    [skillToolName]: tool({
      description: [
        "Load the instructions of a skill when a task matches its description, before working on the task. The skills:",
        ...Array.from(skills.values(), (skill) => `- ${skill.name}: ${skill.description}`),
      ].join("\n"),
      // any name rather than the current ones, so that the stored calls of deleted skills stay valid
      inputSchema: z.object({ name: z.string().describe("Name of the skill") }),
      execute: async ({ name }) => {
        const skill = skills.get(name);

        if (skill === undefined) {
          throw new Error(
            `No skill is named ${name}, the skills are ${[...skills.keys()].join(", ")}.`,
          );
        }

        if (active.has(name)) {
          return `The skill ${name} is loaded already, follow its instructions above.`;
        }

        active.add(name);
        return skillContent(skill);
      },
    }),
  };
}
