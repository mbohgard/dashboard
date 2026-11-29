import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { AxiosError } from "axios";

mock.module(new URL("../../../config/index.ts", import.meta.url).href, {
  exports: {
    default: {
      transports: {
        label: "Train",
        settings: { siteId: "1234", type: "TRAIN", direction: 1 },
      },
    },
  },
});
// Use the application's real Axios instance and retry interceptor. Its adapter
// simulates the upstream response without sending requests to SL.
const { axios } = await import("../../index.ts");
let instance = 0;
const fresh = () => import(`../service/index.ts?case=${instance++}`);
const departures = Array.from({ length: 6 }, (_, i) => ({
  display: `${i + 1} min`,
  scheduled: `2026-11-29T12:0${i}:00`,
  journey: { id: i },
}));

await test("transport rate-limit handling", async (t) => {
  const originalAdapter = axios.defaults.adapter;
  let attempts = 0;
  let status = 429;
  const messages: string[] = [];
  t.mock.method(console, "info", (message: string) => messages.push(message));
  axios.defaults.adapter = async (config) => {
    attempts++;
    const response = {
      status,
      statusText: status === 200 ? "OK" : "Error",
      headers: {},
      config,
      data:
        status === 200 ? { departures } : { error: "Quota has been exceeded" },
    };
    if (status !== 200)
      throw new AxiosError(
        `Request failed with status code ${status}`,
        "ERR_BAD_REQUEST",
        config,
        undefined,
        response,
      );
    return response;
  };
  try {
    await t.test(
      "a transient 429 is skipped and never retried by Axios",
      async () => {
        const service = await fresh();
        const before = attempts;
        assert.equal(await service.get(), null);
        assert.equal(attempts - before, 1);
        assert.ok(
          messages.some((message) =>
            message.includes("1 consecutive requests"),
          ),
        );
      },
    );
    await t.test(
      "five consecutive 429s warn the dashboard once, then only log periodically",
      async () => {
        const service = await fresh();
        const before = attempts;
        for (let i = 0; i < 4; i++) assert.equal(await service.get(), null);
        await assert.rejects(
          service.get(),
          /429 for 5 consecutive requests; no successful update yet/,
        );
        for (let i = 0; i < 5; i++) assert.equal(await service.get(), null);
        assert.equal(attempts - before, 10);
        assert.ok(
          messages.some((message) =>
            message.includes("10 consecutive requests"),
          ),
        );
      },
    );
    await t.test(
      "success resets the warning threshold and reports recovery",
      async () => {
        const service = await fresh();
        for (let i = 0; i < 4; i++) await service.get();
        status = 200;
        const response = await service.get();
        assert.equal(response?.meta.label, "Train");
        assert.equal(response?.data.length, 5);
        assert.deepEqual(response?.data[0], {
          id: "0-2026-11-29T12:00:00",
          display: "1 min",
        });
        assert.ok(
          messages.some((message) =>
            message.includes("recovered after 4 consecutive 429 responses"),
          ),
        );
        status = 429;
        for (let i = 0; i < 4; i++) assert.equal(await service.get(), null);
        await assert.rejects(
          service.get(),
          /5 consecutive requests; last success/,
        );
      },
    );
    await t.test(
      "other failures are still errors and break a consecutive 429 streak",
      async () => {
        const service = await fresh();
        for (let i = 0; i < 4; i++) await service.get();
        status = 400;
        await assert.rejects(service.get(), /status code 400/);
        status = 429;
        assert.equal(await service.get(), null);
      },
    );
  } finally {
    axios.defaults.adapter = originalAdapter;
  }
});
