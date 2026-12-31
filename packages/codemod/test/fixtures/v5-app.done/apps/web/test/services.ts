import type { UseAdminServicesResult } from "@fitzzero/quickdraw-core/client";

/** The menu of an admin who sees one service, for a test that needs no server. */
export const services: UseAdminServicesResult = {
  services: [{ key: "chat", serviceName: "chatService", displayName: "Chats" }],
  isLoading: false,
  error: null,
  refresh: () => Promise.resolve(),
};
