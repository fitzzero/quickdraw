// Stands in for quickdraw-docs: writes a page from what the contract says now.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const contract = readFileSync("packages/shared/src/contracts/task.ts", "utf8");
mkdirSync("docs/api", { recursive: true });
writeFileSync("docs/api/taskService.md", `# taskService\n\n${/share: .*/u.exec(contract)?.[0] ?? ""}\n`);
