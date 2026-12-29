import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { FeedbackTab } from "../FeedbackTab";
import { openExternalUrl } from "../AboutTab";

vi.mock("../AboutTab", () => ({ openExternalUrl: vi.fn() }));

describe("VoxCut feedback", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens the VoxCut issues page only after a click, without sending diagnostics", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<FeedbackTab />);
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /open github issues/i }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://github.com/Sabo3150-dev/VoxCut/issues");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
