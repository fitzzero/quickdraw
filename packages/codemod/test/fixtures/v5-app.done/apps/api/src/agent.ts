import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

/** What the tool `report` says. */
export async function report(client: Client): Promise<string> {
  const { content } = await client.callTool({ name: "report" });
  return content[0].text;
}
