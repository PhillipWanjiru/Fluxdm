import { browserZone, formatWhen, isKnownZone, resolveLocal, wallClock, zoneChoices } from "./zones";

/* What a typed time is on the clocks of a zone, round the changes of the clocks of fourteen zones. Each row is the zone, the
 * text of the input, what it is (ok: one moment; twice: the clocks read it twice, and the moment is the first; skipped:
 * they never read it) and the moment in epoch seconds, with the same moment in UTC beside it. The rows were worked out
 * with Python's zoneinfo, by reading the time on the clocks both ways round, and not with the code under test. The
 * zones were chosen for what is odd about them: a change of half an hour (Lord Howe), of two hours (Troll), a half-hour
 * offset (St John's), summer time that is the standard time (Dublin), the last change Brazil had, and the day Samoa
 * left out; and the two furthest ahead of UTC that change their clocks (Auckland, Chatham), where the moment of a time
 * that comes twice is over twelve hours before the time itself. Changes that are in the past or that follow a fixed rule, so that no new release of the zone data moves them. */
const TABLE = [
    // America/New_York
    ["America/New_York", "2026-03-08T01:59", "ok", 1772953140], // 2026-03-08T06:59:00Z
    ["America/New_York", "2026-03-08T02:00", "skipped", 0],
    ["America/New_York", "2026-03-08T02:30", "skipped", 0],
    ["America/New_York", "2026-03-08T02:59", "skipped", 0],
    ["America/New_York", "2026-03-08T03:00", "ok", 1772953200], // 2026-03-08T07:00:00Z
    ["America/New_York", "2026-11-01T00:59", "ok", 1793509140], // 2026-11-01T04:59:00Z
    ["America/New_York", "2026-11-01T01:00", "twice", 1793509200], // 2026-11-01T05:00:00Z
    ["America/New_York", "2026-11-01T01:30", "twice", 1793511000], // 2026-11-01T05:30:00Z
    ["America/New_York", "2026-11-01T01:59", "twice", 1793512740], // 2026-11-01T05:59:00Z
    ["America/New_York", "2026-11-01T02:00", "ok", 1793516400], // 2026-11-01T07:00:00Z
    // Europe/London
    ["Europe/London", "2026-03-29T00:59", "ok", 1774745940], // 2026-03-29T00:59:00Z
    ["Europe/London", "2026-03-29T01:00", "skipped", 0],
    ["Europe/London", "2026-03-29T01:30", "skipped", 0],
    ["Europe/London", "2026-03-29T01:59", "skipped", 0],
    ["Europe/London", "2026-03-29T02:00", "ok", 1774746000], // 2026-03-29T01:00:00Z
    ["Europe/London", "2026-10-25T00:59", "ok", 1792886340], // 2026-10-24T23:59:00Z
    ["Europe/London", "2026-10-25T01:00", "twice", 1792886400], // 2026-10-25T00:00:00Z
    ["Europe/London", "2026-10-25T01:30", "twice", 1792888200], // 2026-10-25T00:30:00Z
    ["Europe/London", "2026-10-25T01:59", "twice", 1792889940], // 2026-10-25T00:59:00Z
    ["Europe/London", "2026-10-25T02:00", "ok", 1792893600], // 2026-10-25T02:00:00Z
    // Australia/Sydney
    ["Australia/Sydney", "2026-10-04T01:59", "ok", 1791043140], // 2026-10-03T15:59:00Z
    ["Australia/Sydney", "2026-10-04T02:00", "skipped", 0],
    ["Australia/Sydney", "2026-10-04T02:30", "skipped", 0],
    ["Australia/Sydney", "2026-10-04T02:59", "skipped", 0],
    ["Australia/Sydney", "2026-10-04T03:00", "ok", 1791043200], // 2026-10-03T16:00:00Z
    ["Australia/Sydney", "2027-04-04T01:59", "ok", 1806764340], // 2027-04-03T14:59:00Z
    ["Australia/Sydney", "2027-04-04T02:00", "twice", 1806764400], // 2027-04-03T15:00:00Z
    ["Australia/Sydney", "2027-04-04T02:30", "twice", 1806766200], // 2027-04-03T15:30:00Z
    ["Australia/Sydney", "2027-04-04T02:59", "twice", 1806767940], // 2027-04-03T15:59:00Z
    ["Australia/Sydney", "2027-04-04T03:00", "ok", 1806771600], // 2027-04-03T17:00:00Z
    // Australia/Lord_Howe
    ["Australia/Lord_Howe", "2026-10-04T01:59", "ok", 1791041340], // 2026-10-03T15:29:00Z
    ["Australia/Lord_Howe", "2026-10-04T02:00", "skipped", 0],
    ["Australia/Lord_Howe", "2026-10-04T02:15", "skipped", 0],
    ["Australia/Lord_Howe", "2026-10-04T02:29", "skipped", 0],
    ["Australia/Lord_Howe", "2026-10-04T02:30", "ok", 1791041400], // 2026-10-03T15:30:00Z
    ["Australia/Lord_Howe", "2027-04-04T01:29", "ok", 1806762540], // 2027-04-03T14:29:00Z
    ["Australia/Lord_Howe", "2027-04-04T01:30", "twice", 1806762600], // 2027-04-03T14:30:00Z
    ["Australia/Lord_Howe", "2027-04-04T01:45", "twice", 1806763500], // 2027-04-03T14:45:00Z
    ["Australia/Lord_Howe", "2027-04-04T01:59", "twice", 1806764340], // 2027-04-03T14:59:00Z
    ["Australia/Lord_Howe", "2027-04-04T02:00", "ok", 1806766200], // 2027-04-03T15:30:00Z
    // America/St_Johns
    ["America/St_Johns", "2026-03-08T01:59", "ok", 1772947740], // 2026-03-08T05:29:00Z
    ["America/St_Johns", "2026-03-08T02:00", "skipped", 0],
    ["America/St_Johns", "2026-03-08T02:30", "skipped", 0],
    ["America/St_Johns", "2026-03-08T02:59", "skipped", 0],
    ["America/St_Johns", "2026-03-08T03:00", "ok", 1772947800], // 2026-03-08T05:30:00Z
    ["America/St_Johns", "2026-11-01T00:59", "ok", 1793503740], // 2026-11-01T03:29:00Z
    ["America/St_Johns", "2026-11-01T01:00", "twice", 1793503800], // 2026-11-01T03:30:00Z
    ["America/St_Johns", "2026-11-01T01:30", "twice", 1793505600], // 2026-11-01T04:00:00Z
    ["America/St_Johns", "2026-11-01T01:59", "twice", 1793507340], // 2026-11-01T04:29:00Z
    ["America/St_Johns", "2026-11-01T02:00", "ok", 1793511000], // 2026-11-01T05:30:00Z
    // Europe/Dublin
    ["Europe/Dublin", "2026-03-29T00:59", "ok", 1774745940], // 2026-03-29T00:59:00Z
    ["Europe/Dublin", "2026-03-29T01:00", "skipped", 0],
    ["Europe/Dublin", "2026-03-29T01:30", "skipped", 0],
    ["Europe/Dublin", "2026-03-29T01:59", "skipped", 0],
    ["Europe/Dublin", "2026-03-29T02:00", "ok", 1774746000], // 2026-03-29T01:00:00Z
    ["Europe/Dublin", "2026-10-25T00:59", "ok", 1792886340], // 2026-10-24T23:59:00Z
    ["Europe/Dublin", "2026-10-25T01:00", "twice", 1792886400], // 2026-10-25T00:00:00Z
    ["Europe/Dublin", "2026-10-25T01:30", "twice", 1792888200], // 2026-10-25T00:30:00Z
    ["Europe/Dublin", "2026-10-25T01:59", "twice", 1792889940], // 2026-10-25T00:59:00Z
    ["Europe/Dublin", "2026-10-25T02:00", "ok", 1792893600], // 2026-10-25T02:00:00Z
    // Antarctica/Troll
    ["Antarctica/Troll", "2026-03-29T00:59", "ok", 1774745940], // 2026-03-29T00:59:00Z
    ["Antarctica/Troll", "2026-03-29T01:00", "skipped", 0],
    ["Antarctica/Troll", "2026-03-29T02:00", "skipped", 0],
    ["Antarctica/Troll", "2026-03-29T02:59", "skipped", 0],
    ["Antarctica/Troll", "2026-03-29T03:00", "ok", 1774746000], // 2026-03-29T01:00:00Z
    ["Antarctica/Troll", "2026-10-25T00:59", "ok", 1792882740], // 2026-10-24T22:59:00Z
    ["Antarctica/Troll", "2026-10-25T01:00", "twice", 1792882800], // 2026-10-24T23:00:00Z
    ["Antarctica/Troll", "2026-10-25T02:00", "twice", 1792886400], // 2026-10-25T00:00:00Z
    ["Antarctica/Troll", "2026-10-25T02:59", "twice", 1792889940], // 2026-10-25T00:59:00Z
    ["Antarctica/Troll", "2026-10-25T03:00", "ok", 1792897200], // 2026-10-25T03:00:00Z
    // America/Sao_Paulo
    ["America/Sao_Paulo", "2018-11-03T23:59", "ok", 1541300340], // 2018-11-04T02:59:00Z
    ["America/Sao_Paulo", "2018-11-04T00:00", "skipped", 0],
    ["America/Sao_Paulo", "2018-11-04T00:30", "skipped", 0],
    ["America/Sao_Paulo", "2018-11-04T00:59", "skipped", 0],
    ["America/Sao_Paulo", "2018-11-04T01:00", "ok", 1541300400], // 2018-11-04T03:00:00Z
    ["America/Sao_Paulo", "2019-02-16T22:59", "ok", 1550365140], // 2019-02-17T00:59:00Z
    ["America/Sao_Paulo", "2019-02-16T23:00", "twice", 1550365200], // 2019-02-17T01:00:00Z
    ["America/Sao_Paulo", "2019-02-16T23:30", "twice", 1550367000], // 2019-02-17T01:30:00Z
    ["America/Sao_Paulo", "2019-02-16T23:59", "twice", 1550368740], // 2019-02-17T01:59:00Z
    ["America/Sao_Paulo", "2019-02-17T00:00", "ok", 1550372400], // 2019-02-17T03:00:00Z
    // Pacific/Apia
    ["Pacific/Apia", "2011-12-29T23:59", "ok", 1325239140], // 2011-12-30T09:59:00Z
    ["Pacific/Apia", "2011-12-30T00:00", "skipped", 0],
    ["Pacific/Apia", "2011-12-30T12:00", "skipped", 0],
    ["Pacific/Apia", "2011-12-30T23:59", "skipped", 0],
    ["Pacific/Apia", "2011-12-31T00:00", "ok", 1325239200], // 2011-12-30T10:00:00Z
    // Pacific/Auckland
    ["Pacific/Auckland", "2026-04-05T01:59", "ok", 1775307540], // 2026-04-04T12:59:00Z
    ["Pacific/Auckland", "2026-04-05T02:00", "twice", 1775307600], // 2026-04-04T13:00:00Z
    ["Pacific/Auckland", "2026-04-05T02:30", "twice", 1775309400], // 2026-04-04T13:30:00Z
    ["Pacific/Auckland", "2026-04-05T02:59", "twice", 1775311140], // 2026-04-04T13:59:00Z
    ["Pacific/Auckland", "2026-04-05T03:00", "ok", 1775314800], // 2026-04-04T15:00:00Z
    ["Pacific/Auckland", "2026-09-27T01:59", "ok", 1790431140], // 2026-09-26T13:59:00Z
    ["Pacific/Auckland", "2026-09-27T02:00", "skipped", 0],
    ["Pacific/Auckland", "2026-09-27T02:30", "skipped", 0],
    ["Pacific/Auckland", "2026-09-27T02:59", "skipped", 0],
    ["Pacific/Auckland", "2026-09-27T03:00", "ok", 1790431200], // 2026-09-26T14:00:00Z
    // Pacific/Chatham
    ["Pacific/Chatham", "2027-04-04T02:44", "ok", 1806757140], // 2027-04-03T12:59:00Z
    ["Pacific/Chatham", "2027-04-04T02:45", "twice", 1806757200], // 2027-04-03T13:00:00Z
    ["Pacific/Chatham", "2027-04-04T03:15", "twice", 1806759000], // 2027-04-03T13:30:00Z
    ["Pacific/Chatham", "2027-04-04T03:44", "twice", 1806760740], // 2027-04-03T13:59:00Z
    ["Pacific/Chatham", "2027-04-04T03:45", "ok", 1806764400], // 2027-04-03T15:00:00Z
    // Asia/Kolkata
    ["Asia/Kolkata", "2026-03-08T02:30", "ok", 1772917200], // 2026-03-07T21:00:00Z
    ["Asia/Kolkata", "2026-07-01T12:00", "ok", 1782887400], // 2026-07-01T06:30:00Z
    ["Asia/Kolkata", "2026-11-01T01:30", "ok", 1793476800], // 2026-10-31T20:00:00Z
    // Africa/Nairobi
    ["Africa/Nairobi", "2026-03-08T02:30", "ok", 1772926200], // 2026-03-07T23:30:00Z
    ["Africa/Nairobi", "2026-07-01T12:00", "ok", 1782896400], // 2026-07-01T09:00:00Z
    ["Africa/Nairobi", "2026-11-01T01:30", "ok", 1793485800], // 2026-10-31T22:30:00Z
    // UTC
    ["UTC", "2026-03-08T02:30", "ok", 1772937000], // 2026-03-08T02:30:00Z
    ["UTC", "2026-07-01T12:00", "ok", 1782907200], // 2026-07-01T12:00:00Z
    ["UTC", "2026-11-01T01:30", "ok", 1793496600], // 2026-11-01T01:30:00Z
];

describe("resolveLocal", () => {
  test.each(TABLE)("%s: %s is %s", (zone, text, kind, secs) => {
    const expected = kind === "skipped" ? { kind: "skipped" } : { kind: "ok", secs, repeated: kind === "twice" };
    expect(resolveLocal(text, zone)).toEqual(expected);
  });

  test("the table has every kind in it, and every zone has its changes", () => {
    const kinds = new Set(TABLE.map(([, , kind]) => kind));
    expect([...kinds].sort()).toEqual(["ok", "skipped", "twice"]);
    expect(new Set(TABLE.map(([zone]) => zone)).size).toBe(14);
  });

  test("reads the seconds when there are some, and none as zero", () => {
    const whole = resolveLocal("2026-06-01T12:00", "UTC").secs;
    expect(resolveLocal("2026-06-01T12:00:00", "UTC").secs).toBe(whole);
    expect(resolveLocal("2026-06-01T12:00:45", "UTC").secs).toBe(whole + 45);
  });

  test("a time that comes twice is the first of the two, and the second is an hour later", () => {
    const first = resolveLocal("2026-11-01T01:30", "America/New_York");
    expect(first).toEqual({ kind: "ok", secs: Date.UTC(2026, 10, 1, 5, 30) / 1000, repeated: true });
    /* the clocks read 01:30 again an hour later, which is 06:30 UTC: the page does not offer that one */
    expect(wallClock(Date.UTC(2026, 10, 1, 6, 30), "America/New_York")).toBe("2026-11-01T01:30");
  });

  test.each([
    ["nothing", ""],
    ["undefined", undefined],
    ["null", null],
    ["a date without a time", "2026-11-06"],
    ["a space instead of T", "2026-11-06 02:00"],
    ["30 February", "2026-02-30T02:00"],
    ["29 February of a year that has none", "2027-02-29T02:00"],
    ["month 13", "2026-13-01T02:00"],
    ["month 0", "2026-00-10T02:00"],
    ["hour 24", "2026-11-06T24:00"],
    ["minute 60", "2026-11-06T02:60"],
    ["second 60", "2026-11-06T02:00:60"],
    ["a zone offset on the end", "2026-11-06T02:00Z"],
    ["something before it", "x2026-11-06T02:00"],
    ["a space before it", " 2026-11-06T02:00"],
    ["something after it", "2026-11-06T02:00 "],
    ["a one-digit month", "2026-1-06T02:00"],
    ["a one-digit day", "2026-11-6T02:00"],
    ["a one-digit hour", "2026-11-06T2:00"],
    ["a three-digit year", "202-11-06T02:00"],
    ["a five-digit year", "12026-11-06T02:00"],
    ["words", "tomorrow"],
  ])("%s is not a time", (_what, text) => expect(resolveLocal(text, "UTC")).toEqual({ kind: "invalid" }));

  test.each([["Mars/Olympus"], [""], [undefined], [null], [42], ["utc+3 "]])("is invalid on the clocks of %p, which is no zone", (zone) => {
    expect(resolveLocal("2026-06-01T12:00", zone)).toEqual({ kind: "invalid" });
  });

  test("a year before 100 is that year, not 1900 and something", () => {
    expect(resolveLocal("0050-06-01T12:00", "UTC").secs * 1000).toBe(Date.parse("0050-06-01T12:00:00Z"));
    expect(resolveLocal("9999-12-31T23:59", "UTC").secs * 1000).toBe(Date.parse("9999-12-31T23:59:00Z"));
  });

  test("leap days are there when the year has them", () => {
    expect(resolveLocal("2028-02-29T12:00", "UTC").kind).toBe("ok");
    expect(resolveLocal("2100-02-29T12:00", "UTC").kind).toBe("invalid"); /* a century that is not a leap year */
    expect(resolveLocal("2000-02-29T12:00", "UTC").kind).toBe("ok");
  });

  test("agrees with the computer's own clock for every time of a year that is not skipped", () => {
    /* new Date(y, m, d, h, mi) reads its parts on the clocks of the zone this computer is set to, and takes the first of
     * a time that comes twice, as resolveLocal does; for a skipped time it moves forward, which resolveLocal refuses.
     * On a computer set to a zone that has no changes this is a plain check; where there are some (run it with TZ set
     * to America/New_York, Europe/London or Australia/Lord_Howe) it goes over each of them. */
    const here = browserZone();
    let checked = 0;
    for (let minute = 0; minute < 366 * 24 * 60; minute += 37) {
      const date = new Date(2028, 0, 1, 0, minute); /* 2028 has 366 days */
      const text = wallClock(date.getTime(), here);
      const got = resolveLocal(text, here);
      if (got.kind === "skipped") continue;
      expect(got.kind).toBe("ok");
      expect(got.secs).toBe(Math.floor(new Date(Number(text.slice(0, 4)), Number(text.slice(5, 7)) - 1, Number(text.slice(8, 10)), Number(text.slice(11, 13)), Number(text.slice(14, 16))).getTime() / 1000));
      checked++;
    }
    expect(checked).toBeGreaterThan(14000);
  });

  test("a time the clocks read, read back from its moment, is the time that was typed, in every zone there is", () => {
    /* A spread of times in every zone: wallClock() goes from the moment to the text and resolveLocal() from the text to
     * the moment, so a mistake in one of them cannot be hidden by the same mistake in the other, only by a pair that
     * undo each other, which the table above rules out. */
    let seed = 12345;
    const next = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const zones = zoneChoices("UTC");
    expect(zones.length).toBeGreaterThan(400);
    for (const zone of zones) {
      for (let i = 0; i < 12; i++) {
        const text = `${2026 + next(4)}-${String(1 + next(12)).padStart(2, "0")}-${String(1 + next(28)).padStart(2, "0")}T${String(next(24)).padStart(2, "0")}:${String(next(60)).padStart(2, "0")}`;
        const got = resolveLocal(text, zone);
        if (got.kind === "skipped") continue;
        expect(got.kind).toBe("ok");
        expect(wallClock(got.secs * 1000, zone)).toBe(text);
      }
    }
  });

  test("the moment never depends on the zone of the computer: the same text in UTC is the text as UTC", () => {
    expect(resolveLocal("2026-06-01T12:00", "UTC").secs).toBe(Date.UTC(2026, 5, 1, 12, 0) / 1000);
    expect(resolveLocal("2026-06-01T12:00", "Africa/Nairobi").secs).toBe(Date.UTC(2026, 5, 1, 9, 0) / 1000);
    expect(resolveLocal("2026-06-01T12:00", "Asia/Kolkata").secs).toBe(Date.UTC(2026, 5, 1, 6, 30) / 1000);
    expect(resolveLocal("2026-01-01T12:00", "America/St_Johns").secs).toBe(Date.UTC(2026, 0, 1, 15, 30) / 1000);
  });
});

describe("the formatters", () => {
  test("one is made for a zone, however often the zone is used", () => {
    jest.isolateModules(() => {
      const fresh = require("./zones");
      const made = jest.spyOn(Intl, "DateTimeFormat");
      try {
        for (let i = 0; i < 20; i++) {
          fresh.resolveLocal("2026-11-01T01:30", "America/New_York");
          fresh.wallClock(Date.UTC(2026, 10, 1, 6, 30), "America/New_York");
          fresh.isKnownZone("America/New_York");
        }
        expect(made.mock.calls.filter(([, options]) => options?.timeZone === "America/New_York")).toHaveLength(1);
      } finally {
        made.mockRestore();
      }
    });
  });
});

describe("wallClock", () => {
  test("is the clock of the zone at that moment, to the minute, as a datetime-local input writes it", () => {
    expect(wallClock(Date.UTC(2026, 0, 1, 0, 0), "UTC")).toBe("2026-01-01T00:00");
    expect(wallClock(Date.UTC(2026, 0, 1, 0, 0, 59), "UTC")).toBe("2026-01-01T00:00");
    expect(wallClock(Date.UTC(2026, 0, 1, 0, 0), "Africa/Nairobi")).toBe("2026-01-01T03:00");
    expect(wallClock(Date.UTC(2026, 2, 8, 7, 0), "America/New_York")).toBe("2026-03-08T03:00");
    expect(wallClock(Date.UTC(2026, 2, 8, 6, 59), "America/New_York")).toBe("2026-03-08T01:59");
  });

  test("writes midnight as 00:00, and every part with its width", () => {
    expect(wallClock(Date.UTC(2026, 5, 1, 21, 0), "Africa/Nairobi")).toBe("2026-06-02T00:00");
    expect(wallClock(Date.UTC(2026, 0, 2, 3, 4), "UTC")).toBe("2026-01-02T03:04");
    expect(wallClock(Date.parse("0050-06-01T12:00:00Z"), "UTC")).toBe("0050-06-01T12:00");
  });

  test("reads an engine that writes midnight as 24 as 00", () => {
    const real = Intl.DateTimeFormat.prototype.formatToParts;
    const spy = jest.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockImplementation(function formatToParts(date) {
      return real.call(this, date).map((part) => (part.type === "hour" && Number(part.value) === 0 ? { ...part, value: "24" } : part));
    });
    try {
      expect(wallClock(Date.UTC(2026, 5, 1, 21, 0), "Africa/Nairobi")).toBe("2026-06-02T00:00");
      expect(resolveLocal("2026-06-02T00:30", "Africa/Nairobi")).toEqual({ kind: "ok", secs: Date.UTC(2026, 5, 1, 21, 30) / 1000, repeated: false });
      expect(resolveLocal("2026-11-01T00:30", "America/New_York")).toEqual({ kind: "ok", secs: Date.UTC(2026, 10, 1, 4, 30) / 1000, repeated: false });
    } finally {
      spy.mockRestore();
    }
  });

  test("keeps the time before the epoch as it was", () => {
    expect(wallClock(Date.UTC(1969, 11, 31, 23, 59), "UTC")).toBe("1969-12-31T23:59");
  });
});

describe("zoneChoices", () => {
  afterEach(() => jest.restoreAllMocks());

  test("has what the browser knows, UTC, and the zone of this computer, each once, in order", () => {
    const zones = zoneChoices("Africa/Nairobi");
    expect(zones).toEqual(expect.arrayContaining(["Africa/Nairobi", "America/New_York", "Australia/Lord_Howe", "Europe/London", "UTC"]));
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toEqual([...zones].sort());
  });

  test("has the zone of this computer even when the browser's list lacks it", () => {
    expect(zoneChoices("Mars/Olympus")).toContain("Mars/Olympus");
  });

  test("is this computer's zone when it is not told which", () => {
    expect(zoneChoices()).toContain(browserZone());
  });

  test("...whichever zone that is, even one the browser's list does not have", () => {
    jest.spyOn(Intl, "DateTimeFormat").mockImplementation(() => ({ resolvedOptions: () => ({ timeZone: "Mars/Olympus" }) }));
    expect(zoneChoices()).toContain("Mars/Olympus");
  });

  test("is UTC and this computer's zone when the browser cannot list zones", () => {
    const real = Intl.supportedValuesOf;
    Intl.supportedValuesOf = undefined;
    try {
      expect(zoneChoices("Africa/Nairobi")).toEqual(["Africa/Nairobi", "UTC"]);
    } finally {
      Intl.supportedValuesOf = real;
    }
  });

  test("every zone it offers is one resolveLocal can read a time on", () => {
    for (const zone of zoneChoices("UTC")) expect(isKnownZone(zone)).toBe(true);
  });
});

describe("isKnownZone", () => {
  test.each([["Africa/Nairobi"], ["UTC"], ["America/Argentina/Buenos_Aires"], ["Etc/GMT-3"]])("%s is a zone", (zone) => expect(isKnownZone(zone)).toBe(true));
  test.each([["Mars/Olympus"], [""], [" "], [undefined], [null], [3], [{}], [["UTC"]], [{ toString: () => "UTC" }]])("%p is not", (zone) => expect(isKnownZone(zone)).toBe(false));
});

describe("browserZone", () => {
  afterEach(() => jest.restoreAllMocks());

  test("is a zone the browser knows", () => {
    expect(isKnownZone(browserZone())).toBe(true);
  });

  test("is what the browser says its zone is", () => {
    expect(browserZone()).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  test.each([[undefined], [null], [""], [7], [{}]])("is UTC when the browser says %p", (said) => {
    jest.spyOn(Intl, "DateTimeFormat").mockImplementation(() => ({ resolvedOptions: () => ({ timeZone: said }) }));
    expect(browserZone()).toBe("UTC");
  });

  test("is UTC when asking fails", () => {
    jest.spyOn(Intl, "DateTimeFormat").mockImplementation(() => {
      throw new RangeError("no");
    });
    expect(browserZone()).toBe("UTC");
  });
});

describe("formatWhen", () => {
  const noon = Date.UTC(2026, 5, 1, 12, 0) / 1000;

  test("is the date and time in the user's own format, on the clocks of the zone it is given", () => {
    expect(formatWhen(noon, "Africa/Nairobi")).toMatch(/\b(3:00|15:00)\b/); /* three hours on from UTC */
    expect(formatWhen(noon, "America/New_York")).toMatch(/\b(8:00|08:00)\b/); /* four hours back */
    expect(formatWhen(noon, "Asia/Kolkata")).toMatch(/\b(5:30|17:30)\b/);
    expect(formatWhen(noon, "UTC")).toMatch(/\b(12:00)\b/);
    expect(formatWhen(noon, "UTC")).toContain("2026");
  });

  test("shows the time to the minute, without seconds", () => {
    const withSeconds = Date.UTC(2026, 5, 1, 12, 0, 45) / 1000;
    for (const zone of ["UTC", "Africa/Nairobi", undefined]) expect(formatWhen(withSeconds, zone)).not.toMatch(/\d:\d{2}:\d{2}/);
  });

  test("is the date there, which is not always the date here", () => {
    const lateEvening = Date.UTC(2026, 5, 1, 22, 0) / 1000; /* it is already the 2nd in Nairobi */
    expect(formatWhen(lateEvening, "Africa/Nairobi")).toMatch(/\b2\b/);
    expect(formatWhen(lateEvening, "UTC")).toMatch(/\b1\b/);
  });

  test("is the computer's own clock without a zone, and for one the browser does not know", () => {
    const own = formatWhen(noon);
    expect(formatWhen(noon, undefined)).toBe(own);
    expect(formatWhen(noon, null)).toBe(own);
    expect(formatWhen(noon, "")).toBe(own);
    expect(formatWhen(noon, "Mars/Olympus")).toBe(own);
    expect(formatWhen(noon, browserZone())).toBe(own);
  });
});
