/** Calendar date in India as YYYY-MM-DD, the format NAV dates use, whatever the server's time zone. */
export function getDateInIndia(date: Date): string {
    return date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}
