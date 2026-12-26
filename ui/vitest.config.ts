import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: true,
    testTimeout: 15_000,
    // Two workers is the validated default. A full worker pool on this
    // repository saturates the CPU and pushes jsdom tests past the timeout.
    maxWorkers: 2,
    minWorkers: 1,
  },
});
