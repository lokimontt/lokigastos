import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "limpiar fotos de gastos mayores a 3 meses",
  { hourUTC: 7, minuteUTC: 0 },
  internal.fotosRetention.limpiarAntiguas,
  {},
);

export default crons;
