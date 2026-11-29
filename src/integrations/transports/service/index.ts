import config from "../../../config/index.ts";
import { isAxiosError } from "axios";

import { ConfigError, axios } from "../../index.ts";
import type { DeparturesResponse } from "../types.ts";

import { min2Ms, sec2Ms } from "../../../utils/time.ts";

export const name = "transports";
const { transports } = config;
let consecutiveRateLimits = 0;
let lastSuccess: number | undefined;
const persistentRateLimitThreshold = 5;

export const get = async () => {
  const { settings } = transports ?? {};
  if (typeof settings?.siteId !== "string") {
    throw ConfigError(name, "Missing transports api key or siteIdconfig");
  }

  const { siteId, type, direction } = settings;

  let response;
  try {
    response = await axios.get<DeparturesResponse>(
      `https://transport.integration.sl.se/v1/sites/${siteId}/departures?timewindow=60${type ? `&transport=${type}` : ""}${direction ? `&direction=${direction}` : ""}`,
    );
  } catch (error) {
    if (!isAxiosError(error) || error.response?.status !== 429) {
      consecutiveRateLimits = 0;
      throw error;
    }
    consecutiveRateLimits++;
    const message = `transports: SL returned 429 for ${consecutiveRateLimits} consecutive requests; ${
      lastSuccess === undefined
        ? "no successful update yet"
        : `last success ${new Date(lastSuccess).toISOString()}`
    }`;
    if (consecutiveRateLimits === persistentRateLimitThreshold) {
      // Persistent throttling should be visible, but avoid a new dashboard
      // error for every failed poll. Subsequent failures remain in server logs.
      throw new Error(message);
    }
    if (consecutiveRateLimits === 1 || consecutiveRateLimits % 5 === 0)
      console.info(message);
    // Skip this update entirely: keep the client's last successful snapshot
    // without sending cached departures as if they had just been refreshed.
    return null;
  }
  const previousRateLimits = consecutiveRateLimits;
  consecutiveRateLimits = 0;
  const { departures } = response.data;

  if (!departures) throw Error("Missing departures data");
  if (previousRateLimits)
    console.info(
      `transports: SL recovered after ${previousRateLimits} consecutive 429 responses`,
    );
  lastSuccess = Date.now();

  return {
    service: name,
    data: departures.slice(0, 5).map(({ display, scheduled, journey }) => ({
      id: `${journey.id}-${scheduled}`,
      display,
    })),
    meta: {
      label: transports?.label ?? "Transports",
    },
  };
};

export const delay = () => {
  const time = new Date();
  const day = time.getDay();
  const weekend = day === 0 || day === 6;
  const hour = time.getHours();
  const dayTime = (weekend ? hour >= 8 : hour >= 7) && hour <= 21;
  const peakTime =
    !weekend && ((hour >= 7 && hour <= 8) || (hour >= 15 && hour <= 16));

  if (peakTime) return sec2Ms(20);

  if (dayTime) return sec2Ms(30);

  return min2Ms(1);
};
