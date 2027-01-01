const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
export const money = (value) => rupees.format(value);

// "2026-12-25" becomes "25 Dec". UTC stops the day from shifting with the viewer's timezone.
const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const shortDate = (value) => dayMonth.format(new Date(value));
