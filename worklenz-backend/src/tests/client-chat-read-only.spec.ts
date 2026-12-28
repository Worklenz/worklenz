import type express from "express";

jest.mock("../config/db", () => ({ __esModule: true, default: { query: jest.fn(), pool: { connect: jest.fn() } } }));

import db from "../config/db";
import clientsApiRouter from "../routes/apis/clients-api-router";
import { on_chat_send_message } from "../socket.io/commands/client-portal/on-chat-send-message";
import { createMockRequest, createMockResponse } from "./utils/express-mock";

type Layer = {
  route?: { methods: Record<string, boolean>; stack: Array<{ handle: express.RequestHandler }> };
  regexp: RegExp;
};

const routeFor = (method: string, path: string) =>
  (clientsApiRouter as unknown as { stack: Layer[] }).stack.find(
    layer => layer.route?.methods[method] && layer.regexp.test(path)
  )!.route!;

describe("old client chat", () => {
  it.each(["/portal/chats", "/portal/chats/upload", "/portal/chats/client-1-2026-12-01/messages"])(
    "refuses POST %s without saving anything",
    path => {
      const { stack } = routeFor("post", path);
      expect(stack).toHaveLength(1);
      const res = createMockResponse();
      stack[0].handle(createMockRequest({ body: { message: "Hi" } }) as never, res as never, jest.fn());

      expect(res.statusCode).toBe(410);
      expect(res.body).toMatchObject({ done: false, body: { code: "CHAT_READ_ONLY" } });
      expect(db.query).not.toHaveBeenCalled();
    }
  );

  it.each(["/portal/chats", "/portal/chats/client-1/messages"])("still reads GET %s", path => {
    expect(routeFor("get", path)).toBeDefined();
  });

  it("refuses a message sent over the socket", () => {
    const socket = { emit: jest.fn() };
    on_chat_send_message({} as never, socket as never, { tempId: "t1" });

    expect(socket.emit).toHaveBeenCalledWith(
      "chat:message_sent",
      expect.objectContaining({ success: false, code: "CHAT_READ_ONLY", tempId: "t1" })
    );
    expect(db.query).not.toHaveBeenCalled();
  });
});
