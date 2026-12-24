import test from "node:test";
import assert from "node:assert/strict";
import { canOpen, defaultNavigation, readNavigation, reorder, shortcut } from "../../src/lib/mobileNavigation.ts";

test("moving or editing a bottom shortcut does not change the sidebar", () => {
  const nav = defaultNavigation();
  nav.bottom = reorder(nav.bottom, 0, 3);
  Object.assign(nav.bottom[3], { label: "Work", icon: "starred", hidden: true });
  const restored = readNavigation(JSON.stringify(nav));
  assert.deepEqual(restored, nav);
  assert.equal(restored.sidebar[0].label, "");
  assert.equal(restored.sidebar[0].hidden, false);
  assert.equal(restored.bottom[3].target, "inbox");
  assert.equal(reorder(nav.bottom, 1, -1), nav.bottom);
});

test("reject corrupt settings, unknown actions and duplicate IDs, preserve an empty bar", () => {
  const entry = shortcut("sent", "sent-1");
  assert.deepEqual(readNavigation("not json"), defaultNavigation());
  assert.deepEqual(readNavigation(JSON.stringify({
    bottom: [], sidebar: [entry, entry, null, { ...entry, id: "x", target: "unknown" }],
  })), { bottom: [], sidebar: [entry] });
});

test("sidebar gesture defaults on and only accepts explicit boolean preferences", () => {
  const nav = defaultNavigation();
  assert.equal(readNavigation(JSON.stringify(nav)).swipeSidebar, undefined);
  assert.equal(readNavigation(JSON.stringify({ ...nav, swipeSidebar: false })).swipeSidebar, false);
  assert.equal(readNavigation(JSON.stringify({ swipeSidebar: "false" })).swipeSidebar, undefined);
  assert.equal(readNavigation(JSON.stringify({ swipeDistance: 44 })).swipeDistance, 44);
  assert.equal(readNavigation(JSON.stringify({ swipeDistance: -1 })).swipeDistance, undefined);
});

test("shortcuts fail closed when an account or folder disappears", () => {
  const link = { ...shortcut("folder", "1"), accountId: "a", folderId: "project" };
  const accounts = [{ id: "a" }, { id: "b" }];
  const folder = { id: "project", accountId: "a", isHidden: false };
  assert.equal(canOpen(link, accounts, [folder]), true);
  assert.equal(canOpen(link, accounts.slice(1), [folder]), false);
  assert.equal(canOpen(link, accounts, [{ ...folder, accountId: "b" }]), false);
  assert.equal(canOpen(link, accounts, [{ ...folder, isHidden: true }]), false);
  assert.equal(canOpen(link, accounts, []), false);
});
