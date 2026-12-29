import type { UseEntityResult } from "@fitzzero/quickdraw-core/client";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { MessageText } from "../src/MessageText";

const loading: UseEntityResult<{ id: string; text: string }> = {
  data: undefined,
  isLoading: true,
  error: null,
  isRemoved: false,
  refresh: () => Promise.resolve(),
};

it("says that a message is loading", () => {
  render(<MessageText message={loading} />);
  expect(screen.getByText("Loading")).toBeTruthy();
});
