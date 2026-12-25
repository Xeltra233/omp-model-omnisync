import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSelectionChannel } from "./sync-channel";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function tempDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "omnisync-test-"));
  directories.push(directory);
  return directory;
}

describe("OmniSync selection channel", () => {
  test("keeps an unavailable model pending until the receiver acknowledges it", () => {
    const directory = tempDirectory();
    const sender = openSelectionChannel(directory);
    const receiver = openSelectionChannel(directory);
    try {
      sender.publish("vendor/new-model");
      const pending = receiver.receive();
      expect(pending?.model).toBe("vendor/new-model");
      expect(receiver.receive()).toEqual(pending);
      receiver.acknowledge(pending!.revision);
      expect(receiver.receive()).toBeNull();
    } finally {
      sender.close();
      receiver.close();
    }
  });

  test("a newer selection supersedes an unacknowledged unavailable model", () => {
    const directory = tempDirectory();
    const sender = openSelectionChannel(directory);
    const receiver = openSelectionChannel(directory);
    try {
      sender.publish("vendor/unavailable");
      const old = receiver.receive();
      sender.publish("vendor/available");
      expect(receiver.receive()?.model).toBe("vendor/available");
      receiver.acknowledge(old!.revision);
      expect(receiver.receive()?.model).toBe("vendor/available");
    } finally {
      sender.close();
      receiver.close();
    }
  });
});
