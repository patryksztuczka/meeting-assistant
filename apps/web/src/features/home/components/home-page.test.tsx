import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { HomePage } from "./home-page.tsx";

describe("HomePage", () => {
  it("shows the MCP address of this app and links the guide", () => {
    render(<HomePage />);

    expect(screen.getByText(`${globalThis.location.origin}/api/mcp`)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "How to connect an AI assistant" })).toHaveAttribute(
      "href",
      "https://github.com/patryksztuczka/meeting-assistant/blob/master/docs/user/ai-assistants.md",
    );
  });
});
