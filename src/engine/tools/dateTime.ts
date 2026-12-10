import { defineTool } from "@earendil-works/pi-coding-agent";

export const dateTimeTool = defineTool({
  name: "date_time",
  label: "Date & Time",
  description: "Returns the current local date, time, timezone, and ISO timestamp.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  } as const,
  async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
    const now = new Date();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const local = now.toLocaleString("en-US", {
      dateStyle: "full",
      timeStyle: "long",
      timeZone: tz,
    });

    return {
      content: [
        {
          type: "text",
          text: `Local: ${local}\nTimezone: ${tz}\nISO: ${now.toISOString()}`,
        },
      ],
      details: {
        iso: now.toISOString(),
        timezone: tz,
        unixMs: now.getTime(),
      },
    };
  },
});
