// The model is faked here: these tests check our tool loop and guards, not Claude itself.
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const create_ = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class { beta = { messages: { create: create_ } }; },
}));

import { buildApp } from "../src/app.js";
import { config } from "../src/common/config.js";
import { pool } from "../src/db/pool.js";
import { redis } from "../src/db/redis.js";
import { actors, auth, create, reset } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => { config.supportUseLlm = true; app = await buildApp(); });
beforeEach(async () => { await reset(); create_.mockReset(); });
afterAll(async () => { await app.close(); await pool.end(); await redis.quit(); });

const toolCall = { stop_reason: "tool_use",
  content: [{ type: "tool_use", id: "t1", name: "get_order", input: { order_id: "" } }] };
const says = (text: string) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });

async function ask() {
  const { customer, restaurant } = await actors(app);
  await create(app, customer, restaurant);
  return (await app.inject({ method: "POST", url: "/api/support/ask", headers: auth(customer),
    payload: { question: "where is my order?" } })).json();
}

describe("support with a model", () => {
  it("runs the tool and returns the grounded answer", async () => {
    create_.mockResolvedValueOnce(toolCall).mockResolvedValueOnce(says("Your order is placed."));
    const res = await ask();
    expect(res).toMatchObject({ source: "llm", answer: "Your order is placed.", status: "PLACED" });
    const toolResult = create_.mock.calls[1][0].messages.at(-1).content[0];
    expect(JSON.parse(toolResult.content).status).toBe("PLACED");
  });

  it.each([
    ["invents a status", [toolCall, says("Good news, your order has been delivered.")]],
    ["answers without looking", [says("It is on its way.")]],
    ["is cut off", [{ stop_reason: "max_tokens", content: [] }]],
  ])("falls back to rules when the model %s", async (_name, replies) => {
    replies.forEach((r) => create_.mockResolvedValueOnce(r));
    const res = await ask();
    expect(res.source).toBe("rules");
    expect(res.answer).toMatch(/payment has not been confirmed/);
  });

  it("falls back to rules when the API fails", async () => {
    create_.mockRejectedValue(new Error("overloaded"));
    expect((await ask()).source).toBe("rules");
  });
});
