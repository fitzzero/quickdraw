import { useQuickdraw } from "@fitzzero/quickdraw-core/client";

export default function Page() {
  const { isKnown, userId } = useQuickdraw();
  return isKnown ? <p>{userId ?? "Sign in"}</p> : <p>Loading</p>;
}
