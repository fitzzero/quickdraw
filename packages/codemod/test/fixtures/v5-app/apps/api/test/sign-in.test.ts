import { expect, it } from "vitest";

it("goes to the mock's picker, and back with a code", async () => {
  const url = process.env.API_URL ?? "http://localhost:4000";
  const started = await fetch(`${url}/auth/mock/start`, { redirect: "manual" });
  const location = started.headers.get("location") ?? "";
  const picker = new URL(location);
  picker.searchParams.set("email", "ada@demo.local");
  const chosen = await fetch(picker, { redirect: "manual" });
  expect(chosen.headers.get("location")).toMatch(/^http:\/\/localhost:\d+\/auth\/mock\/callback\?code=/);
});
