import { defineContract, push } from "@fitzzero/quickdraw-core";

export const pushContract = defineContract("pushService", {
  describe: "The browsers in which somebody wants notifications.",
  // what an admin's screen shows of them; without `admin` it can go, too
  entity: push.entity,
  methods: {
    // subscribePush, unsubscribePush and sendTestPush, and for admins a list that they can delete from
    ...push.contract({ admin: true }),
  },
});
