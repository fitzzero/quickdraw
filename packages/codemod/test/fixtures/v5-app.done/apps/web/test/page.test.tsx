import { createMockClient } from "@fitzzero/quickdraw-core/testing/mock";
import { messageContract } from "@project/shared";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import Page from "../src/app/[locale]/page";

it("shows who is signed in", () => {
  const mock = createMockClient({ message: messageContract }, { session: { userId: "ada" } });
  render(<Page />, { wrapper: mock.$Provider });
  expect(screen.getByText("ada")).toBeTruthy();
});
