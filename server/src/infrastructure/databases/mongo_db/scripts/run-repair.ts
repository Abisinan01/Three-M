import connectDB from "@infrastructure/databases/mongo_db/mongo.db";
import mongoose from "mongoose";
import { repairOldRecords } from "./repair-old-records";

const option = (name: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const run = async () => {
  const before = new Date(option("before") ?? "");
  const reservedSince = new Date(option("reserved-since") ?? "2026-04-26T00:00:00+05:30");
  if (Number.isNaN(before.getTime()) || Number.isNaN(reservedSince.getTime())) {
    throw new Error(
      "Say when the fixed version was deployed, for example --before=2027-01-05T18:00:00+05:30",
    );
  }
  const apply = process.argv.includes("--apply");

  await connectDB();
  const report = await repairOldRecords({ before, reservedSince, apply });
  for (const line of report) console.log(line);
  console.log(
    apply
      ? `Done: ${report.length} records.`
      : `Dry run: ${report.length} records, nothing was changed. Add --apply to repair them.`,
  );
};

run()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
