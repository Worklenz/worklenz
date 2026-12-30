import { once } from "events";
import express from "express";
import fs from "fs";
import type { Server } from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { setLocalFileHeaders } from "../shared/local-file-headers";

describe("uploads served from local storage", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-files-"));
  const app = express().use("/storage", express.static(dir, { index: false, setHeaders: setLocalFileHeaders }));
  let server: Server;

  beforeAll(async () => {
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const open = async (name: string) => {
    fs.writeFileSync(path.join(dir, name), "x");
    return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/storage/${name}`);
  };

  it.each(["page.html", "PAGE.HTM", "logo.svg", "feed.xml", "page.xhtml", "noextension"])(
    "downloads %s instead of showing it",
    async name => {
      const res = await open(name);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toBe("attachment");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  );

  it.each(["proof.pdf", "photo.PNG", "reference.txt"])("shows %s", async name => {
    const res = await open(name);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBeNull();
  });
});
