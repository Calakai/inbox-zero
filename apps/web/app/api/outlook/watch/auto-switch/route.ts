import { NextResponse } from "next/server";
import { hasCronSecret } from "@/utils/cron";
import { captureException } from "@/utils/error";
import { withError } from "@/utils/middleware";
import { autoSwitchMailboxes } from "@/utils/outlook/mailbox-auto-switch";

// Called every 5 minutes by each copy's cron runner, so mailbox ownership
// follows whichever copy is running without a hand-run takeover.
export const GET = withError("outlook/watch/auto-switch", async (request) => {
  if (!hasCronSecret(request)) {
    captureException(
      new Error("Unauthorized cron request: api/outlook/watch/auto-switch"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  return NextResponse.json({
    results: await autoSwitchMailboxes(request.logger),
  });
});
