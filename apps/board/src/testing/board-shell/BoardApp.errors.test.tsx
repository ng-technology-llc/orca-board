// @vitest-environment happy-dom
import { ORPCError } from "@orpc/client";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createBrowserCredentialStore, type StorageLike } from "../../pairing/auth.ts";
import { BoardApp } from "../../BoardApp.tsx";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

afterEach(() => {
  cleanup();
});

it("clears stored credentials and memory on 401 UNAUTHORIZED", async () => {
  const credentialStore = createBrowserCredentialStore(createMemoryStorage());
  credentialStore.write("tok-revoked");
  render(
    <BoardApp
      credentialStore={credentialStore}
      initialLocale="zh-CN"
      locationHistory={{
        location: { pathname: "/", search: "", hash: "" },
        history: { replaceState: () => undefined },
      }}
      eventStreamAdapter={{
        subscribeEvents: () =>
          Promise.reject(
            new ORPCError("UNAUTHORIZED", {
              status: 401,
              message: "UNAUTHORIZED",
            }),
          ),
      }}
    />,
  );
  await waitFor(() => {
    expect(credentialStore.read()).toBeNull();
  });
  expect(screen.getByTestId("auth-required")).toBeTruthy();
  expect(screen.getByTestId("error-banner")).toBeTruthy();
});

it("triggers reload callback on 426 CONTRACT_VERSION_MISMATCH", async () => {
  const credentialStore = createBrowserCredentialStore(createMemoryStorage());
  credentialStore.write("tok-valid");
  let reloadCount = 0;
  render(
    <BoardApp
      credentialStore={credentialStore}
      initialLocale="zh-CN"
      onReload={() => {
        reloadCount += 1;
      }}
      locationHistory={{
        location: { pathname: "/", search: "", hash: "" },
        history: { replaceState: () => undefined },
      }}
      eventStreamAdapter={{
        subscribeEvents: () =>
          Promise.reject(
            new ORPCError("CONTRACT_VERSION_MISMATCH", {
              status: 426,
              message: "CONTRACT_VERSION_MISMATCH",
            }),
          ),
      }}
    />,
  );
  await waitFor(() => {
    expect(reloadCount).toBe(1);
  });
  expect(screen.getByText("后台已更新，正在刷新看板以同步版本。")).toBeTruthy();
});
