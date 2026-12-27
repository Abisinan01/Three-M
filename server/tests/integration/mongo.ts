import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mongoose from "mongoose";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/**
 * Starts a private, temporary MongoDB replica set (transactions need one) and deletes it
 * afterwards. It never reads MONGO_URI, so it cannot touch a real database.
 * Needs `mongod` on the PATH, or MONGOD_BIN set to its location. CI sets TEST_MONGO_URI to use
 * its own throwaway replica set instead. The tests only touch databases named three_m_test_*.
 */
export default async () => {
  if (process.env.TEST_MONGO_URI) return;

  const port = await freePort();
  const dbPath = mkdtempSync(join(tmpdir(), "three-m-mongo-"));
  const mongod: ChildProcess = spawn(
    process.env.MONGOD_BIN ?? "mongod",
    ["--port", `${port}`, "--dbpath", dbPath, "--replSet", "test", "--bind_ip", "127.0.0.1"],
    { stdio: "ignore" },
  );
  const failed = new Promise<never>((_, reject) => {
    mongod.once("error", (error) => reject(new Error(`Could not start mongod: ${error.message}`)));
    mongod.once("exit", (code) => reject(new Error(`mongod stopped early with code ${code}`)));
  });
  failed.catch(() => {});

  const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
  const connection = await Promise.race([mongoose.createConnection(uri).asPromise(), failed]);
  const admin = connection.getClient().db().admin();
  await admin.command({
    replSetInitiate: { _id: "test", members: [{ _id: 0, host: `127.0.0.1:${port}` }] },
  });
  while (!(await admin.command({ hello: 1 })).isWritablePrimary) {
    await new Promise((done) => setTimeout(done, 100));
  }
  await connection.close();
  process.env.TEST_MONGO_URI = `mongodb://127.0.0.1:${port}/?replicaSet=test`;

  return async () => {
    const stopped = new Promise((done) => mongod.once("exit", done));
    mongod.kill();
    await stopped;
    rmSync(dbPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
};
