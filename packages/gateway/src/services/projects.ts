import type { ProjectSummary } from "@llm-gateway/shared";
import type { ProjectRecord, Store } from "../repos/types.ts";
import { generateProjectKey, hashKey, keyPrefixOf, looksLikeProjectKey, newId } from "./keys.ts";

export function toProjectSummary(project: ProjectRecord): ProjectSummary {
  return {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    keyPrefix: project.keyPrefix,
  };
}

/** Creates a project and returns its key. The key is not stored and can't be shown again. */
export async function createProject(
  store: Store,
  name: string,
): Promise<{ project: ProjectSummary; key: string }> {
  const key = generateProjectKey();
  const project: ProjectRecord = {
    id: newId("prj"),
    name,
    createdAt: new Date().toISOString(),
    keyPrefix: keyPrefixOf(key),
    keyHash: hashKey(key),
  };
  await store.projects.create(project);
  return { project: toProjectSummary(project), key };
}

export async function findProjectByKey(
  store: Store,
  key: string,
): Promise<ProjectRecord | undefined> {
  if (!looksLikeProjectKey(key)) return undefined;
  return store.projects.findByKeyHash(hashKey(key));
}
