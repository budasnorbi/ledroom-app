// Test setup: DOM matchers (toBeInTheDocument, …) and cleanup of rendered UI
// between tests. Harmless in the Node environment of the unit tests.
// reflect-metadata: the Nest decorators of the backend services need it.
import "reflect-metadata";
import "@testing-library/jest-dom/vitest";
import { Logger } from "@nestjs/common";
import { afterEach } from "vitest";

// service logs (rekordbox connected, …) are noise in test output
Logger.overrideLogger(false);

afterEach(async () => {
  if (typeof document === "undefined") return;
  const { cleanup } = await import("@testing-library/react");
  cleanup();
});
