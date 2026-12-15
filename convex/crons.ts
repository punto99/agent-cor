import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Respaldo diario de los webhooks de COR, a las 23:40 y 23:50 de Ecuador continental (UTC-5).
crons.daily(
  "scheduled cor inbound sync",
  { hourUTC: 4, minuteUTC: 40 },
  internal.data.corInboundSync.runScheduledInboundSyncAction,
  {}
);

crons.daily(
  "scheduled expired cor inbound sync",
  { hourUTC: 4, minuteUTC: 50 },
  internal.data.corInboundSync.runScheduledExpiredInboundSyncAction,
  {}
);

// Una vez al día, 01:17 Ecuador continental (UTC-5).
// crons.cron(
//   "daily COR user status sync",
//   "17 6 * * *",
//   internal.data.corUsersActions.syncInactiveCorUsersDaily,
//   {},
// );

crons.interval("sync manual task panel entries", { minutes: 1 }, internal.data.taskPanelSync.sweep, {});

crons.interval("send new external task emails", { minutes: 1 }, internal.data.taskCreationNotifications.sweep, {});

crons.interval("send comment mention emails", { minutes: 1 }, internal.data.commentNotifications.sweep, {});
crons.interval("send external task status emails", { minutes: 1 }, internal.data.taskStatusNotifications.sweep, {});
crons.interval("send qa visual delivery emails", { minutes: 1 }, internal.qaVisual.deliveryNotifications.sweep, {});

crons.daily("reconcile analytics changes", { hourUTC: 5, minuteUTC: 10 }, internal.analytics.jobs.nightly, {});

crons.interval("recover qa visual imports", { minutes: 10 }, internal.qaVisual.imports.sweep, {});
crons.interval("recover qa visual analysis", { minutes: 10 }, internal.qaVisual.runner.sweep, {});
crons.daily("purge expired trashed qa visual campaigns", { hourUTC: 6, minuteUTC: 0 }, internal.qaVisual.campaignLifecycle.purgeExpired, {});

export default crons;
