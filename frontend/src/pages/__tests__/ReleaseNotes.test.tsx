import { describe, expect, it } from "vitest";
import { render, screen } from "../../test/utils";
import userEvent from "@testing-library/user-event";
import ReleaseNotes from "../ReleaseNotes";
import { releaseNotes } from "../../content/releaseNotesData";

describe("ReleaseNotes page", () => {
  it("renders chronological release notes with version tags", () => {
    render(<ReleaseNotes />);
    expect(screen.getByRole("heading", { name: "Release Notes" })).toBeInTheDocument();
    const versions = releaseNotes.map((release) => `v${release.version}`);
    for (const version of versions) {
      expect(screen.getByRole("heading", { name: version })).toBeInTheDocument();
    }
    expect(screen.getAllByText("New").length).toBeGreaterThan(0);
  });

  it("hides non-matching release sections when a tag filter is selected", async () => {
    const user = userEvent.setup();
    render(<ReleaseNotes />);
    const breaking = releaseNotes.find((release) => release.tags.includes("breaking"));
    const plain = releaseNotes.find((release) => !release.tags.includes("breaking"));
    expect(breaking).toBeTruthy();
    expect(plain).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Breaking" }));
    expect(screen.getByRole("heading", { name: `v${breaking!.version}` })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: `v${plain!.version}` })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByRole("heading", { name: `v${plain!.version}` })).toBeInTheDocument();
  });
});
