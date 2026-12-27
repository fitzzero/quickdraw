// The README's example of a client without React (a script, a worker).

// #region script
import { callMethod, createQuickdrawConnection } from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

const projectId = process.argv[2];
if (projectId === undefined) {
  throw new Error("usage: report <projectId>");
}
const connection = createQuickdrawConnection({
  url: "http://localhost:4000",
  // sent as auth.token
  auth: process.env.API_TOKEN,
});
connection.open();
// the contract types the input, and the number it answers
const count = await callMethod(connection, {
  contract: taskContract,
  method: "countOnBoard",
  input: { projectId },
});
process.stdout.write(`${String(count)} tasks\n`);
connection.close();
// #endregion
