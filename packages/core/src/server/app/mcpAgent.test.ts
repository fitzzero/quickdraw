// Which services are no agent's, whatever they say of themselves. What an agent
// gets of a whole app is in `mcp.test.ts`.

import { expect, it } from "vitest";
import { z } from "zod";
import { defineContract, mutation, push as contractHalf } from "../../index";
import { push } from "../index";
import { qd } from "../kits/push/__tests__/fixture";
import { notForAgents } from "./mcpAgent";

it("leaves a push service out as a whole, with the app's own methods and for all its kinds", () => {
  const quiet = mutation({ input: z.object({}), output: z.literal("shh") });
  const method = { access: "authenticated", handler: () => "shh" as const } as const;
  const pushes = defineContract("pushService", {
    methods: { ...contractHalf.contract(), quiet },
  });
  const beside = defineContract("quietService", { methods: { quiet } });
  const services = [
    qd.defineService(pushes, {
      ...push.service(pushes, { kinds: ["user", "agent"] }),
      methods: { ...push.handlers(pushes), quiet: method },
    }),
    qd.defineService(beside, { methods: { quiet: method } }),
  ];
  expect(notForAgents(services)).toEqual(["pushService"]);
});
