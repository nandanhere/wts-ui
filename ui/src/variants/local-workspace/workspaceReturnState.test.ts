import { expect, it } from "vitest";
import { createReturnState, readFilter } from "./workspaceReturnState";

it("bounds durable navigation and removes all offsets for a deleted workspace", () => {
  const state = createReturnState();
  for (let id = 0; id < 25; id++) {
    state.navigation.set(String(id), { tab: "changes", repositoryId: "repo" });
  }
  state.scroll.set("2\0overview", { top: 20, left: 0 });
  state.scroll.set("22\0overview", { top: 30, left: 5 });
  state.navigation.delete("2");
  state.scroll.deletePrefix("2\0");
  state.flush();
  const restored = createReturnState();
  expect(restored.navigation.get("0")).toBeUndefined();
  expect(restored.navigation.get("2")).toBeUndefined();
  expect(restored.navigation.get("22")).toEqual({ tab: "changes", repositoryId: "repo" });
  expect(restored.scroll.get("2\0overview")).toBeUndefined();
  expect(restored.scroll.get("22\0overview")).toEqual({ top: 30, left: 5 });
});

it("ignores invalid navigation, scroll positions and filters", () => {
  localStorage.setItem("wts.return.v1.navigation", '[["a",{"tab":"other","repositoryId":""}]]');
  localStorage.setItem("wts.return.v1.scroll", "invalid");
  localStorage.setItem("wts.return.v1.filter", "other");
  const state = createReturnState();
  expect(state.navigation.get("a")).toBeUndefined();
  expect(state.scroll.get("a")).toBeUndefined();
  expect(readFilter()).toBe("all");
});
