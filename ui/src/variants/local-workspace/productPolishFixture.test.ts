import { expect, it } from "vitest";
import { discussions } from "../../../e2e/fixtures/productPolishData";
import type { WorkspaceClient } from "../../lib/wtsClient";
import { getUnreadGitlabCommentIds } from "./gitlabDiscussions";

it("opens the long review path from three unread human comments", () => {
  const path = "packages/billing/checkout/infrastructure/ConcurrentCaptureCoordinator.ts";
  const snapshot = discussions("repo_orders", path);
  const unread = getUnreadGitlabCommentIds(snapshot, {} as WorkspaceClient);
  expect(unread).toHaveLength(3);
  const first = snapshot.discussions.find(thread => thread.comments.some(note => unread.includes(note.id)));
  expect(first?.filePath).toBe(path);
  expect(first?.comments[0].authorLogin).toBe("dave");
});
