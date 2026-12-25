import { useQuickdraw } from "@fitzzero/quickdraw-core/client";

export default function Page() {
  const { session } = useQuickdraw();
  return <p>{session?.user.name}</p>;
}
