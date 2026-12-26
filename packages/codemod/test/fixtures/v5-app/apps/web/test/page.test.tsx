import { createMockClient } from "@fitzzero/quickdraw-core/testing/mock";
import { messageContract } from "@project/shared";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import Page from "../src/app/[locale]/page";

it("waits for the server", () => {
  const mock = createMockClient({ message: messageContract }, { session: { isKnown: false } });
  render(<Page />, { wrapper: mock.$Provider });
  expect(screen.getByText("Loading")).toBeTruthy();
});
