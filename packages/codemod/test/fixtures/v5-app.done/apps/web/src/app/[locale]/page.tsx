import { useQuickdraw } from "@fitzzero/quickdraw-core/client";

export default function Page() {
  const { isKnown, status, userId } = useQuickdraw();
  const hasEnded = status === "disconnected" || status === "refused";
  return isKnown || hasEnded ? <p>{userId ?? "Sign in"}</p> : <p>Loading</p>;
}
