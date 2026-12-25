import { createQuickdrawConnection } from "@fitzzero/quickdraw-core/client";

export const connection = createQuickdrawConnection({
  url: "https://api.tasks.example.com",
  socketOptions: { retries: 3 },
});
