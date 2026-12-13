import { loadConfig } from "../config.ts";
import { createProject } from "../services/projects.ts";
import { openStore } from "../store.ts";

/** Usage: npm run project:create -- "My agent" */
async function main(): Promise<void> {
  const name = process.argv.slice(2).join(" ").trim();
  if (!name) throw new Error('Give the project a name: npm run project:create -- "My agent"');
  const config = loadConfig();
  if (config.STORE === "memory") {
    throw new Error(
      "STORE=memory keeps nothing between runs. Create projects in the dashboard instead.",
    );
  }
  const store = await openStore(config);
  try {
    const { project, key } = await createProject(store, name);
    console.log(`Project: ${project.name} (${project.id})`);
    console.log(`Key:     ${key}`);
    console.log("Copy the key now: only its hash is stored, so it can't be shown again.");
  } finally {
    await store.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
