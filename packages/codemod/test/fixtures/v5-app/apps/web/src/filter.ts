import { validate } from "@fitzzero/quickdraw-core";
import { messageContract } from "@project/shared";

/** Whether the list of messages takes this filter, before a call asks for it. */
export async function isFilter(value: unknown): Promise<boolean> {
  const { issues } = await validate(messageContract.methods.list.input, value);
  return issues === undefined;
}
