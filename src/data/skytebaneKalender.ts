export interface RangeDay {
  iso: string;
  weekday: "Tirsdag" | "Lørdag";
  weekdayShort: "Tir" | "Lør";
  dayNum: number;
  monthShort: string;
  monthKey: string;
  monthTitle: string;
  open: boolean;
  hours: string;
  entryNote: string;
  closedReason?: string;
}

export const SEASON_LABEL = "Høst 2026 – Vår 2027";
export const SEASON_START_ISO = "2026-08-25";
export const SEASON_END_ISO = "2027-04-27";

/**
 * Exact closed Tuesday/Saturday dates from Ankerskogen schedule (Høst 26 – Vår 27).
 * Contains only dates and facility status — no personal names.
 */
export const CLOSED_DATES: Record<string, string> = {
  "2026-08-29": "Ingen trening – kurs eller annet opplegg",
  "2026-10-03": "Ingen trening – kurs eller annet opplegg",
  "2026-11-14": "Ingen trening – kurs eller annet opplegg",
  "2026-12-19": "Ingen trening – kurs eller annet opplegg",
  "2026-12-22": "Juleferie – stengt",
  "2026-12-26": "Juleferie – stengt",
  "2026-12-29": "Juleferie – stengt",
  "2027-01-30": "Ingen trening – kurs eller annet opplegg",
  "2027-03-06": "Ingen trening – kurs eller annet opplegg",
  "2027-04-10": "Ingen trening – kurs eller annet opplegg",
};

const MONTHS_NO = [
  "januar",
  "februar",
  "mars",
  "april",
  "mai",
  "juni",
  "juli",
  "august",
  "september",
  "oktober",
  "november",
  "desember",
];

const MONTHS_SHORT_NO = [
  "jan",
  "feb",
  "mar",
  "apr",
  "mai",
  "jun",
  "jul",
  "aug",
  "sep",
  "okt",
  "nov",
  "des",
];

const pad = (n: number) => String(n).padStart(2, "0");

export function getRangeSchedule(): RangeDay[] {
  const out: RangeDay[] = [];
  const cur = new Date(2026, 7, 25, 12, 0, 0); // 2026-08-25 local noon
  const end = new Date(2027, 3, 27, 12, 0, 0); // 2027-04-27 local noon

  while (cur <= end) {
    const dow = cur.getDay(); // 2 = Tuesday, 6 = Saturday
    if (dow === 2 || dow === 6) {
      const y = cur.getFullYear();
      const m = cur.getMonth();
      const d = cur.getDate();
      const iso = `${y}-${pad(m + 1)}-${pad(d)}`;
      const isTue = dow === 2;
      const closedReason = CLOSED_DATES[iso];
      const monthName = MONTHS_NO[m];

      out.push({
        iso,
        weekday: isTue ? "Tirsdag" : "Lørdag",
        weekdayShort: isTue ? "Tir" : "Lør",
        dayNum: d,
        monthShort: MONTHS_SHORT_NO[m],
        monthKey: `${y}-${pad(m + 1)}`,
        monthTitle: `${monthName.charAt(0).toUpperCase()}${monthName.slice(1)} ${y}`,
        open: !closedReason,
        hours: isTue ? "18:00 – 20:30" : "13:00 – 16:30",
        entryNote: isTue ? "Innslipp kl. 18:00 og 19:00" : "Innslipp kl. 13:00 og 14:00",
        closedReason,
      });
    }
    cur.setDate(cur.getDate() + 1);
  }

  return out;
}

export function buildOpenSeasonICS(days: RangeDay[]): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Hamar Pistolklubb//Skytebane Ankerskogen//NO",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:Hamar Pistolklubb – Åpne treninger",
    "X-WR-TIMEZONE:Europe/Oslo",
  ];

  for (const day of days) {
    if (!day.open) continue;
    const compact = day.iso.replace(/-/g, "");
    const isTue = day.weekday === "Tirsdag";
    const dtStart = isTue ? `${compact}T180000` : `${compact}T130000`;
    const dtEnd = isTue ? `${compact}T203000` : `${compact}T163000`;
    lines.push(
      "BEGIN:VEVENT",
      `UID:ankerskogen-${compact}@hamarpistolklubb.no`,
      `DTSTAMP:20260825T120000Z`,
      `DTSTART;TZID=Europe/Oslo:${dtStart}`,
      `DTEND;TZID=Europe/Oslo:${dtEnd}`,
      "SUMMARY:Trening – Hamar Pistolklubb (Ankerskogen)",
      `DESCRIPTION:${day.entryNote}`,
      "LOCATION:Ankerskogen svømmehall\\, Ankerskogvegen 7\\, 2319 Hamar",
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(lines.join("\r\n"))}`;
}
