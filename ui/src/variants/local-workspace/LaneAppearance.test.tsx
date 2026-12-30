import { it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { LocalWorkspace } from "./LocalWorkspace";
import { fakeWorkspaceClient, workspaceFixture, workspaceListFixture } from "../../test/workspaceClientFake";

it("keeps lane art out of the accessibility tree and preserves lane names and counts", async () => {
  const fake = fakeWorkspaceClient({ list: workspaceListFixture([workspaceFixture()]) });
  render(<LocalWorkspace client={fake.client} />);
  const board = await screen.findByLabelText("Local workspace board");
  const headers = board.querySelectorAll('[data-ui^="spaces.lane."] > header');
  expect(headers).toHaveLength(4);
  expect([...headers].map(h => h.querySelector("h2")?.textContent)).toEqual(["Ready", "Review", "Active", "Parked"]);
  for (const header of headers) {
    expect(header.querySelector('svg[aria-hidden=true][focusable=false]')).toBeInTheDocument();
    expect(header.querySelector('[aria-label$=" items"]')).toBeVisible();
  }
});
